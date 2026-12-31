import { createHash } from "node:crypto";
import type { PoolClient } from "pg";

const roles = [
  "sbkb_run_deletion_owner",
  "sbkb_run_deletion_issuer",
  "sbkb_run_deletion_operator",
  "sbkb_run_deletion_reader",
  "sbkb_run_deletion_terminator",
];

// Reviewed PostgreSQL 17 catalog for migration 1791350000000. Keep this
// pinned. Do not derive the expected value from the DB being checked.
const expected =
  "e2d41609b0074abb7b9779014bd0ca59c1847cc9764188e54224aeb431bced62";

export async function runDeletionMockFingerprint(client: PoolClient, auth = false) {
  const trackedRoles = auth ? ["sbkb_run_deletion_auth_api", "sbkb_run_deletion_auth_admin"] : roles;
  const result = await client.query<{
    kind: string;
    name: string;
    definition: string;
  }>(
    `
    WITH space AS (SELECT * FROM pg_namespace WHERE nspname = $2),
    acl AS (
      SELECT 'schema' kind, n.nspname name, n.nspowner owner,
        coalesce(n.nspacl, acldefault('n', n.nspowner)) rights FROM space n
      UNION ALL
      SELECT 'relation', c.relname, c.relowner, coalesce(c.relacl, acldefault('r', c.relowner))
        FROM pg_class c JOIN space s ON s.oid = c.relnamespace
      UNION ALL
      SELECT 'routine', p.proname || '(' || oidvectortypes(p.proargtypes) || ')', p.proowner,
        coalesce(p.proacl, acldefault('f', p.proowner))
        FROM pg_proc p JOIN space s ON s.oid = p.pronamespace
    ), definitions AS (
      SELECT 'acl' kind, a.kind || ':' || a.name AS name,
        jsonb_build_array(pg_get_userbyid(a.owner), (
          SELECT jsonb_agg(jsonb_build_array(
            CASE m.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_get_userbyid(m.grantee) END,
            pg_get_userbyid(m.grantor), m.privilege_type, m.is_grantable
          ) ORDER BY m.grantee = 0, pg_get_userbyid(m.grantee), pg_get_userbyid(m.grantor),
            m.privilege_type, m.is_grantable) FROM aclexplode(a.rights) m
        ))::text definition FROM acl a
      UNION ALL
      SELECT 'relation', c.relname,
        jsonb_build_array(c.relkind, c.relpersistence, c.relrowsecurity, c.relforcerowsecurity,
          c.relispartition, c.reloptions)::text
        FROM pg_class c JOIN space s ON s.oid = c.relnamespace
      UNION ALL
      SELECT 'column', c.relname || '.' || a.attname,
        jsonb_build_array(a.attnum, format_type(a.atttypid, a.atttypmod), a.attnotnull,
          pg_get_expr(d.adbin, d.adrelid), a.attidentity, a.attgenerated, a.attacl IS NOT NULL)::text
        FROM pg_class c JOIN space s ON s.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
      UNION ALL
      SELECT 'column acl', c.relname || '.' || a.attname,
        jsonb_agg(jsonb_build_array(pg_get_userbyid(x.grantor),pg_get_userbyid(x.grantee),x.privilege_type,x.is_grantable)
          ORDER BY pg_get_userbyid(x.grantor),pg_get_userbyid(x.grantee),x.privilege_type,x.is_grantable)::text
        FROM pg_class c JOIN space s ON s.oid=c.relnamespace
        JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped,
        LATERAL aclexplode(a.attacl) x
        WHERE $3::boolean GROUP BY c.relname,a.attname
      UNION ALL
      SELECT 'constraint', p.conname, pg_get_constraintdef(p.oid)
        FROM pg_constraint p JOIN space s ON s.oid = p.connamespace
      UNION ALL
      SELECT 'index', c.relname, pg_get_indexdef(c.oid)
        FROM pg_class c JOIN space s ON s.oid = c.relnamespace WHERE c.relkind = 'i'
      UNION ALL
      SELECT 'routine', p.proname || '(' || oidvectortypes(p.proargtypes) || ')',
        jsonb_build_array(
          p.prokind, p.prosecdef, p.provolatile, p.proisstrict, p.proleakproof,
          format_type(p.prorettype, NULL), p.proconfig, l.lanname, p.prosrc
        )::text
        FROM pg_proc p JOIN space s ON s.oid = p.pronamespace JOIN pg_language l ON l.oid = p.prolang
      UNION ALL
      SELECT 'trigger', t.tgrelid::regclass::text || '.' || t.tgname,
        jsonb_build_array(t.tgenabled, pg_get_triggerdef(t.oid))::text
        FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
        WHERE NOT t.tgisinternal AND (
          p.pronamespace IN (SELECT oid FROM space) OR t.tgrelid IN (SELECT oid FROM pg_class c WHERE
            c.relnamespace IN (SELECT oid FROM space))
        )
      UNION ALL
      SELECT 'namespace member', pg_describe_object(d.classid, d.objid, d.objsubid), d.deptype::text
        FROM pg_depend d JOIN space s ON d.refclassid = 'pg_namespace'::regclass AND d.refobjid = s.oid
      UNION ALL
      SELECT 'role', r.rolname, jsonb_build_array(r.rolsuper, r.rolinherit, r.rolcreaterole,
        r.rolcreatedb, r.rolcanlogin, r.rolreplication, r.rolbypassrls, r.rolconfig,
        EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.roleid = r.oid OR m.member = r.oid))::text
      FROM pg_roles r WHERE r.rolname = ANY($1::text[])
    )
    SELECT kind, name, definition FROM definitions ORDER BY kind COLLATE "C", name COLLATE "C", definition COLLATE "C"
  `,
    [trackedRoles, auth ? "run_deletion_auth" : "run_deletion", auth],
  );
  return createHash("sha256").update(JSON.stringify(result.rows)).digest("hex");
}

