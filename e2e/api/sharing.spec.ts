import { grant } from "../harness/helpers.ts";
import { about, expect, step, test, useServer } from "../harness/index.ts";
import { ALL_FEATURES, personalToken } from "./support.ts";

const app = useServer({
  env: { ...ALL_FEATURES, DOPBASE_PUBLIC_SHARING: "true" },
});

test(
  "MCP share links respect grants and reveal exactly once",
  {
    tag: "@secrets",
    annotation: about(
      "Signed-in links grant no access. Public links expire, can be revoked and allow one successful reveal.",
    ),
  },
  async () => {
    const env = await app.make.environment();
    const endpoint = `/environments/${env.id}/folders`;
    const path = "/production stack";
    const folder = await app.api.must("POST", endpoint, { op: "create", path });
    const collection = { ...env, id: folder.id };
    const key = "SHARED_KEY";
    const value = await app.make.secret(collection, key);
    const issuer = await app.make.user();
    await grant(app, issuer, "write", { environment: env.id });
    const signedIn = await app.apiAs(issuer);
    const sharing = await personalToken(app, issuer, {
      as: signedIn,
      level: "write",
      scopeType: "environment",
      scope: env.id,
    });
    const read = await personalToken(app, issuer, {
      as: signedIn,
      level: "read",
      scopeType: "environment",
      scope: env.id,
    });
    const who = await app.apiWithToken(sharing.token);
    const reader = await app.apiWithToken(read.token);
    const anonymous = await app.anonymousApi();
    const call = async (name: string, args: object, client = who) => {
      const reply = await client.post("/mcp", {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      });
      expect(reply.status).toBe(200);
      const result = reply.body.result;
      return result.isError
        ? { denied: true }
        : JSON.parse(result.content[0].text);
    };
    const args = { collectionId: `${env.id}~${folder.id}`, key };
    const create = () => call("create_secret_share", { ...args, minutes: 5 });
    const redeem = (link: string) =>
      anonymous.post("/secret-shares/redeem", {
        token: new URL(link).hash.slice(1),
      });
    const setAccess = (subject: string, level: string) =>
      app.api.must("POST", endpoint, { op: "access", path, subject, level });
    const accountSubject = `account:${issuer.id}`;
    const writeSubject = `token:${sharing.id}`;
    await step(
      "Permission checks apply to both links, and read credentials cannot publish",
      async () => {
        expect(await call("open_secret_link", args)).toEqual({ denied: true });
        expect(await create()).toEqual({ denied: true });
        await setAccess(accountSubject, "write");
        await setAccess(writeSubject, "write");
        await setAccess(`token:${read.id}`, "read");
        expect(await call("create_secret_share", args, reader)).toEqual({
          denied: true,
        });
        const internal = await call("open_secret_link", args, reader);
        expect(internal).toEqual({
          url: `${app.url}/projects/${env.ref}/production%20stack/secrets?q=${key}`,
          requiresSignIn: true,
        });
        expect(internal.url).not.toContain(value);
      },
    );
    await step(
      "A public page load cannot consume a share and concurrent redeemers race safely",
      async () => {
        const share = await create();
        expect(share.views).toBe(1);
        expect(share.url).toMatch(/\/share\/secret#dpshare_/);
        expect(share.url).not.toContain(value);
        const response = await fetch(share.url);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.headers.get("referrer-policy")).toBe("no-referrer");
        expect(await response.text()).not.toContain(value);
        const replies = await Promise.all([
          redeem(share.url),
          redeem(share.url),
        ]);
        expect(replies.map((reply) => reply.status).sort()).toEqual([200, 404]);
        expect(replies.find((reply) => reply.ok)?.data).toEqual({ key, value });
      },
    );
    await step(
      "Revoking the link or its grant, rotating the value, or revoking the issuer invalidates access",
      async () => {
        const revoked = await create();
        expect(
          await call(
            "revoke_secret_share",
            { shareId: revoked.shareId },
            reader,
          ),
        ).toEqual({ denied: true });
        expect(
          await call("revoke_secret_share", { shareId: revoked.shareId }),
        ).toMatchObject({ revoked: true });
        expect((await redeem(revoked.url)).status).toBe(404);

        const lostGrant = await create();
        await setAccess(writeSubject, "none");
        expect((await redeem(lostGrant.url)).status).toBe(404);
        await setAccess(writeSubject, "write");
        const prior = await create();
        await app.make.secret(collection, key);
        expect((await redeem(prior.url)).status).toBe(404);
        const untrusted = await create();
        await app.api.must(
          "POST",
          `/users/${issuer.id}/tokens/${sharing.id}/revoke`,
        );
        expect((await redeem(untrusted.url)).status).toBe(404);
        const audit = JSON.stringify(
          await app.api.must(
            "GET",
            "/audit-events?action=secret.share_redeemed",
          ),
        );
        expect(audit).toContain("secret.share_redeemed");
        expect(audit).not.toContain(value);
        expect(audit).not.toContain(untrusted.url);
      },
    );
  },
);

