import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { suiteGroup } from "./research-event-suite-plan.js";

type Group = "group-a" | "group-b";
type Docker = (args: string[]) => string;
const hex = /^[a-f0-9]{64}$/;
const targetPattern = /^stage1_mock_research_([ab])_([a-f0-9]{12})$/;
const home = resolve(dirname(fileURLToPath(import.meta.url)), "../../../.local/mock-reset");
const purpose = "isolated-mock-research-suite";
type Target = {
  group: Group;
  name: string;
  networkName: string;
  reportPrefix: string;
};
export type SuiteOwner = Target & { version: 1; nonce: string };
type MockManifest = { version: number; name: string; containerId: string; nonce: string };
type ContainerAttempt = { name: string; nonce: string; networkId: string };
type CleanupProof = { name: string; nonce: string; containerId: string; volume: string };
type Network = {
  Id: string; Name: string; Driver: string; Scope: string;
  Labels?: Record<string, string>;
  Containers?: Record<string, unknown> | null;
};
type Container = {
  Id: string; Name: string; Config: { Image: string; Labels?: Record<string, string> };
  HostConfig: { NetworkMode: string; Binds?: unknown[]; Mounts?: unknown[] };
  State: { Running: boolean };
  NetworkSettings?: { Networks?: Record<string, { NetworkID: string }> };
  Mounts: Array<{ Type: string; Destination: string; Name: string }>;
};

export function targetForName(name: string): Target {
  const match = targetPattern.exec(name);
  assert.ok(match, "Expected dedicated research suite target name");
  const letter = match[1];
  return {
    group: letter === "a" ? "group-a" : "group-b",
    name,
    networkName: name + "_net",
    reportPrefix: "ci-mock-" + letter + "-" + match[2],
  };
}

export function validateSuiteTargetEnv(name: string, env: NodeJS.ProcessEnv): Target | null {
  const group = suiteGroup(env.RESEARCH_SUITE_GROUP);
  if (group === "all") {
    assert.ok(!targetPattern.test(name), "A reserved research suite target requires its group");
    return null;
  }
  const target = targetForName(name);
  assert.equal(target.group, group, "Research suite database belongs to another group");
  assert.equal(env.RESEARCH_SUITE_DB_NAME, name, "Research suite database name mismatch");
  assert.equal(env.RESEARCH_CHECK_REPORT_PREFIX, target.reportPrefix, "Research suite output prefix mismatch");
  assert.ok(env.NODE_ENV === "development" && env.STAGE1_MOCK_DATA === "ONLY_SYNTHETIC");
  assert.ok(env.RESEARCH_BROWSER_CHECKS === "1" && env.RESEARCH_SUITE_SKIP_SYNTHETIC_BROWSER === "1");
  assert.ok(!env.RESEARCH_SUITE_ONLY, "Grouped execution cannot filter tests");
  assert.ok(!env.DOCKER_HOST, "Remote Docker configuration is not permitted");
  return target;
}

function labels(owner: SuiteOwner) {
  return { "stage1.purpose": purpose, "stage1.nonce": owner.nonce, "stage1.suite.group": owner.group };
}

function privateJson<T>(path: string): T {
  assert.ok(!lstatSync(path).isSymbolicLink(), "Unexpected ownership file link");
  return JSON.parse(readFileSync(path, "utf8")) as T;
}
function ownerPath(directory: string, name: string) {
  return join(directory, name + ".suite-owner.json");
}

export function readSuiteOwner(name: string, env: NodeJS.ProcessEnv, directory = home): SuiteOwner | null {
  const target = validateSuiteTargetEnv(name, env);
  if (!target) return null;
  assert.ok(!lstatSync(directory).isSymbolicLink() && realpathSync(directory) === resolve(directory), "Unexpected suite ownership directory");
  const owner = privateJson<SuiteOwner>(ownerPath(directory, name));
  assert.ok(owner.version === 1 && hex.test(owner.nonce), "Invalid suite ownership marker");
  assert.deepEqual(
    { name: owner.name, group: owner.group, networkName: owner.networkName, reportPrefix: owner.reportPrefix },
    target,
    "Suite ownership marker mismatch",
  );
  return owner;
}

