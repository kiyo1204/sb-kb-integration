import { createHash } from "node:crypto";
import type { Request, Response } from "express";
import type { Pool } from "pg";

export const legacyOwnerId = "00000000-0000-4000-8000-000000000001";
export const researcherCredential = /^r67_[A-Za-z0-9_-]{43}$/;
export const invitationCredential = /^i67_[A-Za-z0-9_-]{43}$/;

export function containsResearcherCredential(value: string) {
  return /(?:r67_|i67_)[A-Za-z0-9_-]{43}/.test(value);
}

export function codeDigest(code: string) {
  return createHash("sha256").update(code, "utf8").digest("hex");
}

export type ResearcherPrincipal = {
  role: "researcher";
  researcherRole: "OWNER" | "RESEARCHER";
  researcherId: string;
  displayName: string;
  credentialGeneration: number;
};

export const legacyOwner: ResearcherPrincipal = {
  role: "researcher",
  researcherRole: "OWNER",
  researcherId: legacyOwnerId,
  displayName: "主管理者",
  credentialGeneration: 0,
};

export function missingResearcherSchema(error: unknown) {
  const code = (error as { code?: string } | null)?.code;
  return code === "42P01" || code === "3F000";
}

export async function authenticateResearcher(pool: Pool, hash: string) {
  const result = await pool.query<ResearcherPrincipal>(
    `SELECT 'researcher' AS role, role AS "researcherRole", id AS "researcherId",
       display_name AS "displayName", credential_generation AS "credentialGeneration"
     FROM researcher_access.accounts
     WHERE credential_hash=$1 AND role='RESEARCHER' AND status='ACTIVE'`,
    [hash],
  );
  return result.rows[0] ?? null;
}

const resources = new Set([
  "assessments", "concepts", "data-management", "event-exports", "experiment-runs", "goal-maps",
  "kits", "links", "maps", "materials", "researchers", "run-deletion-auth",
  "session-stages", "sessions", "stage1", "surveys",
]);
const methods = new Set(["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE"]);

export async function recordResearcherRequest(pool: Pool, request: Request, actor: ResearcherPrincipal) {
  const path = request.path.split("/").filter(Boolean);
  const resource = path[0]?.toLowerCase() === "research" ? path[1]?.toLowerCase() : path[0]?.toLowerCase();
  try {
    const result = await pool.query(
      `WITH authorized AS (
         SELECT id FROM researcher_access.accounts WHERE id=$1 AND credential_generation=$4
         AND status='ACTIVE' AND (role='OWNER' OR credential_hash IS NOT NULL)
       ), used AS (
         UPDATE researcher_access.accounts SET last_used_at=clock_timestamp()
         WHERE id IN (SELECT id FROM authorized) AND (last_used_at IS NULL OR last_used_at<clock_timestamp()-interval '1 minute')
       )
       INSERT INTO researcher_access.audit(actor_id,action,resource,method)
       SELECT id,'REQUEST',$2,$3 FROM authorized`,
      [actor.researcherId, resource && resources.has(resource) ? resource : "other",
        methods.has(request.method) ? request.method : null, actor.credentialGeneration],
    );
    return result.rowCount === 1;
  } catch (error) {
    // Legacy maintenance and compatibility runs can precede this additive migration.
    if (actor.researcherRole !== "OWNER" || !missingResearcherSchema(error)) throw error;
    return true;
  }
}

// Long exports hold a snapshot that can predate suspension. Use a current
// read (outside that snapshot) immediately before admitting the response.
export async function admitResearcherOutput(pool: Pick<Pool, "query">, response: Response) {
  const actor = response.locals.principal as ResearcherPrincipal;
  if (actor.researcherRole !== "RESEARCHER") return true;
  const result = await pool.query(
    `SELECT 1 FROM researcher_access.accounts WHERE id=$1 AND credential_generation=$2
       AND role='RESEARCHER' AND status='ACTIVE' AND credential_hash IS NOT NULL`,
    [actor.researcherId, actor.credentialGeneration],
  );
  if (result.rowCount) return true;
  response.status(401).json({ error: "authentication_required" });
  return false;
}
