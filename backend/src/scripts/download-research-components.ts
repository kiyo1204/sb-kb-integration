import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EXPERIMENT_RESEARCH_CONTRACT, experimentStateRows, experimentStatesCsv } from "../experiment-research.js";
import { buildResearchWorkbook, buildWorkbook, MAX_WORKBOOK_EVENTS } from "../research-workbook.js";
import { readableOperationSheets } from "../readable-operation-workbook.js";
import { readStoredIntegrationDisplaySettings } from "../integration-display-settings.js";
import type { SessionRawExport } from "../research-export.js";
import type { ExportEvent } from "../event-export-contract.js";

const formats = ["research.json", "research.csv", "research.xlsx", "operation-log.xlsx"] as const;
const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
type Scope = { runId: string; revision: string; sessionIds: string[] };
type Section = "state" | "history" | "events";
type StatePage = {
  state: SessionRawExport;
  counts: number[];
  run: Record<string, unknown>;
  labels: { id: string; label: string | null }[];
  eventCount: number;
};
type DataPage = { page: unknown[]; next: number | null; total?: number };
type Receipt = {
  ordinal: number;
  sessionId: string;
  files: { name: string; bytes: number; sha256: string }[];
  events: number;
  history: number;
  survey?: { name: "survey-events.json"; events: number; bytes: number; sha256: string };
};
export class ResearchDownloadError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(`HTTP ${status} ${code}`);
  }
}

function validateOrigin(origin: string) {
  const url = new URL(origin);
  assert.equal(url.href, url.origin + "/", "Specify the application origin");
  assert.ok(url.protocol === "https:" ||
    (url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)));
  return url.origin;
}