export function requireLocalDocker(docker: Docker, env: NodeJS.ProcessEnv) {
  assert.ok(!env.DOCKER_HOST, "Remote Docker configuration is not permitted");
  const host = docker(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"]);
  assert.ok(/^(?:npipe:\/\/\/\/\.\/pipe\/|unix:\/\/\/)/.test(host), "Require local Docker endpoint");
}

function single<T>(output: string): T {
  const items = JSON.parse(output) as T[];
  assert.ok(Array.isArray(items) && items.length === 1, "Ambiguous Docker identity");
  return items[0];
}

function exactNameExists(docker: Docker, args: string[], name: string) {
  const matches = docker(args).split(/\r?\n/).filter(item => item === name);
  assert.ok(matches.length <= 1, "Ambiguous dedicated resource name");
  return matches.length === 1;
}
function networkExists(owner: SuiteOwner, docker: Docker) {
  return exactNameExists(docker, ["network", "ls", "--format", "{{.Name}}"], owner.networkName);
}
function ownedNetwork(owner: SuiteOwner, docker: Docker): Network {
  const network = single<Network>(docker(["network", "inspect", owner.networkName]));
  assert.ok(hex.test(network.Id) && network.Name === owner.networkName &&
    network.Driver === "bridge" && network.Scope === "local", "Research suite network mismatch");
  for (const [key, value] of Object.entries(labels(owner))) {
    assert.equal(network.Labels?.[key], value, "Research suite network ownership mismatch");
  }
  return network;
}

export function createSuiteNetwork(owner: SuiteOwner, docker: Docker, env: NodeJS.ProcessEnv) {
  requireLocalDocker(docker, env);
  assert.ok(!networkExists(owner, docker), "Dedicated research suite network already exists");
  const id = docker([
    "network", "create", "--driver", "bridge",
    ...Object.entries(labels(owner)).flatMap(([key, value]) => ["--label", key + "=" + value]),
    owner.networkName,
  ]);
  const network = ownedNetwork(owner, docker);
  assert.equal(network.Id, id, "Research suite network creation identity mismatch");
  assert.equal(Object.keys(network.Containers ?? {}).length, 0, "Dedicated network is not empty");
  return network.Id;
}

export function recordSuiteContainerAttempt(owner: SuiteOwner, networkId: string, directory = home) {
  assert.ok(hex.test(networkId), "Invalid research suite network ID");
  const attempt: ContainerAttempt = { name: owner.name, nonce: owner.nonce, networkId };
  writeFileSync(join(directory, owner.name + ".suite-attempt.json"), JSON.stringify(attempt) + "\n", { flag: "wx", mode: 0o600 });
}

function containerAttempt(owner: SuiteOwner, directory: string) {
  const path = join(directory, owner.name + ".suite-attempt.json");
  if (!existsSync(path)) return null;
  const attempt = privateJson<ContainerAttempt>(path);
  assert.ok(attempt.name === owner.name && attempt.nonce === owner.nonce && hex.test(attempt.networkId),
    "Research suite container attempt mismatch");
  return attempt;
}

export function verifySuiteAttempt(owner: SuiteOwner, networkId: string, directory = home) {
  const attempt = containerAttempt(owner, directory);
  assert.ok(attempt && attempt.networkId === networkId, "Missing or mismatched suite allocation attempt");
}

export function verifySuiteContainer(owner: SuiteOwner, value: unknown, docker: Docker, running: boolean) {
  const c = value as Container;
  const lab = c?.Config?.Labels;
  const [mount] = c?.Mounts ?? [];
  assert.ok(hex.test(c?.Id ?? "") && c.Name === "/" + owner.name &&
    c.Config.Image === "postgres:17-alpine" &&
    lab?.["stage1.purpose"] === "isolated-mock-reset" &&
    lab?.["stage1.nonce"] === owner.nonce &&
    lab?.["stage1.suite.group"] === owner.group &&
    !c.HostConfig.Binds?.length && !c.HostConfig.Mounts?.length &&
    c.Mounts.length === 1 && mount?.Type === "volume" &&
    mount.Destination === "/var/lib/postgresql/data" && hex.test(mount.Name),
    "Research suite container or anonymous volume ownership mismatch");
  const network = ownedNetwork(owner, docker);
  assert.ok(c.HostConfig.NetworkMode === owner.networkName || c.HostConfig.NetworkMode === network.Id,
    "Research suite container network mode mismatch");
  const attached = Object.entries(c.NetworkSettings?.Networks ?? {});
  const members = Object.keys(network.Containers ?? {});
  if (running || c.State.Running) {
    assert.ok(c.State.Running && attached.length === 1 && attached[0][0] === owner.networkName &&
      attached[0][1].NetworkID === network.Id && members.length === 1 && members[0] === c.Id,
      "Research suite running container isolation mismatch");
  } else {
    assert.ok(attached.length === 0 || (attached.length === 1 && attached[0][0] === owner.networkName &&
      (attached[0][1].NetworkID === "" || attached[0][1].NetworkID === network.Id)),
      "Unexpected stopped container network");
    assert.ok(members.every(id => id === c.Id), "Another container uses the research suite network");
  }
  return { containerId: c.Id, volume: mount.Name, networkId: network.Id };
}

function docker(args: string[]) {
  try {
    return execFileSync("docker", args, { encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch {
    throw new Error("Docker could not verify or remove dedicated research suite resources");
  }
}

export function prepareSuiteTarget(env: NodeJS.ProcessEnv, directory = home) {
  const group = suiteGroup(env.RESEARCH_SUITE_GROUP);
  assert.ok(group !== "all", "Choose a split research suite group");
  assert.ok(!env.DATABASE_URL && !env.RESEARCHER_API_TOKEN &&
    !env.RESEARCH_SUITE_DB_NAME && !env.RESEARCH_CHECK_REPORT_PREFIX && !env.API_BASE_URL &&
    (!env.API_PROXY_TARGET || env.API_PROXY_TARGET === "http://127.0.0.1:1"),
    "Clear inherited target and credential environment before preparation");
  const letter = group === "group-a" ? "a" : "b";
  const target = targetForName("stage1_mock_research_" + letter + "_" + randomBytes(6).toString("hex"));
  const variables = {
    RESEARCH_SUITE_DB_NAME: target.name,
    RESEARCH_CHECK_REPORT_PREFIX: target.reportPrefix,
  };
  validateSuiteTargetEnv(target.name, { ...env, ...variables });
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  assert.ok(!lstatSync(directory).isSymbolicLink() && realpathSync(directory) === resolve(directory),
    "Unexpected suite ownership directory");
  const owner: SuiteOwner = { ...target, version: 1, nonce: randomBytes(32).toString("hex") };
  // Persist ownership BEFORE network/container creation, including partial-create failures.
  writeFileSync(ownerPath(directory, target.name), JSON.stringify(owner) + "\n", { flag: "wx", mode: 0o600 });
  return variables;
}

export function cleanupSuiteTarget(env: NodeJS.ProcessEnv, dockerCall: Docker = docker, directory = home) {
  assert.ok(!env.DATABASE_URL && !env.RESEARCHER_API_TOKEN, "Clear inherited credentials before cleanup");
  const name = env.RESEARCH_SUITE_DB_NAME ?? "";
  const owner = readSuiteOwner(name, env, directory);
  assert.ok(owner, "Cleanup requires a prepared split target");
  requireLocalDocker(dockerCall, env);
  const attempt = containerAttempt(owner, directory);
  const manifestPath = join(directory, name + ".json");
  const proofPath = join(directory, name + ".suite-cleanup.json");
  const manifest = existsSync(manifestPath) ? privateJson<MockManifest>(manifestPath) : null;
  if (manifest) {
    assert.ok(manifest.version === 1 && manifest.name === name &&
      manifest.nonce === owner.nonce && hex.test(manifest.containerId), "Mock manifest ownership mismatch");
  }
  let proof = existsSync(proofPath) ? privateJson<CleanupProof>(proofPath) : null;
  if (proof) {
    assert.ok(proof.name === name && proof.nonce === owner.nonce &&
      hex.test(proof.containerId) && hex.test(proof.volume), "Cleanup proof mismatch");
    if (manifest) assert.equal(proof.containerId, manifest.containerId, "Cleanup proof container mismatch");
  }
  if (exactNameExists(dockerCall, ["ps", "-a", "--format", "{{.Names}}"], name)) {
    const container = single<Container>(dockerCall(["inspect", "--type", "container", name]));
    const checked = verifySuiteContainer(owner, container, dockerCall, false);
    assert.ok(attempt && attempt.networkId === checked.networkId, "Missing or mismatched suite allocation attempt");
    if (manifest) assert.equal(checked.containerId, manifest.containerId, "Mock manifest container mismatch");
    const found = { name, nonce: owner.nonce, containerId: checked.containerId, volume: checked.volume };
    if (proof) assert.deepEqual(proof, found, "Cleanup proof changed");
    else writeFileSync(proofPath, JSON.stringify(found) + "\n", { flag: "wx", mode: 0o600 });
    proof = found;
    // Exact ID; --volumes removes only the inspected anonymous volume.
    dockerCall(["rm", "--force", "--volumes", proof.containerId]);
  }
  // If allocation was attempted but the container vanished before inspection,
  // the anonymous volume identity is unknown. Clean the proven empty network
  // where possible, then fail rather than claim an unverified cleanup.
  const allocationUnverified = Boolean((manifest || attempt) && !proof);
  const resourcesRemain = Boolean(proof && (
    exactNameExists(dockerCall, ["ps", "-a", "--no-trunc", "--format", "{{.ID}}"], proof.containerId) ||
    exactNameExists(dockerCall, ["volume", "ls", "--format", "{{.Name}}"], proof.volume)
  ));
  if (networkExists(owner, dockerCall)) {
    const network = ownedNetwork(owner, dockerCall);
    if (attempt) assert.equal(network.Id, attempt.networkId, "Research suite network allocation mismatch");
    assert.equal(Object.keys(network.Containers ?? {}).length, 0, "Dedicated network still has attached containers");
    dockerCall(["network", "rm", network.Id]);
    assert.ok(!networkExists(owner, dockerCall) &&
      !exactNameExists(dockerCall, ["network", "ls", "--no-trunc", "--format", "{{.ID}}"], network.Id),
      "Dedicated network remains");
  }
  assert.ok(!allocationUnverified, "Container allocation was attempted without recorded anonymous volume identity");
  assert.ok(!resourcesRemain, "Dedicated container or anonymous volume remains");
  console.log("Dedicated research suite resources removed or verified absent");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assert.equal(process.argv.length, 3, "Use prepare or cleanup");
    if (process.argv[2] === "prepare") {
      const result = prepareSuiteTarget(process.env);
      if (process.env.GITHUB_ACTIONS) {
        const file = process.env.GITHUB_ENV;
        assert.ok(file && isAbsolute(file), "Missing GITHUB_ENV");
        appendFileSync(file, Object.entries(result).map(([key, value]) => key + "=" + value + "\n").join(""));
      } else {
        console.log(JSON.stringify(result));
      }
    } else if (process.argv[2] === "cleanup") {
      cleanupSuiteTarget(process.env);
    } else {
      throw new Error("Unknown research suite target action");
    }
  } catch {
    // Do not print Docker inspect payloads or database credentials.
    console.error("Dedicated research suite target operation refused or failed");
    process.exitCode = 1;
  }
}
