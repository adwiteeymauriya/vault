import { existsSync } from "node:fs";
import { join } from "node:path";
import { ApiClient } from "../harness/api.ts";
import {
  about,
  expect,
  ROOT,
  step,
  test,
  useServer,
} from "../harness/index.ts";
import { startServer } from "../harness/server.ts";
import { Instance, passwordLogin, writeTemp } from "./support.ts";

// Each test gets its own data dir, HOME and port; the file's shared server
// is only there to satisfy useServer().
const app = useServer();

test(
  "a fresh start without setup refuses and points to server setup",
  {
    tag: ["@smoke", "@server"],
    annotation: about(
      "With the web UI off and no root email, `server start` exits 1, names `dopbase server setup` and creates no data dir. It runs in the terminal until it is stopped, so `--json` is refused.",
    ),
  },
  async () => {
    const instance = await Instance.create(app, "fresh");
    const refused = await step(
      "dopbase server start --no-web-ui on an empty data dir",
      async () =>
        instance
          .cli(["server", "start", "--no-web-ui", ...instance.listen], {
            DOPBASE_ROOT_EMAIL: "",
          })
          .fails(1),
    );
    await step("It says the instance needs setup", async () => {
      expect(refused.stderr).toContain(
        "This instance needs setup before it can start.",
      );
      expect(refused.stderr).toContain("dopbase server setup");
    });
    await step("No data dir was created", async () => {
      expect(existsSync(instance.dataDir)).toBe(false);
    });

    const json = await step("dopbase --json server start", async () =>
      instance
        .cli(["--json", "server", "start", ...instance.listen], {
          DOPBASE_ROOT_EMAIL: "",
        })
        .fails(1),
    );
    await step(
      "It says --json can't be used with server start and still creates nothing",
      async () => {
        expect(json.stderr).toContain(
          "--json cannot be used with `dopbase server start`",
        );
        expect(existsSync(instance.dataDir)).toBe(false);
      },
    );
  },
);

test(
  "a fresh start with the web UI prints a setup token that claims root",
  {
    tag: ["@smoke", "@server"],
    annotation: about(
      "A fresh foreground `server start` creates its data dir, logs the config path and a setup token, and claiming root with that token makes bootstrap ready.",
    ),
  },
  async () => {
    const instance = await Instance.create(app, "bootstrap");
    try {
      const server = await step(
        "dopbase server start on an empty data dir",
        async () => instance.startForeground(),
      );
      const log = await step(
        "The log shows the data dir and a setup token",
        async () => {
          let text = "";
          await expect
            .poll(async () => (text = await server.log()))
            .toMatch(/^setup_\S+/m);
          expect(text).toContain(`Config:     ${instance.dataDir}`);
          expect(text).toContain("Dopbase setup token");
          return text;
        },
      );
      await step(
        "The data dir holds dopbase.db, master.key and the lock file",
        async () => {
          for (const name of ["dopbase.db", "master.key", "dopbase.db.lock"]) {
            expect(existsSync(join(instance.dataDir, name)), name).toBe(true);
          }
        },
      );
      await step(
        "POST /api/v1/bootstrap/admin with the token, then bootstrap status is ready",
        async () => {
          const token = log.match(/^setup_\S+/m)![0];
          const claim = await fetch(`${instance.url}/api/v1/bootstrap/admin`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              setupToken: token,
              email: "smoke@dopbase.com",
              password: "fixture-password-123",
            }),
          });
          expect(claim.status).toBe(201);
          const status = await (
            await fetch(`${instance.url}/api/v1/bootstrap/status`)
          ).json();
          expect(status.data.state).toBe("ready");
        },
      );
    } finally {
      await instance.stop();
    }
  },
);

