import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const backend = join(root, "backend");
const frontend = join(root, "frontend");
const output = process.env.BOARD_DRAFT_CI_OUTPUT;
assert.ok(
  output && isAbsolute(output),
  "A dedicated absolute output path is required",
);
assert.ok(
  process.env.NODE_ENV === "development" &&
    process.env.STAGE1_MOCK_DATA === "ONLY_SYNTHETIC",
);
assert.ok(
  !process.env.DATABASE_URL &&
    !process.env.RESEARCHER_API_TOKEN &&
    !process.env.DOCKER_HOST,
  "Clear inherited database targets, credentials and remote Docker configuration",
);
const namePattern = /^stage1_mock_board_draft_[a-f0-9]{12}$/;
const hex = /^[a-f0-9]{64}$/;
const ownerFile = join(output, "owned-mock.txt");

function docker(args: string[]) {
  try {
    return execFileSync("docker", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30000,
    }).trim();
  } catch {
    throw new Error(
      "Docker could not verify or remove the dedicated board-draft database",
    );
  }
}
function ensureLocalDocker() {
  const host = docker([
    "context",
    "inspect",
    "--format",
    "{{.Endpoints.docker.Host}}",
  ]);
  assert.ok(
    /^(?:npipe:\/\/\/\/\.\/pipe\/|unix:\/\/\/)/.test(host),
    "Require a local Docker endpoint",
  );
}
type Manifest = {
  version: number;
  name: string;
  containerId: string;
  nonce: string;
};
type Container = {
  Id: string;
  Name: string;
  Config: { Image: string; Labels: Record<string, string> };
  HostConfig: { Binds?: unknown[]; Mounts?: unknown[] };
  Mounts: Array<{ Type: string; Destination: string; Name: string }>;
};
function cleanup() {
  if (!existsSync(ownerFile)) return;
  ensureLocalDocker();
  const name = readFileSync(ownerFile, "utf8").trim();
  assert.ok(namePattern.test(name), "Unexpected owned mock name");
  const path = join(root, ".local", "mock-reset", name + ".json");
  if (!existsSync(path)) {
    assert.ok(
      !docker(["ps", "-a", "--format", "{{.Names}}"])
        .split(/\r?\n/)
        .includes(name),
      "The dedicated container exists without its ownership manifest",
    );
    return;
  }
  const manifest = JSON.parse(readFileSync(path, "utf8")) as Manifest;
  assert.ok(
    manifest.version === 1 &&
      manifest.name === name &&
      hex.test(manifest.containerId) &&
      hex.test(manifest.nonce),
    "Invalid dedicated mock manifest",
  );
  const [container] = JSON.parse(
    docker(["inspect", manifest.containerId]),
  ) as Container[];
  const [mount] = container?.Mounts ?? [];
  assert.ok(
    container?.Id === manifest.containerId &&
      container.Name === "/" + name &&
      container.Config.Image === "postgres:17-alpine" &&
      container.Config.Labels["stage1.purpose"] === "isolated-mock-reset" &&
      container.Config.Labels["stage1.nonce"] === manifest.nonce &&
      !container.HostConfig.Binds?.length &&
      !container.HostConfig.Mounts?.length &&
      container.Mounts.length === 1 &&
      mount?.Type === "volume" &&
      mount.Destination === "/var/lib/postgresql/data" &&
      hex.test(mount.Name),
    "Dedicated container or anonymous volume ownership mismatch",
  );
  docker(["rm", "--force", "--volumes", manifest.containerId]);
  assert.ok(
    !docker(["ps", "-a", "--no-trunc", "--format", "{{.ID}}"])
      .split(/\r?\n/)
      .includes(manifest.containerId) &&
      !docker(["volume", "ls", "--format", "{{.Name}}"])
        .split(/\r?\n/)
        .includes(mount.Name),
    "Dedicated container or anonymous volume remains",
  );
  unlinkSync(path);
  console.log("Dedicated board-draft container and anonymous volume removed");
}

