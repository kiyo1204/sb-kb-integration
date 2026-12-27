import { getAccessToken, getAuthenticationRevision } from "./auth-client";
import {
  currentRunDeletionTab,
  isRunDeletionTabCurrent,
  runDeletionRequest,
} from "./run-deletion-tab";

type Scope = "DELETE" | "LOOKUP" | "TERMINATE" | "HISTORY";
export type RunDeletionIntent =
  | {
      scope: "DELETE";
      target: string;
      operationId: string;
      name: string;
      reason: "created_by_mistake" | "no_longer_needed";
    }
  | { scope: "LOOKUP"; target: string }
  | {
      scope: "TERMINATE";
      target: string;
      operationId: string;
      receiptId: string;
      receiptGeneration: string;
    }
  | { scope: "HISTORY" };

type Challenge<T> = { challengeId: string; options: T };

export class RunDeletionRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

function ceremony(cancellation?: AbortSignal) {
  const token = getAccessToken();
  if (!token) throw new RunDeletionRequestError(401, "authentication_required");
  const revision = getAuthenticationRevision();
  const tab = currentRunDeletionTab();
  const signal = cancellation
    ? AbortSignal.any([tab.controller.signal, cancellation])
    : tab.controller.signal;
  function ensureCurrent() {
    if (
      revision !== getAuthenticationRevision() ||
      !isRunDeletionTabCurrent(tab)
    ) {
      throw new RunDeletionRequestError(403, "run_delete_auth_denied");
    }
  }
  const post = async <T>(path: string, data: object): Promise<T> => {
    ensureCurrent();
    signal.throwIfAborted();
    const response = await runDeletionRequest(
      path,
      token,
      tab.proof,
      data,
      signal,
    );
    ensureCurrent();
    const result = await response.json();
    ensureCurrent();
    if (!response.ok)
      throw new RunDeletionRequestError(
        response.status,
        result.error ?? "run_delete_unavailable",
      );
    return result as T;
  };
  return { post, signal };
}

export async function registerRunDeletionPasskey(
  issuerId: string,
  enrollmentCode: string,
  cancellation?: AbortSignal,
) {
  const { post, signal } = ceremony(cancellation);
  const { challengeId, options } = await post<
    Challenge<PublicKeyCredentialCreationOptionsJSON>
  >("challenge", { scope: "ENROLL", issuerId, enrollmentCode });
  const registered = await navigator.credentials.create({
    signal,
    publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options),
  });
  if (!(registered instanceof PublicKeyCredential))
    throw new RunDeletionRequestError(403, "run_delete_auth_denied");
  return post<{ registered: true }>("verify", {
    challengeId,
    response: registered.toJSON(),
  });
}

export async function runDeletionAvailability(signal: AbortSignal) {
  const token = getAccessToken();
  if (!token) return null;
  const response = await fetch("/api/research/run-deletion-auth/availability", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: "{}",
    cache: "no-store",
    redirect: "error",
    signal,
  });
  if (!response.ok) return null;
  const value = await response.json();
  return typeof value?.deletion === "boolean"
    ? { deletion: value.deletion as boolean, usedRuns: value.usedRuns === true }
    : null;
}

export async function authorizeRunDeletion(
  issuerId: string,
  intent: RunDeletionIntent,
) {
  const { post, signal } = ceremony();
  const { challengeId, options } = await post<
    Challenge<PublicKeyCredentialRequestOptionsJSON>
  >("challenge", { ...intent, issuerId });
  const assertion = await navigator.credentials.get({
    signal,
    publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
  });
  if (!(assertion instanceof PublicKeyCredential))
    throw new RunDeletionRequestError(403, "run_delete_auth_denied");
  const { exchangeId } = await post<{ exchangeId: string }>("verify", {
    challengeId,
    response: assertion.toJSON(),
  });
  const { credential, expiresAt } = await post<{
    credential: string;
    expiresAt: string;
  }>("exchange", { exchangeId });
  return {
    expiresAt,
    scope: intent.scope satisfies Scope,
    perform<T>(
      action:
        "preview" | "reserve" | "confirm" | "lookup" | "terminate" | "history",
      options: {
        receiptId?: string;
        receiptGeneration?: string;
        confirmation?: string;
      } = {},
    ) {
      return post<T>(action, { ...intent, ...options, credential });
    },
  };
}
