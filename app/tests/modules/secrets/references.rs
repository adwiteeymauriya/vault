//! The resolver behind secret references, called with plain entries: no
//! server, no database. The HTTP side is covered in `runtime/secrets.rs`
//! and the export tests.

use std::collections::{BTreeMap, HashSet};

use app::{
  models::SecretInput,
  modules::secrets::{
    model::{UnfilledReason, UnfilledReference},
    references::{
      MAX_RESOLVED_COLLECTION_BYTES as MAX_SECRET_COLLECTION_BYTES, MAX_RESOLVED_VALUE_BYTES, Part,
      resolve, resolve_explained, scan,
    },
  },
};

/// Resolves `entries` with `files` as file secrets and returns every value.
fn run(
  entries: &[(&str, &str)],
  files: &[&str],
) -> BTreeMap<String, String> {
  let mut entries: Vec<SecretInput> = entries
    .iter()
    .map(|(key, value)| SecretInput {
      key: (*key).into(),
      value: (*value).into(),
    })
    .collect();
  let files: HashSet<&str> = files.iter().copied().collect();
  resolve(&mut entries, &files);
  entries
    .into_iter()
    .map(|entry| (entry.key, entry.value))
    .collect()
}

/// What reveal reports for `key`: each reference left in its final value
/// and why, as (reference, reason) pairs.
fn unfilled(
  entries: &[(&str, &str)],
  files: &[&str],
  key: &str,
) -> Vec<(String, UnfilledReason)> {
  let mut inputs: Vec<SecretInput> = entries
    .iter()
    .map(|(key, value)| SecretInput {
      key: (*key).into(),
      value: (*value).into(),
    })
    .collect();
  let files: HashSet<&str> = files.iter().copied().collect();
  let position = entries.iter().position(|(name, _)| *name == key).unwrap();
  resolve_explained(&mut inputs, &files, position)
    .into_iter()
    .map(|UnfilledReference { reference, reason }| (reference, reason))
    .collect()
}

fn looped(keys: &[&str]) -> UnfilledReason {
  UnfilledReason::Loop {
    keys: keys.iter().map(|key| (*key).to_owned()).collect(),
  }
}

/// The value `key` goes out with.
fn value(
  entries: &[(&str, &str)],
  key: &str,
) -> String {
  run(entries, &[]).remove(key).unwrap()
}

const BASE: [(&str, &str); 3] = [("DB_USER", "app"), ("DB_PASS", "s3cret"), ("EMPTY", "")];

fn with(extra: &[(&'static str, &'static str)]) -> Vec<(&'static str, &'static str)> {
  BASE.iter().chain(extra).copied().collect()
}

#[test]
fn the_scanner_agrees_with_the_shared_grammar_cases() {
  let cases: serde_json::Value = serde_json::from_str(include_str!(
    "../../../../ui/src/utils/secret-reference-grammar.json"
  ))
  .unwrap();
  for case in cases.as_array().unwrap() {
    let text = case["text"].as_str().unwrap();
    let found: Vec<serde_json::Value> = scan(text)
      .into_iter()
      .filter_map(|part| match part {
        Part::Reference(reference) => Some(serde_json::json!({
          "key": reference.key,
          "fallback": reference.fallback,
          "raw": reference.raw,
        })),
        Part::Text(_) => None,
      })
      .collect();
    assert_eq!(
      serde_json::Value::Array(found),
      case["references"],
      "{text:?}"
    );
    let joined: String = scan(text)
      .into_iter()
      .map(|part| match part {
        Part::Text(text) => text,
        Part::Reference(reference) => reference.raw,
      })
      .collect();
    assert_eq!(joined, text, "parts join back to the text");
  }
}

#[test]
fn a_name_that_exists_is_replaced_and_one_that_doesnt_stays_as_text() {
  let entries = with(&[
    ("DB_URL", "pgsql://${DB_USER}:${DB_PASS}@db:5432"),
    ("BACKUP", "tar -czf ${HOME}/backup.tgz /data"),
  ]);
  assert_eq!(value(&entries, "DB_URL"), "pgsql://app:s3cret@db:5432");
  assert_eq!(
    value(&entries, "BACKUP"),
    "tar -czf ${HOME}/backup.tgz /data"
  );
  // Values without references are untouched.
  assert_eq!(value(&entries, "DB_USER"), "app");
}

