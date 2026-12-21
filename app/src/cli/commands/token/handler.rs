use super::{PersonalTokenCommand, TokenCommand};
use crate::cli::{commands::environment, output};
use crate::{
  cli::{client, local_config},
  constants::api as api_paths,
};
use anyhow::Result;
use reqwest::Method;
use serde::Deserialize;
use serde_json::json;

pub(crate) async fn execute(
  command: TokenCommand,
  server: &local_config::ResolvedServer,
  json_output: bool,
) -> Result<i32> {
  let api = client::human_client(server).await?;
  match command {
    TokenCommand::Personal { command } => return personal(&api, command, json_output).await,
    TokenCommand::Create {
      environment,
      name,
      role,
      expires_in,
    } => {
      let env = environment::resolve_environment(&api, &environment).await?;
      // The server asks for a recent sign-in before it hands out a token
      // that reads the environment's secrets.
      client::ensure_recent_authentication(&api).await?;
      let data = api
        .request(
          Method::POST,
          &api_paths::tokens::collection(environment::env_id(&env)?),
          Some(json!({"name":name,"role":role,"expiresIn":expires_in})),
        )
        .await?;
      if json_output {
        output::print_json(&data)?;
      } else {
        let token = data.get("token").unwrap_or(&serde_json::Value::Null);
        // The server picks a name when none was given.
        let name = output::string(token, "name");
        output::print_success(&format!("Created token {name} for {environment}."));
        output::print_fields(&[
          ("ID:", output::string(token, "id")),
          (
            "Expires:",
            token
              .get("expiresAt")
              .and_then(|value| value.as_str())
              .map_or_else(|| "never".into(), str::to_owned),
          ),
          ("Token:", output::string(&data, "plaintextToken")),
        ]);
        output::print_warning("Store this token now. Vault will not show it again.");
      }
    }
    TokenCommand::List { environment } => {
      let env = environment::resolve_environment(&api, &environment).await?;
      let data = api
        .request(
          Method::GET,
          &api_paths::tokens::collection(environment::env_id(&env)?),
          None,
        )
        .await?;
      if json_output {
        output::print_json(&data)?;
      } else {
        let rows = output::array(&data)
          .iter()
          .map(|token| {
            vec![
              output::string(token, "name"),
              output::string(token, "id"),
              if token.get("revokedAt").is_some_and(|value| !value.is_null()) {
                "revoked".into()
              } else if token
                .get("expiresAt")
                .and_then(|value| value.as_str())
                .is_some_and(|expiry| {
                  chrono::DateTime::parse_from_rfc3339(expiry)
                    .is_ok_and(|date| date <= chrono::Utc::now())
                })
              {
                "expired".into()
              } else {
                "active".into()
              },
              token
                .get("expiresAt")
                .and_then(|value| value.as_str())
                .map_or_else(|| "never".into(), str::to_owned),
              output::timestamp(token, "lastUsedAt"),
              output::timestamp(token, "createdAt"),
            ]
          })
          .collect::<Vec<_>>();
        output::print_table(
          &["NAME", "ID", "STATUS", "EXPIRES", "LAST USED", "CREATED"],
          &rows,
          &format!("No tokens found for {environment}."),
          &format!("{} token(s)", rows.len()),
        );
      }
    }
    TokenCommand::Revoke { token_id } => {
      let data = api
        .request(Method::POST, &api_paths::tokens::revoke(&token_id), None)
        .await?;
      if json_output {
        output::print_json(&data)?;
      } else {
        output::print_success(&format!("Revoked token {token_id}."));
      }
    }
  }
  Ok(0)
}

fn status(token: &serde_json::Value) -> &'static str {
  if token.get("revokedAt").is_some_and(|value| !value.is_null()) {
    "revoked"
  } else if token
    .get("expiresAt")
    .and_then(|value| value.as_str())
    .is_some_and(|expiry| {
      chrono::DateTime::parse_from_rfc3339(expiry).is_ok_and(|date| date <= chrono::Utc::now())
    })
  {
    "expired"
  } else {
    "active"
  }
}

async fn personal(
  api: &client::ApiClient,
  command: PersonalTokenCommand,
  json_output: bool,
) -> Result<i32> {
  match command {
    PersonalTokenCommand::Create {
      name,
      level,
      audit,
      project,
      env,
      expires_in,
    } => {
      let (scope_type, scope) = match (project, env) {
        _ if audit => ("audit", None),
        (Some(project), _) => ("project", Some(project)),
        (None, Some(reference)) => {
          let resolved = environment::resolve_environment(api, &reference).await?;
          (
            "environment",
            Some(environment::env_id(&resolved)?.to_owned()),
          )
        }
        (None, None) => ("all", None),
      };
      let data = api
        .request(
          Method::POST,
          &api_paths::users::tokens("me"),
          Some(json!({"name":name,"level":(!audit).then_some(level),"scopeType":scope_type,"scope":scope,"expiresIn":expires_in})),
        )
        .await?;
      if json_output {
        output::print_json(&data)?;
      } else {
        let token = data.get("token").unwrap_or(&serde_json::Value::Null);
        // The server picks a name when none was given.
        let name = output::string(token, "name");
        output::print_success(&format!("Created personal token {name}."));
        output::print_fields(&[
          ("ID:", output::string(token, "id")),
          // The level is a ceiling: the token never reaches more than the
          // account does at the time it is used.
          (
            "Up to:",
            format!(
              "{} on {}",
              output::string(token, "level"),
              output::TokenScope::deserialize(token)?.describe()
            ),
          ),
          ("Expires:", output::string(token, "expiresAt")),
          ("Token:", output::string(&data, "plaintextToken")),
        ]);
        output::print_warning(
          "Store this token now. Vault will not show it again. Use it as DOPBASE_TOKEN.",
        );
        output::print_info(
          "The token never reaches more than you do. Run dopbase access with it to see what it reaches now.",
        );
      }
    }
    PersonalTokenCommand::List => {
      let data = api
        .request(Method::GET, &api_paths::users::tokens("me"), None)
        .await?;
      if json_output {
        output::print_json(&data)?;
      } else {
        let rows = output::array(&data)
          .iter()
          .map(|token| {
            Ok(vec![
              output::string(token, "name"),
              output::string(token, "id"),
              status(token).into(),
              output::string(token, "level"),
              output::TokenScope::deserialize(token)?.describe(),
              output::string(token, "expiresAt"),
              output::timestamp(token, "lastUsedAt"),
            ])
          })
          .collect::<Result<Vec<_>>>()?;
        output::print_table(
          &[
            "NAME",
            "ID",
            "STATUS",
            "LEVEL",
            "SCOPE",
            "EXPIRES",
            "LAST USED",
          ],
          &rows,
          "You have no personal tokens.",
          &format!("{} token(s)", rows.len()),
        );
      }
    }
    PersonalTokenCommand::Revoke { token_id } => {
      let data = api
        .request(
          Method::POST,
          &api_paths::users::token_revoke("me", &token_id),
          None,
        )
        .await?;
      if json_output {
        output::print_json(&data)?;
      } else {
        output::print_success(&format!("Revoked personal token {token_id}."));
      }
    }
  }
  Ok(0)
}
