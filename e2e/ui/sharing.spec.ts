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

test(
  "Admin UI creates and revokes a public link and shows MCP setup",
  {
    tag: "@secrets",
    annotation: about(
      "The Integrations pages expose client setup and let a signed-in user create a multi-view link without MCP.",
    ),
  },
  async ({ page }) => {
    const env = await app.make.environment();
    await app.make.secret(env, "SAVED_KEY");
    await app.signIn(page);
    await step("Open MCP setup from the sidebar", async () => {
      await expect(page).toHaveTitle("Vault Admin UI");
      const icon = await page.request.get("/vault-logo.png");
      expect(icon.ok()).toBe(true);
      expect(icon.headers()["content-type"]).toContain("image/png");

      await page.getByRole("link", { name: "MCP setup", exact: true }).click();
      await expect(
        page.getByRole("heading", { name: "MCP setup", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText("bearer_token_env_var", { exact: false }),
      ).toBeVisible();
      await page.getByLabel("MCP client").selectOption("generic");
      await expect(
        page.getByText("Transport: Streamable HTTP", { exact: false }),
      ).toBeVisible();
    });
    await step(
      "Enter a secret, set an expiration time and allow two views",
      async () => {
        await page
          .getByRole("link", { name: "Public sharing", exact: true })
          .click();
        await page.getByLabel("Title", { exact: true }).fill("Fixture link");
        await page
          .getByLabel("Secret text", { exact: true })
          .fill("fixture text");
        const expiry = new Date(Date.now() + 60 * 60_000);
        expiry.setMinutes(expiry.getMinutes() - expiry.getTimezoneOffset());
        await page
          .getByLabel("Expiration date and time")
          .fill(expiry.toISOString().slice(0, 16));
        await page.getByLabel("Maximum views").fill("2");
        await page
          .getByLabel(
            "I understand anyone with this link can reveal the secret.",
          )
          .check();
        await page.getByRole("button", { name: "Create public link" }).click();
        await expect(
          page.getByRole("heading", { name: "Your public link is ready" }),
        ).toBeVisible();
        await expect(
          page.getByLabel("Public link", { exact: true }),
        ).toHaveValue(/\/share\/secret#dpshare_/);
        await expect(page.getByText("2 of 2 views left")).toBeVisible();
      },
    );
    await step("Revoke the link from the active links list", async () => {
      await page.getByRole("button", { name: "Revoke Fixture link" }).click();
      await expect(page.getByText("Public link revoked.")).toBeVisible();
      await expect(page.getByText("You have no active links.")).toBeVisible();
    });
    await step(
      "Choose an existing text secret without revealing its value",
      async () => {
        await page
          .getByRole("radio", { name: "Choose a saved secret" })
          .check();
        await page
          .getByLabel("Environment", { exact: true })
          .selectOption(env.id);
        await page.getByLabel("Folder", { exact: true }).selectOption(env.id);
        await page
          .getByLabel("Secret key", { exact: true })
          .selectOption("SAVED_KEY");
        await page
          .getByLabel(
            "I understand anyone with this link can reveal the secret.",
          )
          .check();
        await page.getByRole("button", { name: "Create public link" }).click();
        await expect(
          page.getByRole("button", { name: "Revoke SAVED_KEY" }),
        ).toBeVisible();
      },
    );
  },
);