#[test]
fn only_an_exactly_typed_reference_resolves() {
  for written in [
    "${db_user}",
    "${ DB_USER }",
    "$DB_USER",
    "${DB_USER",
    "${shared.DB_USER}",
  ] {
    let entries = with(&[("OUT", written)]);
    assert_eq!(value(&entries, "OUT"), written, "{written}");
  }
  // There is no escape: `$${KEY}` is a `$` and then a reference.
  assert_eq!(value(&with(&[("OUT", "$${DB_USER}")]), "OUT"), "$app");
}

#[test]
fn a_fallback_is_used_for_a_missing_or_empty_key() {
  let entries = with(&[
    ("MISSING", "${PORT:-5432}"),
    ("EMPTIED", "${EMPTY:-5432}"),
    ("PLAIN_EMPTY", "[${EMPTY}]"),
    ("EMPTY_FALLBACK", "[${PORT:-}]"),
    ("PRESENT", "${DB_USER:-nobody}"),
    ("FIRST_BRACE", "${PORT:-a}b}"),
  ]);
  assert_eq!(value(&entries, "MISSING"), "5432");
  assert_eq!(value(&entries, "EMPTIED"), "5432");
  assert_eq!(value(&entries, "PLAIN_EMPTY"), "[]");
  assert_eq!(value(&entries, "EMPTY_FALLBACK"), "[]");
  assert_eq!(value(&entries, "PRESENT"), "app");
  assert_eq!(value(&entries, "FIRST_BRACE"), "ab}");
}

#[test]
fn chains_resolve_to_the_end_in_any_key_order() {
  let forward = [
    ("URL", "${BASE}/v1"),
    ("BASE", "https://${HOST}"),
    ("HOST", "api.internal"),
  ];
  let backward = [forward[2], forward[1], forward[0]];
  assert_eq!(value(&forward, "URL"), "https://api.internal/v1");
  assert_eq!(run(&forward, &[]), run(&backward, &[]));
}

#[test]
fn a_loop_and_references_into_it_stay_as_written() {
  let entries = with(&[
    ("A", "a-${B}"),
    ("B", "b-${A}-${DB_USER}"),
    ("C", "c-${A}"),
    ("D", "d-${A:-fallback}"),
    ("SELF", "x${SELF}"),
    ("NEXT_TO_LOOP", "${C}"),
  ]);
  let values = run(&entries, &[]);
  assert_eq!(values["A"], "a-${B}");
  // The reference out of the loop still resolves.
  assert_eq!(values["B"], "b-${A}-app");
  assert_eq!(values["C"], "c-${A}");
  // A fallback doesn't stand in for a loop: it is there for a missing key.
  assert_eq!(values["D"], "d-${A:-fallback}");
  assert_eq!(values["SELF"], "x${SELF}");
  assert_eq!(values["NEXT_TO_LOOP"], "c-${A}");
}

#[test]
fn file_secrets_are_invisible_to_references() {
  let entries = with(&[
    ("TLS_CERT", "-----BEGIN ${DB_USER}-----"),
    ("PLAIN", "${TLS_CERT}"),
    ("FALLBACK", "${TLS_CERT:-none}"),
  ]);
  let values = run(&entries, &["TLS_CERT"]);
  assert_eq!(values["TLS_CERT"], "-----BEGIN ${DB_USER}-----");
  assert_eq!(values["PLAIN"], "${TLS_CERT}");
  assert_eq!(values["FALLBACK"], "none");
}

#[test]
fn text_a_reference_brings_in_is_never_scanned_again() {
  let entries = with(&[
    ("SHELL_LINE", "${HOME}"),
    ("OUTER", "<${SHELL_LINE}>"),
    // The fallback is `${DB_USER` and the `}` after it is text, so this
    // builds the text `${DB_USER}` without naming DB_USER.
    ("BUILT", "${NOPE:-${DB_USER}}"),
    ("USES_BUILT", "${BUILT}"),
  ]);
  let values = run(&entries, &[]);
  assert_eq!(values["OUTER"], "<${HOME}>");
  assert_eq!(values["BUILT"], "${DB_USER}");
  assert_eq!(values["USES_BUILT"], "${DB_USER}");
}

#[test]
fn a_value_that_would_pass_64_kib_goes_out_as_written() {
  let big = "x".repeat(MAX_RESOLVED_VALUE_BYTES / 2 + 1);
  let entries = [
    ("BIG", big.as_str()),
    ("TWICE", "${BIG}${BIG}"),
    ("USES_TWICE", "[${TWICE}]"),
    ("ONCE", "${BIG}"),
  ];
  let values = run(&entries, &[]);
  assert_eq!(values["TWICE"], "${BIG}${BIG}");
  assert_eq!(values["USES_TWICE"], "[${TWICE}]");
  assert_eq!(values["ONCE"], big);
}