export async function verifyRunDeletionMockContract(client: PoolClient) {
  // Select exactly one pinned catalog contract by the applied migration.
  // A recorded migration with the old catalog, or an unrecorded migration with
  // the new catalog, is rejected even if its fingerprint is otherwise known.
  const latest = (await client.query<{ present: boolean }>(
    "SELECT to_regclass('public.pgmigrations') IS NOT NULL AS present",
  )).rows[0]?.present;
  const applied = latest ? (await client.query<{ name: string }>(
    "SELECT name FROM public.pgmigrations ORDER BY id",
  )).rows.map(({ name }) => name) : [];
  const usedDeletion = "1791385800000_authorize_experiment_run_data_deletion";
  const visibility = "1791386000000_allow_run_visibility_history_deletion";
  let expectedForMigration = applied.filter((name) => name === usedDeletion).length === 1
    ? "2a982e66276b9bd1f7a56385a6a11443e565ee98ad2e29054445f788d46387a5"
    : expected;
  if (applied.includes(visibility) || applied.length >= 66) {
    // Pin the reviewed ledger and catalog independently. Migration times and
    // installation-specific IDs are deliberately excluded.
    const ledger = createHash("sha256").update(JSON.stringify(applied)).digest("hex");
    const reviewedVisibility = applied.length === 66 && applied.at(-1) === visibility &&
      ledger === "efeee54127554562b82bc685b28f3cb1a510aa1d004676336c1355de6ec76319";
    // Migration 67 updates a public trigger body. The deletion catalog stays pinned.
    const reviewedRehearsalSkip = applied.length === 67 &&
      applied.at(-1) === "1791386100000_restore_rehearsal_kb_skip" &&
      ledger === "71890f13c5c382e2c85f552070fca9878331dde1427296821402bcaca326dcb5";
    // Migration 68 changes only the public visibility trigger function body.
    const reviewedEndedVisibility = applied.length === 68 &&
      applied.at(-1) === "1791386200000_allow_ended_run_visibility" &&
      ledger === "9d27d6b7468c817b24bf9a15d2c0e20d9ef446c90b852e55543d2657a3885b68";
    if (!reviewedVisibility && !reviewedRehearsalSkip && !reviewedEndedVisibility)
      throw new Error("unexpected_run_deletion_mock_contract");
    expectedForMigration = "3de72a76e2659b792582652e734785df7cbe428ff98e743e3cfef02c4df3f617";
  }
  if ((await runDeletionMockFingerprint(client)) !== expectedForMigration)
    throw new Error("unexpected_run_deletion_mock_contract");
}

export async function verifyRunDeletionAuthMockContract(client: PoolClient) {
  // PostgreSQL 17 catalog for the reviewed 1791360000000 migration.
  const expectedAuth = "9e09cae4a25b7c33c19e913d1673dcf434201164d11566a8fc648b9be194396f";
  if ((await runDeletionMockFingerprint(client, true)) !== expectedAuth)
    throw new Error("unexpected_run_deletion_auth_mock_contract");
}

export async function requireDisposableRunDeletionState(client: PoolClient) {
  const { rows: authSchema } = await client.query<{ present: boolean }>(
    "SELECT to_regnamespace('run_deletion_auth') IS NOT NULL AS present",
  );
  if (authSchema[0]?.present) {
    const { rowCount } = await client.query(`
      SELECT 1 WHERE EXISTS(SELECT 1 FROM run_deletion_auth.issuers)
        OR EXISTS(SELECT 1 FROM run_deletion_auth.tabs)
        OR EXISTS(SELECT 1 FROM run_deletion_auth.audit)
    `);
    if (rowCount) throw new Error("mock_reset_run_deletion_evidence");
  }
  const { rows } = await client.query<{ initialized: boolean }>(`
    SELECT to_regnamespace('run_deletion') IS NOT NULL AS initialized
  `);
  if (!rows[0]?.initialized) return;
  const { rows: state } = await client.query<{ preserve: boolean }>(`
    SELECT EXISTS(SELECT 1 FROM run_deletion.control WHERE enabled OR generation IS NOT NULL)
      OR EXISTS(SELECT 1 FROM run_deletion.approvals)
      OR EXISTS(SELECT 1 FROM run_deletion.attempts)
      OR EXISTS(SELECT 1 FROM run_deletion.receipts) AS preserve
  `);
  if (state[0]?.preserve) throw new Error("mock_reset_run_deletion_evidence");
}
