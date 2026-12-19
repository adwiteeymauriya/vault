mod args;
mod edit;
mod handler;
pub mod infisical;

pub use args::EnvCommand;
pub(crate) use args::HELP;
pub(super) use handler::{env_id, execute, resolve_environment};

/// Only commands that operate on secrets accept a path beyond the
/// environment. Keep the leading slash for an exact, case-sensitive match.
pub(crate) fn split_target(reference: &str) -> (&str, Option<&str>) {
  match reference.match_indices('/').nth(1) {
    Some((i, _)) => (&reference[..i], Some(&reference[i..])),
    None => (reference, None),
  }
}

pub(crate) async fn collection_id(
  api: &crate::cli::client::ApiClient,
  reference: &str,
) -> anyhow::Result<String> {
  let (base, path) = split_target(reference);
  let env = resolve_environment(api, base).await?;
  resolve_folder(api, env_id(&env)?, path).await
}

pub(crate) async fn resolve_folder(
  api: &crate::cli::client::ApiClient,
  env: &str,
  path: Option<&str>,
) -> anyhow::Result<String> {
  let Some(path) = path else {
    return Ok(env.to_owned());
  };
  anyhow::ensure!(
    crate::modules::secrets::folders::validate(path).is_ok(),
    "Use PROJECT/ENVIRONMENT/FOLDER with no empty, . or .. segments"
  );
  let folders = api
    .request(
      reqwest::Method::GET,
      &crate::constants::api::secrets::folders(env),
      None,
    )
    .await?;
  let id = folders
    .as_array()
    .and_then(|items| items.iter().find(|item| item["path"] == path))
    .and_then(|item| item["id"].as_str())
    .filter(|id| id.starts_with("fld_"))
    .ok_or_else(|| anyhow::anyhow!("Folder {path} was not found or is inaccessible"))?;
  Ok(format!("{env}~{id}"))
}
