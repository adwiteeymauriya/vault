// Run against a disposable Docker engine. Doco-CD needs access to that engine
// to deploy the synthetic Compose fixture. No credentials leave the fixture.
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ROOT_EMAIL, ROOT_PASSWORD, startServer } from "../harness/server.ts";

const image = "ghcr.io/kimdre/doco-cd:0.142.0";
const name = "vault-doco-" + randomBytes(4).toString("hex");
const doco = name + "-controller";
const app = name + "-app";

function command(
  exe: string,
  args: string[],
  cwd?: string,
  allowFailure = false,
) {
  const result = Bun.spawnSync([exe, ...args], { cwd });
  if (result.exitCode !== 0 && !allowFailure) {
    throw new Error(`${exe} ${args[0]} failed: ${result.stderr.toString()}`);
  }
  return result.stdout.toString().trim();
}

if (
  !command(
    "docker",
    ["image", "inspect", image, "--format", "{{.Id}}"],
    undefined,
    true,
  )
) {
  command("docker", ["pull", image]);
}
const server = await startServer({ env: { DOPBASE_OPENBAO: "true" } });

let rootSession = "";
async function api(method: string, path: string, body: object) {
  const response = await fetch(server.url + "/api/v1" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(rootSession ? { Authorization: `Bearer ${rootSession}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw new Error(`${method} ${path}: HTTP ${response.status}`);
  return ((await response.json()) as { data: Record<string, string> }).data;
}

try {
  rootSession = (
    await api("POST", "/auth/login", {
      email: ROOT_EMAIL,
      password: ROOT_PASSWORD,
      sessionKind: "cli",
    })
  ).token!;
  await api("POST", "/projects", { name: "sample" });
  const env = await api("POST", "/projects/sample/environments", {
    name: "prod",
  });
  await api("PUT", `/environments/${env.id}/secrets/ROOT_KEY`, {
    value: "synthetic-root",
  });
  const folder = await api("POST", `/environments/${env.id}/folders`, {
    op: "create",
    path: "/database",
  });
  await api("PUT", `/environments/${folder.id}/secrets/PASSWORD`, {
    value: "synthetic-password",
  });
  const runner = await api("POST", `/environments/${env.id}/tokens`, {
    name: "doco",
    role: "runner",
    expiresIn: "1h",
  });
  const runnerInfo = runner as unknown as {
    token: { id: string };
    plaintextToken: string;
  };
  await api("POST", `/environments/${env.id}/folders`, {
    op: "access",
    path: "/database",
    subject: `runner:${runnerInfo.token.id}`,
    level: "read",
  });

  const repo = join(server.root, "fixture");
  const tokens = join(server.root, "tokens");
  const data = join(server.root, "doco-data");
  await mkdir(data);
  await mkdir(repo);
  await mkdir(tokens, { mode: 0o700 });
  await writeFile(join(tokens, "token"), runnerInfo.plaintextToken + "\n", {
    mode: 0o600,
  });
  await Bun.write(
    join(repo, ".doco-cd.yml"),
    `name: ${name}
external_secrets:
  INDIVIDUAL: kv:secret:sample/prod/database:PASSWORD
external_secrets_paths:
  - path: kv:secret:sample/prod/database
    prefix: BULK_
  - path: kv:secret:sample/prod
    prefix: TREE_
    recursive: true
`,
  );
  await Bun.write(
    join(repo, "compose.yml"),
    `services:
  app:
    container_name: ${app}
    image: alpine:3.22
    command: ["sleep", "600"]
    environment:
      INDIVIDUAL: "\${INDIVIDUAL:?}"
      BULK_PASSWORD: "\${BULK_PASSWORD:?}"
      TREE_ROOT_KEY: "\${TREE_ROOT_KEY:?}"
      TREE_DATABASE_PASSWORD: "\${TREE_DATABASE_PASSWORD:?}"
`,
  );

  command("git", ["init", "--initial-branch=main"], repo);
  command("git", ["add", ".doco-cd.yml", "compose.yml"], repo);
  command(
    "git",
    [
      "-c",
      "user.name=Vault smoke test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-m",
      "Add fixture",
    ],
    repo,
  );

  const linux = process.platform === "linux";
  const site = linux
    ? server.url
    : `http://host.docker.internal:${server.port}`;
  command("docker", [
    "run",
    "-d",
    "--name",
    doco,
    ...(linux ? ["--network", "host"] : []),
    "-v",
    "/var/run/docker.sock:/var/run/docker.sock",
    "-v",
    `${data}:/data`,
    "-v",
    `${repo}:/fixture:ro`,
    "-v",
    `${tokens}:/run/vault:ro`,
    "-e",
    "SECRET_PROVIDER=openbao",
    "-e",
    `SECRET_PROVIDER_SITE_URL=${site}`,
    "-e",
    "SECRET_PROVIDER_ACCESS_TOKEN_FILE=/run/vault/token",
    "-e",
    `POLL_CONFIG=- url: file:///fixture\n  run_once: true\n`,
    image,
  ]);
  for (let attempt = 0; attempt < 60; attempt++) {
    if (
      command("docker", ["inspect", "--format", "{{.State.Status}}", doco]) ===
      "exited"
    ) {
      throw new Error("Doco-CD exited before deploying the fixture");
    }
    const ready = command(
      "docker",
      ["inspect", "--format", "{{.State.Running}}", app],
      undefined,
      true,
    );
    if (ready === "true") {
      const values = command("docker", [
        "exec",
        app,
        "printenv",
        "INDIVIDUAL",
        "BULK_PASSWORD",
        "TREE_ROOT_KEY",
        "TREE_DATABASE_PASSWORD",
      ]);
      if (
        values !==
        "synthetic-password\nsynthetic-password\nsynthetic-root\nsynthetic-password"
      ) {
        throw new Error(
          "Deployed Compose environment did not match the Vault fixture",
        );
      }
      console.log(
        "Official Doco-CD deployed Compose with individual, bulk and recursive Vault values.",
      );
      break;
    }
    if (attempt === 59)
      throw new Error("Timed out waiting for the fixture deployment");
    await Bun.sleep(1000);
  }
} catch (error) {
  console.error(command("docker", ["logs", doco], undefined, true));
  throw error;
} finally {
  command("docker", ["rm", "-f", "-v", doco, app], undefined, true);
  const networks = command("docker", [
    "network",
    "ls",
    "--filter",
    `label=com.docker.compose.project=${name}`,
    "--format",
    "{{.ID}}",
  ]);
  for (const id of networks.split("\n").filter(Boolean))
    command("docker", ["network", "rm", id], undefined, true);
  await server.stop();
}
