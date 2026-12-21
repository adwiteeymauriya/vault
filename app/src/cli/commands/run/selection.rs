use crate::{
  constants::config::{
    RUN_CODE_LOADING_NAMES, RUN_CODE_LOADING_PREFIXES, RUN_RESERVED_NAMES, RUN_SENSITIVE_NAMES,
    RUN_SHELL_RESERVED_NAMES, RUN_SHELL_RESERVED_PREFIXES,
  },
  models::SecretInput,
};
use anyhow::{Result, bail};
use std::collections::HashSet;

#[derive(Debug, Default)]
pub struct SelectionOptions {
  /// Keys to inject. Empty means every stored key.
  pub only: Vec<String>,
  pub allow_missing: bool,
  /// Keys whose existing parent value wins over the stored secret.
  pub preserve_env: Vec<String>,
  /// Keys to hand to the child as files. Their variables hold a path.
  pub mount: Vec<String>,
}

/// The variables to inject and, by name only, what was left out and why.
#[derive(Debug, Default)]
pub struct Selection {
  pub inject: Vec<SecretInput>,
  /// Secrets to write to files. They are not in `inject`.
  pub mount: Vec<SecretInput>,
  /// `--only` keys that are not stored (only with `allow_missing`).
  pub missing: Vec<String>,
  /// Reserved names dropped from the payload.
  pub skipped: Vec<String>,
  /// Code-loading names dropped because `--only` did not name them.
  pub blocked: Vec<String>,
  /// Keys left to the parent environment by `--preserve-env`.
  pub preserved: Vec<String>,
  /// Injected names that can change how programs load or run.
  pub dangerous: Vec<String>,
}

/// Filters runtime secrets before the child exists. `parent_has` reports
/// whether the parent environment defines a name.
pub fn select(
  entries: Vec<SecretInput>,
  options: &SelectionOptions,
  parent_has: impl Fn(&str) -> bool,
) -> Result<Selection> {
  let only: HashSet<&str> = options.only.iter().map(String::as_str).collect();
  let preserve: HashSet<&str> = options.preserve_env.iter().map(String::as_str).collect();
  let mount: HashSet<&str> = options.mount.iter().map(String::as_str).collect();
  let mut selection = Selection::default();

  let stored: HashSet<&str> = entries.iter().map(|entry| entry.key.as_str()).collect();
  // A mounted key was asked for by name, so anything that would drop it
  // stops the run instead of starting the child without its file.
  let refuse = |keys: Vec<&str>, problem: &str| -> Result<()> {
    if keys.is_empty() {
      return Ok(());
    }
    let mut keys = keys;
    keys.sort_unstable();
    bail!(
      "--mount key(s) {problem}: {}. The child was not started.",
      keys.join(", ")
    )
  };
  let mounted = |test: &dyn Fn(&str) -> bool| -> Vec<&str> {
    mount.iter().copied().filter(|key| test(key)).collect()
  };
  refuse(
    mounted(&|key| !stored.contains(key)),
    "not stored in this environment",
  )?;
  refuse(
    mounted(&|key| !only.is_empty() && !only.contains(key)),
    "left out by --only. Add them to --only",
  )?;
  refuse(
    mounted(&|key| preserve.contains(key)),
    "also named in --preserve-env, which keeps the parent's value",
  )?;
  refuse(mounted(&is_reserved), "reserved by Vault")?;
  refuse(
    mounted(&|key| is_code_loading(key) && !only.contains(key)),
    "can load code into the child. Name them in --only as well to mount them",
  )?;

  let mut missing: Vec<String> = only
    .iter()
    .filter(|key| !stored.contains(*key))
    .map(|key| (*key).to_owned())
    .collect();
  missing.sort();
  if !missing.is_empty() && !options.allow_missing {
    bail!(
      "--only key(s) not stored in this environment: {}. The child was not started. Pass --allow-missing to run without them.",
      missing.join(", ")
    );
  }
  selection.missing = missing;

  for entry in entries {
    let key = entry.key.as_str();
    if !only.is_empty() && !only.contains(key) {
      continue;
    }
    if is_reserved(key) {
      selection.skipped.push(entry.key);
      continue;
    }
    if preserve.contains(key) && parent_has(key) {
      selection.preserved.push(entry.key);
      continue;
    }
    let code_loading = is_code_loading(key);
    if code_loading && !only.contains(key) {
      selection.blocked.push(entry.key);
      continue;
    }
    if code_loading || matches_any(&RUN_SENSITIVE_NAMES, key) {
      selection.dangerous.push(entry.key.clone());
    }
    if mount.contains(key) {
      selection.mount.push(entry);
    } else {
      selection.inject.push(entry);
    }
  }
  Ok(selection)
}

fn is_code_loading(key: &str) -> bool {
  matches_any(&RUN_CODE_LOADING_NAMES, key) || has_prefix(&RUN_CODE_LOADING_PREFIXES, key)
}

fn matches_any(
  names: &[&str],
  key: &str,
) -> bool {
  names.iter().any(|name| names_match(name, key))
}

fn has_prefix(
  prefixes: &[&str],
  key: &str,
) -> bool {
  prefixes.iter().any(|prefix| {
    key
      .get(..prefix.len())
      .is_some_and(|head| names_match(prefix, head))
  })
}

fn is_reserved(key: &str) -> bool {
  RUN_RESERVED_NAMES
    .iter()
    .chain(RUN_SHELL_RESERVED_NAMES.iter())
    .any(|name| names_match(name, key))
    || has_prefix(&RUN_SHELL_RESERVED_PREFIXES, key)
}

/// Environment names are case-insensitive on Windows only.
fn names_match(
  name: &str,
  key: &str,
) -> bool {
  if cfg!(windows) {
    name.eq_ignore_ascii_case(key)
  } else {
    name == key
  }
}
