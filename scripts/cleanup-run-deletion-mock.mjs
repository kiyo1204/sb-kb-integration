import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
const name = process.env.RUN_DELETION_MOCK_NAME;
if (!name) process.exit(0);
if (
  process.env.NODE_ENV !== "development" ||
  process.env.STAGE1_MOCK_DATA !== "ONLY_SYNTHETIC" ||
  process.env.DATABASE_URL ||
  !/^stage1_mock_run_delete_[a-f0-9]{8}$/.test(name)
) {
  throw new Error("Refusing cleanup outside a dedicated synthetic target");
}

function docker(args) {
  try {
    return execFileSync("docker", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30000,
    }).trim();
  } catch {
    throw new Error(
      "Docker could not verify or remove the deletion test target",
    );
  }
}

const hexId = /^[a-f0-9]{64}$/;
const path = new URL("../.local/mock-reset/" + name + ".json", import.meta.url);
if (!existsSync(path)) {
  const names = docker(["ps", "-a", "--format", "{{.Names}}"]).split(/\r?\n/);
  if (names.includes(name))
    throw new Error("Deletion mock container has no manifest");
  process.exit(0);
}

const manifest = JSON.parse(readFileSync(path, "utf8"));
if (
  manifest.version !== 1 ||
  manifest.name !== name ||
  !hexId.test(manifest.containerId) ||
  !hexId.test(manifest.nonce)
) {
  throw new Error("Invalid deletion mock manifest");
}

const [container] = JSON.parse(docker(["inspect", manifest.containerId]));
const labels = container?.Config?.Labels;
const [mount] = container?.Mounts ?? [];
if (
  container?.Id !== manifest.containerId ||
  container.Name !== "/" + name ||
  container.Config.Image !== "postgres:17-alpine" ||
  labels?.["stage1.purpose"] !== "isolated-mock-reset" ||
  labels?.["stage1.nonce"] !== manifest.nonce ||
  container.HostConfig.Binds?.length ||
  container.HostConfig.Mounts?.length ||
  container.Mounts.length !== 1 ||
  mount.Type !== "volume" ||
  mount.Destination !== "/var/lib/postgresql/data" ||
  !hexId.test(mount.Name)
) {
  throw new Error(
    "Deletion mock container or anonymous volume identity mismatch",
  );
}

docker(["rm", "--force", "--volumes", manifest.containerId]);
const containers = docker([
  "ps",
  "-a",
  "--no-trunc",
  "--format",
  "{{.ID}}",
]).split(/\r?\n/);
const volumes = docker(["volume", "ls", "--format", "{{.Name}}"]).split(
  /\r?\n/,
);
if (containers.includes(manifest.containerId) || volumes.includes(mount.Name)) {
  throw new Error("Deletion mock container or volume remains");
}
console.log("Dedicated deletion mock container and volume removed");
