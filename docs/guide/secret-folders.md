---
title: "Secret folders and Infisical migration"
description: "Organize secrets by environment and folder, manage token access, select runtime values and migrate an offline Infisical export into Dopbase."
---

# Secret folders

Every environment starts with `/`. Existing URLs, commands and clients use that root. Each folder is a separate collection. A key such as `API_KEY` can have different values, histories, file tags and export layouts in each collection. References resolve inside the selected collection. Reads, replace imports and runs never include descendants or inherit values.

## Working with folders

In Admin, open **Projects → environment → Secrets**. Select a full path in the Folder menu. Managers can create, rename, move or delete folders and set folder access. A move changes every descendant path and keeps the IDs, grants and ciphertext. Only empty folders can be deleted. Use a full destination path with an existing parent. The root is permanent. Paths are case sensitive, up to 1,024 UTF-8 bytes, with no empty segments, surrounding whitespace, backslashes, control characters or dot segments.

```sh
dopbase env folders billing/dev --change '{"op":"create","path":"/services"}'
dopbase env folders billing/dev --change '{"op":"create","path":"/services/web"}'
dopbase env folders billing/dev
dopbase env folders billing/dev --change '{"op":"move","path":"/services/web","to":"/services/api"}'
```

Use `PROJECT/ENVIRONMENT/FOLDER/PATH` anywhere a secret command accepts an environment. The CLI resolves the exact path with your current credentials. A missing or inaccessible folder stops the command. Use `PROJECT/ENVIRONMENT` for root.

```sh
dopbase secret list billing/dev/services/api
dopbase secret get billing/dev/services/api API_KEY
dopbase import billing/dev/services/api synthetic.json --dry-run
dopbase export billing/dev/services/api --output scoped.env
dopbase run billing/dev/services/api -- ./worker
dopbase env folders billing/dev --change '{"op":"delete","path":"/services/api"}'
```

Folder runs require a live server and bypass the offline cache. Environment cloning, project initialization and the general Run dialog are environment-level workflows. Use the shell command above for a folder. The existing 1,000-key and 2 MiB collection limits apply separately to each folder. Individual values remain limited to 64 KiB.

## Authorization

Human sessions with Manage or Project Manager on the environment manage all its folders. Other users and tokens start with their existing access to root and no access to new folders. Each grant applies to one folder ID. Parent grants do not flow down. A grant caps existing environment access and cannot bypass role, protection, token or endpoint checks.

```sh
dopbase env folders billing/dev --change '{"op":"access","path":"/","subject":"runner:RUNNER_ID","level":"none"}'
dopbase env folders billing/dev --change '{"op":"access","path":"/services/api","subject":"runner:RUNNER_ID","level":"read"}'
```

Use IDs from Dopbase, never a bearer credential. The first command removes online root access. Set it before distributing a folder-only runner. Existing offline copies cannot be recalled. A runner still belongs to its original environment. For a person use `account:ACCOUNT_ID`. A personal token requires both its account and `token:TOKEN_ID` to have access. Agent tokens also require their owner's account grant. Use `none`, `metadata`, `read` or `write`. Repeating an operation replaces the cap. A manager's human session always retains management access.

## REST API

- `GET /api/v1/environments/{environment_id}/folders` lists accessible IDs, paths and effective levels.
- `POST` to the same URL accepts any JSON operation shown above. Browser mutations require the usual CSRF header.
- For secret APIs replace the environment ID with `{environment_id}~{folder_id}` or the stable folder ID alone. For example, `POST /api/v1/environments/{folder_id}/secrets/import` uses the existing import body. Use a folder ID as the copy source in `from` or as a comparison target in `with`. Source and target access are checked independently.
- Runners can call `GET /api/v1/runtime/folder-secrets` with the `X-Dopbase-Folder` header containing the ID. The existing reference and conditional request options still apply.

## Migrate an Infisical export

Use a human CLI session on the intended Dopbase server. Prepare an offline JSON array with one record per shared secret. Supply the project and environment slugs on every row, including when combining separate Infisical exports. Use the original path and strings. The importer also accepts `key`, `value` and `path` as aliases.

```json
[
  {
    "project": "billing",
    "environment": "dev",
    "secretPath": "/",
    "secretKey": "API_KEY",
    "secretValue": "synthetic-root"
  },
  {
    "project": "billing",
    "environment": "dev",
    "secretPath": "/services/web",
    "secretKey": "API_KEY",
    "secretValue": "synthetic-web"
  }
]
```

```sh
dopbase env infisical export.json --dry-run
dopbase env infisical export.json --apply --collision fail
```

Dry run is the default. It validates input locally, lists destinations and previews existing collections through Dopbase. Preview sends values to the configured destination and can create audit events. It never contacts Infisical. Protect the plaintext input file. Apply creates missing projects, environments and parent folders, then merges each collection with a revision check. New environments use Dopbase defaults. Review protection and grants before enabling access.

The default `fail` stops on duplicate input or existing destination keys. `skip` keeps the first input and existing destination values. `overwrite` uses the last input and updates matching destination values. Unrelated keys remain untouched. Each merge commits independently. After an interruption, preview again before retrying. The summary counts selected keys, including unchanged keys under overwrite.

This imports current values, preserving compatible names exactly. Invalid Dopbase slugs or keys fail validation instead of being renamed. Bare key/value maps need path and project metadata added. Empty folders, personal overrides, history, ACLs and source-specific reference translations are outside the import format.

## Backups and upgrades

Take a backup before upgrading. The migration keeps existing encrypted versions and root IDs unchanged. New versions bind to the immutable collection ID, key and version. The normal backup and restore commands include folder paths, grants, layouts and history. Restore upgrades older snapshots on a temporary copy. Downgrade refuses to discard nested folders or access rules. Keep a pre-upgrade backup for returning to an earlier binary.
