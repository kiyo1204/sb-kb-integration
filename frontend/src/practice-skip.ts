import {
  getPracticeOwnerDigest,
  readPracticeRecord,
  createInitialSbPracticeProgress,
  createInitialKitPracticeProgress,
  createInitialIntegrationPracticeProgress,
  isValidSbPracticeProgress,
  isValidKitPracticeProgress,
  isValidIntegrationPracticeProgress,
  isValidPracticeNavigation,
  isPracticeStepComplete,
  type PracticeNavigation,
} from "./practice-progress";
import {
  captureObservationContext,
  isObservationContextCurrent,
  isExperimentClientStale,
  type ObservationContext,
} from "./auth-client";
import { newClientId } from "./client-identity";
import {
  hasCompletedPracticeProgress,
  hasValidPracticeCompletionMarker,
} from "./practice-completion";

export type PracticeSkipScope = Readonly<{
  context: ObservationContext;
  ownerDigest: string;
}>;

export function capturePracticeSkipScope(
  sessionId: string,
): PracticeSkipScope | null {
  const context = captureObservationContext(sessionId, true);
  const ownerDigest = getPracticeOwnerDigest();
  return ownerDigest &&
    context.origin &&
    !isExperimentClientStale() &&
    navigator.onLine
    ? { context, ownerDigest }
    : null;
}

export function isPracticeSkipScopeCurrent(
  scope: PracticeSkipScope | null,
  sessionId: string,
): boolean {
  return (
    !!scope &&
    scope.context.sessionId === sessionId &&
    isObservationContextCurrent(scope.context) &&
    !isExperimentClientStale() &&
    scope.ownerDigest === getPracticeOwnerDigest() &&
    navigator.onLine
  );
}

// A temporary, unique probe never touches the existing progress or completion keys.
export function practiceSkipStorageProblem(sessionId: string): string | null {
  try {
    if (!hasValidPracticeCompletionMarker(sessionId))
      return "保存された練習完了情報を確認できません。";
    const sb = readPracticeRecord(
      sessionId,
      "PRIOR",
      createInitialSbPracticeProgress,
      isValidSbPracticeProgress,
    );
    const kb = readPracticeRecord(
      sessionId,
      "KB",
      createInitialKitPracticeProgress,
      isValidKitPracticeProgress,
    );
    const integration = readPracticeRecord(
      sessionId,
      "INTEGRATION",
      createInitialIntegrationPracticeProgress,
      isValidIntegrationPracticeProgress,
    );
    const navigation = readPracticeRecord(
      sessionId,
      "navigation",
      (): PracticeNavigation => ({ mode: "PRIOR" }),
      isValidPracticeNavigation,
    );
    if (
      [sb, kb, integration, navigation].some(
        (record) => record.status !== "ready",
      )
    )
      return "保存された練習内容を確認できません。";
    if (
      hasCompletedPracticeProgress(sessionId) ||
      (isPracticeStepComplete("PRIOR", sb.value) &&
        isPracticeStepComplete("KB", kb.value) &&
        isPracticeStepComplete("INTEGRATION", integration.value))
    )
      return "操作練習はすでに完了しています。練習を終了してください。";
    const probe = "sbkb-practice-skip-probe:" + newClientId();
    sessionStorage.setItem(probe, "1");
    let valid = false;
    try {
      valid = sessionStorage.getItem(probe) === "1";
    } finally {
      sessionStorage.removeItem(probe);
    }
    return valid ? null : "練習の保存領域を確認できません。";
  } catch {
    return "練習の保存領域を確認できません。";
  }
}