test(
  "server setup, then server start serves the API, the UI and the docs",
  {
    tag: ["@smoke", "@server"],
    annotation: about(
      "`server setup --email` initializes the instance without a server; a foreground `server start --docs` then answers health and serves the SPA, openapi.json and /api/docs.",
    ),
  },
  async () => {
    const instance = await Instance.create(app, "setup");
    try {
      const setup = await step(
        "dopbase --json server setup --email owner@dopbase.com",
        async () =>
          instance
            .cli(["--json", "server", "setup", "--email", "owner@dopbase.com"])
            .json(),
      );
      await step(
        "The answer has the email, the data dir and a generated password",
        async () => {
          expect(setup.initialized).toBe(true);
          expect(setup.email).toBe("owner@dopbase.com");
          expect(setup.data_dir).toBe(instance.dataDir);
          expect(setup.password).toMatch(/\S{16,}/);
        },
      );
      const again = await step("dopbase server setup a second time", async () =>
        instance
          .cli(["server", "setup", "--email", "owner@dopbase.com"])
          .fails(1),
      );
      await step("It refuses because the instance is set up", async () => {
        expect(again.stderr).toMatch(/already|initialized/i);
      });

      await step("dopbase server start --docs (foreground)", async () => {
        await instance.startForeground(["--docs"]);
      });
      await step("GET /api/v1/health answers success", async () => {
        const health = await (
          await fetch(`${instance.url}/api/v1/health`)
        ).json();
        expect(health.success).toBe(true);
      });
      await step("GET / serves the Admin UI index", async () => {
        const index = await fetch(`${instance.url}/`);
        expect(index.status).toBe(200);
        expect(await index.text()).toContain('<div id="app"></div>');
      });
      await step(
        "GET /api/v1/openapi.json is the OpenAPI document",
        async () => {
          const spec = await (
            await fetch(`${instance.url}/api/v1/openapi.json`)
          ).json();
          expect(spec.openapi).toMatch(/^3\./);
        },
      );
      await step("GET /api/docs/ serves Swagger UI", async () => {
        const docs = await fetch(`${instance.url}/api/docs/`);
        expect(docs.status).toBe(200);
      });
      await step(
        "The generated password signs in; the server is ready",
        async () => {
          expect(
            await passwordLogin(
              instance.url,
              "owner@dopbase.com",
              setup.password,
            ),
          ).toBe(200);
        },
      );
    } finally {
      await instance.stop();
    }
  },
);

test(
  "--no-web-ui serves the API but not the Admin UI",
  {
    tag: ["@smoke", "@server"],
    annotation: about(
      "A set-up instance started with `--no-web-ui` answers the API and returns no SPA at /.",
    ),
  },
  async () => {
    const instance = await Instance.create(app, "no-ui");
    try {
      await step("dopbase server setup --email owner@dopbase.com", async () => {
        await instance.setup();
      });
      await step("dopbase server start --no-web-ui", async () => {
        await instance.startForeground(["--no-web-ui"]);
      });
      await step("GET /api/v1/health answers success", async () => {
        const health = await fetch(`${instance.url}/api/v1/health`);
        expect(health.status).toBe(200);
      });
      await step("GET / does not serve the Admin UI", async () => {
        const index = await fetch(`${instance.url}/`);
        expect(await index.text()).not.toContain('<div id="app"></div>');
      });
    } finally {
      await instance.stop();
    }
  },
);

