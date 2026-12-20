---
title: "Sharing secrets through MCP"
description: "Open a secret in the Vault Admin UI or create a time-limited public link that reveals a text secret once."
---

# Sharing secrets through MCP

Connect your MCP client to `https://vault.example.com/api/v1/mcp` with a scoped Vault personal bearer token.

| Tool                  | What it returns                                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `open_secret_link`    | An Admin UI link that opens the folder and filters by key. The person opening it signs in and uses their own permissions and confirmation. |
| `create_secret_share` | A public link, share ID and expiry. Anyone holding the link can reveal the secret once.                                                    |
| `revoke_secret_share` | Confirmation that an unused public link was removed. Pass the returned `shareId` to the same token that created it.                        |

The first two tools take `collectionId` and `key`. Use an environment ID for its root, a folder ID, or `ENVIRONMENT_ID~FOLDER_ID`. For example, ask your MCP client to open the Admin UI for the named key. When you intend to send the value outside Vault, ask for a one-time public link specifically.

## Enable public sharing

Set `DOPBASE_PUBLIC_SHARING=true` on the Vault server and restart. Configure the Vault public URL with HTTPS and make `/share/secret`, its assets, and `/api/v1/secret-shares/redeem` reachable without a proxy sign-in. The feature is off by default. The standard Admin UI tool works independently of this setting.

Creating and opening a public link requires the issuer's personal token to retain effective Write access to the secret's collection. Use an environment-scoped token with explicit folder grants where possible. Links default to 15 minutes. Pass `minutes` to request 1 to 60 minutes. Public sharing supports text secrets.

The recipient opens the supplied URL and clicks **Reveal secret**. Merely opening or previewing the link does not use it. The page removes the access token from the address bar and sends it to the redemption endpoint only after the click. The server returns the value to at most one successful redemption. Once visible, the recipient can still copy or record the value.

Treat the full link like the secret itself. In particular, the MCP client's conversation and tool logs may retain it. Prefer the Admin UI link if the recipient already has a Vault account. Rotate the source secret or revoke an unused link if it was sent in error. A link also stops working when the secret is updated or deleted, the issuing token expires or is revoked, or the issuer no longer has the required access. Built-in restore does not reactivate share links.

Link creation, revocation and successful redemption are audited without the bearer link or the secret value.
