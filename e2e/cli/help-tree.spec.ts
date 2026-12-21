import { existsSync, readFileSync } from "node:fs";
import { about, expect, step, test, useServer } from "../harness/index.ts";
import { runCli } from "../harness/server.ts";
import { Instance } from "./support.ts";

const app = useServer();
const pkg = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
) as { version: string };

// The commands listed under "Commands:" in a help page.
function subcommands(help: string): string[] {
  const names: string[] = [];
  let inCommands = false;
  for (const line of help.split("\n")) {
    if (line === "Commands:") {
      inCommands = true;
      continue;
    }
    if (!inCommands) continue;
    if (line.trim() === "") break;
    const name = line.match(/^ {2}([a-z][a-z0-9-]*)\s/)?.[1];
    if (name) names.push(name);
  }
  return names;
}

test(
  "every command in the help tree parses",
  {
    tag: "@smoke",
    annotation: about(
      "Walks `dopbase --help` and `dopbase help <command>` down to every leaf and fails on any command path that errors.",
    ),
  },
  async () => {
    // runCli, not app.cli: asking for help is not a test of the command, so
    // the walk must not count toward coverage.
    const visited: string[] = [];
    const failures: string[] = [];
    const walk = async (path: string[]): Promise<void> => {
      const help = await runCli([...path, "--help"]);
      const viaHelp = await runCli(["help", ...path]);
      visited.push(path.join(" ") || "(root)");
      if (help.code !== 0) failures.push(`dopbase ${path.join(" ")} --help`);
      if (viaHelp.code !== 0) failures.push(`dopbase help ${path.join(" ")}`);
      for (const name of subcommands(help.stdout)) {
        if (name === "help") {
          const nested = await runCli(["help", ...path, "help"]);
          if (nested.code !== 0)
            failures.push(`dopbase help ${path.join(" ")} help`);
          continue;
        }
        await walk([...path, name]);
      }
    };

    await step(
      "dopbase --help, then dopbase <command> --help and dopbase help <command> for every command",
      async () => {
        await walk([]);
      },
    );
    await step("Every help page exits 0", async () => {
      await test.info().attach("command paths", {
        body: visited.join("\n"),
        contentType: "text/plain",
      });
      expect(failures).toEqual([]);
    });
    await step(
      "The walk reaches the leaf commands, e.g. secret rollback and token personal revoke",
      async () => {
        expect(visited.length).toBeGreaterThan(50);
        expect(visited).toContain("secret rollback");
        expect(visited).toContain("token personal revoke");
        expect(visited).toContain("server status");
      },
    );
  },
);

test(
  "prints the release version",
  {
    tag: "@smoke",
    annotation: about(
      "`dopbase --version` and `-V` print v plus the version in package.json.",
    ),
  },
  async () => {
    await step("dopbase --version prints v" + pkg.version, async () => {
      expect(await app.cliRaw(["--version"]).stdout()).toBe(`v${pkg.version}`);
    });
    await step("dopbase -V prints the same", async () => {
      expect(await app.cliRaw(["-V"]).stdout()).toBe(`v${pkg.version}`);
    });
  },
);

test(
  "the removed background server commands exit 1 with a notice",
  {
    tag: "@smoke",
    annotation: about(
      "`server start --background`, `server stop`, `server restart` and `server logs` went away with the background server. Each still takes its old flags, exits 1 with a notice (`Info:` on stderr, or JSON on stdout with `--json`) and creates no data dir, and the help no longer lists them.",
    ),
  },
  async () => {
    const instance = await Instance.create(app, "removed");
    const background = await step(
      "dopbase server start --background",
      async () =>
        instance
          .cli(["server", "start", "--background", ...instance.listen])
          .fails(1),
    );
    await step(
      "The notice on stderr says no server was started, and stdout is empty",
      async () => {
        expect(background.stderr).toMatch(
          /^Info: Vault no longer runs the server in the background\./,
        );
        expect(background.stderr.trimEnd()).toMatch(/No server was started\.$/);
        expect(background.stdout).toBe("");
      },
    );
    const stop = await step("dopbase server stop --timeout 30", async () =>
      instance.cli(["server", "stop", "--timeout", "30"]).fails(1),
    );
    await step("The notice says no server was stopped", async () => {
      expect(stop.stderr).toMatch(
        /^Info: `dopbase server stop` was removed with the background server\./,
      );
      expect(stop.stderr.trimEnd()).toMatch(/No server was stopped\.$/);
      expect(stop.stdout).toBe("");
    });

    const restart = await step("dopbase --json server restart", async () =>
      instance.cli(["--json", "server", "restart"]).fails(1),
    );
    await step(
      "The JSON on stdout says COMMAND_REPLACED by dopbase server start",
      async () => {
        const body = JSON.parse(restart.stdout);
        expect(body.success).toBe(false);
        expect(body.info.code).toBe("COMMAND_REPLACED");
        expect(body.info.replacement).toBe("dopbase server start");
        expect(body.info.message).toMatch(
          /^`dopbase server restart` was removed with the background server\./,
        );
        expect(body.info.message).toMatch(/No server was restarted\.$/);
        expect(restart.stderr).toBe("");
      },
    );
    const logs = await step(
      "dopbase --json server logs --lines 50 --watch --clean",
      async () =>
        instance
          .cli([
            "--json",
            "server",
            "logs",
            "--lines",
            "50",
            "--watch",
            "--clean",
          ])
          .fails(1),
    );
    await step(
      "The JSON says COMMAND_REMOVED and names no replacement",
      async () => {
        const body = JSON.parse(logs.stdout);
        expect(body.success).toBe(false);
        expect(body.info.code).toBe("COMMAND_REMOVED");
        expect(body.info).not.toHaveProperty("replacement");
        expect(body.info.message).toMatch(
          /^`dopbase server logs` was removed with the background server\./,
        );
        expect(logs.stderr).toBe("");
      },
    );
    await step("None of them created the data dir", async () => {
      expect(existsSync(instance.dataDir)).toBe(false);
    });

    // runCli, like the walk above: reading help is not a test of the command.
    await step(
      "dopbase server --help lists only setup, start and status",
      async () => {
        const help = await runCli(["server", "--help"]);
        expect(subcommands(help.stdout)).toEqual([
          "setup",
          "start",
          "status",
          "help",
        ]);
      },
    );
    await step(
      "dopbase server start --help has no --background, and dopbase --help no server stop or restart",
      async () => {
        const start = await runCli(["server", "start", "--help"]);
        expect(start.code).toBe(0);
        expect(start.stdout).not.toContain("--background");
        const top = await runCli(["--help"]);
        expect(top.code).toBe(0);
        expect(top.stdout).toContain("Ctrl+C stops it");
        expect(top.stdout).not.toMatch(/server (stop|restart)/);
      },
    );
  },
);

test(
  "an unknown command fails with a usage error",
  {
    tag: "@smoke",
    annotation: about(
      "A command that doesn't exist exits 2 with a usage error that names it.",
    ),
  },
  async () => {
    const result = await step("dopbase secrets list", async () =>
      app.cliRaw(["secrets", "list"]).fails(2),
    );
    await step("The error names the unknown subcommand", async () => {
      expect(result.stderr).toContain("unrecognized subcommand 'secrets'");
    });
  },
);
