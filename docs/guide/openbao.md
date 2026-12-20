---
title: "OpenBao KV v2 compatibility"
description: "Read Vault secrets through the OpenBao-compatible API and use a scoped deployment token with Doco-CD."
---

# OpenBao KV v2 compatibility

The optional read-only endpoint exposes the same secret data as the native Vault API. Enable it on the Vault server and restart.

```dotenv
DOPBASE_OPENBAO=true
DOPBASE_OPENBAO_MOUNT=secret
```

The mount defaults to `secret`. There is one mount, which must be a lowercase slug. The API accepts `X-Vault-Token` with an existing Vault runner or personal token. Use a short-lived runner for one environment or a personal token with Read access and the narrowest applicable scope. Give the credential explicit Read access to each nested folder it needs. Personal tokens require both the account and token grants. For recursive traversal, grant access to each ancestor that the client must list, including the starting folder. Browser sessions and audit tokens cannot use this API.

### Supported operations

| Operation            | Method and path                                              |
| -------------------- | ------------------------------------------------------------ |
| Read current values  | `GET /v1/{mount}/data/{project}/{environment}[/{folder}...]` |
| List direct children | `LIST /v1/{mount}/metadata/{path}`                           |
| List using GET       | `GET /v1/{mount}/metadata/{path}?list=true`                  |

Use the exact project and environment names. The path ending at the environment reads its root secrets. Each nested folder returns a separate document with its existing keys as string fields under `data.data`. For an individual value, read that document and select the field. A key and a child folder can have the same name because the key is a field and the child is a separate path. LIST returns child folders with a trailing slash. The mount and project paths can be listed to discover accessible projects and environments. Directly granted descendants under a denied ancestor can be read by exact path.

An existing empty folder reads as an empty document and lists an empty array. Missing and inaccessible paths return 404. Missing or invalid credentials return 403. A one-key document includes the underlying key's current version in its read metadata. A folder with independently versioned keys has no shared version or version history. Only current reads are supported. Writes, historical reads, arbitrary namespaces, PKI, and token creation through the compatibility API are outside this subset.

### Doco-CD

Use a Doco-CD release with bulk and recursive OpenBao support, such as `0.142.0`. Set these variables on the Doco-CD service and bind-mount the directory containing the token read-only.

```yaml
environment:
  SECRET_PROVIDER: openbao
  SECRET_PROVIDER_SITE_URL: https://secrets.example.com
  SECRET_PROVIDER_ACCESS_TOKEN_FILE: /run/vault/token
volumes:
  - ./deployment-credentials:/run/vault:ro
```

In `.doco-cd.yml`, give direct, bulk, and recursive results distinct variable names.

```yaml
name: agent
external_secrets:
  DB_PASSWORD: kv:secret:agent-api/production/database:PASSWORD
external_secrets_paths:
  - path: kv:secret:agent-api/production/database
    prefix: DATABASE_
  - path: kv:secret:agent-api/production
    prefix: PROD_
    recursive: true
```

Then reference the resulting variables in `compose.yml`.

```yaml
services:
  agent:
    image: ghcr.io/example/agent:latest
    environment:
      DB_PASSWORD: ${DB_PASSWORD:?}
      DB_HOST: ${DATABASE_HOST:?}
      OPENAI_API_KEY: ${PROD_OPENAI_API_KEY:?}
```

The API preserves key names. Doco-CD flattens nested paths to variable names. For example, the recursive read produces `PROD_DATABASE_PASSWORD` from the `PASSWORD` key in `database`. The same key in two folders stays separate as long as their relative paths flatten to different names. Use distinct prefixes and choose folder and key names that remain unique after Doco-CD normalizes them. Doco-CD 0.142.0 follows up to 16 recursive levels.

To rotate a credential, create the replacement in Vault, copy its required folder grants, and atomically replace the token file in the mounted directory. Verify the next fetch, then revoke the previous token. Vault serves committed secret updates on the next read. Doco-CD controls when to fetch and redeploy.

Use HTTPS, restrict access to the token file, and avoid sending response bodies or `X-Vault-Token` headers to proxy logs. Successful reads and listings are recorded in Vault's audit log as `secret.runtime_accessed` with an OpenBao protocol marker. Secret values and raw tokens are excluded.

See the [OpenBao KV v2 API](https://openbao.org/docs/secrets/kv/kv-v2/) and [Doco-CD OpenBao configuration](https://doco.cd/latest/External-Secrets/Openbao/).
