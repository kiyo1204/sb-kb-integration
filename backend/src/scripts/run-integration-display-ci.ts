import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyMockTestUrl } from "./mock-db.js";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const backend = join(root, "backend");
const frontend = join(root, "frontend");
const baseline = "c15903a745f775221cf2dafd25395ba1304008f5";
const mockName = /^stage1_mock_19h_(settings|matrix|exports)_[a-f0-9]{12}$/;
const hexId = /^[0-9a-f]{64}$/;
const manifests = join(root, ".local", "mock-reset");

type Manifest = { version: number; name: string; containerId: string; nonce: string };
type Container = {
  Id: string;
  Name: string;
  Config: { Image: string; Labels: Record<string, string>; Env: string[] };
  HostConfig: { Binds: unknown[] | null; Mounts?: unknown[] };
  Mounts: Array<{ Type: string; Destination: string; Name: string }>;
  NetworkSettings: { Ports: Record<string, Array<{ HostIp: string; HostPort: string }> | null> };
};

function docker(args: string[]): string {
  try {
    return execFileSync("docker", args, {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30000,
    }).trim();
  } catch {
    throw new Error("Docker could not verify or remove the dedicated integration-display test target.");
  }
}

function manifestPath(name: string): string {
  assert.ok(mockName.test(name), "Invalid integration-display mock name.");
  return join(manifests, name + ".json");
}

function inspectOwnedMock(name: string): Container {
  const m = JSON.parse(readFileSync(manifestPath(name), "utf8")) as Manifest;
  assert.ok(m.version === 1 && m.name === name && hexId.test(m.containerId) && hexId.test(m.nonce),
    "Invalid integration-display mock manifest.");
  const [c] = JSON.parse(docker(["inspect", m.containerId])) as Container[];
  const [mount] = c?.Mounts ?? [];
  // Validate using booleans so a failure cannot print Docker environment values.
  assert.ok(c?.Id === m.containerId && c.Name === "/" + name &&
    c.Config.Image === "postgres:17-alpine" &&
    c.Config.Labels?.["stage1.purpose"] === "isolated-mock-reset" &&
    c.Config.Labels?.["stage1.nonce"] === m.nonce &&
    !c.HostConfig.Binds?.length && !c.HostConfig.Mounts?.length &&
    c.Mounts.length === 1 && mount?.Type === "volume" &&
    mount.Destination === "/var/lib/postgresql/data" && hexId.test(mount.Name),
  "The integration-display container or its anonymous volume is not owned by this test.");
  return c;
}

async function databaseUrl(name: string): Promise<string> {
  const c = inspectOwnedMock(name);
  const ports = c.NetworkSettings.Ports["5432/tcp"];
  assert.ok(ports?.length === 1 && ports[0].HostIp === "127.0.0.1" && /^\d{1,5}$/.test(ports[0].HostPort),
    "The dedicated database must publish a single loopback port.");
  const password = c.Config.Env.find((entry) => entry.startsWith("POSTGRES_PASSWORD="))?.slice(18);
  assert.ok(password && hexId.test(password) &&
    c.Config.Env.includes("POSTGRES_DB=" + name) && c.Config.Env.includes("POSTGRES_USER=stage1mock"),
  "Unexpected identity for the dedicated database.");
  const url = "postgres://stage1mock:" + password + "@127.0.0.1:" + ports[0].HostPort + "/" + name;
  await verifyMockTestUrl(url);
  return url;
}

function cleanup(name: string): void {
  const manifest = manifestPath(name);
  if (!existsSync(manifest)) {
    const names = docker(["ps", "-a", "--format", "{{.Names}}"]).split(/\r?\n/);
    assert.ok(!names.includes(name), "The test container exists without its ownership manifest.");
    return;
  }
  const c = inspectOwnedMock(name);
  docker(["rm", "--force", "--volumes", c.Id]);
  const ids = docker(["ps", "-a", "--no-trunc", "--format", "{{.ID}}"]).split(/\r?\n/);
  const volumes = docker(["volume", "ls", "--format", "{{.Name}}"]).split(/\r?\n/);
  assert.ok(!ids.includes(c.Id) && !volumes.includes(c.Mounts[0].Name),
    "The dedicated container or its anonymous volume still exists.");
  unlinkSync(manifest);
}

