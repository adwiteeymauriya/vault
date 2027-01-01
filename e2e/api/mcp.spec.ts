import { grant } from "../harness/helpers.ts";
import { about, expect, step, test, useServer } from "../harness/index.ts";
import { ALL_FEATURES, personalToken, runnerToken } from "./support.ts";

const app = useServer({ env: ALL_FEATURES });

test(
  "MCP requires a personal bearer token and respects folder grants",
  {
    tag: "@secrets",
    annotation: about(
      "MCP clients negotiate the protocol, discover metadata tools and see only the collections granted to their token.",
    ),
  },
  async () => {
    const env = await app.make.environment();
    const user = await app.make.user();
    const value = await app.make.secret(env, "API_KEY");
    const endpoint = `/environments/${env.id}/folders`;
    const folder = await app.api.must("POST", endpoint, {
      op: "create",
      path: "/private",
    });
    const nested = await app.api.must("POST", endpoint, {
      op: "create",
      path: "/private/nested",
    });
    await app.api.must("POST", endpoint, { op: "create", path: "/hidden" });
    await app.make.secret({ ...env, id: folder.id }, "PRIVATE_KEY");
    await app.make.secret({ ...env, id: nested.id }, "NESTED_KEY");
    await grant(app, user, "metadata", { environment: env.id });
    const personal = await personalToken(app, user, {
      as: await app.apiAs(user),
      level: "metadata",
      scopeType: "environment",
      scope: env.id,
    });
    const runner = await runnerToken(app, env);
    const api = await app.anonymousApi();
    const rpc = (
      method: string,
      params: object = {},
      token?: string,
      origin?: string,
    ) =>
      api.send(
        "POST",
        "/mcp",
        { jsonrpc: "2.0", id: 1, method, params },
        {
          headers: {
            Accept: "application/json, text/event-stream",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(origin ? { Origin: origin } : {}),
          },
        },
      );
    await step(
      "Reject missing and runner credentials, browser cookies and foreign origins",
      async () => {
        expect((await rpc("ping")).status).toBe(401);
        expect((await rpc("ping", {}, runner.token)).status).toBe(401);
        expect(
          (
            await app.api.post("/mcp", {
              jsonrpc: "2.0",
              id: 1,
              method: "ping",
            })
          ).status,
        ).toBe(401);
        expect(
          (await rpc("ping", {}, personal.token, "https://other.example"))
            .status,
        ).toBe(403);
      },
    );
    await step(
      "Negotiate and call the metadata tools with the personal token",
      async () => {
        const init = await rpc(
          "initialize",
          {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
          personal.token,
        );
        expect(init.body.result.protocolVersion).toBe("2025-11-25");
        const tools = await rpc("tools/list", {}, personal.token);
        expect(
          tools.body.result.tools.map((tool: { name: string }) => tool.name),
        ).toEqual([
          "list_folders",
          "list_secret_keys",
          "get_secret_metadata",
          "open_secret_link",
        ]);
        const call = (collectionId: string) =>
          rpc(
            "tools/call",
            { name: "list_secret_keys", arguments: { collectionId } },
            personal.token,
          );
        const root = await call(env.id);
        expect(root.body.result.content[0].text).toContain("API_KEY");
        expect(root.body.result.content[0].text).not.toContain(value);
        expect((await call(folder.id)).body.result.isError).toBe(true);
        const listFolders = (environmentId: string) =>
          rpc(
            "tools/call",
            { name: "list_folders", arguments: { environmentId } },
            personal.token,
          );
        const visibleFolders = async () =>
          JSON.parse((await listFolders(env.id)).body.result.content[0].text);
        const rootFolder = { path: "/", collectionId: env.id };
        expect(await visibleFolders()).toEqual([rootFolder]);
        expect(
          (await listFolders((await app.make.environment()).id)).body.result
            .isError,
        ).toBe(true);
        for (const path of ["/private", "/private/nested"]) {
          await app.api.must("POST", endpoint, {
            op: "access",
            path,
            subject: `account:${user.id}`,
            level: "metadata",
          });
        }
        expect(await visibleFolders()).toEqual([rootFolder]);
        for (const path of ["/private", "/private/nested"]) {
          await app.api.must("POST", endpoint, {
            op: "access",
            path,
            subject: `token:${personal.id}`,
            level: "metadata",
          });
        }
        const discovered = await visibleFolders();
        expect(discovered).toEqual([
          rootFolder,
          { path: "/private", collectionId: folder.id },
          { path: "/private/nested", collectionId: nested.id },
        ]);
        expect(
          (await call(discovered[2].collectionId)).body.result.content[0].text,
        ).toContain("NESTED_KEY");
      },
    );
  },
);
