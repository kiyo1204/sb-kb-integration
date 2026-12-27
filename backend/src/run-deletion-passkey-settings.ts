import { isIP } from "node:net";
import { isUuid } from "./delivery-reliability.js";

export function runDeletionAdministration(env: NodeJS.ProcessEnv) {
  const issuerId = env.RUN_DELETION_INITIAL_ISSUER_ID?.toLowerCase();
  const recoveryOfficer = env.RUN_DELETION_RECOVERY_OFFICER_ID?.toLowerCase();
  if (!isUuid(issuerId) || !isUuid(recoveryOfficer)) return null;

  const administration = env.RUN_DELETION_ADMINISTRATION ?? "separate";
  if (administration === "separate" && issuerId !== recoveryOfficer) {
    return { administration, issuerId } as const;
  }
  if (administration === "single" && issuerId === recoveryOfficer &&
      env.RUN_DELETION_SINGLE_RECOVERY === "external-admin") {
    return { administration, issuerId } as const;
  }
  return null;
}

export function runDeletionPasskeySettings(env: NodeJS.ProcessEnv) {
  if (env.RUN_DELETION_PASSKEYS !== "1") return null;
  const mode = env.RUN_DELETION_PASSKEY_MODE;
  const origin = env.RUN_DELETION_PASSKEY_ORIGIN;
  const rpID = env.RUN_DELETION_PASSKEY_RP_ID;
  const generation = env.RUN_DELETION_GENERATION?.toLowerCase();
  const connectionString = env.RUN_DELETION_PASSKEY_DATABASE_URL;
  if (
    !origin ||
    !rpID ||
    !isUuid(generation) ||
    !connectionString ||
    !env.DATABASE_URL
  )
    return null;
  try {
    const url = new URL(origin);
    if (url.origin !== origin || url.hostname !== rpID) return null;
    const regular = new URL(env.DATABASE_URL);
    const scoped = new URL(connectionString);
    if (
      !["postgres:", "postgresql:"].includes(scoped.protocol) ||
      scoped.hostname !== regular.hostname ||
      (scoped.port || "5432") !== (regular.port || "5432") ||
      scoped.pathname !== regular.pathname
    )
      return null;

    if (
      mode === "synthetic" &&
      env.NODE_ENV === "development" &&
      env.STAGE1_MOCK_DATA === "ONLY_SYNTHETIC" &&
      url.protocol === "http:" &&
      rpID === "localhost" &&
      connectionString === env.DATABASE_URL &&
      /^\/stage1_mock_run_delete_[a-f0-9]{8}$/.test(regular.pathname)
    ) {
      return {
        origin,
        rpID,
        generation,
        connectionString,
        mode,
        ordinaryConnection: env.DATABASE_URL,
      } as const;
    }
    const administration = runDeletionAdministration(env);
    if (
      mode !== "production" ||
      env.NODE_ENV !== "production" ||
      url.protocol !== "https:" ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(rpID) ||
      isIP(rpID) ||
      rpID.endsWith(".localhost") ||
      !administration ||
      !scoped.username ||
      decodeURIComponent(scoped.username) ===
        decodeURIComponent(regular.username)
    )
      return null;
    return {
      origin,
      rpID,
      generation,
      connectionString,
      initialIssuer: administration.issuerId,
      mode,
    } as const;
  } catch {
    return null;
  }
}
