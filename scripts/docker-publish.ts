// Builds docker/Dockerfile for linux/amd64 and linux/arm64 and pushes it to
// Docker Hub as <version> and latest. Run `docker login` first.
//
//   bun run publish:docker [-- --dry-run] [-- --version <X.Y.Z>]
//   bun run publish:docker -- --from-source [--dry-run]
//
// The version defaults to the one in package.json. The image takes the
// binary from the GitHub release, so publish that release first. The script
// refuses to push when:
//
//   - the version isn't X.Y.Z
//   - Docker Hub already has that tag
//   - Docker Hub has a version tag that is the same or newer
//   - the GitHub release for the version has no checksums.txt yet
//   - the image built for this machine doesn't report v<version>
//
// --from-source compiles this checkout instead (DOPBASE_SOURCE=source in
// docker/Dockerfile), for when the GitHub release can't be downloaded. It
// skips the GitHub check and only takes the version in package.json, since
// that is what it builds.
//
// --dry-run runs every check and the local build, then stops before the push.
// DOPBASE_IMAGE and DOPBASE_DOCKER_BUILDER override the image name
// (dopbase/dopbase) and the buildx builder (dopbase-multiarch).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const DOCKERFILE = join(ROOT, "docker/Dockerfile");
const IMAGE = process.env.DOPBASE_IMAGE ?? "dopbase/dopbase";
const BUILDER = process.env.DOPBASE_DOCKER_BUILDER ?? "dopbase-multiarch";
const PLATFORMS = ["linux/amd64", "linux/arm64"];
const RELEASES = "https://github.com/dophq/dopbase/releases/download";

type Version = [number, number, number];
type Source = "release" | "source";

// The arguments every build shares. The context is the repository root; a
// release build reads nothing from it.
function buildArgs(version: string, source: Source): string[] {
  return [
    "--build-arg",
    `DOPBASE_VERSION=${version}`,
    "--build-arg",
    `DOPBASE_SOURCE=${source}`,
    "--file",
    DOCKERFILE,
  ];
}

function fail(message: string): never {
  console.error(`\nNot published: ${message}`);
  process.exit(1);
}

function step(message: string) {
  console.log(`\n==> ${message}`);
}

function parseVersion(value: string): Version | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function compare(a: Version, b: Version): number {
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}

function docker(args: string[]) {
  const result = spawnSync("docker", args, { cwd: ROOT, stdio: "inherit" });
  if (result.error) fail(`cannot run docker: ${result.error.message}`);
  if (result.status !== 0) fail(`docker ${args[0]} ${args[1] ?? ""} failed.`);
}

function dockerOutput(args: string[]): string {
  const result = spawnSync("docker", args, {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) fail(`cannot run docker: ${result.error.message}`);
  if (result.status !== 0) {
    fail(
      `docker ${args.join(" ")} failed:\n${result.stderr.toString().trim()}`,
    );
  }
  return result.stdout.toString().trim();
}

function packageVersion(): string {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  return String(pkg.version);
}

function git(args: string[]): string {
  const result = spawnSync("git", args, {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "ignore"],
  });
  return result.status === 0 ? result.stdout.toString().trim() : "";
}

function readArgs(): { version: string; dryRun: boolean; fromSource: boolean } {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  let version: string | undefined;
  let dryRun = false;
  let fromSource = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--from-source") fromSource = true;
    else if (arg === "--version") version = args[++index];
    else if (arg.startsWith("--version=")) version = arg.slice(10);
    else fail(`unknown option ${arg}`);
  }
  return { version: version ?? packageVersion(), dryRun, fromSource };
}

// Every tag in the repository, following Docker Hub's pages. Any answer we
// can't read stops the publish rather than counting as "no tags".
async function hubTags(): Promise<string[]> {
  const [namespace, repository] = IMAGE.split("/");
  if (!namespace || !repository) fail(`${IMAGE} isn't a namespace/name image.`);
  const tags: string[] = [];
  let url: string | null =
    `https://hub.docker.com/v2/namespaces/${namespace}/repositories/${repository}/tags?page_size=100`;
  while (url) {
    let response: Response;
    try {
      response = await fetch(url);
    } catch (error) {
      fail(`couldn't reach Docker Hub: ${(error as Error).message}`);
    }
    if (!response.ok) {
      fail(`Docker Hub answered ${response.status} for the ${IMAGE} tags.`);
    }
    const page = (await response.json()) as {
      next?: string | null;
      results?: { name?: string }[];
    };
    if (!Array.isArray(page.results)) {
      fail("Docker Hub sent a tag list this script can't read.");
    }
    for (const result of page.results) {
      if (typeof result.name === "string") tags.push(result.name);
    }
    url = page.next ?? null;
  }
  return tags;
}

async function checkHub(version: string, parsed: Version) {
  const tags = await hubTags();
  if (tags.includes(version)) {
    fail(`${IMAGE}:${version} is already on Docker Hub.`);
  }
  const newer = tags
    .map((tag) => ({ tag, parsed: parseVersion(tag) }))
    .filter((entry): entry is { tag: string; parsed: Version } =>
      Boolean(entry.parsed),
    )
    .filter((entry) => compare(entry.parsed, parsed) >= 0)
    .map((entry) => entry.tag);
  if (newer.length > 0) {
    fail(
      `${version} isn't the latest version. Docker Hub already has ${newer.join(", ")}.`,
    );
  }
  const versions = tags.filter((tag) => parseVersion(tag));
  console.log(
    `Docker Hub has ${versions.length ? versions.join(", ") : "no version tags"}. ${version} is newer.`,
  );
}