function redact(log: string): string {
  return log.replace(/\bpostgres(?:ql)?:\/\/[^\s"'<>]+/gi, "[mock database URL]")
    .replace(/\bmock-only-[a-z0-9_-]+/gi, "[mock researcher code]")
    .replace(/\b[0-9a-f]{64}\b/gi, "[mock identity or credential]")
    .replace(/(["']?(?:issuedCode|accessCode|authorization|password|token)["']?\s*[:=]\s*)["']?[^"'\s,}]+["']?/gi,
      "$1[redacted]");
}

async function run(output: string, owned: string, temporary: string) {
  const npm = process.env.npm_execpath;
  assert.ok(npm && isAbsolute(npm), "Start the dedicated job with npm run.");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TEMP: temporary, TMP: temporary, TMPDIR: temporary,
    BROWSER_CHANNEL: process.env.BROWSER_CHANNEL ?? "chromium",
    API_PROXY_TARGET: "http://127.0.0.1:1",
  };
  const summary: Array<{ step: string; result: string; elapsedMs: number }> = [];
  const started = performance.now();

  async function timed(step: string, work: () => unknown) {
    const start = performance.now();
    let result = "failure";
    try {
      await work();
      result = "success";
    } finally {
      const elapsedMs = Math.round(performance.now() - start);
      summary.push({ step, result, elapsedMs });
      writeFileSync(join(output, "summary.json"),
        JSON.stringify({ elapsedMs: Math.round(performance.now() - started), steps: summary }, null, 2) + "\n");
      console.log(step + ": " + result + " (" + elapsedMs + " ms)");
    }
  }

  function command(label: string, cwd: string, file: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
    const result = spawnSync(file, args, {
      cwd, env: { ...env, ...extra },
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 8 * 1024 * 1024,
    });
    writeFileSync(join(output, label + ".log"), redact((result.stdout ?? "") + (result.stderr ?? "")),
      { flag: "wx", mode: 0o600 });
    assert.ok(result.status === 0, label + " failed. See the test log in the dedicated output directory.");
  }

  function npmRun(label: string, cwd: string, args: string[]) {
    command(label, cwd, process.execPath, [npm!, ...args]);
  }

  async function withMock(kind: "settings" | "matrix" | "exports", work: (testEnv: NodeJS.ProcessEnv, name: string) => unknown) {
    const name = "stage1_mock_19h_" + kind + "_" + randomBytes(6).toString("hex");
    writeFileSync(join(owned, name), "", { flag: "wx" });
    try {
      await timed(kind + "-database-create", () =>
        npmRun(kind + "-database-create", backend, ["run", "db:mock", "--", "create", "--name", name, "--mock-data-only"]));
      if (kind === "matrix") {
        await timed(kind + "-migrate", () =>
          npmRun(kind + "-migrate", backend, ["run", "db:mock", "--", "migrate", "--name", name]));
      }
      const testEnv = {
        DATABASE_URL: await databaseUrl(name),
        RESEARCHER_API_TOKEN: "mock-only-" + randomBytes(32).toString("hex"),
      };
      await timed(kind + "-regression", () => work(testEnv, name));
    } finally {
      await timed(kind + "-cleanup", () => cleanup(name));
    }
  }

  await timed("backend-build", () => npmRun("backend-build", backend, ["run", "build"]));
  await timed("frontend-build", () => npmRun("frontend-build", frontend, ["run", "build"]));

  await timed("color-policy", () => command("color-policy", frontend, process.execPath,
    ["--import", "tsx", "scripts/verify-integration-node-color-policy.ts"]));
  await timed("kit-browser", () => command("kit-browser", frontend, process.execPath,
    ["--import", "tsx", "scripts/verify-integration-kit-display-browser.ts"],
    { INTEGRATION_KIT_DISPLAY_OUTPUT: join(output, "kit-browser") }));

  await withMock("settings", (testEnv) => command("settings", backend, process.execPath,
    ["--import", "tsx", "src/scripts/verify-integration-display-settings.ts"],
    { ...testEnv, INTEGRATION_DISPLAY_TEST_OUTPUT: join(output, "settings") }));
  await withMock("matrix", (testEnv) => command("matrix", backend, process.execPath,
    ["--import", "tsx", "src/scripts/verify-integration-node-color.ts"],
    { ...testEnv, NODE_COLOR_OUTPUT: join(output, "matrix"),
      STAGE1_EXPORT_CACHE_ROOT: join(output, "matrix-cache") }));

  const archive = join(output, "baseline.tar");
  const baselineRoot = join(output, "baseline");
  const baselineBackend = join(baselineRoot, "backend");
  await timed("baseline-extract", () => {
    mkdirSync(baselineRoot);
    command("baseline-archive", root, "git", ["archive", "--format=tar", "-o", archive, baseline, "backend"]);
    command("baseline-extract", baselineRoot, "tar", ["-xf", archive]);
    unlinkSync(archive);
  });
  await timed("baseline-dependencies", () =>
    npmRun("baseline-dependencies", baselineBackend, ["ci", "--no-audit", "--no-fund"]));
  // The historical API reads the same artificial DB as the candidate.
  // Use the current mock guard and its dependencies so both APIs validate
  // the deletion schemas and researcher_access. Keep the archived application,
  // migrations and all export assertions unchanged.
  for (const file of [
    "run-deletion-mock-contract.ts",
    "mock-db.ts",
    "research-suite-mock-target.ts",
    "research-event-suite-plan.ts",
  ]) {
    copyFileSync(join(backend, "src/scripts", file), join(baselineBackend, "src/scripts", file));
  }
  await timed("baseline-build", () => npmRun("baseline-build", baselineBackend, ["run", "build"]));

  await withMock("exports", (testEnv, name) => {
    const baselineManifest = join(baselineRoot, ".local", "mock-reset", name + ".json");
    mkdirSync(dirname(baselineManifest), { recursive: true, mode: 0o700 });
    copyFileSync(manifestPath(name), baselineManifest);
    try {
      command("exports", backend, process.execPath,
        ["--import", "tsx", "src/scripts/verify-display-settings-research-export.ts"],
        { ...testEnv, DISPLAY_EXPORT_TEST_OUTPUT: join(output, "exports"),
          DISPLAY_EXPORT_BASELINE_BACKEND: baselineBackend });
    } finally {
      unlinkSync(baselineManifest);
    }
  });
}

const output = process.env.INTEGRATION_DISPLAY_CI_OUTPUT;
assert.ok(output && isAbsolute(output), "Set INTEGRATION_DISPLAY_CI_OUTPUT to a new absolute directory.");
assert.ok(process.env.NODE_ENV === "development" && process.env.STAGE1_MOCK_DATA === "ONLY_SYNTHETIC",
  "The integration-display job is restricted to dedicated synthetic targets.");
assert.ok(!process.env.DATABASE_URL && !process.env.RESEARCHER_API_TOKEN && !process.env.DISPLAY_EXPORT_QUERY_OBSERVER,
  "Clear inherited credentials, database targets and optional query observers before running.");
const owned = join(resolve(output), "resources");
const [mode, ...args] = process.argv.slice(2);
assert.ok(!args.length && (mode === undefined || mode === "--cleanup"), "Unexpected job argument.");
if (mode !== "--cleanup" || existsSync(owned)) {
  assert.ok(!process.env.DOCKER_HOST, "Clear DOCKER_HOST before running the synthetic job.");
  const endpoint = docker(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"]);
  assert.ok(/^(?:unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/.test(endpoint),
    "The integration-display job requires a local Docker socket.");
}
if (mode === "--cleanup") {
  if (existsSync(owned)) {
    const errors: unknown[] = [];
    for (const name of readdirSync(owned)) {
      try {
        cleanup(name);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "Dedicated display mock cleanup failed.");
  }
} else {
  const directory = resolve(output);
  mkdirSync(directory, { mode: 0o700 });
  mkdirSync(owned);
  // Chromium's Unix-domain SingletonSocket must fit in the platform's socket path limit.
  // Keep the run's artifacts under directory, with a separate short and private Linux TMPDIR.
  const temporary = process.platform === "linux"
    ? mkdtempSync("/tmp/sbkb-id-")
    : join(directory, "tmp");
  try {
    if (process.platform !== "linux") mkdirSync(temporary);
    await run(directory, owned, temporary);
  } finally {
    if (process.platform === "linux") rmSync(temporary, { recursive: true, force: true });
  }
}