test(
  "a start with DOPBASE_ROOT_EMAIL sets the instance up once, and server status follows the server",
  {
    tag: ["@smoke", "@server"],
    annotation: about(
      "A fresh `server start` with DOPBASE_ROOT_EMAIL creates root and prints the generated password once, on stdout and never in the log on stderr. A second start prints no new password and the first one still signs in. `server status` reads running while the server is up and stopped, with exit 1, after it stops, and the data dir holds no log or pid file.",
    ),
  },
  async () => {
    test.setTimeout(60_000);
    const instance = await Instance.create(app, "root-email");
    const rootEmail = { DOPBASE_ROOT_EMAIL: "owner@dopbase.com" };
    try {
      const first = await step(
        "DOPBASE_ROOT_EMAIL=owner@dopbase.com dopbase server start on an empty data dir",
        async () => instance.serverStart(instance.listen, rootEmail),
      );
      const password = await step(
        "It prints the setup, the email and a generated password on stdout",
        async () => {
          await expect
            .poll(() => first.stdout())
            .toMatch(/^Password \(shown once\): \S{16,}$/m);
          expect(first.stdout()).toContain("Server setup complete.");
          expect(first.stdout()).toContain("Email: owner@dopbase.com");
          return first.stdout().match(/^Password \(shown once\): (\S+)$/m)![1]!;
        },
      );
      await step("The password signs in", async () => {
        expect(
          await passwordLogin(instance.url, "owner@dopbase.com", password),
        ).toBe(200);
      });
      const output = await step("Stop the first server", async () =>
        first.kill(),
      );
      await step(
        "The password was printed once and never reached stderr, where the log goes",
        async () => {
          expect(output.stdout.split("Password (shown once)")).toHaveLength(2);
          expect(output.stderr).toContain("Vault server started");
          expect(output.stderr).not.toContain(password);
          expect(output.stderr).not.toContain("Password (shown once)");
        },
      );

      const second = await step(
        "DOPBASE_ROOT_EMAIL=owner@dopbase.com dopbase server start again",
        async () => instance.startForeground([], rootEmail),
      );
      await step("The same password still signs in", async () => {
        expect(
          await passwordLogin(instance.url, "owner@dopbase.com", password),
        ).toBe(200);
      });
      const running = await step("dopbase --json server status", async () =>
        instance.cli(["--json", "server", "status"]).json(),
      );
      await step(
        "Status is running in the foreground, with the data dir and nothing else",
        async () => {
          expect(running).toEqual({
            status: "running",
            mode: "foreground",
            data_dir: instance.dataDir,
          });
        },
      );
      const human = await step("dopbase server status", async () =>
        instance.cli(["server", "status"]).stdout(),
      );
      await step("It reads Server: running and the data dir", async () => {
        expect(human).toBe(
          `Server:     running\nData:       ${instance.dataDir}`,
        );
      });
      await step(
        "The data dir holds no serve.log and no dopbase.pid",
        async () => {
          for (const name of ["serve.log", "dopbase.pid"]) {
            expect(existsSync(join(instance.dataDir, name)), name).toBe(false);
          }
        },
      );

      await step("Stop the second server", async () => {
        await second.halt();
      });
      await step("The second start printed no new password", async () => {
        const log = await second.log();
        expect(log).toContain("Vault server started");
        expect(log).not.toContain("Password (shown once)");
      });
      const after = await step("dopbase --json server status", async () =>
        instance.cli(["--json", "server", "status"]).fails(1),
      );
      await step("Status reports stopped and exits 1", async () => {
        expect(JSON.parse(after.stdout)).toEqual({
          status: "stopped",
          mode: null,
          data_dir: instance.dataDir,
        });
      });
      const stopped = await step("dopbase server status", async () =>
        instance.cli(["server", "status"]).fails(1),
      );
      await step("It reads Server: stopped and the data dir", async () => {
        expect(stopped.stdout.trim()).toBe(
          `Server:     stopped\nData:       ${instance.dataDir}`,
        );
      });
    } finally {
      await instance.stop();
    }
  },
);

test(
  "server setup takes listener options only with --web",
  {
    tag: "@server",
    annotation: about(
      "CLI setup starts no server, so `--port`, `--no-docs` and `--shutdown-grace-seconds` are refused without `--web`, and `--web` refuses `--json`; none of them creates the data dir.",
    ),
  },
  async () => {
    const instance = await Instance.create(app, "setup-flags");
    for (const flags of [
      ["--port", String(instance.port)],
      ["--no-docs"],
      ["--shutdown-grace-seconds", "5"],
    ]) {
      const refused = await step(
        `dopbase server setup --email owner@dopbase.com ${flags.join(" ")}`,
        async () =>
          instance
            .cli(["server", "setup", "--email", "owner@dopbase.com", ...flags])
            .fails(1),
      );
      await step("It says listener options need --web", async () => {
        expect(refused.stderr).toContain(
          "listener options require `dopbase server setup --web`",
        );
      });
    }
    const json = await step("dopbase --json server setup --web", async () =>
      instance.cli(["--json", "server", "setup", "--web"]).fails(1),
    );
    await step("It says --json can't be used with --web", async () => {
      expect(json.stderr).toContain(
        "--json cannot be used with `dopbase server setup --web`",
      );
    });
    await step("No data dir was created", async () => {
      expect(existsSync(instance.dataDir)).toBe(false);
    });
  },
);

