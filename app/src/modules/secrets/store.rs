//! The secret store: the rules of one environment's collection of secrets,
//! in one place. Every write that sets a value goes through [`put`], which
//! numbers the version (the current one plus one), keeps the key's first
//! creation time, binds the ciphertext to that version, and applies the
//! history retention. Every write that adds keys or bytes asks
//! [`require_room`] first, so the per-environment limits hold whichever
//! page or command the write came from.
//!
//! A value can carry a file tag: the name of the file it came from and how
//! the value holds it. [`file_tag`] checks a tag against its value before
//! anything is stored.
//!
//! Callers check access and record events; the store does neither.

use std::collections::{BTreeMap, HashMap};

use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::Utc;
use sqlx::SqliteConnection;

use super::{
  model::{FileEncoding, SecretFile, SecretFileInput, SecretMetadata},
  repository::{self, ChangeType, NewVersion, VersionActor},
};
use crate::{
  constants::{
    errors::{
      SECRET_COUNT_LIMIT_MESSAGE, SECRET_FILE_INVALID, SECRET_LIMIT_EXCEEDED,
      SECRET_TOTAL_SIZE_LIMIT_MESSAGE,
    },
    limits::{MAX_SECRET_COLLECTION_BYTES, MAX_SECRETS_PER_ENVIRONMENT},
  },
  http::HttpError,
  services::crypto::VALUE_TAG_BYTES,
  state::AppState,
  utils::time::Stamp,
};

pub fn count_limit() -> HttpError {
  HttpError::new(
    axum::http::StatusCode::UNPROCESSABLE_ENTITY,
    SECRET_LIMIT_EXCEEDED,
    SECRET_COUNT_LIMIT_MESSAGE,
  )
}

pub fn size_limit() -> HttpError {
  HttpError::new(
    axum::http::StatusCode::UNPROCESSABLE_ENTITY,
    SECRET_LIMIT_EXCEEDED,
    SECRET_TOTAL_SIZE_LIMIT_MESSAGE,
  )
}

/// The longest file name a tag keeps, in bytes.
const MAX_FILE_NAME_BYTES: usize = 255;

fn file_invalid(message: &str) -> HttpError {
  HttpError::validation(BTreeMap::from([(
    SECRET_FILE_INVALID.to_owned(),
    message.to_owned(),
  )]))
}

/// One part of a file name between dots, in lower case. Letters, digits and
/// `_` stay. Every run of anything else becomes one `-`, and none is left at
/// either end.
fn slug(part: &str) -> String {
  let mut slug = String::with_capacity(part.len());
  for character in part.chars() {
    if character.is_ascii_alphanumeric() || character == '_' {
      slug.push(character.to_ascii_lowercase());
    } else if !slug.is_empty() && !slug.ends_with('-') {
      slug.push('-');
    }
  }
  if slug.ends_with('-') {
    slug.pop();
  }
  slug
}

/// The file's own name, safe to put in a URL: the last part of a path, in
/// lower case, with spaces and anything else a URL would have to escape
/// turned into `-`. `My JSON secrets file.json` becomes
/// `my-json-secrets-file.json`, while `id_rsa` and `.env.production` stay
/// as they are. A name with nothing usable before its first dot starts with
/// `file`. Cut to 255 bytes. `None` when nothing usable is left.
pub fn clean_file_name(name: &str) -> Option<String> {
  let last = name.rsplit(['/', '\\']).next().unwrap_or(name).trim();
  // A leading dot is part of the name, as in `.npmrc`.
  let hidden = last.starts_with('.');
  let mut clean = String::with_capacity(last.len().min(MAX_FILE_NAME_BYTES));
  for (index, part) in last.split('.').enumerate() {
    let part = slug(part);
    let part = if part.is_empty() && index == 0 && !hidden && !last.is_empty() {
      "file"
    } else {
      part.as_str()
    };
    if part.is_empty() {
      continue;
    }
    if hidden || !clean.is_empty() {
      clean.push('.');
    }
    clean.push_str(part);
  }
  // Only ASCII is left, so this never cuts a character in half.
  clean.truncate(MAX_FILE_NAME_BYTES);
  let clean = clean.trim_end_matches(['.', '-']);
  (!clean.is_empty()).then(|| clean.to_owned())
}

/// Checks a file tag against the value it describes and returns the tag
/// with the file's size. Refuses an empty file, a name with nothing left
/// after cleaning, and `base64` that doesn't decode.
pub fn file_tag(
  input: &SecretFileInput,
  value: &str,
) -> Result<SecretFile, HttpError> {
  let name = clean_file_name(&input.name)
    .ok_or_else(|| file_invalid("The file name is empty or not a file name."))?;
  let size = match input.encoding {
    FileEncoding::Text => value.len(),
    FileEncoding::Base64 => STANDARD
      .decode(value)
      .map_err(|_| file_invalid("A base64 file must be valid standard base64."))?
      .len(),
  };
  if size == 0 {
    return Err(file_invalid("The file is empty."));
  }
  let size = i64::try_from(size).map_err(|_| file_invalid("The file is too large."))?;
  Ok(SecretFile {
    name,
    encoding: input.encoding,
    size,
  })
}