const args = process.argv.slice(2);
assert.ok(
  args.length === 0 || (args.length === 1 && args[0] === "--cleanup"),
  "Unexpected arguments",
);
if (args[0] === "--cleanup") {
  cleanup();
} else {
  assert.ok(!existsSync(output), "Use a new output directory");
  mkdirSync(output, { mode: 0o700 });
  const privateDirectory = join(output, "private");
  mkdirSync(privateDirectory, { mode: 0o700 });
  const npm = process.env.npm_execpath;
  assert.ok(npm && isAbsolute(npm), "Use npm run test:board-draft-ci");
  // Chromium uses Unix-domain sockets under its temporary profile. The nested
  // CI artifact path can exceed the Unix socket limit. Keep the private
  // browser temp directory short and unique; evidence stays under output.
  const temporary =
    process.platform === "linux"
      ? mkdtempSync("/tmp/sbkb-board-")
      : join(privateDirectory, "temp");
  if (process.platform !== "linux") mkdirSync(temporary, { mode: 0o700 });
  const env = {
    ...process.env,
    TEMP: temporary,
    TMP: temporary,
    TMPDIR: temporary,
    BROWSER_CHANNEL: process.env.BROWSER_CHANNEL ?? "chromium",
    API_PROXY_TARGET: "http://127.0.0.1:1",
  };
  const steps: {
    step: string;
    result: "success" | "failure";
    elapsedMs: number;
  }[] = [];
  const started = performance.now();

  function timed(step: string, work: () => void) {
    const start = performance.now();
    let result: "success" | "failure" = "failure";
    try {
      work();
      result = "success";
    } finally {
      const elapsedMs = Math.round(performance.now() - start);
      steps.push({ step, result, elapsedMs });
      // This is the sole uploadable artifact. It cannot contain participant
      // IDs, access codes, credentials, screenshots, or raw assertion output.
      writeFileSync(
        join(output!, "summary.json"),
        JSON.stringify(
          {
            elapsedMs: Math.round(performance.now() - started),
            steps,
          },
          null,
          2,
        ) + "\n",
      );
      console.log(step + ": " + result + " (" + elapsedMs + " ms)");
    }
  }
  function command(
    step: string,
    cwd: string,
    script: string,
    args: string[],
    extra = {},
  ) {
    timed(step, () => {
      const log = openSync(join(privateDirectory, step + ".log"), "wx", 0o600);
      try {
        const result = spawnSync(process.execPath, [script, ...args], {
          cwd,
          env: { ...env, ...extra },
          stdio: ["ignore", log, log],
          windowsHide: true,
        });
        // Child browser errors may include mock entered access codes and
        // participant IDs. Never print them to CI or upload their logs.
        assert.ok(
          result.status === 0 && !result.error && !result.signal,
          step + " failed",
        );
      } finally {
        closeSync(log);
      }
    });
  }
  try {
    command("backend-build", backend, npm, ["run", "build"]);
    command("frontend-build", frontend, npm, ["run", "build"]);
    ensureLocalDocker();
    const name = "stage1_mock_board_draft_" + randomBytes(6).toString("hex");
    writeFileSync(ownerFile, name + "\n", { flag: "wx", mode: 0o600 });
    try {
      command("database-create", backend, npm, [
        "run",
        "db:mock",
        "--",
        "create",
        "--name",
        name,
        "--mock-data-only",
      ]);
      command("database-migrate", backend, npm, [
        "run",
        "db:mock",
        "--",
        "migrate",
        "--name",
        name,
      ]);
      command(
        "real-api",
        backend,
        npm,
        ["run", "db:mock", "--", "board-draft", "--name", name],
        { BOARD_REAL_OUTPUT: join(privateDirectory, "real-api") },
      );
    } finally {
      timed("database-cleanup", cleanup);
    }
  } finally {
    if (process.platform === "linux")
      rmSync(temporary, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 100,
      });
  }
}