test(
  "server setup --web serves the setup page with the email filled in",
  {
    tag: "@server",
    annotation: about(
      "`server setup --web --email` runs a setup server that prints a setup link carrying the token and the email, serves the Admin UI but no docs with `--no-docs`, and claiming root through it sets the instance up.",
    ),
  },
  async () => {
    test.setTimeout(60_000);
    const instance = await Instance.create(app, "setup-web");
    const abort = new AbortController();
    let seen!: (link: string) => void;
    const printed = new Promise<string>((done) => (seen = done));
    const run = app.cliRaw(
      [
        "--data-dir",
        instance.dataDir,
        "server",
        "setup",
        "--web",
        "--email",
        "owner@dopbase.com",
        "--no-docs",
        "--shutdown-grace-seconds",
        "2",
        ...instance.listen,
      ],
      {
        env: { ...instance.env, DOPBASE_ROOT_EMAIL: "" },
        signal: abort.signal,
        timeoutMs: 45_000,
        onStderr: (text) => {
          const link = text.match(/(http\S+\/setup\?token=\S+)\s/)?.[1];
          if (link) seen(link);
        },
      },
    );
    try {
      const link = await step(
        "dopbase server setup --web --email owner@dopbase.com --no-docs --shutdown-grace-seconds 2",
        async () =>
          Promise.race([
            printed,
            Promise.resolve(run).then((result): never => {
              throw new Error(
                `setup --web exited ${result.code} before printing a link:\n${result.stderr}`,
              );
            }),
          ]),
      );
      const url = new URL(link);
      await step("The link carries the setup token and the email", async () => {
        expect(url.origin).toBe(instance.url);
        expect(url.searchParams.get("token")).toMatch(/^setup_\S+/);
        expect(url.searchParams.get("email")).toBe("owner@dopbase.com");
      });
      await step("GET /api/v1/bootstrap/status asks for setup", async () => {
        const status = await (
          await fetch(`${instance.url}/api/v1/bootstrap/status`)
        ).json();
        expect(status.data.state).toBe("setupRequired");
      });
      await step(
        "GET / serves the Admin UI and /api/docs/ is off",
        async () => {
          const index = await fetch(`${instance.url}/`);
          expect(await index.text()).toContain('<div id="app"></div>');
          expect((await fetch(`${instance.url}/api/docs/`)).status).toBe(404);
        },
      );
      await step(
        "POST /api/v1/bootstrap/admin with the token claims root",
        async () => {
          const claim = await fetch(`${instance.url}/api/v1/bootstrap/admin`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              setupToken: url.searchParams.get("token"),
              email: "owner@dopbase.com",
              password: "fixture-password-123",
            }),
          });
          expect(claim.status).toBe(201);
        },
      );
    } finally {
      abort.abort();
      await run;
    }
    const again = await step(
      "dopbase server setup --email owner@dopbase.com after the web setup",
      async () =>
        instance
          .cli(["server", "setup", "--email", "owner@dopbase.com"])
          .fails(1),
    );
    await step("It refuses because the instance is set up", async () => {
      expect(again.stderr).toMatch(/already|initialized/i);
    });
  },
);

