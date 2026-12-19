//! Import an offline Infisical export. Nothing contacts the source service.
use crate::{
  cli::client::ApiClient,
  constants::{api, limits},
  models::SecretInput,
  modules::secrets::{folders, service},
  utils::slug,
};
use anyhow::{Context, Result, bail, ensure};
use reqwest::Method;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use zeroize::Zeroizing;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Row {
  project: String,
  environment: String,
  #[serde(alias = "path")]
  secret_path: String,
  #[serde(alias = "key")]
  secret_key: String,
  #[serde(alias = "value")]
  secret_value: String,
}
#[derive(Clone, Copy, Debug, clap::ValueEnum)]
pub enum Collision {
  Fail,
  Skip,
  Overwrite,
}

type Groups = BTreeMap<(String, String), BTreeMap<String, BTreeMap<String, String>>>;
fn parse(
  bytes: &[u8],
  collision: Collision,
) -> Result<Groups> {
  let rows: Vec<Row> = serde_json::from_slice(bytes).map_err(|_| {
    anyhow::anyhow!(
      "Expected Infisical rows with project, environment, secretPath, secretKey and secretValue"
    )
  })?;
  ensure!(!rows.is_empty(), "No secrets supplied");
  let mut groups = Groups::new();
  for (index, row) in rows.into_iter().enumerate() {
    ensure!(
      slug::is_valid(&row.project) && slug::is_valid(&row.environment),
      "Invalid Dopbase project or environment slug at row {}",
      index + 1
    );
    if row.secret_path != "/" {
      ensure!(
        folders::validate(&row.secret_path).is_ok(),
        "Invalid path at row {}",
        index + 1
      )
    }
    let entry = SecretInput {
      key: row.secret_key,
      value: row.secret_value,
    };
    ensure!(
      service::validate_entry(&entry).is_ok(),
      "Invalid secret name or size at row {}",
      index + 1
    );
    let keys = groups
      .entry((row.project, row.environment))
      .or_default()
      .entry(row.secret_path)
      .or_default();
    if keys.contains_key(&entry.key) {
      match collision {
        Collision::Fail => bail!("Duplicate input at row {}", index + 1),
        Collision::Skip => continue,
        Collision::Overwrite => {}
      }
    }
    keys.insert(entry.key, entry.value);
  }
  for paths in groups.values() {
    for keys in paths.values() {
      ensure!(
        keys.len() <= limits::MAX_SECRETS_PER_ENVIRONMENT
          && keys.values().map(String::len).sum::<usize>() <= limits::MAX_SECRET_COLLECTION_BYTES,
        "A folder exceeds Dopbase limits"
      );
    }
  }
  Ok(groups)
}

async fn index(
  api: &ApiClient,
  url: &str,
  field: &str,
) -> Result<BTreeMap<String, String>> {
  let data = api.request(Method::GET, url, None).await?;
  data
    .as_array()
    .context("Expected a listing")?
    .iter()
    .map(|v| {
      Ok((
        v[field].as_str().context("Missing name")?.to_owned(),
        v["id"].as_str().context("Missing id")?.to_owned(),
      ))
    })
    .collect()
}
async fn create(
  api: &ApiClient,
  url: &str,
  body: Value,
) -> Result<String> {
  let data = api.request(Method::POST, url, Some(body)).await?;
  Ok(data["id"].as_str().context("Missing id")?.to_owned())
}

/// Both passes use the same paths. A merge only commits against the exact
/// preview revision, including when skipping a pre-existing key.
async fn pass(
  api: &ApiClient,
  groups: &Groups,
  collision: Collision,
  apply: bool,
) -> Result<usize> {
  let mut projects = index(api, api::projects::COLLECTION, "name").await?;
  let mut total = 0;
  for ((project, env), paths) in groups {
    if !projects.contains_key(project) && apply {
      let id = create(api, api::projects::COLLECTION, json!({"name":project})).await?;
      projects.insert(project.clone(), id);
    }
    let mut environments = if let Some(id) = projects.get(project) {
      index(api, &api::environments::list(Some(id)), "name").await?
    } else {
      BTreeMap::new()
    };
    if !environments.contains_key(env) && apply {
      let id = create(
        api,
        &api::projects::environments(&projects[project]),
        json!({"name":env}),
      )
      .await?;
      environments.insert(env.clone(), id);
    }
    let endpoint = environments.get(env).map(|id| api::secrets::folders(id));
    let mut folders = if let Some(url) = &endpoint {
      index(api, url, "path").await?
    } else {
      BTreeMap::new()
    };
    for (path, keys) in paths {
      if apply {
        let mut parent = String::new();
        for part in path.split('/').filter(|s| !s.is_empty()) {
          parent.push('/');
          parent.push_str(part);
          if !folders.contains_key(&parent) {
            let id = create(
              api,
              endpoint.as_deref().context("Missing environment")?,
              json!({"op":"create","path":parent}),
            )
            .await?;
            folders.insert(parent.clone(), id);
          }
        }
      }
      let Some(id) = folders.get(path) else {
        ensure!(!apply, "Missing target folder");
        total += keys.len();
        continue;
      };
      let url = api::secrets::import(id);
      let mut entries: Vec<Value> = keys
        .iter()
        .map(|(key, value)| json!({"key":key,"value":value}))
        .collect();
      let preview = api
        .request(
          Method::POST,
          &url,
          Some(json!({"mode":"merge","dryRun":true,"entries":entries})),
        )
        .await?;
      let added = preview["addedKeys"].as_array().context("Invalid preview")?;
      if added.len() != entries.len() {
        match collision {
          Collision::Fail => bail!("Existing keys in {project}/{env}{path}"),
          Collision::Skip => entries.retain(|e| added.contains(&e["key"])),
          Collision::Overwrite => {}
        }
      }
      total += entries.len();
      if apply && !entries.is_empty() {
        let revision = preview["revision"].as_str().context("Missing revision")?;
        api
          .request(
            Method::POST,
            &url,
            Some(json!({"mode":"merge","entries":entries,"expectedRevision":revision})),
          )
          .await?;
      }
    }
  }
  Ok(total)
}

pub async fn migrate(
  api: &ApiClient,
  file: &std::path::Path,
  collision: Collision,
  apply: bool,
) -> Result<Value> {
  let bytes = Zeroizing::new(std::fs::read(file)?);
  let groups = parse(&bytes, collision)?;
  let planned = pass(api, &groups, collision, false).await?;
  let count = if apply {
    pass(api, &groups, collision, true).await?
  } else {
    planned
  };
  Ok(
    json!({"dryRun":!apply,"secrets":count,"environments":groups.len(),"collections":groups.values().map(BTreeMap::len).sum::<usize>()}),
  )
}
