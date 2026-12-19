use crate::cli::{client::ApiClient, commands::environment, output};
use crate::constants::api::secrets;
use anyhow::{Context, Result, ensure};
use reqwest::Method;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
struct FolderKeys {
  id: String,
  path: String,
  keys: Vec<String>,
}

#[derive(Serialize)]
struct Hit {
  path: String,
  key: String,
}

pub(super) async fn run(
  api: &ApiClient,
  reference: &str,
  query: Option<&str>,
  json_output: bool,
) -> Result<()> {
  let terms: Vec<_> = query
    .unwrap_or_default()
    .split(',')
    .map(str::trim)
    .filter(|term| !term.is_empty())
    .map(str::to_ascii_lowercase)
    .collect();
  ensure!(
    query.is_none() || !terms.is_empty(),
    "Provide at least one key name or substring"
  );

  let (base, path) = environment::split_target(reference);
  let env = environment::resolve_environment(api, base).await?;
  let id = environment::env_id(&env)?;
  let collection = environment::resolve_folder(api, id, path).await?;
  let parent = collection.split_once('~').map_or(id, |(_, folder)| folder);
  let data = api
    .request(Method::GET, &secrets::recursive_keys(id, parent), None)
    .await?;
  // Older servers may ignore the query and return a plain folder listing.
  let folders: Vec<FolderKeys> = serde_json::from_value(data)
    .context("Recursive key search requires a compatible Vault server")?;
  ensure!(
    folders
      .iter()
      .any(|f| f.id == parent && f.path == path.unwrap_or("/")),
    "Folder moved or server does not support recursive key search"
  );
  let prefix = if base.contains('/') {
    base.to_owned()
  } else {
    format!(
      "{}/{}",
      env["projectName"]
        .as_str()
        .context("Missing project name")?,
      env["name"].as_str().context("Missing environment name")?
    )
  };
  let mut hits = Vec::new();
  for folder in folders {
    let path = format!("{prefix}{}", folder.path.trim_end_matches('/'));
    for key in folder.keys {
      let lower = key.to_ascii_lowercase();
      if terms.is_empty() || terms.iter().any(|term| lower.contains(term)) {
        hits.push(Hit {
          path: path.clone(),
          key,
        });
      }
    }
  }
  if json_output {
    return output::print_json(&serde_json::to_value(&hits)?);
  }
  let rows = hits
    .iter()
    .map(|hit| vec![output::printable(&hit.path), output::printable(&hit.key)])
    .collect::<Vec<_>>();
  output::print_table(
    &["PATH", "KEY"],
    &rows,
    "No matching keys.",
    &format!("{} key(s)", rows.len()),
  );
  Ok(())
}