test(
  "server start reads --config from outside the data dir, and flags win over it",
  {
    tag: "@server",
    annotation: about(
      "A server.toml passed with `--config` sets the port, the public URL and docs; `--no-docs` turns the docs off for one run, and `--shutdown-grace-seconds` outside 1 to 300 is refused.",
    ),
  },
  async () => {
    test.setTimeout(90_000);
    const instance = await Instance.create(app, "config");
    const config = await writeTemp(
      app,
      "server.toml",
      [
        `port = ${instance.port}`,
        `public_url = "${instance.url}"`,
        "docs = true",
        "shutdown_grace_seconds = 5",
        "",
      ].join("\n"),
    );
    try {
      await step(
        "dopbase server setup --config server.toml --email owner@dopbase.com",
        async () => {
          const setup = await instance
            .cli([
              "--json",
              "server",
              "setup",
              "--config",
              config,
              "--email",
              "owner@dopbase.com",
            ])
            .json();
          expect(setup.initialized).toBe(true);
        },
      );
      const fromFile = await step(
        "dopbase server start --config server.toml",
        async () => instance.serverStart(["--config", config]),
      );
      await step(
        "It listens on the file's port and serves /api/docs/",
        async () => {
          const health = await fetch(`${instance.url}/api/v1/health`);
          expect(health.status).toBe(200);
          expect((await fetch(`${instance.url}/api/docs/`)).status).toBe(200);
        },
      );
      await step("The start banner shows the file's public URL", async () => {
        await expect
          .poll(() => fromFile.stderr())
          .toContain(`Public URL: ${instance.url}`);
      });
      await step("Stop the server", async () => {
        await fromFile.kill();
      });

      const noDocs = await step(
        "dopbase server start --config server.toml --no-docs",
        async () => instance.serverStart(["--config", config, "--no-docs"]),
      );
      await step(
        "The API answers but /api/docs/ is off for this run",
        async () => {
          expect((await fetch(`${instance.url}/api/v1/health`)).status).toBe(
            200,
          );
          expect((await fetch(`${instance.url}/api/docs/`)).status).toBe(404);
        },
      );
      await step("Stop the server", async () => {
        await noDocs.kill();
      });

      for (const seconds of ["0", "301"]) {
        const refused = await step(
          `dopbase server start --config server.toml --shutdown-grace-seconds ${seconds}`,
          async () =>
            instance
              .cli([
                "server",
                "start",
                "--config",
                config,
                "--shutdown-grace-seconds",
                seconds,
              ])
              .fails(1),
        );
        await step("It says the value must be 1 to 300", async () => {
          expect(refused.stderr).toContain(
            "shutdown_grace_seconds must be between 1 and 300",
          );
        });
      }
      await step(
        "dopbase server start --config server.toml --shutdown-grace-seconds 1 starts",
        async () => {
          await instance.serverStart([
            "--config",
            config,
            "--shutdown-grace-seconds",
            "1",
          ]);
        },
      );
    } finally {
      await instance.stop();
    }
  },
);

test(
  "settings that need RBAC warn at start when it is off",
  {
    tag: "@server",
    annotation: about(
      "DOPBASE_RBAC_ROLES and DOPBASE_RBAC_MAX_USERS do nothing without DOPBASE_RBAC, so the server says so when it starts and keeps custom roles off (403 FEATURE_DISABLED).",
    ),
  },
  async () => {
    const server = await step(
      "Start with DOPBASE_RBAC_ROLES=true and DOPBASE_RBAC_MAX_USERS=2, without DOPBASE_RBAC",
      async () =>
        startServer({
          env: { DOPBASE_RBAC_ROLES: "true", DOPBASE_RBAC_MAX_USERS: "2" },
        }),
    );
    try {
      await step("The start output warns about both settings", async () => {
        const log = await server.log();
        expect(log).toContain(
          "DOPBASE_RBAC_ROLES is on but DOPBASE_RBAC is off, so custom roles stay off.",
        );
        expect(log).toContain(
          "DOPBASE_RBAC_MAX_USERS is set but DOPBASE_RBAC is off, so it does nothing.",
        );
      });
      await step("POST /roles is 403 FEATURE_DISABLED", async () => {
        const api = await ApiClient.signIn(server.url, ROOT);
        const result = await api.post("/roles", {
          name: "Releaser",
          description: "Ships releases.",
          maxLevel: "write",
          capabilities: ["audit.read", "tokens.personal"],
        });
        expect(result.status).toBe(403);
        expect(Object.keys(result.body?.error ?? {})).toContain(
          "FEATURE_DISABLED",
        );
        await api.dispose();
      });
    } finally {
      await server.stop();
    }
  },
);
