import { about, expect, step, test, useServer } from "../harness/index.ts";
import { grant } from "../harness/helpers.ts";
import { ALL_FEATURES, personalToken } from "../api/support.ts";

const app = useServer({
  env: { ...ALL_FEATURES, DOPBASE_PUBLIC_SHARING: "true" },
});

test(
  "a public recipient can reveal a shared secret once without signing in",
  {
    tag: "@secrets",
    annotation: about(
      "Public sharing needs a deliberate Reveal click and suppresses HTML in secret values.",
    ),
  },
  async ({ page }) => {
    const env = await app.make.environment();
    const owner = await app.make.user();
    const value = "<b>synthetic-share-value</b>\nsecond line";
    await app.make.secret(env, "DEMO", value);
    await grant(app, owner, "write", { environment: env.id });
    const token = await personalToken(app, owner, {
      as: await app.apiAs(owner),
      level: "write",
      scopeType: "environment",
      scope: env.id,
    });
    const mcp = await app.apiWithToken(token.token);
    const response = await mcp.post("/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "create_secret_share",
        arguments: { collectionId: env.id, key: "DEMO" },
      },
    });
    const share = JSON.parse(response.body.result.content[0].text);
    await step("Preview the page without revealing", async () => {
      await page.goto(share.url);
      await expect(page).toHaveURL(app.url + "/share/secret");
      await expect(
        page.getByRole("heading", { name: "Shared secret" }),
      ).toBeVisible();
      await expect(page.getByText(value, { exact: true })).toHaveCount(0);
    });
    await step("Reveal literal text and reopen the original URL", async () => {
      await page.getByRole("button", { name: "Reveal secret" }).click();
      await expect(page.locator("#value")).toHaveText(value);
      await expect(page.locator("#value b")).toHaveCount(0);
      await page.goto(share.url);
      await page.getByRole("button", { name: "Reveal secret" }).click();
      await expect(page.getByRole("status")).toContainText("already used");
      await expect(page.locator("#value")).toHaveText("");
    });
  },
);
