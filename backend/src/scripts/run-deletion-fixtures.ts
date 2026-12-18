import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runner } from "node-pg-migrate";
import type { Pool } from "pg";
import { quote } from "./mock-db.js";

export type Run = { id: string; name: string; key?: string; input?: object };

export async function snapshotRunDeletionData(pool: Pool, deletedRun?: string) {
  const tables = await pool.query<{
    table_schema: string;
    table_name: string;
  }>(`
    SELECT table_schema, table_name FROM information_schema.tables
    WHERE table_schema IN ('public', 'research_identity') AND table_type = 'BASE TABLE'
      AND NOT (table_schema = 'public' AND table_name = 'pgmigrations')
    ORDER BY table_schema, table_name
  `);
  const data: Record<string, { count: number; digest: string }> = {};
  for (const { table_schema, table_name } of tables.rows) {
    const table = quote(table_schema) + "." + quote(table_name);
    let predicate = "";
    if (deletedRun && table_schema === "public") {
      if (table_name === "experiment_runs") predicate = "WHERE id <> $1";
      if (table_name === "experiment_run_catalog")
        predicate = "WHERE run_id <> $1";
      if (table_name === "experiment_run_audit") {
        predicate =
          "WHERE NOT (target_id IS NOT DISTINCT FROM $1 AND action = 'DELETE' AND outcome = 'SUCCESS')";
      }
    }
    data[table] = (
      await pool.query(
        `SELECT count(*)::int AS count,
         encode(sha256(convert_to(coalesce(string_agg(row_json, E'\\n' ORDER BY row_json COLLATE "C"), ''), 'UTF8')), 'hex') AS digest
       FROM (SELECT to_jsonb(t)::text AS row_json FROM ${table} t ${predicate}) rows`,
        predicate ? [deletedRun] : [],
      )
    ).rows[0];
  }
  const foreignKeys = (
    await pool.query(`
    SELECT n.nspname AS schema, t.relname AS table, c.conname AS name, pg_get_constraintdef(c.oid) AS definition
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE c.contype = 'f' AND n.nspname IN ('public', 'research_identity')
    ORDER BY n.nspname, t.relname, c.conname
  `)
  ).rows;
  return { data, foreignKeys };
}

export async function prepareRunDeletionFixtures(
  url: string,
  pool: Pool,
  createFixtures: () => Promise<{
    material: string;
    legacyMaterial: string;
    manual: Run;
    rehearsal: Run;
  }>,
) {
  // The caller must first verify the Docker manifest and live DB marker.
  const { rows } = await pool.query<{ fresh: boolean }>(`
    SELECT to_regnamespace('research_identity') IS NULL
      AND to_regnamespace('run_deletion') IS NULL
      AND NOT EXISTS(SELECT 1 FROM pg_tables WHERE schemaname = 'public') AS fresh
  `);
  assert.equal(
    rows[0]?.fresh,
    true,
    "Run deletion provisioning needs a fresh mock DB",
  );
  const migrate = (until: number) =>
    runner({
      databaseUrl: url,
      direction: "up",
      dir: resolve("migrations"),
      migrationsTable: "pgmigrations",
      singleTransaction: true,
      count: until,
      timestamp: true,
      log: () => undefined,
    });

  // Match the CLI's transaction scope. History rows are read by run_on then id;
  // a shared transaction start keeps a backwards wall-clock step from reordering a batch.
  const before = await migrate(1791340000000);
  const history = await pool.query<{ name: string; sameStart: boolean }>(`
    SELECT name, run_on = first_value(run_on) OVER (ORDER BY id) AS "sameStart"
    FROM public.pgmigrations ORDER BY id
  `);
  assert.deepEqual(history.rows, before.map(({ name }) => ({ name, sameStart: true })));
  assert.equal(
    before.at(-1)?.name,
    "1791340000000_separate_integration_duration",
  );
  // The current API needs the display columns while this fixture exercises the
  // historical deletion migrations one at a time. Apply the independent, approved
  // DDL without advancing the migration history under test. The display settings
  // regression verifies migration 179137 in its normal order on legacy data.
  const displaySettings = await import(pathToFileURL(
    resolve("migrations", "1791370000000_add_integration_display_settings.js"),
  ).href) as { up: (migration: { sql: (statement: string) => void }) => void };
  const prerequisites: string[] = [];
  displaySettings.up({ sql: (statement) => { prerequisites.push(statement); } });
  await pool.query(prerequisites.join("\n"));
  const fixture = await createFixtures();
  const baseline = await snapshotRunDeletionData(pool);
  assert.ok(baseline.data['"public"."experiment_runs"'].count >= 3);
  assert.ok(baseline.data['"public"."experiment_run_sessions"'].count > 0);

  assert.deepEqual(
    (await migrate(1791350000000)).map(({ name }) => name),
    ["1791350000000_unused_experiment_run_deletion"],
  );
  assert.deepEqual(await snapshotRunDeletionData(pool), baseline);
  return { ...fixture, baseline };
}

export async function publishRunDeletionMaterials(
  base: string,
  token: string,
  pool: Pool,
) {
  type CatalogEntry = { id: string; editRevision: number };
  async function api<T>(
    path: string,
    method: string,
    data: object,
    expected = 200,
  ): Promise<T> {
    const response = await fetch(base + "/api/research" + path, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(15000),
    });
    const result = (await response.json()) as T & { error?: string };
    assert.equal(
      response.status,
      expected,
      method + " " + path + (result.error ? " " + result.error : ""),
    );
    return result;
  }
  const goal = await api<{ kitDefinitionId: string }>(
    "/goal-maps/import",
    "POST",
    {
      format: "sb-kb-goal-map",
      schemaVersion: 1,
      goalMap: {
        title: "TEST ONLY deletion goal",
        concepts: [
          { id: "seed", label: "TEST ONLY seed", position: { x: 80, y: 100 } },
        ],
        links: [],
      },
    },
    201,
  );
  const seed = (
    await pool.query<{ id: string }>(
      "SELECT id FROM kit_concept_items WHERE kit_definition_id = $1 ORDER BY id LIMIT 1",
      [goal.kitDefinitionId],
    )
  ).rows[0];
  assert.ok(seed);
  const body = {
    title: "TEST ONLY deletion material",
    researcherDescription: "",
    videoRef: "/test-only.mp4",
    sbInstructions: "TEST ONLY SB",
    kbInstructions: "TEST ONLY KB",
    integrationInstructions: "TEST ONLY integration",
    kitId: goal.kitDefinitionId,
    seedConceptItemIds: [seed.id],
    integrationSeconds: null,
  };
  const draft = await api<CatalogEntry>("/materials", "POST", {}, 201);
  const saved = await api<CatalogEntry>("/materials/" + draft.id, "PUT", {
    expectedRevision: draft.editRevision,
    body,
  });
  const publish = (entry: CatalogEntry) =>
    api<CatalogEntry>("/materials/" + entry.id + "/publish", "POST", {
      expectedRevision: entry.editRevision,
    });
  const current = await publish(saved);
  // Existing timed editions predate the intake policy that stores NULL.
  const legacy = (
    await pool.query<CatalogEntry>(
      `
    WITH series AS (INSERT INTO material_catalog_series DEFAULT VALUES RETURNING id)
    INSERT INTO material_catalog_versions(series_id, version_number, body)
    SELECT id, 1, $1 FROM series RETURNING id, edit_revision AS "editRevision"
  `,
      [{ ...body, title: "TEST ONLY timed material", integrationSeconds: 73 }],
    )
  ).rows[0];
  return { material: current.id, legacyMaterial: (await publish(legacy)).id };
}
