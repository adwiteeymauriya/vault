use crate::config::{ServerConfig, database_path};
use anyhow::{Context, Result, bail};
use sqlx::{ConnectOptions, Connection, sqlite::SqliteConnectOptions};
use std::{fmt, path::PathBuf, str::FromStr};

#[derive(Debug)]
pub struct InitializationRequired {
  pub data_dir: PathBuf,
  pub config_path: PathBuf,
}

impl fmt::Display for InitializationRequired {
  fn fmt(
    &self,
    formatter: &mut fmt::Formatter<'_>,
  ) -> fmt::Result {
    write!(
      formatter,
      concat!(
        "This instance needs setup before it can start.\n\n",
        "For automatic setup with the web UI disabled, set DOPBASE_ROOT_EMAIL to the root email.\n\n",
        "Choose a setup method:\n",
        "  vault server setup\n",
        "    Guided setup in this terminal.\n\n",
        "  vault server setup --email admin@dopbase.com\n",
        "    Set up without prompts. A generated password will be shown once.\n\n",
        "  vault server setup --web\n",
        "    Set up through the web interface.\n\n",
        "For custom setup, see https://docs.dopbase.com.\n\n",
        "Use the same --data-dir and --config options for setup and start.\n\n",
        "Server config: {}\n",
        "Settings include the host, port, public URL, shutdown grace period, API docs, and master key file.\n",
        "Run `vault server start --help` for CLI options.\n\n",
        "Data: {}"
      ),
      self.config_path.display(),
      self.data_dir.display()
    )
  }
}

impl std::error::Error for InitializationRequired {}

pub async fn require_initialized(config: &ServerConfig) -> Result<()> {
  if initialization_required(config).await? {
    return Err(
      InitializationRequired {
        data_dir: config.data_dir.clone(),
        config_path: config.config_path.clone(),
      }
      .into(),
    );
  }
  Ok(())
}

pub(crate) async fn require_uninitialized(config: &ServerConfig) -> Result<()> {
  if !initialization_required(config).await? {
    bail!(
      "This instance has already been initialized. Use `vault admin reset-password` for password recovery.\nData: {}",
      config.data_dir.display()
    );
  }
  Ok(())
}

pub(super) async fn initialization_required(config: &ServerConfig) -> Result<bool> {
  if config
    .data_dir
    .join(".factory-reset.pending")
    .try_exists()?
  {
    return Ok(true);
  }
  let database = database_path(&config.database_url)?;
  if !database.try_exists()? {
    return Ok(true);
  }
  crate::services::db::refuse_legacy(&config.database_url).await?;
  // Inspect existing storage without creating files or applying migrations.
  let options = SqliteConnectOptions::from_str(&config.database_url)?
    .read_only(true)
    .create_if_missing(false);
  let mut connection = options
    .connect()
    .await
    .context("failed to inspect SQLite initialization")?;
  // A 0.1.x database the immutable look missed (its tables still only in
  // the -wal file) is refused here, still read-only, before setup or a
  // migration could open it for writing.
  if matches!(
    crate::services::db::generation(&mut connection).await,
    Ok(crate::services::db::Generation::Legacy)
  ) {
    connection.close().await.ok();
    bail!(crate::services::db::LEGACY_DATA_MESSAGE);
  }
  let result = async {
    let has_admins: bool = sqlx::query_scalar(
      "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='users')",
    )
    .fetch_one(&mut connection)
    .await?;
    if !has_admins {
      return Ok::<bool, sqlx::Error>(true);
    }
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM accounts")
      .fetch_one(&mut connection)
      .await?;
    Ok(count == 0)
  }
  .await;
  connection
    .close()
    .await
    .context("failed to close SQLite initialization inspection")?;
  result.context("failed to inspect SQLite initialization")
}