/// Checks the environment stays within its limits once `writes` are stored
/// (key and value length; a key already there is replaced) and `removes`
/// are deleted. Run it on the write transaction, before writing.
pub async fn require_room(
  conn: &mut SqliteConnection,
  environment_id: &str,
  writes: &[(&str, usize)],
  removes: &[&str],
) -> Result<(), HttpError> {
  // The writes as they will land: a key written twice keeps its last size.
  let written: HashMap<&str, usize> = writes.iter().copied().collect();
  // Every other key is counted and summed in SQL, so one row comes back
  // however many secrets the environment holds. Sizes come from the
  // ciphertext lengths, so nothing is decrypted.
  let touched: Vec<&str> = written
    .keys()
    .copied()
    .chain(removes.iter().copied())
    .collect();
  let excluded = if touched.is_empty() {
    String::new()
  } else {
    let placeholders = (0..touched.len())
      .map(|index| format!("${}", index + 3))
      .collect::<Vec<_>>()
      .join(",");
    format!(" AND s.key NOT IN ({placeholders})")
  };
  let sql = format!(
    "SELECT COUNT(*), CAST(COALESCE(SUM(octet_length(v.ciphertext) - $2), 0) AS BIGINT) FROM secrets s JOIN secret_versions v ON v.environment_id = s.environment_id AND v.key = s.key AND v.version = s.current_version WHERE s.environment_id = $1{excluded}"
  );
  let mut query = sqlx::query_as::<_, (i64, i64)>(&sql)
    .bind(environment_id)
    .bind(VALUE_TAG_BYTES);
  for key in &touched {
    query = query.bind(*key);
  }
  let (others, other_bytes) = query.fetch_one(&mut *conn).await?;
  // A negative count or total means a damaged row, and reading it as 0
  // would let the limits pass.
  let stored = |value: i64, what: &'static str| {
    usize::try_from(value).map_err(|_| {
      tracing::error!(value, what, environment_id, "a stored size is negative");
      HttpError::internal()
    })
  };
  let count = stored(others, "secret count")? + written.len();
  let bytes = stored(other_bytes, "byte total")? + written.values().sum::<usize>();
  if count > MAX_SECRETS_PER_ENVIRONMENT {
    return Err(count_limit());
  }
  if bytes > MAX_SECRET_COLLECTION_BYTES {
    return Err(size_limit());
  }
  Ok(())
}

/// A key's current version and first creation time, on the caller's write
/// transaction.
pub async fn current(
  conn: &mut SqliteConnection,
  environment_id: &str,
  key: &str,
) -> Result<Option<(i64, String)>, HttpError> {
  Ok(
    sqlx::query_as(
      "SELECT current_version, created_at FROM secrets WHERE environment_id = $1 AND key = $2",
    )
    .bind(environment_id)
    .bind(key)
    .fetch_optional(conn)
    .await?,
  )
}

/// Who wrote a version, as its history row names them.
#[derive(Clone, Copy)]
pub struct Writer<'a> {
  pub actor_type: &'a str,
  pub actor_id: &'a str,
  pub label: &'a str,
}

/// Stores `value` as the next version of `key`, after `current` (from
/// [`current`]). The version number is the current one plus one, and the
/// ciphertext is bound to it. `file` is the checked tag from [`file_tag`]
/// when the value is a file.
#[allow(clippy::too_many_arguments)]
pub async fn put(
  state: &AppState,
  conn: &mut SqliteConnection,
  writer: Writer<'_>,
  environment_id: &str,
  key: &str,
  value: &str,
  file: Option<&SecretFile>,
  current: Option<(i64, String)>,
  change: Option<ChangeType>,
) -> Result<SecretMetadata, HttpError> {
  let version = current.as_ref().map_or(1, |(version, _)| version + 1);
  let now = Utc::now().stamp();
  let created_at = current
    .as_ref()
    .map_or_else(|| now.clone(), |(_, created_at)| created_at.clone());
  let encrypted = state
    .crypto
    .encrypt(value.as_bytes(), environment_id, key, version)
    .map_err(|_| HttpError::internal())?;
  let change = change.unwrap_or(if current.is_some() {
    ChangeType::Updated
  } else {
    ChangeType::Created
  });
  repository::write_version(
    conn,
    NewVersion {
      environment_id,
      key,
      version,
      encrypted,
      created_at: &created_at,
      now: &now,
      change,
      source_version: None,
      file,
      actor: VersionActor {
        actor_type: writer.actor_type,
        actor_id: Some(writer.actor_id),
        actor_label: Some(writer.label),
      },
      keep: state.config.secret_history_versions,
      rotation_destination: state.config.rotation_webhook_url.as_ref(),
    },
  )
  .await?;
  Ok(SecretMetadata {
    key: key.into(),
    version,
    created_at,
    updated_at: now,
    file: file.cloned(),
  })
}
