import { randomBytes } from "node:crypto";
import { Router, type Express, type RequestHandler } from "express";
import type { Pool, PoolClient } from "pg";
import { principalOf } from "./access-control.js";
import { isUuid } from "./delivery-reliability.js";
import { loadResearchTextSafety } from "./research-output-safety.js";
import { codeDigest, invitationCredential, legacyOwnerId } from "./researcher-identity.js";

const profile = `id, role, display_name AS "displayName", status, created_at AS "createdAt",
  last_used_at AS "lastUsedAt", credential_generation AS "credentialGeneration",
  (credential_hash IS NOT NULL OR role='OWNER') AS "hasCredential"`;
const base = "/api/research/researchers";

class ResearcherError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

function input(value: unknown, key: string) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== 1 || !Object.hasOwn(value, key)) {
    throw new ResearcherError(400, "invalid_request");
  }
  return (value as Record<string, unknown>)[key];
}

const code = (prefix: string) => prefix + randomBytes(32).toString("base64url");
const unavailableInvite = () => new ResearcherError(404, "invitation_unavailable");

function endpoint(handle: RequestHandler): RequestHandler {
  return async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    try {
      await handle(req, res, next);
    } catch (error) {
      if (error instanceof ResearcherError) return void res.status(error.status).json({ error: error.code });
      res.status(503).json({ error: "researcher_access_unavailable" });
    }
  };
}

async function transaction<T>(pool: Pool, handle: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  let destroy = false;
  try {
    await client.query("BEGIN");
    const result = await handle(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => { destroy = true; });
    throw error;
  } finally {
    client.release(destroy);
  }
}

async function lockedResearcher(client: PoolClient, id: unknown, expectedState?: string) {
  if (!isUuid(id)) throw new ResearcherError(404, "not_found");
  const result = await client.query(
    `SELECT ${profile} FROM researcher_access.accounts WHERE id=$1 AND role='RESEARCHER' FOR UPDATE`,
    [id],
  );
  if (!result.rows[0]) throw new ResearcherError(404, "not_found");
  const actor = result.rows[0];
  // Read after acquiring the account lock so that a concurrent invitation
  // committed while waiting for that lock is visible to this statement.
  if (expectedState !== undefined) {
    const pending = await client.query<{ id: string }>(
      `SELECT id FROM researcher_access.invitations
       WHERE researcher_id=$1 AND generation=$2 AND revoked_at IS NULL
         AND consumed_at IS NULL AND expires_at>clock_timestamp()`,
      [id, actor.credentialGeneration],
    );
    if (expectedState !== actor.credentialGeneration + ":" + (pending.rows[0]?.id ?? "-")) {
      throw new ResearcherError(409, "researcher_state_conflict");
    }
  }
  return actor;
}

async function revokeInvitations(client: PoolClient, id: string) {
  await client.query(
    `UPDATE researcher_access.invitations SET revoked_at=clock_timestamp()
     WHERE researcher_id=$1 AND revoked_at IS NULL AND consumed_at IS NULL`, [id],
  );
}

function audit(client: PoolClient, actor: string, target: string, action: string) {
  return client.query(
    "INSERT INTO researcher_access.audit(actor_id,target_id,action) VALUES($1,$2,$3)", [actor, target, action],
  );
}

export function registerResearcherEnrollment(app: Express, pool: Pool) {
  app.post("/api/researcher-enrollment", endpoint(async (req, res) => {
    if (!req.is("application/json") || Object.keys(req.query).length) {
      throw new ResearcherError(400, "invalid_request");
    }
    const supplied = input(req.body, "invitationCode");
    if (typeof supplied !== "string" || !invitationCredential.test(supplied)) throw unavailableInvite();
    const hash = codeDigest(supplied);
    const result = await transaction(pool, async (client) => {
      // Always lock the account first, in the same order as cancellation and reissue.
      const target = await client.query<{ researcher_id: string }>(
        "SELECT researcher_id FROM researcher_access.invitations WHERE code_hash=$1", [hash],
      );
      if (!target.rows[0]) throw unavailableInvite();
      const actor = await lockedResearcher(client, target.rows[0].researcher_id);
      if (actor.status !== "ACTIVE" || actor.hasCredential) throw unavailableInvite();
      const consumed = await client.query(
        `UPDATE researcher_access.invitations SET consumed_at=clock_timestamp()
         WHERE code_hash=$1 AND generation=$2 AND revoked_at IS NULL AND consumed_at IS NULL
         AND expires_at>clock_timestamp()`, [hash, actor.credentialGeneration],
      );
      if (!consumed.rowCount) throw unavailableInvite();
      const accessCode = code("r67_");
      const { rows: [current] } = await client.query<{ generation: number }>(
        `UPDATE researcher_access.accounts SET credential_hash=$2, credential_generation=credential_generation+1
         WHERE id=$1 RETURNING credential_generation AS generation`,
        [actor.id, codeDigest(accessCode)],
      );
      await audit(client, actor.id, actor.id, "ENROLL");
      return { researcherId: actor.id, accessCode, credentialGeneration: current.generation };
    });
    res.status(201).json(result);
  }));
}

