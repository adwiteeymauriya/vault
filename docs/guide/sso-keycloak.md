---
title: "Keycloak single sign-on setup"
description: "Try Vault single sign-on on your own machine with Keycloak in Docker, then take the same steps to production."
---

# Sign in with Keycloak

Keycloak is an open-source identity provider you can host yourself. In this
tutorial you run it in Docker on your own machine, connect Vault to it, and
sign in to the Admin UI as a member through Keycloak. Everything runs on
`localhost`, so you don't need a domain or a TLS certificate to follow along.
[Move to production](#move-to-production) lists what changes on a real server.

For how single sign-on works with any provider, including how accounts are
matched and what **Require single sign-on** does, see
[Single sign-on](./single-sign-on).

## How the pieces fit

Vault never sees the Keycloak password. The browser signs in at Keycloak,
Keycloak sends it back to Vault with a one-time code, and the Vault server
trades that code for an ID token that says who signed in.

```mermaid
sequenceDiagram
  participant B as Browser
  participant D as Vault (localhost:7480)
  participant K as Keycloak (localhost:8080)
  B->>D: Select "Continue with Keycloak"
  D-->>B: Redirect to Keycloak
  B->>K: Username and password
  K-->>B: Redirect to the Vault callback with a code
  B->>D: Open the callback URL
  D->>K: Exchange the code for an ID token
  D-->>B: Signed in
```

The tutorial uses these values. Keep them handy:

| What                   | Value                                            |
| ---------------------- | ------------------------------------------------ |
| Keycloak admin console | `http://localhost:8080/admin` (`admin`/`admin`)  |
| Keycloak realm         | `dopbase`                                        |
| Keycloak client ID     | `dopbase`                                        |
| Vault                  | `http://localhost:7480`                          |
| Redirect URI           | `http://localhost:7480/api/v1/auth/sso/callback` |
| Issuer URL             | `http://localhost:8080/realms/dopbase`           |

## What you need

- Docker.
- The `dopbase` command. See the [quick start](./quick-start) to install it.
- About fifteen minutes.

This tutorial was tested with Keycloak 26.4.7, the version the command in
step 1 pins. The screenshots come from that version. Other Keycloak releases
can move menus or rename buttons, but the settings Vault needs are standard
OpenID Connect ones, so look for the same names.

## 1. Start Keycloak

Run Keycloak in development mode on port 8080, with `admin` as both the admin
username and password:

```bash
docker run --name keycloak -p 8080:8080 \
  -e KC_BOOTSTRAP_ADMIN_USERNAME=admin \
  -e KC_BOOTSTRAP_ADMIN_PASSWORD=admin \
  quay.io/keycloak/keycloak:26.4.7 start-dev
```

Wait for a line that ends with `Listening on: http://0.0.0.0:8080`.
Development mode uses plain HTTP and keeps its data inside the container, which
is fine for a trial and wrong for anything else.

## 2. Start Vault

Start a separate Vault instance for the trial, so it doesn't touch a real
one:

```bash
DOPBASE_ROOT_EMAIL=root@dopbase.com DOPBASE_SSO=true DOPBASE_RBAC=true \
  dopbase server start \
  --data-dir ./dopbase-sso-demo \
  --port 7480 \
  --public-url http://localhost:7480
```

Vault creates the root account and prints its password once. Copy it.

Single sign-on and adding people are both off by default. `DOPBASE_SSO=true`
turns on the **Single sign-on** page, and `DOPBASE_RBAC=true` lets you add
Thomi's account in step 8. See
[optional features](/self-hosting/operations#optional-features).

Single sign-on needs an HTTPS public URL, with one exception: `localhost`. That
is why this tutorial works without a certificate. Run Vault directly on your
machine, not in a container. Inside a container, `localhost` points at the
container itself, so Vault couldn't reach Keycloak at
`http://localhost:8080`.

## 3. Create a realm in Keycloak

Open `http://localhost:8080/admin` and sign in as `admin` with password
`admin`. A realm is a separate set of users and applications. The built-in
`master` realm is for administering Keycloak itself, so make a new one:

1. Select **Manage realms**, then **Create realm**.
2. Enter `dopbase` as the **Realm name** and select **Create**.

![The Create realm dialog in Keycloak with dopbase as the realm name](../assets/sso-keycloak/create-realm.png)

The top of the sidebar now shows **dopbase** as the current realm. Keep it
selected for the rest of the Keycloak steps.

## 4. Copy the redirect URI from Vault

In another tab, open `http://localhost:7480` and sign in as `root@dopbase.com`
with the password from step 2. Open **Single sign-on** and copy the
**Redirect URI** with the **Copy** button next to it.

![The Vault Single sign-on page with no provider yet, showing the redirect URI http://localhost:7480/api/v1/auth/sso/callback](../assets/sso-keycloak/dopbase-redirect-uri.png)

## 5. Create the Vault client in Keycloak

A client is how Keycloak knows about an application that signs people in. Back
in Keycloak, open **Clients** and select **Create client**. The wizard has
three pages.

**General settings.** Leave **Client type** as **OpenID Connect**. Enter
`dopbase` as the **Client ID** and `Vault` as the **Name**, then select
**Next**.

![Keycloak's Create client wizard, General settings page, with Client ID dopbase](../assets/sso-keycloak/client-general.png)

**Capability config.** Turn on **Client authentication**. This gives the client
a secret, which Vault needs. Leave **Standard flow** checked and the other
flows unchecked. Set **PKCE Method** to **S256**: Vault always sends a PKCE
challenge, so Keycloak can insist on one. Select **Next**.

![Keycloak's Capability config page with Client authentication on, Standard flow checked, and PKCE Method S256](../assets/sso-keycloak/client-capability.png)

**Login settings.** Paste the redirect URI from step 4 into **Valid redirect
URIs**. Leave the other fields empty and select **Save**.

![Keycloak's Login settings page with the Vault redirect URI in Valid redirect URIs](../assets/sso-keycloak/client-login-settings.png)

## 6. Copy the client secret

Keycloak opens the new client. Select the **Credentials** tab and copy the
**Client Secret** with the copy button next to it.

![The Credentials tab of the dopbase client, showing the masked client secret and its copy button](../assets/sso-keycloak/client-secret.png)

## 7. Create users in Keycloak

You need two Keycloak users: one for a member, and one for yourself as root.

Start with the member. Open **Users** and select **Create new user**:

1. Turn on **Email verified**.
2. Enter `thomi` as the **Username**, `thomi@dopbase.com` as the **Email**,
   `Thomi` as the **First name**, and `Jasir` as the **Last name**.
3. Select **Create**.

![Keycloak's Create user form for thomi with Email verified turned on](../assets/sso-keycloak/create-user.png)

The first time Thomi signs in, Vault finds the account by email, and it only
trusts an email the provider marks as verified. If **Email verified** is off,
Vault refuses the sign-in.

Fill in both names too. Keycloak requires a first and last name by default, and
a user without them gets an "Update Account Information" form at Keycloak
before reaching Vault.

Give Thomi a password: open the **Credentials** tab, select **Set password**,
enter a password twice, and turn **Temporary** off so Keycloak doesn't ask for
a new one at the first sign-in. Select **Save**.

![The Set password for thomi dialog with Temporary turned off](../assets/sso-keycloak/set-password.png)

Now create a second user the same way for yourself, for example `root`, and
give it a password. You'll use it for the test sign-in in step 10. Its email
doesn't have to match the Vault root account: Vault never matches root by
email, and the test sign-in links root directly.

## 8. Create Thomi's account in Vault

Single sign-on only signs in people who already have a Vault account. In
Vault, open **Users** and select **Add user**. Enter `thomi@dopbase.com`,
give the account a temporary password, and choose the **Member** role. Select
**Add user**.

![The Vault Add user dialog with thomi@dopbase.com, a temporary password and the Member role](../assets/sso-keycloak/dopbase-add-user.png)

The password is required for now. Once single sign-on is on, the dialog asks
how a new person signs in. Choose **Single sign-on** and they get no password
and sign in only through Keycloak.

## 9. Enter the provider details in Vault

Go back to **Single sign-on** in Vault and fill in the **Provider** form:

| Field         | Value                                        |
| ------------- | -------------------------------------------- |
| Provider      | Keycloak                                     |
| Button label  | `Keycloak`, filled in when you pick Keycloak |
| Issuer URL    | `http://localhost:8080/realms/dopbase`       |
| Client ID     | `dopbase`                                    |
| Client secret | The secret you copied in step 6              |

![The Vault Provider form filled in for Keycloak, with the issuer URL, client ID dopbase and the button label Keycloak](../assets/sso-keycloak/dopbase-provider-details.png)

Select **Save**. Vault loads
`http://localhost:8080/realms/dopbase/.well-known/openid-configuration` before
it saves, so a typo in the issuer URL or realm name shows up right away.

## 10. Run a test sign-in

In the card at the top of the page, select **Test sign-in**. Vault sends you
to Keycloak. Sign in with the `root` Keycloak user from step 7. Keycloak sends
you back, and the page says "Test sign-in worked. You can turn on single
sign-on now." The badge next to **Keycloak** changes from **Untested** to
**Off**, and **Turn on** becomes available.

![The Vault Single sign-on page after a successful test sign-in, with the badge Off and the Turn on button](../assets/sso-keycloak/dopbase-test-ok.png)

The test linked your root account to that Keycloak user and proved the client
ID, secret, and redirect URI all work.

## 11. Turn it on and sign in as Thomi

Select **Turn on**. Then sign out, or open a private window, and go to
`http://localhost:7480`. The sign-in page now has a **Continue with Keycloak**
button above the password form.

![The Vault sign-in page with a Continue with Keycloak button above the email and password form](../assets/sso-keycloak/dopbase-login-button.png)

Select it. Keycloak shows its sign-in page with the realm name on top. Sign in
as `thomi` with the password from step 7.

![Keycloak's sign-in page for the dopbase realm, with thomi as the username](../assets/sso-keycloak/keycloak-login.png)

Keycloak sends you back to Vault, signed in as `thomi@dopbase.com` with the
Member role. Thomi sees no projects yet: a new member reaches only what someone
gives them access to.

![Vault signed in as thomi@dopbase.com, a Member, on an empty Projects page](../assets/sso-keycloak/dopbase-signed-in.png)

On this first sign-in, Vault matched Thomi by the verified email and linked
the Keycloak user to the Vault account. From now on it recognizes Thomi by
Keycloak's user ID, so changing the email in Keycloak won't lock anyone out.

## Move to production

The steps are the same on real servers. What changes:

- Run Keycloak in production mode with `start` instead of `start-dev`, behind
  HTTPS and with its hostname set. The issuer URL becomes
  `https://keycloak.example.com/realms/<realm>`. Outside `localhost`, Vault
  only accepts HTTPS issuers.
- Give Vault an HTTPS public URL. Its redirect URI changes with it, so add
  the new one to **Valid redirect URIs** in the Keycloak client.
- Make sure Keycloak marks emails as verified, either by sending verification
  emails or through your user federation. Vault can't match a user whose
  email isn't verified.

Keycloak supports `prompt=login`, so when someone confirms a sensitive action,
such as revealing a secret, Keycloak asks for their password again.

## Clean up

Stop Vault with Ctrl+C and delete the `dopbase-sso-demo` directory. Then
remove the Keycloak container:

```bash
docker rm -f keycloak
```

## Troubleshooting

- **Keycloak shows "Invalid parameter: redirect_uri".** The redirect URI in
  the client's **Valid redirect URIs** doesn't match the one on the Vault
  Single sign-on page. Copy it again, including the port.
- **Keycloak asks to "Update Account Information" after the password.** The
  user is missing a field the realm requires, usually the last name. Fill it
  in on that form or on the user's **Details** tab in Keycloak.
- **Saving in Vault fails before anything opens.** Vault couldn't load
  Keycloak's discovery document. Check that the container is running and open
  `http://localhost:8080/realms/dopbase/.well-known/openid-configuration` in a
  browser. A wrong realm name gives a 404.
- **"Enter the provider's HTTPS issuer URL."** The issuer uses `http://` with
  a host other than `localhost`. Use HTTPS, or run both servers on `localhost`.
- **"Your identity provider hasn't verified that email…"** Turn on **Email
  verified** for that user in Keycloak.
- **"No Vault account uses that email."** The email on the Keycloak user
  doesn't match any Vault account. Create the account on the Users page, or
  fix the email in Keycloak.
- **"Your Vault account is disabled."** The account exists but is turned
  off. Enable it on the Users page.
- **"Single sign-on didn't work."** This usually means a wrong client secret,
  or **Client authentication** is off in Keycloak. Copy the secret from the
  **Credentials** tab again, save, and run **Test sign-in**. The
  [audit log](/reference/audit-events) records each failure as
  `sso_login.failed` with a reason.
