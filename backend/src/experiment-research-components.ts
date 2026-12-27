import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { extractionQuery, normaliseEvent, type RawExportRow } from "./event-export-query.js";
import { loadResearchTextSafety } from "./research-output-safety.js";

export function parseResearchComponent(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 5)
    return null;
  const { revision, ordinal, section, offset, limit } = value as Record<string, unknown>;
  if (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision) ||
      typeof ordinal !== "number" || !Number.isSafeInteger(ordinal) || ordinal < 1 ||
      typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000 ||
      typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 250 ||
      (section !== "state" && section !== "history" && section !== "events") ||
      (section === "state" && (offset !== 0 || limit !== 1))) return null;
  return { revision, ordinal, section, offset, limit } as const;
}

function componentEventsQuery(runId: string, sessionId: string) {
  return extractionQuery({
    runIds: [runId], sessionIds: [sessionId], learnerIds: [],
    groups: [], activities: [], eventTypes: [], from: null, to: null,
  });
}

export async function countResearchComponentEvents(client: PoolClient, runId: string, sessionId: string) {
  const query = componentEventsQuery(runId, sessionId);
  const { rows: [row] } = await client.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM (" + query.text + ") AS selected_events", query.values,
  );
  return row.count;
}

export async function readResearchComponentEvents(
  client: PoolClient, runId: string, sessionId: string, offset: number, limit: number,
) {
  const query = componentEventsQuery(runId, sessionId);
  const n = query.values.length;
  const { rows } = await client.query<RawExportRow>(
    query.text + ` LIMIT $${n + 1} OFFSET $${n + 2}`,
    [...query.values, limit + 1, offset],
  );
  const page = [];
  const safety = await loadResearchTextSafety(client);
  for (const row of rows.slice(0, limit)) {
    const event = await normaliseEvent(row, client);
    if (event.payload_status === "EXPORTED") {
      const payload = { before: event.before, after: event.after, details: event.details };
      // The desktop tool persists normalized payloads, including survey answers.
      // Apply the same request budget and current/retired credential lookup as raw exports.
      if (!isDeepStrictEqual(payload, safety.redact(payload))) {
        event.before = null;
        event.after = null;
        event.details = {};
        event.payload_status = "REDACTED_OR_UNSUPPORTED";
      }
    }
    page.push(event);
  }
  return { page, next: rows.length > limit ? offset + page.length : null };
}
