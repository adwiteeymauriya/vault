---
title: "Quick start: install and run your first app"
description: "Install Vault, start a local secrets server, import an existing .env file, and run an application with its secrets."
---

# Quick start

This walkthrough installs Vault {{version}}, starts a local server, imports an
existing `.env` file, and runs an application with its secrets.

::: warning Upgrading from 0.1.9
Vault {{version}} migrates an existing database when the server starts, and a
migrated database cannot go back to 0.1.9. Back up the database and
`master.key` before you upgrade. Instances that are already set up do not need
setup again. Databases and backups from unsupported earlier releases cannot be
used.
:::

## 1. Install Vault

On macOS or Linux, install the public Vault release with Git and the GitHub CLI:

```bash
git clone https://github.com/adwiteeymauriya/vault.git vault-source
bash vault-source/scripts/release/install.sh adwiteeymauriya/vault
vault --version
```

The installer verifies the SHA-256 checksum and binary version before installing
`vault` and its compatibility command `dopbase` under `~/.local/bin`. Add that directory to your `PATH` if needed. Set
`DOPBASE_BIN_DIR` to use a different directory. An optional version argument
selects a specific release. Vault publishes macOS and Linux builds for AMD64
and ARM64. See [Vault releases](https://github.com/adwiteeymauriya/vault/releases).

## 2. Start the server

```bash
vault server start
```

Fresh storage automatically enters the existing web setup flow and prints a
protected setup link. Keep this process running.

## 3. Complete setup

Open the printed setup link. Enter your root email and a password of 12 to 128
characters, then confirm it. Setup signs you into the browser and opens Projects;
the server continues serving. Existing instances skip setup and show Sign in.

For startup without browser setup:

```bash
DOPBASE_ROOT_EMAIL=admin@dopbase.com vault server start
```

This creates root on fresh storage and displays a generated password once. Save
it and sign in with it. Subsequent starts preserve the account and ignore the
bootstrap email. Guided terminal setup remains available through
`vault server setup`, followed by startup.

To restore a backup, use the web setup link without supplying a bootstrap email,
or run `vault server setup --web`. See [server setup](/cli/setup) for disabled
web UI settings and interrupted-reset recovery.

The default local server exposes:

```text
Vault {{version}}
Keep control of what they can access.

Public URL: http://localhost:8840
Bind:       127.0.0.1:8840
Admin UI:   http://localhost:8840
API:        http://localhost:8840/api/v1
Config:     ~/.dopbase
```

The same address serves the Admin UI in a browser. If root was created from an
email supplied at startup, sign in with the generated credentials. The [Admin UI guide](/ui/) covers every screen.

Keep this process running while you use the client.

## 4. Confirm the client configuration

Open another terminal. With no configured server, Vault uses the local
default automatically:

```bash
vault status
```

```text
Server:          http://localhost:8840
Server status:   connected (live)
Server source:   default
Authentication:  none (run vault login)
Role:            none
Email:           none
Environment:     none (set with `vault env default <ENVIRONMENT_REF>`)
```

No repository or global config file is required for the implicit local server.
Use [`vault connect <SERVER>`](/cli/connect) when targeting
another local or self-hosted instance.

## 5. Sign in

```bash
vault login
```

`login` authenticates with the resolved server and saves the token in the
encrypted login file for that server.

## 6. Initialize a project

From an application directory with an existing `.env` file:

```bash
cd my-project
vault init
```

Vault shows the variable count and asks for a new target such as
`my-project/development`. It then creates the project and environment in one
transaction and stores every `.env` entry as an encrypted secret. After the
import, it asks whether to delete `.env`, with Yes selected by default.

To load JSON, YAML, or TOML files, or to update an environment that already
exists, see [import and export secret files](/guide/import-env).

## 7. Run the application

Use the readable environment reference while developing:

```bash
vault run my-project/development -- npm start
```

Vault retrieves that environment and adds its secrets to the child process.
It does not write a new `.env` file to disk.

For production and staging deployments, use immutable environment IDs and
separate scoped tokens. Read [target projects and environments](/cli/environment-targeting)
for the complete workflow.
