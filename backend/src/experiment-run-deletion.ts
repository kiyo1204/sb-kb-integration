import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { isUuid } from "./delivery-reliability.js";

type Query = (
  statement: string,
  values: unknown[],
) => Promise<{ rows: { result: unknown }[] }>;
export type RunDeletionPurpose = "DELETE" | "LOOKUP" | "TERMINATE";
type Authorization = { credential: string; tabProof: string };
type Selection = {
  id: string;
  receiptId: string;
  operationId: string;
  generation: string;
};
type Attempt = Selection & {
  state: "PENDING" | "TERMINATED" | "CONFIRMED";
  deletedAt?: string;
};
type Lookup =
  | Attempt
  | {
      id: string;
      state: "UNKNOWN";
      receiptId: null;
      operationId: null;
      generation: null;
    };
type Target = {
  id: string;
  name: string;
  runKind: "normal" | "rehearsal";
  createdAt: string;
  deadlineMode: "timed" | "manual_only";
  integrationSeconds: number | null;
  materialTitle: string;
  materialVersion: number;
  materialVersionId: string;
  catalogVersionId: string;
  kitId: string;
  goalMapId: string;
  state?: "PREPARING" | "ENDED";
  hidden?: boolean;
  visibilityRevision?: number;
  counts?: Record<string, number>;
};
type Preview = {
  target: Target;
  issuanceId: string;
  fingerprint: string;
  expiresAt: string;
};
type Confirmation = {
  id: string;
  generation: string;
  createdAt: string;
  deadlineMode: Target["deadlineMode"];
  issuanceId: string;
  fingerprint: string;
  expiresAt: string;
};
type Decision = {
  confirmation: string;
  name: string;
  reason: "created_by_mistake" | "no_longer_needed";
};

function verifier(value: string) {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value))
    throw new Error("run_delete_permission_required");
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** This store requires the named DB capabilities. No HTTP route or authentication
 * middleware instantiates it in phase 1. The next stage must supply the separately
 * authenticated issuer and the recovery generation from outside the restored DB. */
export function createRunDeletionStore(query: Query, generation: string) {
  if (!isUuid(generation)) throw new Error("run_delete_unavailable");
  const epoch = generation.toLowerCase();
  const confirmationKey = randomBytes(32);
  const mac = (encoded: string) =>
    createHmac("sha256", confirmationKey).update(encoded).digest();

  async function call<Result>(
    statement: string,
    ...values: unknown[]
  ): Promise<Result> {
    const { rows } = await query(statement, [epoch, ...values]);
    if (rows.length !== 1) throw new Error("run_delete_unavailable");
    return rows[0].result as Result;
  }

  function values(auth: Authorization) {
    return [verifier(auth.credential), verifier(auth.tabProof)] as const;
  }

  function decisionFor(target: string, decision: Decision): Confirmation {
    const token = decision.confirmation;
    if (
      typeof token !== "string" ||
      token.length > 2048 ||
      !/^[\w-]+\.[\w-]+$/.test(token)
    )
      throw new Error("run_delete_stale");
    const [payload, signature] = token.split(".");
    const actual = Buffer.from(signature, "base64url");
    const expected = mac(payload);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      throw new Error("run_delete_stale");
    const proof = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as Confirmation;
    if (
      !isUuid(target) ||
      proof.id !== target.toLowerCase() ||
      proof.generation !== epoch ||
      !(Date.parse(proof.expiresAt) > Date.now())
    )
      throw new Error("run_delete_stale");
    return proof;
  }

  return {
    requestApproval(
      target: string,
      purpose: RunDeletionPurpose,
      tabProof: string,
    ) {
      return call<string>(
        "SELECT run_deletion.request_approval($1,$2,$3,$4) AS result",
        target,
        purpose,
        verifier(tabProof),
      );
    },

    async exchange(approval: string, tabProof: string) {
      const credential = randomBytes(32).toString("hex");
      const expiresAt = await call<Date>(
        "SELECT run_deletion.exchange($1,$2,$3,$4) AS result",
        approval,
        verifier(tabProof),
        verifier(credential),
      );
      return { credential, expiresAt };
    },

    async preview(target: string, auth: Authorization) {
      const snapshot = await call<Preview>(
        "SELECT run_deletion.preview($1,$2,$3,$4) AS result",
        target,
        ...values(auth),
      );
      const proof: Confirmation = {
        id: snapshot.target.id,
        generation: epoch,
        createdAt: snapshot.target.createdAt,
        deadlineMode: snapshot.target.deadlineMode,
        issuanceId: snapshot.issuanceId,
        fingerprint: snapshot.fingerprint,
        expiresAt: snapshot.expiresAt,
      };
      const payload = Buffer.from(JSON.stringify(proof), "utf8").toString(
        "base64url",
      );
      return {
        target: snapshot.target,
        confirmation: payload + "." + mac(payload).toString("base64url"),
      };
    },

    reserve(
      target: string,
      operationId: string,
      auth: Authorization,
      decision: Decision,
    ) {
      const proof = decisionFor(target, decision);
      return call<Attempt>(
        "SELECT run_deletion.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS result",
        target,
        operationId,
        ...values(auth),
        proof.issuanceId,
        proof.fingerprint,
        decision.name,
        decision.reason,
        proof.expiresAt,
      );
    },

    confirm(selection: Selection, auth: Authorization, decision: Decision) {
      const proof = decisionFor(selection.id, decision);
      if (selection.generation !== epoch) throw new Error("run_delete_stale");
      return call<Attempt & { purgedSessions?: string[] }>(
        "SELECT run_deletion.confirm($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS result",
        selection.id,
        selection.receiptId,
        selection.operationId,
        ...values(auth),
        proof.issuanceId,
        proof.fingerprint,
        decision.name,
        decision.reason,
        proof.expiresAt,
      );
    },

    lookup(target: string, auth: Authorization) {
      return call<Lookup>(
        "SELECT run_deletion.lookup($1,$2,$3,$4) AS result",
        target,
        ...values(auth),
      );
    },

    terminate(selection: Selection, auth: Authorization) {
      return call<Attempt>(
        "SELECT run_deletion.terminate($1,$2,$3,$4,$5,$6,$7) AS result",
        selection.id,
        ...values(auth),
        selection.receiptId,
        selection.operationId,
        selection.generation,
      );
    },
  };
}

/** The caller must already have authenticated the issuer independently. The
 * issuer connection has no privilege to read receipts or delete a run. */
export function createRunDeletionIssuer(query: Query, generation: string) {
  if (!isUuid(generation)) throw new Error("run_delete_unavailable");
  return {
    approve(approvalId: string, authenticatedIssuerId: string) {
      return query("SELECT run_deletion.approve($1,$2,$3) AS result", [
        generation,
        approvalId,
        authenticatedIssuerId,
      ]);
    },
    revoke(approvalId: string) {
      return query("SELECT run_deletion.revoke_approval($1,$2) AS result", [
        generation,
        approvalId,
      ]);
    },
    async history(since: Date) {
      const result = await query(
        "SELECT run_deletion.approval_history($1,$2) AS result",
        [generation, since],
      );
      return result.rows[0].result as Array<{
        id: string;
        run_id: string;
        purpose: RunDeletionPurpose;
        issuer_id: string;
        approved_at: string;
        redeemed_at: string | null;
        revoked_at: string | null;
      }>;
    },
  };
}
