import { printVar, tempDir, tokenEnv } from "../harness/helpers.ts";
import {
  about,
  expect,
  step,
  test,
  useServer,
  type Environment,
} from "../harness/index.ts";

// References are off unless the server turns them on.
const app = useServer({ env: { DOPBASE_SECRET_REFERENCES: "true" } });

/** `printf … | vault secret set <env> <key> --stdin`, as root. */
async function setSecret(env: Environment, key: string, value: string) {
  await app
    .cli(["secret", "set", env.ref, key, "--stdin"], { stdin: value })
    .ok();
}

/** What `vault run` puts in `key`, as root. */
function runValue(env: Environment, key: string): Promise<string> {
  return app.cli(["run", env.ref, "--", ...printVar(key)]).stdout();
}

/** The CLI env of a runner token for `env`, which exports without a password. */
async function runnerEnv(env: Environment): Promise<Record<string, string>> {
  const created = await app
    .cli(["--json", "token", "create", env.ref, "--name", app.uniq("ci")])
    .json();
  return tokenEnv(app, created.plaintextToken, await tempDir(app, "runner"));
}

test(
  "vault run gets references filled in, and follows the secrets they name",
  {
    tag: "@run",
    annotation: about(
      "With DOPBASE_SECRET_REFERENCES=true, a value saved with `secret set` as `${DB_USER}` and `${DB_PASS}` reaches the command filled in. A new DB_PASS reaches DB_URL with no edit, `${PORT:-5432}` falls back, and `${HOME}` with no such secret stays as text.",
    ),
  },
  async () => {
    const env = await app.make.environment();
    const user = app.value();
    const pass = app.value();
    await step(
      `vault secret set ${env.ref} DB_USER, DB_PASS and DB_URL`,
      async () => {
        await setSecret(env, "DB_USER", user);
        await setSecret(env, "DB_PASS", pass);
        await setSecret(env, "DB_URL", "pgsql://${DB_USER}:${DB_PASS}@db");
        await setSecret(env, "PORT", "${MISSING_PORT:-5432}");
        await setSecret(env, "BACKUP_CMD", "tar -czf ${HOME}/b.tgz /data");
      },
    );
    await step(`vault run ${env.ref} gets DB_URL filled in`, async () => {
      expect(await runValue(env, "DB_URL")).toBe(`pgsql://${user}:${pass}@db`);
    });
    await step("A fallback covers the missing key", async () => {
      expect(await runValue(env, "PORT")).toBe("5432");
    });
    await step("${HOME} matches no secret and stays as text", async () => {
      expect(await runValue(env, "BACKUP_CMD")).toBe(
        "tar -czf ${HOME}/b.tgz /data",
      );
    });
    const rotated = app.value();
    await step("vault secret set DB_PASS, then run again", async () => {
      await setSecret(env, "DB_PASS", rotated);
      expect(await runValue(env, "DB_URL")).toBe(
        `pgsql://${user}:${rotated}@db`,
      );
    });
  },
);

test(
  "vault export writes final values and --raw writes them as stored",
  {
    tag: "@export",
    annotation: about(
      "`export --stdout` writes the values apps get, with references filled in. `export --stdout --raw` writes `${KEY}` as stored, for moving secrets or a backup with the references kept.",
    ),
  },
  async () => {
    const env = await app.make.environment();
    const user = await app.make.secret(env, "DB_USER");
    await setSecret(env, "DB_URL", "pgsql://${DB_USER}@db");
    const runner = await runnerEnv(env);
    const resolved = await step(`vault export ${env.ref} --stdout`, async () =>
      app.cliRaw(["export", env.ref, "--stdout"], { env: runner }).stdout(),
    );
    await step("It writes DB_URL filled in", async () => {
      expect(resolved.split("\n")).toEqual([
        `DB_URL=pgsql://${user}@db`,
        `DB_USER=${user}`,
      ]);
    });
    const raw = await step(`vault export ${env.ref} --stdout --raw`, async () =>
      app
        .cliRaw(["export", env.ref, "--stdout", "--raw"], { env: runner })
        .stdout(),
    );
    await step("It writes DB_URL as stored", async () => {
      expect(raw.split("\n")).toEqual([
        'DB_URL="pgsql://${DB_USER}@db"',
        `DB_USER=${user}`,
      ]);
    });
    const json = await step(
      `vault export ${env.ref} --stdout --format json`,
      async () =>
        app
          .cliRaw(["export", env.ref, "--stdout", "--format", "json"], {
            env: runner,
          })
          .json(),
    );
    await step("Every format gets the final values", async () => {
      expect(json).toEqual({ DB_URL: `pgsql://${user}@db`, DB_USER: user });
    });
  },
);

test(
  "export --raw is listed in its help",
  {
    tag: "@export",
    annotation: about(
      "`vault export --help` describes --raw and shows it in an example.",
    ),
  },
  async () => {
    const help = await step("vault export --help", async () =>
      app.cli(["export", "--help"]).stdout(),
    );
    await step("It names --raw and what it keeps", async () => {
      expect(help).toContain("--raw");
      expect(help).toContain("references left in place");
    });
  },
);