#[test]
fn values_that_double_at_each_level_are_capped_before_they_are_built() {
  // 2^40 bytes if it were built: the sizes are added up first.
  let mut entries: Vec<(String, String)> = vec![("L0".into(), "ab".into())];
  for level in 1..=40 {
    let below = level - 1;
    entries.push((format!("L{level}"), format!("${{L{below}}}${{L{below}}}")));
  }
  let borrowed: Vec<(&str, &str)> = entries
    .iter()
    .map(|(key, value)| (key.as_str(), value.as_str()))
    .collect();
  let values = run(&borrowed, &[]);
  assert_eq!(values["L1"], "abab");
  // L15 is exactly 64 KiB. L16 would be twice that, so it goes out as
  // written and L17 keeps its references to it as text.
  assert_eq!(values["L15"].len(), MAX_RESOLVED_VALUE_BYTES);
  assert_eq!(values["L16"], "${L15}${L15}");
  assert_eq!(values["L17"], "${L16}${L16}");
  assert!(
    values
      .values()
      .all(|value| value.len() <= MAX_RESOLVED_VALUE_BYTES)
  );
}

#[test]
fn an_environment_that_would_pass_the_collection_limit_goes_out_as_written() {
  // Counted as `vault run` counts it: key bytes plus value bytes.
  let size = |entries: &[(String, String)]| -> usize {
    entries
      .iter()
      .map(|(key, value)| key.len() + value.len())
      .sum()
  };
  let chunk = "y".repeat(MAX_RESOLVED_VALUE_BYTES - 1);
  let mut entries: Vec<(String, String)> = vec![("CHUNK".into(), chunk.clone())];
  // Copies that resolve to the chunk, until one more would cross the limit.
  let mut resolved = size(&entries);
  for copy in 0.. {
    let key = format!("COPY_{copy:03}");
    let next = resolved + key.len() + chunk.len();
    if next > MAX_SECRET_COLLECTION_BYTES {
      break;
    }
    entries.push((key, "${CHUNK}".into()));
    resolved = next;
  }
  // Pad with plain text so the resolved size lands exactly on the limit.
  let pad_key = "PAD";
  let room = MAX_SECRET_COLLECTION_BYTES - resolved - pad_key.len();
  assert!(room <= MAX_RESOLVED_VALUE_BYTES);
  entries.push((pad_key.into(), "p".repeat(room)));

  let borrowed = |entries: &[(String, String)]| -> BTreeMap<String, String> {
    let pairs: Vec<(&str, &str)> = entries
      .iter()
      .map(|(key, value)| (key.as_str(), value.as_str()))
      .collect();
    run(&pairs, &[])
  };
  let at_limit = borrowed(&entries);
  assert_eq!(at_limit["COPY_000"], chunk, "exactly at the limit resolves");
  let total: usize = at_limit
    .iter()
    .map(|(key, value)| key.len() + value.len())
    .sum();
  assert_eq!(total, MAX_SECRET_COLLECTION_BYTES);

  // One more byte and every value goes out as written.
  if let Some(pad) = entries.last_mut() {
    pad.1.push('p');
  }
  let over = borrowed(&entries);
  assert_eq!(over["COPY_000"], "${CHUNK}");
}

#[test]
fn a_long_chain_resolves_without_overflowing_the_stack() {
  let mut entries: Vec<(String, String)> = vec![("K0".into(), "end".into())];
  for level in 1..1000 {
    entries.push((format!("K{level}"), format!("${{K{}}}", level - 1)));
  }
  let borrowed: Vec<(&str, &str)> = entries
    .iter()
    .map(|(key, value)| (key.as_str(), value.as_str()))
    .collect();
  assert_eq!(run(&borrowed, &[])["K999"], "end");
}

#[test]
fn a_reference_inside_a_loop_is_explained_with_every_key_in_the_loop_sorted() {
  let forward = [
    ("DB_USER", "admin"),
    ("DB_DSN", "pgsql://${DB_HOST}:${DB_USER}"),
    ("DB_HOST", "get:${DB_DSN}"),
  ];
  let backward = [forward[2], forward[1], forward[0]];
  for entries in [forward, backward] {
    assert_eq!(
      unfilled(&entries, &[], "DB_DSN"),
      [("${DB_HOST}".to_owned(), looped(&["DB_DSN", "DB_HOST"]))]
    );
  }
}