async function checkRelease(version: string) {
  const url = `${RELEASES}/${version}/checksums.txt`;
  let response: Response;
  try {
    response = await fetch(url);
  } catch (error) {
    fail(`couldn't reach GitHub: ${(error as Error).message}`);
  }
  if (!response.ok) {
    fail(
      `the GitHub release ${version} isn't published (${url} answered ${response.status}). Merge, tag and wait for the Release workflow first.`,
    );
  }
  console.log(`GitHub release ${version} is published.`);
}

function nativePlatform(): string {
  const arch = dockerOutput(["version", "--format", "{{.Server.Arch}}"]);
  if (arch === "amd64" || arch === "x86_64") return "linux/amd64";
  if (arch === "arm64" || arch === "aarch64") return "linux/arm64";
  fail(`the Docker server runs on ${arch}, which this image isn't built for.`);
}

function ensureBuilder() {
  const found = spawnSync("docker", ["buildx", "inspect", BUILDER], {
    stdio: "ignore",
  });
  if (found.status !== 0) {
    docker([
      "buildx",
      "create",
      "--name",
      BUILDER,
      "--driver",
      "docker-container",
    ]);
  }
  docker(["buildx", "inspect", BUILDER, "--bootstrap"]);
}

function checkLocalImage(version: string, source: Source) {
  const platform = nativePlatform();
  const tag = `dopbase-publish-check:${version}`;
  docker([
    "buildx",
    "build",
    "--builder",
    BUILDER,
    "--pull",
    "--platform",
    platform,
    ...buildArgs(version, source),
    "--tag",
    tag,
    "--load",
    ROOT,
  ]);
  const reported = dockerOutput(["run", "--rm", tag, "--version"]);
  spawnSync("docker", ["image", "rm", tag], { stdio: "ignore" });
  if (reported !== `v${version}`) {
    fail(`the ${platform} image reports ${reported}, not v${version}.`);
  }
  console.log(`The ${platform} image reports ${reported}.`);
}

function checkPushed(version: string) {
  const digest = (tag: string) =>
    dockerOutput([
      "buildx",
      "imagetools",
      "inspect",
      `${IMAGE}:${tag}`,
      "--format",
      "{{.Manifest.Digest}}",
    ]);
  const versionDigest = digest(version);
  const latestDigest = digest("latest");
  if (versionDigest !== latestDigest) {
    fail(
      `pushed, but ${IMAGE}:latest (${latestDigest}) doesn't match ${IMAGE}:${version} (${versionDigest}).`,
    );
  }
  const manifest = JSON.parse(
    dockerOutput([
      "buildx",
      "imagetools",
      "inspect",
      `${IMAGE}:${version}`,
      "--format",
      "{{json .Manifest}}",
    ]),
  ) as { manifests?: { platform?: { os?: string; architecture?: string } }[] };
  const platforms = new Set(
    (manifest.manifests ?? []).map(
      (entry) => `${entry.platform?.os}/${entry.platform?.architecture}`,
    ),
  );
  const missing = PLATFORMS.filter((platform) => !platforms.has(platform));
  if (missing.length > 0) {
    fail(`pushed, but ${IMAGE}:${version} has no ${missing.join(", ")} image.`);
  }
  console.log(`${IMAGE}:${version} and latest point at ${versionDigest}.`);
}

const { version, dryRun, fromSource } = readArgs();
const parsed = parseVersion(version);
if (!parsed) fail(`${version} isn't a version like 1.2.3.`);
const source: Source = fromSource ? "source" : "release";
if (fromSource && version !== packageVersion()) {
  fail(
    `--from-source builds this checkout, which is ${packageVersion()}, not ${version}.`,
  );
}

step(`Checking Docker Hub tags for ${IMAGE}`);
await checkHub(version, parsed);

if (fromSource) {
  const commit = git(["rev-parse", "--short", "HEAD"]) || "unknown";
  const dirty = git(["status", "--porcelain"])
    ? " with uncommitted changes"
    : "";
  console.log(
    `\nBuilding from this checkout (${git(["branch", "--show-current"]) || "detached"} at ${commit}${dirty}), not from the GitHub release.`,
  );
} else {
  step(`Checking the GitHub release ${version}`);
  await checkRelease(version);
}

step(`Preparing the ${BUILDER} builder`);
ensureBuilder();

step(`Building for this machine and checking the version`);
checkLocalImage(version, source);

if (dryRun) {
  console.log(
    `\nDry run: every check passed. Leave out --dry-run to push ${IMAGE}:${version} and ${IMAGE}:latest for ${PLATFORMS.join(" and ")}.`,
  );
  process.exit(0);
}

step("Checking Docker Hub again before the push");
await checkHub(version, parsed);

step(`Building ${PLATFORMS.join(", ")} and pushing ${version} and latest`);
docker([
  "buildx",
  "build",
  "--builder",
  BUILDER,
  "--pull",
  "--platform",
  PLATFORMS.join(","),
  ...buildArgs(version, source),
  "--tag",
  `${IMAGE}:${version}`,
  "--tag",
  `${IMAGE}:latest`,
  "--push",
  ROOT,
]);

step("Checking the pushed tags");
checkPushed(version);

console.log(
  `\nPublished ${IMAGE}:${version} and ${IMAGE}:latest. The Release workflow updates the Docker Hub description; after a push by hand, paste docker/DOCKERHUB.md on the repository page if it changed.`,
);
