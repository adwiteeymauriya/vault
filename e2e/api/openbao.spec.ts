import { grant } from "../harness/helpers.ts";
import { about, expect, step, test, useServer } from "../harness/index.ts";
import { ALL_FEATURES, personalToken, runnerToken } from "./support.ts";

const app = useServer({
  env: {
    ...ALL_FEATURES,
    DOPBASE_OPENBAO: "true",
    DOPBASE_OPENBAO_MOUNT: "deploy",
  },
});

test(
  "OpenBao KV v2 serves current data and only lists granted children",
  {
    tag: "@secrets",
    annotation: about(
      "A scoped runner can read, list, and walk the same data written through Vault’s native REST API.",
    ),
  },
  async () => {
    const project = await app.make.project();
    const env = await app.make.environment({ project });
    const sibling = await app.make.environment({ project, name: "staging" });
    const other = await app.make.environment();
    const root = env.ref;
    const endpoint = `/environments/${env.id}/folders`;
    const runner = await runnerToken(app, env);
    const key = "PASSWORD";
    const secret = await app.make.secret(env, key);
    const make = async (path: string, visible: boolean) => {
      const folder = await app.api.must("POST", endpoint, {
        op: "create",
        path,
      });
      if (visible) {
        await app.api.must("POST", endpoint, {
          op: "access",
          path,
          subject: `runner:${runner.id}`,
          level: "read",
        });
      }
      return { ...env, id: folder.id };
    };
    const db = await make("/db", true);
    const nested = await make("/db/deep", true);
    await make("/db/empty", true);
    await make("/db/private", false);
    await make("/db-copy", false);
    const first = await app.make.secret(db, key);
    const host = await app.make.secret(db, "HOST");
    const deep = await app.make.secret(nested, key);
    const request = (path: string, method = "GET", token = runner.token) =>
      fetch(app.url + path, {
        method,
        headers: { "X-Vault-Token": token, "X-Vault-Namespace": "root" },
      });
    const data = (path: string) => `/v1/deploy/data/${path}`;
    const list = (path: string) => `/v1/deploy/metadata/${path}`;

    await step(
      "Read root, a whole document and a nested document with compatible metadata",
      async () => {
        const rootRead = await request(data(root));
        expect(rootRead.headers.get("cache-control")).toBe("no-store");
        expect(await rootRead.json()).toMatchObject({
          data: {
            data: { PASSWORD: secret },
            metadata: { version: 1, destroyed: false, deletion_time: "" },
          },
        });
        const dbRead = await request(data(root + "/db"));
        const folder = (await dbRead.json()).data;
        expect(folder.data).toEqual({ PASSWORD: first, HOST: host });
        expect(folder.metadata.version).toBeUndefined();
        expect(
          (await (await request(data(root + "/db/deep"))).json()).data.data,
        ).toEqual({ PASSWORD: deep });
        expect(
          (await (await request(data(root + "/db/empty"))).json()).data.data,
        ).toEqual({});
      },
    );
    await step(
      "LIST and GET list=true return traversable folder names only",
      async () => {
        expect(await (await request(list(root), "LIST")).json()).toEqual({
          data: { keys: ["db/"] },
        });
        expect(
          await (await request(list(root + "/db") + "?list=true")).json(),
        ).toEqual({ data: { keys: ["deep/", "empty/"] } });
        expect(
          await (await request(list(root + "/db/empty"), "LIST")).json(),
        ).toEqual({ data: { keys: [] } });
      },
    );
    await step("Drop denied requests before sending data", async () => {
      for (const path of [
        root + "/db/private",
        root + "/db-copy",
        root + "/missing",
        other.ref,
        sibling.ref,
      ]) {
        const response = await request(data(path));
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({
          errors: ["secret path not found"],
        });
      }
      expect((await request(data(root + "/db%2Fdeep"))).status).toBe(400);
      expect((await request(data(root), "PUT")).status).toBe(405);
      expect((await request(data(root) + "?version=1")).status).toBe(400);
      expect((await request(data(root), "GET", "invalid")).status).toBe(403);
      expect((await request(`/v1/secret/data/${root}`)).status).toBe(404);
    });
    await step(
      "Expose native updates immediately and honor credential rotation",
      async () => {
        const changed = await app.make.secret(db, key);
        expect(
          (await (await request(data(root + "/db"))).json()).data.data.PASSWORD,
        ).toBe(changed);
        await app.api.must("POST", `/tokens/${runner.id}/revoke`);
        expect((await request(data(root))).status).toBe(403);
        const replacement = await runnerToken(app, env);
        expect(
          (await request(data(root), "GET", replacement.token)).status,
        ).toBe(200);
        expect(
          (await request(data(root + "/db"), "GET", replacement.token)).status,
        ).toBe(404);
        const events = await app.api.must(
          "GET",
          "/audit-events?action=secret.runtime_accessed",
        );
        expect(JSON.stringify(events)).toContain("openbao_kv_v2");
      },
    );
    await step(
      "A metadata-only token cannot enumerate or read deployment secrets",
      async () => {
        const user = await app.make.user();
        await grant(app, user, "metadata", { environment: env.id });
        const personal = await personalToken(app, user, {
          as: await app.apiAs(user),
          level: "metadata",
          scopeType: "environment",
          scope: env.id,
        });
        expect((await request(data(root), "GET", personal.token)).status).toBe(
          404,
        );
        expect((await request(list(root), "LIST", personal.token)).status).toBe(
          404,
        );
      },
    );
  },
);