test(
  "browser sharing enforces expiration, view budgets and owner revocation",
  {
    tag: "@secrets",
    annotation: about(
      "The Admin UI can create and revoke typed or saved shares with a bounded number of successful reveals.",
    ),
  },
  async () => {
    const anonymous = await app.anonymousApi();
    const base = "/secret-shares";
    const expiry = new Date(Date.now() + 3_600_000).toISOString();
    const source = {
      kind: "text",
      title: "Test note",
      value: "synthetic typed secret",
    };
    const redeem = (url: string) =>
      anonymous.post(`${base}/redeem`, { token: new URL(url).hash.slice(1) });
    await step("Validate dates, authentication and view limits", async () => {
      expect((await anonymous.get(base)).status).toBe(401);
      expect((await app.api.must("GET", base)).enabled).toBe(true);
      expect(
        (
          await app.api.post(base, {
            source,
            expiresAt: new Date(0).toISOString(),
            views: 2,
          })
        ).status,
      ).toBe(400);
      expect(
        (await app.api.post(base, { source, expiresAt: expiry, views: 101 }))
          .status,
      ).toBe(400);
    });
    await step(
      "Exactly two simultaneous requests can consume a two-view share",
      async () => {
        const created = await app.api.must("POST", base, {
          source,
          expiresAt: expiry,
          views: 2,
        });
        expect(JSON.stringify(created)).not.toContain(source.value);
        const replies = await Promise.all(
          Array.from({ length: 4 }, () => redeem(created.url)),
        );
        expect(replies.map((reply) => reply.status).sort()).toEqual([
          200, 200, 404, 404,
        ]);
        expect(
          replies
            .filter((reply) => reply.ok)
            .map((reply) => reply.data.remainingViews)
            .sort(),
        ).toEqual([0, 1]);
        expect(replies.find((reply) => reply.ok)?.data.value).toBe(
          source.value,
        );
      },
    );
    await step(
      "Saved shares follow the original version and only the owner can revoke",
      async () => {
        const env = await app.make.environment();
        await app.make.secret(env, "DEMO");
        const saved = await app.api.must("POST", base, {
          source: { kind: "saved", collectionId: env.id, key: "DEMO" },
          expiresAt: expiry,
          views: 1,
        });
        await app.make.secret(env, "DEMO");
        expect((await redeem(saved.url)).status).toBe(404);
        const created = await app.api.must("POST", base, {
          source,
          expiresAt: expiry,
          views: 1,
        });
        const stranger = await app.apiAs(await app.make.user());
        expect(
          (await stranger.delete(`${base}/${created.share.id}`)).status,
        ).toBe(404);
        await app.api.must("DELETE", `${base}/${created.share.id}`);
        expect((await redeem(created.url)).status).toBe(404);
      },
    );
  },
);
