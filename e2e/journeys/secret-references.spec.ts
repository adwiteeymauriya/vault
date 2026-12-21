import { printVar, tempDir, tokenEnv } from "../harness/helpers.ts";
import { about, expect, step, test, useServer } from "../harness/index.ts";

// References are off unless the server turns them on.
const app = useServer({ env: { DOPBASE_SECRET_REFERENCES: "true" } });

test(
  "a database password changed once reaches every URL built from it",
  {
    tag: "@secrets",
    annotation: about(
      "An engineer stores DB_USER and DB_PASS with the CLI, builds DB_URL and REPLICA_URL from them in the Admin UI with ${ suggestions, and the app gets both URLs filled in. Rotating DB_PASS once in the UI changes both URLs on the next run, a CI runner token sees the same, and `export --raw` still has the references for a backup.",
    ),
  },
  async ({ page }) => {
    const project = await app.make.project(app.uniq("billing"));
    const env = await app.make.environment({ project, name: "prod" });
    const user = app.value();
    const first = app.value();
    const second = app.value();
    const run = (key: string) =>
      app.cli(["run", env.ref, "--", ...printVar(key)]).stdout();

    await step(
      "The engineer stores DB_USER and DB_PASS with `vault secret set`",
      async () => {
        for (const [key, value] of [
          ["DB_USER", user],
          ["DB_PASS", first],
        ] as const) {
          await app
            .cli(["secret", "set", env.ref, key, "--stdin"], { stdin: value })
            .ok();
        }
      },
    );

    await step("They open prod secrets in the Admin UI", async () => {
      await app.signIn(page);
      await page.goto(`/projects/${project.name}/prod/secrets`);
      await expect(page.getByText("DB_PASS", { exact: true })).toBeVisible();
    });

    const add = page.getByRole("dialog", { name: "Add secret" });
    const value = add.getByRole("textbox", { name: "Value" });
    for (const [key, host] of [
      ["DB_URL", "db.internal"],
      ["REPLICA_URL", "replica.internal"],
    ] as const) {
      await step(`They add ${key}, picking the keys after \${`, async () => {
        await page.getByRole("button", { name: "Add secret" }).click();
        await add.getByLabel("Key").fill(key);
        await value.click();
        await value.pressSequentially("pgsql://${DB_U");
        await page.getByRole("option", { name: "DB_USER" }).click();
        await value.pressSequentially(":${DB_P");
        await value.press("Enter");
        await value.pressSequentially(`@${host}:5432/billing`);
        await expect(value).toHaveValue(
          `pgsql://\${DB_USER}:\${DB_PASS}@${host}:5432/billing`,
        );
        await add.getByRole("button", { name: "Save secret" }).click();
        await expect(add).toBeHidden();
      });
    }

    await step("`vault run` gets both URLs filled in", async () => {
      expect(await run("DB_URL")).toBe(
        `pgsql://${user}:${first}@db.internal:5432/billing`,
      );
      expect(await run("REPLICA_URL")).toBe(
        `pgsql://${user}:${first}@replica.internal:5432/billing`,
      );
    });

    await step("They rotate DB_PASS once, in the UI", async () => {
      await page.getByRole("button", { name: "Actions for DB_PASS" }).click();
      await page.getByRole("menuitem", { name: "Edit value" }).click();
      const edit = page.getByRole("dialog", { name: "Update secret" });
      await edit.getByRole("textbox", { name: "Value" }).fill(second);
      await edit.getByRole("button", { name: "Save new version" }).click();
      await expect(edit).toBeHidden();
    });

    await step("The next run gets the new password in both URLs", async () => {
      expect(await run("DB_URL")).toBe(
        `pgsql://${user}:${second}@db.internal:5432/billing`,
      );
      expect(await run("REPLICA_URL")).toBe(
        `pgsql://${user}:${second}@replica.internal:5432/billing`,
      );
    });

    const ci = await step("CI gets a runner token for prod", async () => {
      const created = await app
        .cli(["--json", "token", "create", env.ref, "--name", "deploy"])
        .json();
      return tokenEnv(app, created.plaintextToken, await tempDir(app, "ci"));
    });

    await step("The runner's `vault run` sees the same URL", async () => {
      const out = await app
        .cliRaw(["run", "--", ...printVar("DB_URL")], { env: ci })
        .stdout();
      expect(out).toBe(`pgsql://${user}:${second}@db.internal:5432/billing`);
    });

    await step(
      "`vault export --raw` keeps the references for a backup",
      async () => {
        const raw = await app
          .cliRaw(["export", env.ref, "--stdout", "--raw"], { env: ci })
          .stdout();
        expect(raw).toContain(
          'DB_URL="pgsql://${DB_USER}:${DB_PASS}@db.internal:5432/billing"',
        );
      },
    );

    await step("Reveal in the UI shows DB_URL as written", async () => {
      await page.getByRole("button", { name: "Reveal DB_URL" }).click();
      await expect(page.getByTestId("secret-revealed-text")).toHaveText(
        "pgsql://${DB_USER}:${DB_PASS}@db.internal:5432/billing",
      );
    });
  },
);
