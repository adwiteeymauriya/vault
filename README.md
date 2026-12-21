# Vault

<img src="ui/public/vault-logo.png" alt="Vault logo" width="96" />

Vault is an independent secrets manager based on [Dopbase 0.2.5](https://github.com/dophq/dopbase/commit/10463d71dd9413ba896249debb07ef68155a40e3). The primary CLI command is `vault`. The `dopbase` command, API, configuration and database remain compatible. Releases and container images come from this repository.

## Use a folder

Connect your CLI to your server and authenticate. In the Admin UI, open the environment's Secrets tab and create folders. Select a path as a single argument.

```sh
vault secret list my-project/production/services/api
vault run my-project/production/services/api -- ./worker
```

Each folder has its own keys, values, version history and access rules. A folder run requires a live connection and selects only that folder. Use `my-project/production` for the root. See the [folder guide](docs/guide/secret-folders.md) for permissions, import and export.

## Installation

```sh
docker pull ghcr.io/adwiteeymauriya/vault:folders
docker run --rm ghcr.io/adwiteeymauriya/vault:folders --version
```

The folders tag tracks manual main builds. Pin a digest for repeatable deployments. See [release instructions](RELEASE.md) for native binaries, image builds and registry access. Back up the database and its master key before upgrading. Test restores on disposable copies.

## Attribution

This project modifies Dopbase under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE). Inherited documentation may describe upstream services and downloads. Use this repository for updates and issue reports.