export function registerResearcherManagement(app: Express, pool: Pool) {
  const router = Router();
  router.use((_req, res, next) => {
    const actor = principalOf(res);
    if (actor.role !== "researcher" || actor.researcherRole !== "OWNER") {
      return res.status(403).json({ error: "forbidden" });
    }
    next();
  });
  router.get("/", endpoint(async (_req, res) => {
    const result = await pool.query(`
      SELECT ${profile}, (
        SELECT jsonb_build_object('invitationId',i.id,'expiresAt',i.expires_at)
        FROM researcher_access.invitations i
        WHERE i.researcher_id=a.id AND i.generation=a.credential_generation
          AND i.consumed_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>clock_timestamp()
      ) AS "pendingInvitation"
      FROM researcher_access.accounts a ORDER BY role, created_at, id
    `);
    res.json({ researchers: result.rows });
  }));
  router.get("/audit", endpoint(async (req, res) => {
    const before = req.query.before;
    if (before !== undefined && (typeof before !== "string" || !/^[1-9][0-9]{0,18}$/.test(before) ||
        BigInt(before) > 9223372036854775807n)) {
      throw new ResearcherError(400, "invalid_request");
    }
    const { rows } = await pool.query(
      `SELECT sequence::text AS cursor, at, actor_id AS "actorId", target_id AS "targetId", action, resource, method
       FROM researcher_access.audit WHERE ($1::bigint IS NULL OR sequence<$1)
       AND action<>'REQUEST' ORDER BY sequence DESC LIMIT 101`, [before ?? null],
    );
    const entries = rows.slice(0, 100);
    res.json({ entries, nextBefore: rows.length > 100 ? entries.at(-1).cursor : null });
  }));
  router.post("/", endpoint(async (req, res) => {
    const supplied = input(req.body, "displayName");
    const name = typeof supplied === "string" ? supplied.normalize("NFKC").trim() : "";
    if (!name || Array.from(name).length > 80 || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(String(supplied)) ||
        (await loadResearchTextSafety(pool)).containsSecret(name)) {
      throw new ResearcherError(400, "invalid_request");
    }
    const researcher = await transaction(pool, async (client) => {
      const { rows: [created] } = await client.query(
        `INSERT INTO researcher_access.accounts(role,display_name) VALUES('RESEARCHER',$1) ON CONFLICT (display_name) DO NOTHING RETURNING ${profile}`, [name],
      );
      if (!created) throw new ResearcherError(409, "display_name_conflict");
      await audit(client, legacyOwnerId, created.id, "CREATE");
      return created;
    });
    res.status(201).json({ researcher });
  }));
  router.patch("/:id/status", endpoint(async (req, res) => {
    const status = input(req.body, "status");
    if (status !== "ACTIVE" && status !== "SUSPENDED") throw new ResearcherError(400, "invalid_request");
    const researcher = await transaction(pool, async (client) => {
      const actor = await lockedResearcher(client, req.params.id, req.get("X-Researcher-State"));
      if (actor.status === status) return actor;
      const { rows: [updated] } = await client.query(
        `UPDATE researcher_access.accounts SET status=$2, credential_hash=NULL,
           credential_generation=credential_generation+1 WHERE id=$1 RETURNING ${profile}`, [actor.id, status],
      );
      await revokeInvitations(client, actor.id);
      await audit(client, legacyOwnerId, actor.id, status === "ACTIVE" ? "RESUME" : "SUSPEND");
      return updated;
    });
    res.json({ researcher });
  }));
  router.post("/:id/invitations", endpoint(async (req, res) => {
    const replace = input(req.body, "replaceCredential");
    if (typeof replace !== "boolean") throw new ResearcherError(400, "invalid_request");
    const result = await transaction(pool, async (client) => {
      const actor = await lockedResearcher(client, req.params.id, req.get("X-Researcher-State"));
      if (actor.status !== "ACTIVE" || (actor.hasCredential && !replace)) {
        throw new ResearcherError(409, "researcher_state_conflict");
      }
      await revokeInvitations(client, actor.id);
      const generation = actor.credentialGeneration + (replace ? 1 : 0);
      if (replace) {
        await client.query(
          "UPDATE researcher_access.accounts SET credential_hash=NULL,credential_generation=$2 WHERE id=$1",
          [actor.id, generation],
        );
      }
      const invitationCode = code("i67_");
      const { rows: [invitation] } = await client.query(
        `INSERT INTO researcher_access.invitations(researcher_id,generation,code_hash,expires_at)
         VALUES($1,$2,$3,clock_timestamp()+interval '30 minutes')
         RETURNING id AS "invitationId", expires_at AS "expiresAt"`,
        [actor.id, generation, codeDigest(invitationCode)],
      );
      await audit(client, legacyOwnerId, actor.id, replace ? "REISSUE" : "INVITE");
      return { ...invitation, invitationCode };
    });
    res.status(201).json(result);
  }));
  router.delete("/:id/invitations/:invitationId", endpoint(async (req, res) => {
    if (!isUuid(req.params.invitationId)) throw new ResearcherError(404, "not_found");
    await transaction(pool, async (client) => {
      const actor = await lockedResearcher(client, req.params.id, req.get("X-Researcher-State"));
      const result = await client.query(
        `UPDATE researcher_access.invitations SET revoked_at=clock_timestamp()
         WHERE id=$1 AND researcher_id=$2 AND consumed_at IS NULL AND revoked_at IS NULL`,
        [req.params.invitationId, actor.id],
      );
      if (!result.rowCount) throw new ResearcherError(404, "not_found");
      await audit(client, legacyOwnerId, actor.id, "CANCEL");
    });
    res.status(204).end();
  }));
  app.use(base, router);
}