export async function downloadResearchComponents(input: {
  origin: string;
  runId: string;
  folder: string;
  token: string;
  first?: number;
  last?: number;
  send?: typeof fetch;
  onVerified?: (receipt: Receipt) => void;
}) {
  const { runId, folder, token, send = fetch } = input;
  assert.match(runId, uuid);
  const root = validateOrigin(input.origin) + "/api/research/experiment-runs/" + runId;
  async function request(path: string, body?: object) {
    for (let attempt = 0; ; attempt++) {
      let response: Response, bytes: Buffer;
      try {
        response = await send(root + path, {
          method: body ? "POST" : "GET",
          redirect: "error",
          headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(120_000),
        });
        bytes = Buffer.from(await response.arrayBuffer());
      } catch (error) {
        if (attempt === 0) continue;
        throw error;
      }
      if (!response.ok) {
        let code = "research_request_failed";
        try {
          const reported = JSON.parse(bytes.toString()).error;
          if (typeof reported === "string" && /^[a-z_]+$/.test(reported)) code = reported;
        } catch { /* ignore the unverified error body */ }
        throw new ResearchDownloadError(response.status, code);
      }
      if (body) assert.equal(response.headers.get("X-Research-Sha256"), sha256(bytes), "Component hash mismatch");
      return JSON.parse(bytes.toString());
    }
  }
  const scope = await request("/research-parts") as Scope;
  assert.equal(scope.runId, runId);
  assert.match(scope.revision, /^[a-f0-9]{64}$/);
  assert.ok(Array.isArray(scope.sessionIds) && scope.sessionIds.every((id) => uuid.test(id)));
  assert.equal(new Set(scope.sessionIds).size, scope.sessionIds.length);
  const first = input.first ?? 1, last = input.last ?? scope.sessionIds.length;
  assert.ok(Number.isSafeInteger(first) && Number.isSafeInteger(last) && first >= 1 &&
    last >= first && last <= scope.sessionIds.length, "Invalid participant range");
  const selection = { ...scope, first, last };
  async function recheck() {
    assert.deepEqual(await request("/research-parts"), scope, "Research data changed. Use a new output directory.");
  }
  async function page(ordinal: number, sessionId: string, section: Section, offset: number, limit: number) {
    const response = await request("/research-components", { revision: scope.revision, ordinal, section, offset, limit });
    assert.deepEqual(
      [response.version, response.runId, response.revision, response.ordinal, response.sessionId, response.section, response.offset],
      [1, runId, scope.revision, ordinal, sessionId, section, offset],
      "Component scope mismatch",
    );
    return response;
  }
  async function fetchPages(ordinal: number, sessionId: string, section: "events" | "history", expected: number) {
    let offset = 0, limit = 250;
    const payload: unknown[] = [];
    while (offset < expected) {
      let result: DataPage;
      try {
        result = await page(ordinal, sessionId, section, offset, Math.min(limit, expected - offset));
      } catch (error) {
        if (error instanceof ResearchDownloadError && error.status === 422 &&
            error.code === "safety_budget_exceeded" && limit > 1 && expected - offset > 1) {
          limit = Math.floor(Math.min(limit, expected - offset) / 2);
          continue;
        }
        throw error;
      }
      assert.ok(Array.isArray(result.page) && result.page.length >= 1 &&
        result.page.length <= Math.min(limit, expected - offset), "Missing or spurious records");
      if (section === "history") assert.equal(result.total, expected);
      const next = offset + result.page.length;
      assert.equal(result.next, next === expected ? null : next, "Component range gap");
      payload.push(...result.page);
      offset = next;
    }
    assert.equal(payload.length, expected);
    return payload;
  }

  await mkdir(folder, { recursive: true, mode: 0o700 });
  const lock = join(folder, ".collecting");
  await mkdir(lock); // Refuse competing writers to this output directory.
  try {
    const selectionPath = join(folder, "selection.json");
    await writeFile(selectionPath, JSON.stringify(selection), { flag: "wx", mode: 0o600 }).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    });
    assert.deepEqual(JSON.parse(await readFile(selectionPath, "utf8")), selection, "Selection changed. Use a new directory.");
    const completedManifest = join(folder, "manifest.json");
    // Revalidate existing receipts before publishing a completion marker again.
    // A missing or altered file must not leave a stale success marker.
    await rm(completedManifest, { force: true });
    const receipts: Receipt[] = [];
    for (let ordinal = first; ordinal <= last; ordinal++) {
      const sessionId = scope.sessionIds[ordinal - 1]!;
      const directory = join(folder, "participant-" + ordinal);
      const saved = await readFile(join(directory, "receipt.json"), "utf8").catch((error) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      });
      if (saved !== null) {
        const receipt = JSON.parse(saved) as Receipt;
        assert.equal(receipt.ordinal, ordinal);
        assert.equal(receipt.sessionId, sessionId);
        assert.deepEqual(receipt.files.map(({ name }) => name), [...formats]);
        if (receipt.survey) {
          assert.equal(receipt.survey.name, "survey-events.json");
          assert.ok(Number.isSafeInteger(receipt.survey.events) && receipt.survey.events >= 1);
        }
        for (const file of [...receipt.files, ...(receipt.survey ? [receipt.survey] : [])]) {
          const bytes = await readFile(join(directory, file.name));
          assert.equal(bytes.length, file.bytes);
          assert.equal(sha256(bytes), file.sha256);
        }
        receipts.push(receipt);
        input.onVerified?.(receipt);
        continue;
      }

      const data = await page(ordinal, sessionId, "state", 0, 1) as StatePage;
      const { state, counts, run } = data;
      assert.equal(state.session.id, sessionId);
      assert.equal(state.experiment?.runId, runId);
      assert.equal(run.id, runId);
      assert.equal(run.registeredSessions, scope.sessionIds.length);
      assert.deepEqual(data.labels.map(({ id }) => id), [sessionId]);
      assert.ok(Number.isSafeInteger(data.eventCount) && data.eventCount >= 0);
      const maps = [...state.maps, ...state.goalMaps];
      assert.ok(counts.length === maps.length && counts.every((n) => Number.isSafeInteger(n) && n >= 0));
      assert.ok(maps.every((map) => Array.isArray(map.operationLogs) && map.operationLogs.length === 0));
      const historySize = counts.reduce((a, b) => a + b, 0);
      const history = await fetchPages(ordinal, sessionId, "history", historySize);
      let past = 0;
      maps.forEach((map, i) => {
        const operations = history.slice(past, past + counts[i]!) as Array<{ id: string; mapId: string; historySource?: string }>;
        assert.ok(operations.every((operation) => typeof operation.id === "string" &&
          operation.mapId === map.id), "Operation/map mismatch");
        assert.equal(new Set(operations.map(({ id, historySource }) => (historySource ?? "") + ":" + id)).size, operations.length, "Duplicate operation ID");
        map.operationLogs = operations;
        past += counts[i]!;
      });
      // The existing limit applies to the reconstructed workbook too.
      assert.ok(data.eventCount <= MAX_WORKBOOK_EVENTS, "research_workbook_limit");
      const events = await fetchPages(ordinal, sessionId, "events", data.eventCount) as ExportEvent[];
      assert.ok(events.every((e) => e.session_id === sessionId && typeof e.event_id === "string"));
      assert.equal(new Set(events.map(({ event_id }) => event_id)).size, data.eventCount, "Duplicate event ID");
      const stateRows = experimentStateRows(state);
      const displaySettings = readStoredIntegrationDisplaySettings(run.integrationKitDisplayMode, run.integrationNodeColorMode);
      assert.ok(displaySettings);
      const body = [
        JSON.stringify({ outputContract: EXPERIMENT_RESEARCH_CONTRACT, protocolKey: state.session.protocolKey, run, sessions: [state] }),
        experimentStatesCsv(stateRows),
        await buildResearchWorkbook({ run, sessions: [state], events, stateRows, sampledAt: state.exportedAt, displaySettings }),
        await buildWorkbook(readableOperationSheets(events, new Map(data.labels.map(({ id, label }) => [id, label])))),
      ] as const;
      await recheck();
      const temporary = await mkdtemp(join(folder, ".participant-"));
      try {
        const files: Receipt["files"] = [];
        for (const [index, name] of formats.entries()) {
          const bytes = Buffer.from(body[index]!);
          await writeFile(join(temporary, name), bytes, { mode: 0o600 });
          files.push({ name, bytes: bytes.length, sha256: sha256(bytes) });
        }
        const receipt: Receipt = { ordinal, sessionId, files, events: events.length, history: historySize };
        // SBKB run JSON does not have a survey-answer section. Preserve the
        // normalized survey payload separately without changing the four formats.
        const survey = events.filter((event) => event.schema_version === 7);
        if (survey.length) {
          const name = "survey-events.json";
          const bytes = Buffer.from(JSON.stringify({ runId, revision: scope.revision, sessionId, events: survey }), "utf8");
          await writeFile(join(temporary, name), bytes, { mode: 0o600 });
          receipt.survey = { name, events: survey.length, bytes: bytes.length, sha256: sha256(bytes) };
        }
        await writeFile(join(temporary, "receipt.json"), JSON.stringify(receipt, null, 2), { mode: 0o600 });
        await rename(temporary, directory);
        receipts.push(receipt);
        input.onVerified?.(receipt);
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    }
    await recheck();
    assert.equal(receipts.length, last - first + 1);
    const manifest = { version: 1, ...selection, participants: receipts };
    const pending = join(lock, "manifest.json");
    await writeFile(pending, JSON.stringify(manifest, null, 2), { mode: 0o600 });
    await rename(pending, completedManifest);
    return manifest;
  } finally {
    await rm(join(lock, "manifest.json"), { force: true });
    await rmdir(lock);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [origin, runId, folder, first, last] = process.argv.slice(2);
  try {
    assert.ok(origin && runId && folder && process.env.RESEARCHER_API_TOKEN,
      "Set RESEARCHER_API_TOKEN for this process. Arguments: origin runId folder [first last]");
    const manifest = await downloadResearchComponents({
      origin, runId, folder, token: process.env.RESEARCHER_API_TOKEN,
      first: first === undefined ? undefined : Number(first),
      last: last === undefined ? undefined : Number(last),
      onVerified: ({ ordinal }) => console.log("Verified participant " + ordinal),
    });
    console.log("Verified participants " + manifest.participants.length);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Research export did not complete");
    process.exitCode = 1;
  }
}
