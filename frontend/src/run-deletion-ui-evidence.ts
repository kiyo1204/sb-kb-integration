export const runDeletionUuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export type Receipt = {
  id: string;
  state: "PENDING" | "CONFIRMED" | "TERMINATED";
  receiptId: string;
  operationId: string;
  generation: string;
  deletedAt?: string;
};

export function readReceipt(value: unknown, target: string): Receipt | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Partial<Receipt>;
  if (
    r.id !== target ||
    (r.state !== "PENDING" && r.state !== "CONFIRMED" && r.state !== "TERMINATED") ||
    typeof r.receiptId !== "string" || !runDeletionUuid.test(r.receiptId) ||
    typeof r.operationId !== "string" || !runDeletionUuid.test(r.operationId) ||
    typeof r.generation !== "string" || !runDeletionUuid.test(r.generation) ||
    (r.state === "CONFIRMED" &&
      (typeof r.deletedAt !== "string" || !Number.isFinite(Date.parse(r.deletedAt))))
  ) return null;
  return r as Receipt;
}

export function sameReceipt(a: Receipt, b: Receipt) {
  return a.id === b.id && a.receiptId === b.receiptId &&
    a.operationId === b.operationId && a.generation === b.generation;
}

export function matchesDeletionHold(receipt: Receipt, hold: ReturnType<typeof deletionHold>) {
  return hold === null || hold === receipt.operationId;
}

// Only an operation identifier is stored. No authentication or receipt data
// is persisted, and the marker can never prove that deletion succeeded.
export const deletionHoldKey = (id: string) => "run-deletion-pending:" + id;

export function deletionHold(id: string) {
  try {
    const value = localStorage.getItem(deletionHoldKey(id));
    return value === null || runDeletionUuid.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function saveDeletionHold(id: string, operationId: string) {
  localStorage.setItem(deletionHoldKey(id), operationId);
  if (deletionHold(id) !== operationId) throw new Error("Deletion hold could not be stored");
}

export function clearDeletionHold(id: string, operationId: string) {
  if (deletionHold(id) === operationId) {
    try {
      localStorage.removeItem(deletionHoldKey(id));
    } catch {
      // Leave the marker in place if storage became unavailable.
    }
  }
}