#[test]
fn a_reference_into_a_loop_from_outside_names_the_loop() {
  let entries = [
    ("DB_DSN", "pgsql://${DB_HOST}"),
    ("DB_HOST", "get:${DB_DSN}"),
    ("APP_DB", "${DB_HOST}"),
  ];
  assert_eq!(
    unfilled(&entries, &[], "APP_DB"),
    [("${DB_HOST}".to_owned(), looped(&["DB_DSN", "DB_HOST"]))]
  );
}

#[test]
fn a_secret_that_names_itself_is_a_loop_of_one() {
  assert_eq!(
    unfilled(&[("SELF", "x${SELF}")], &[], "SELF"),
    [("${SELF}".to_owned(), looped(&["SELF"]))]
  );
}

#[test]
fn a_missing_name_and_a_file_name_get_different_reasons() {
  let entries = [
    ("TLS_CERT", "-----BEGIN-----"),
    ("URL", "${NOPE}|${TLS_CERT}"),
  ];
  assert_eq!(
    unfilled(&entries, &["TLS_CERT"], "URL"),
    [
      ("${NOPE}".to_owned(), UnfilledReason::Missing),
      ("${TLS_CERT}".to_owned(), UnfilledReason::File),
    ]
  );
}

#[test]
fn a_reference_left_in_a_filled_target_is_reported_where_it_lands() {
  let entries = [("INNER", "${MISSING}"), ("OUTER", "<${INNER}>")];
  assert_eq!(
    unfilled(&entries, &[], "OUTER"),
    [("${MISSING}".to_owned(), UnfilledReason::Missing)]
  );
}

#[test]
fn a_reference_is_reported_once_however_often_it_appears() {
  let entries = [("URL", "${NOPE}-${NOPE}")];
  assert_eq!(
    unfilled(&entries, &[], "URL"),
    [("${NOPE}".to_owned(), UnfilledReason::Missing)]
  );
}

#[test]
fn text_a_fallback_builds_is_not_reported() {
  // The fallback builds the text `${DB_USER}`; nothing was left unfilled.
  let entries = with(&[("BUILT", "${NOPE:-${DB_USER}}")]);
  assert_eq!(unfilled(&entries, &[], "BUILT"), []);
}

#[test]
fn a_reference_to_a_value_too_large_to_fill_says_so() {
  let big = "x".repeat(MAX_RESOLVED_VALUE_BYTES / 2 + 1);
  let entries = [
    ("BIG", big.as_str()),
    ("TWICE", "${BIG}${BIG}"),
    ("USES_TWICE", "[${TWICE}]"),
  ];
  assert_eq!(
    unfilled(&entries, &[], "USES_TWICE"),
    [("${TWICE}".to_owned(), UnfilledReason::TooLarge)]
  );
}

#[test]
fn a_value_too_large_to_fill_says_so_for_its_own_references() {
  let big = "x".repeat(MAX_RESOLVED_VALUE_BYTES / 2 + 1);
  let entries = [("BIG", big.as_str()), ("TWICE", "${BIG}${BIG}")];
  assert_eq!(
    unfilled(&entries, &[], "TWICE"),
    [("${BIG}".to_owned(), UnfilledReason::ValueTooLarge)]
  );
}

#[test]
fn an_environment_over_the_collection_limit_says_so() {
  let chunk = "y".repeat(MAX_RESOLVED_VALUE_BYTES - 1);
  let copies = MAX_SECRET_COLLECTION_BYTES / chunk.len() + 1;
  let keys: Vec<String> = (0..copies).map(|copy| format!("COPY_{copy:03}")).collect();
  let mut entries = vec![("CHUNK", chunk.as_str())];
  entries.extend(keys.iter().map(|key| (key.as_str(), "${CHUNK}")));
  assert_eq!(
    unfilled(&entries, &[], "COPY_000"),
    [("${CHUNK}".to_owned(), UnfilledReason::EnvironmentTooLarge)]
  );
}

#[test]
fn explaining_fills_in_the_same_values_as_resolving() {
  let entries = with(&[
    ("URL", "pgsql://${DB_USER}:${DB_PASS}@${HOST:-db}"),
    ("A", "${B}"),
    ("B", "${A}"),
  ]);
  let mut inputs: Vec<SecretInput> = entries
    .iter()
    .map(|(key, value)| SecretInput {
      key: (*key).into(),
      value: (*value).into(),
    })
    .collect();
  resolve_explained(&mut inputs, &HashSet::new(), 0);
  let explained: BTreeMap<String, String> = inputs
    .into_iter()
    .map(|entry| (entry.key, entry.value))
    .collect();
  assert_eq!(explained, run(&entries, &[]));
}
