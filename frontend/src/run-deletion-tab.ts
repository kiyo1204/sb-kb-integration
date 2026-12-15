const endpoint = "/api/research/run-deletion-auth/";
type Tab = Readonly<{ proof: string; controller: AbortController }>;
export type RunDeletionRevocation = "not-needed" | "confirmed" | "unconfirmed";
let tab: Tab | undefined;

export function currentRunDeletionTab() {
  tab ??= {
    proof: Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join(""),
    controller: new AbortController(),
  };
  return tab;
}

export function isRunDeletionTabCurrent(candidate: Tab) {
  return tab === candidate;
}

export function runDeletionRequest(
  path: string,
  token: string,
  proof: string,
  body: object,
  signal: AbortSignal,
) {
  return fetch(endpoint + path, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ...body, tabProof: proof }),
    signal,
    cache: "no-store",
    keepalive: path === "logout",
    redirect: "error",
  });
}

export async function discardRunDeletionTab(
  token: string | null,
): Promise<RunDeletionRevocation> {
  const previous = tab;
  tab = undefined;
  if (!previous) return "not-needed";
  previous.controller.abort();
  if (!token) return "unconfirmed";
  try {
    const response = await runDeletionRequest(
      "logout",
      token,
      previous.proof,
      {},
      AbortSignal.timeout(5000),
    );
    if (response.ok && (await response.json())?.revoked === true) {
      return "confirmed";
    }
  } catch {
    // Network or response loss leaves the server outcome unknown.
  }
  return "unconfirmed";
}
