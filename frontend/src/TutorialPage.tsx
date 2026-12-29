import { confirmDiscardPartName, useDismissMapEditor } from "./useDismissMapEditor";
import { conceptDeletion, linkDeletion, useMapDeletion } from "./useMapDeletion";
import { BoardMark, MapBoard, BoardTools } from "./MapBoard";
import { useCommandGuard } from "./learner-commands";
import { practiceReconnectionPosition } from "./link-label-placement";
import { LearnerMapActions, LearnerMapViewActions, PracticeSaveStatus, PracticeTaskProgress } from "./LearnerMapControls";
import PracticeEditorDrawer from "./PracticeEditorDrawer";
import SbLinkEditorDrawer from "./SbLinkEditorDrawer";
import { usePracticeLinkDirection } from "./use-practice-link-direction";
import { confirmDiscardSbLinkName } from "./sb-link-editor-confirmation";
import { KitLinkEditorFields, KitPartActions, LinkReconnectionStatus } from "./KitPartActions";
import { readKitLinkHints, readKitLinkResults, type KitLinkHint } from "./kit-link-results";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ConceptCanvas,
  KitBuildFeedbackCheckButton,
  KitBuildFeedbackResultDisplay,
  KitLinkFeedbackLegend,
  type MapLink,
  type PracticeReconnectionConnector,
  type PracticeReconnectionDraft,
} from "./MapPage";
import type { IntegrationDisplaySettings } from "./integration-display-settings";
import IntegrationPractice from "./IntegrationPractice";
import { markPracticeCompleted } from "./practice-completion";
import { newClientId } from "./client-identity";
import {
  createInitialIntegrationPracticeProgress,
  createInitialKitPracticeProgress,
  createInitialSbPracticeProgress,
  canSubmitKitPractice,
  isPracticeStepComplete,
  isValidIntegrationPracticeProgress,
  isValidKitPracticeProgress,
  isValidPracticeNavigation,
  isValidSbPracticeProgress,
  getPracticeOwnerDigest,
  kitPracticeMapSignature,
  readPracticeRecord,
  usePracticeProgress,
  writePracticeRecord,
  photosynthesisKitConcepts,
  practiceSbSeedId,
  photosynthesisKitLinks,
  type KitConceptPlacement,
  type KitLinkPlacement,
  type KitPracticeProgress,
  type KitPracticeResult,
  type PracticeStep,
  type SbPracticeProgress,
} from "./practice-progress";

const mapId = "practice";
const id = () => `practice-${newClientId()}`;
const practiceSteps: { mode: PracticeStep; title: string }[] = [
  { mode: "PRIOR", title: "Scratch-Build" },
  { mode: "KB", title: "Kit-Build" },
  { mode: "INTEGRATION", title: "統合マップ" },
];
type SbPracticeTask = { key: SbPracticeProgress["completedTasks"][number]; label: string };
type KitPracticeTask = { key: "kit.place" | "kit.judge" | "kit.submit"; label: string };
const sbPracticeTasks: SbPracticeTask[] = [
  { key: "concept.add", label: "概念を追加する" },
  { key: "concept.rename", label: "概念の名前を変更する" },
  { key: "concept.move", label: "概念をドラッグで移動する" },
  { key: "link.add", label: "リンクの両端をつないで作成する" },
  {
    key: "link.reconnect",
    label: "リンクの接続先を変更する。リンクのラベルをダブルクリックすると、両端の接続が外れます。",
  },
  { key: "element.delete", label: "概念またはリンクを削除する" },
];

// The browser receives palette labels and opaque item IDs only. The fixed goal
// graph and its correct endpoints remain in backend/src/tutorial-kit-practice.ts.
const photosynthesisPracticeTasks: KitPracticeTask[] = [
  { key: "kit.place", label: "部品を配置する" },
  { key: "kit.judge", label: "一時提出で完全一致を確認する" },
  { key: "kit.submit", label: "最終提出する" },
];

type TutorialPageProps = {
  returnHref: string;
  practiceSessionId?: string;
  integrationDisplaySettings?: IntegrationDisplaySettings;
  onExit?: () => void;
  onCancel?: () => void;
};

export default function TutorialPage({
  returnHref,
  practiceSessionId,
  integrationDisplaySettings,
  onExit,
  onCancel,
}: TutorialPageProps) {
  const [ownerDigest] = useState(getPracticeOwnerDigest);
  const [initialProgress] = useState(() => ({
    sb: readPracticeRecord(practiceSessionId, "PRIOR", createInitialSbPracticeProgress, isValidSbPracticeProgress, ownerDigest),
    kb: readPracticeRecord(practiceSessionId, "KB", createInitialKitPracticeProgress, isValidKitPracticeProgress, ownerDigest),
    integration: readPracticeRecord(practiceSessionId, "INTEGRATION", createInitialIntegrationPracticeProgress, isValidIntegrationPracticeProgress, ownerDigest),
    navigation: readPracticeRecord(practiceSessionId, "navigation", () => ({ mode: "PRIOR" as PracticeStep }), isValidPracticeNavigation, ownerDigest),
  }));
  const [latestSbPractice, rememberSbPractice] = useState(initialProgress.sb.value);
  const [latestKbPractice, rememberKbPractice] = useState(initialProgress.kb.value);
  const retainedTasks: Record<PracticeStep, string[]> = {
    PRIOR: initialProgress.sb.retainedTasks ?? [],
    KB: initialProgress.kb.retainedTasks ?? [],
    INTEGRATION: initialProgress.integration.retainedTasks ?? [],
  };
  const initialCompleted = practiceSteps
    .filter((step) => isPracticeStepComplete(step.mode, initialProgress[step.mode === "PRIOR" ? "sb" : step.mode === "KB" ? "kb" : "integration"].value))
    .map((step) => step.mode);
  const firstIncomplete = practiceSteps.find((step) => !initialCompleted.includes(step.mode))?.mode ?? "INTEGRATION";
  const initialMode = initialProgress.navigation.status === "ready" &&
    practiceSteps.findIndex((step) => step.mode === initialProgress.navigation.value.mode) <=
      practiceSteps.findIndex((step) => step.mode === firstIncomplete)
    ? initialProgress.navigation.value.mode
    : firstIncomplete;
  const [practiceView, setPracticeView] = useState({ mode: initialMode });
  const { mode } = practiceView;
  const [kitVisit, setKitVisit] = useState(0);
  const [visitedSteps, setVisitedSteps] = useState<PracticeStep[]>(() => {
    const currentIndex = practiceSteps.findIndex((step) => step.mode === initialMode);
    return practiceSteps.slice(0, currentIndex + 1).map((step) => step.mode);
  });
  const [completedSteps, setCompletedSteps] = useState<PracticeStep[]>(initialCompleted);
  const [storageNotice, setStorageNotice] = useState<string | null>(() => {
    if (practiceSessionId && !ownerDigest) return "本人確認を確認できないため、練習の保存・復元を利用できません。画面を再確認してください。";
    const statuses = Object.values(initialProgress).map((record) => record.status);
    if (statuses.includes("corrupt")) return "保存された練習データを読み取れないため、練習を再開できません。保存データを確認してください。";
    if (statuses.includes("unavailable")) return "練習データを保存領域から読み取れません。保存領域を確認して再試行してください。";
    return null;
  });
  const [finishError, setFinishError] = useState<string | null>(null);
  const selectedMapHeading = useRef<HTMLHeadingElement>(null);
  const pendingHeadingFocus = useRef<{ from: Element | null } | null>(null);

  useLayoutEffect(() => {
    const request = pendingHeadingFocus.current;
    pendingHeadingFocus.current = null;
    const heading = selectedMapHeading.current;
    if (!request || !heading || heading.closest("[hidden], [inert]")) return;

    const active = document.activeElement;
    // The previous panel can lose focus when it becomes hidden.
    const previousFocusWasHidden = request.from &&
      (!request.from.isConnected || request.from.closest("[hidden], [inert]"));
    if (active === request.from || (active === document.body && previousFocusWasHidden)) {
      heading.focus();
    }
  }, [practiceView]);
  const completeStep = useCallback((step: PracticeStep) => {
    setCompletedSteps((current) =>
      current.includes(step) ? current : [...current, step],
    );
  }, []);
  const currentIndex = practiceSteps.findIndex((step) => step.mode === mode);
  const nextStep = practiceSteps[currentIndex + 1];
  const currentCompleted = completedSteps.includes(mode);
  const practicePosition = `${currentIndex + 1} / ${practiceSteps.length}`;
  const kbCompleted = mode === "KB" && currentCompleted;
  const allCompleted = practiceSteps.every((step) => completedSteps.includes(step.mode));
  useCommandGuard(command => command === "skip-practice" && (storageNotice || allCompleted) ? "練習の保存・完了状態を確認してください。" : null);
  const canOpen = (index: number) =>
    practiceSteps.slice(0, index).every((step) => completedSteps.includes(step.mode));

  function advanceTo(step: PracticeStep) {
    const index = practiceSteps.findIndex((candidate) => candidate.mode === step);
    if (index < 0 || !canOpen(index)) return;
    if (practiceSessionId) {
      if (getPracticeOwnerDigest() !== ownerDigest ||
        !writePracticeRecord(practiceSessionId, "navigation", { mode: step }, ownerDigest)) {
        setStorageNotice("練習の再開位置を保存できませんでした。現在の進捗はこの画面を閉じると復元できない場合があります。");
      } else {
        setStorageNotice(null);
      }
    }
    setVisitedSteps((current) => current.includes(step) ? current : [...current, step]);
    if (mode !== step && step === "KB") setKitVisit((visit) => visit + 1);
    pendingHeadingFocus.current = { from: document.activeElement };
    // A new view request also handles reselecting the current practice.
    setPracticeView({ mode: step });
  }

  function finishPractice() {
    if (!allCompleted) return;
    if (practiceSessionId && getPracticeOwnerDigest() !== ownerDigest) {
      setFinishError("認証状態が変わったため、練習を終了できません。利用状態を再確認してください。");
      return;
    }
    const match = /^\/sessions\/([a-f0-9-]{36})$/.exec(returnHref);
    const completionSessionId = practiceSessionId ?? match?.[1];
    if (completionSessionId && !markPracticeCompleted(completionSessionId)) {
      setFinishError("練習完了を保存できませんでした。保存領域を確認してから再度お試しください。");
      return;
    }
    setFinishError(null);
    if (onExit) onExit();
    else window.location.assign(returnHref);
  }

  return (
    <main className="tutorial-page">
      <section className="tutorial-practice-area" aria-label="操作練習のマップ">
        {practiceSteps.filter((step) => visitedSteps.includes(step.mode)).map((step) => (
          <div
            key={step.mode}
            className="tutorial-practice-panel"
            hidden={mode !== step.mode}
            inert={mode !== step.mode}
          >
            <MapBoard kind={step.mode} practice kitOnly={integrationDisplaySettings?.integrationKitDisplayMode === "kit_only"}>
            <header className="tutorial-map-heading">
              <BoardMark />
              <h1 ref={mode === step.mode ? selectedMapHeading : undefined} tabIndex={-1} aria-label={`${step.title}の練習`}>{step.title}</h1>
            </header>
            {storageNotice && <p className="tutorial-storage-notice" role="alert">{storageNotice}</p>}
            {step.mode === "INTEGRATION" ? (
              <IntegrationPractice integrationDisplaySettings={integrationDisplaySettings} key={`${practiceSessionId ?? "standalone"}:${ownerDigest ?? "unverified"}:INTEGRATION`} active={mode === "INTEGRATION"} sessionId={practiceSessionId} sbProgress={latestSbPractice} kbProgress={latestKbPractice} onComplete={completeStep} retainedTasks={retainedTasks.INTEGRATION} />
            ) : step.mode === "PRIOR" ? (
              <SbPracticeCanvas key={`${practiceSessionId ?? "standalone"}:${ownerDigest ?? "unverified"}:PRIOR`} active={mode === "PRIOR"} sessionId={practiceSessionId} onProgress={rememberSbPractice} onComplete={completeStep} retainedTasks={retainedTasks.PRIOR} />
            ) : (
              <KitPracticeCanvas
                key={`${practiceSessionId ?? "standalone"}:${ownerDigest ?? "unverified"}:KB`}
                active={mode === "KB"}
                visit={kitVisit}
                sessionId={practiceSessionId}
                onProgress={rememberKbPractice}
                onComplete={completeStep}
                retainedTasks={retainedTasks.KB}
              />
            )}
            </MapBoard>
          </div>
        ))}
      </section>
      <details key={mode} className="board-steps learner-practice-steps" data-kb-completed={kbCompleted || undefined}>
      <summary>
        {kbCompleted
          ? <>練習順<br />{practicePosition} ✓</>
          : <>練習の進行 {practicePosition}{currentCompleted ? " ✓" : ""}</>}
      </summary>
      <section className="tutorial-navigation" aria-labelledby="tutorial-navigation-heading">
        <h2 id="tutorial-navigation-heading">操作の練習</h2>
        {finishError && <p role="alert">{finishError}</p>}
        <nav
          className="assessment-actions tutorial-controls"
          aria-label="練習モードと操作"
        >
          {practiceSteps.map((step, index) => (
            <button
              key={`${practiceSessionId ?? "standalone"}:${ownerDigest ?? "unverified"}:${step.mode}`}
              type="button"
              className={
                mode === step.mode
                  ? "session-primary-button"
                  : "session-secondary-button"
              }
              aria-label={`${step.title}の練習`}
              aria-pressed={mode === step.mode}
              aria-current={mode === step.mode ? "step" : undefined}
              disabled={!canOpen(index)}
              onClick={() => advanceTo(step.mode)}
            >
              {step.title}
              {completedSteps.includes(step.mode) && (
                <span className="tutorial-step-done" aria-hidden="true"> ✓</span>
              )}
            </button>
          ))}
          {onCancel && !allCompleted && (
            <button
              type="button"
              className="session-secondary-button"
              onClick={onCancel}
            >
              案内へ戻る（練習未完了）
            </button>
          )}
          <button
            type="button"
            className="session-secondary-button"
            disabled={!allCompleted}
            onClick={finishPractice}
          >
            練習を終了
          </button>
        </nav>

        <div className="tutorial-stage-progress" aria-label="練習の進行">
          <p role="status">
            現在の練習：{practicePosition}
            {!currentCompleted && retainedTasks[mode].length > 0 &&
              "：次へ進むには、現在のマップで練習を完了してください。"}
          </p>
          {nextStep ? (
            <button
              type="button"
              className="session-primary-button"
              disabled={!currentCompleted}
              onClick={() => advanceTo(nextStep.mode)}
            >
              次へ：{nextStep.title}の練習
            </button>
          ) : currentCompleted ? (
            <p className="tutorial-all-complete" role="status">
              すべてのマップの操作練習が完了しました。
            </p>
          ) : null}
        </div>

      </section>
      </details>
    </main>
  );
}

type SbPracticeDrawer =
  | { kind: "closed" }
  | { kind: "add-concept" }
  | { kind: "add-link" }
  | { kind: "edit-concept"; conceptId: string }
  | { kind: "edit-link"; linkId: string };

function SbPracticeCanvas({
  active,
  sessionId,
  onComplete,
  onProgress,
  retainedTasks,
}: {
  active: boolean;
  sessionId?: string;
  onComplete: (step: PracticeStep) => void;
  onProgress: (progress: SbPracticeProgress) => void;
  retainedTasks: readonly string[];
}) {
  const [zoomTarget, setZoomTarget] = useState<HTMLDivElement | null>(null);
  const { value: progress, valueRef, update, status, storageBlocked, retry, saved } = usePracticeProgress(
    sessionId,
    "PRIOR",
    createInitialSbPracticeProgress,
    isValidSbPracticeProgress,
  );
  const { concepts, links, linkCreation, completedTasks } = progress;
  // Keep the SB-only protection out of stored records and integration copies.
  const canvasConcepts = useMemo(() => concepts.map((concept) =>
    concept.id === practiceSbSeedId ? { ...concept, isSeed: true } : concept), [concepts]);
  const hasSeed = concepts.some(({ id }) => id === practiceSbSeedId);
  const achievements = new Set([...completedTasks, ...retainedTasks]);
  const [drawer, setDrawer] = useState<SbPracticeDrawer>({ kind: "closed" });
  const [conceptLabel, setConceptLabel] = useState("");
  const [linkLabel, setLinkLabel] = useState("");
  const [editLabel, setEditLabel] = useState("");
  const [reconnectionDraft, setReconnectionDraft] = useState<PracticeReconnectionDraft | null>(null);
  const [reconnectionNotice, setReconnectionNotice] = useState<string | null>(null);
  const tasks = sbPracticeTasks;
  const allTasksComplete = isPracticeStepComplete("PRIOR", progress);
  useLayoutEffect(() => onProgress(progress), [onProgress, progress]);
  useEffect(() => {
    if (allTasksComplete && (status === "ready" || status === "disabled")) onComplete("PRIOR");
  }, [allTasksComplete, onComplete, status]);

  const canvasTools = useRef<{ fit: () => void; editConnection?: (link: MapLink) => void; hasUnsavedInteraction?: () => boolean }>(null);
  useCommandGuard(command => command === "skip-practice" && active &&
    (status !== "ready" || drawer.kind !== "closed" || !!reconnectionDraft || !!linkCreation ||
     canvasTools.current?.hasUnsavedInteraction?.()) ? "保存中・編集中の練習内容を確認してください。" : null);
  const activeConcept = drawer.kind === "edit-concept"
    ? concepts.find((concept) => concept.id === drawer.conceptId)
    : undefined;
  const activeLink = drawer.kind === "edit-link"
    ? links.find((link) => link.id === drawer.linkId)
    : undefined;

  function discardLinkName() {
    if (activeConcept) return confirmDiscardPartName(activeConcept.label, editLabel);
    return !activeLink || confirmDiscardSbLinkName(activeLink.label, editLabel);
  }

  // A successful local save can reach the graph before the saving draft is cleared.
  const validReconnection = reconnectionDraft && links.some((link) =>
    link.id === reconnectionDraft.id && link.label === reconnectionDraft.original.label &&
    ((link.sourceConceptId === reconnectionDraft.original.sourceConceptId &&
      link.targetConceptId === reconnectionDraft.original.targetConceptId) ||
      (reconnectionDraft.saving &&
        link.sourceConceptId === reconnectionDraft.sourceConceptId &&
        link.targetConceptId === reconnectionDraft.targetConceptId)))
    ? reconnectionDraft : null;
  if (reconnectionDraft && !validReconnection) {
    setReconnectionDraft(null);
    setReconnectionNotice("元のリンクが変更または削除されたため、接続編集を終了しました。");
  }

  function beginPracticeReconnection(link: MapLink, position: { x: number; y: number }, positionWasAutomaticallyAdjusted = false) {
    if (validReconnection || linkCreation || storageBlocked || !discardLinkName()) return;
    if (!valueRef.current.links.some((candidate) => candidate.id === link.id)) return;
    setReconnectionNotice(null);
    setDrawer({ kind: "closed" });
    setReconnectionDraft({
      id: link.id,
      kind: "reconnect",
      kitLinkItemId: null,
      label: link.label,
      position,
      sourceConceptId: null,
      targetConceptId: null,
      saving: false,
      error: null,
      original: link,
      originalPosition: position,
      positionWasAutomaticallyAdjusted,
    });
  }

  async function savePracticeReconnection(link: MapLink, sourceConceptId: string, targetConceptId: string, position?: { x: number; y: number }) {
    const original = valueRef.current.links.find((candidate) => candidate.id === link.id);
    if (!original || original.label !== link.label ||
      original.sourceConceptId !== link.sourceConceptId || original.targetConceptId !== link.targetConceptId) {
      setReconnectionDraft(null);
      setReconnectionNotice("元のリンクが変更または削除されたため、接続編集を終了しました。");
      throw new Error("元のリンクが変更または削除されたため、接続編集を終了しました。");
    }
    const changed = original.sourceConceptId !== sourceConceptId || original.targetConceptId !== targetConceptId;
    const saved = update((current) => ({
      ...current,
      completedTasks: changed && !current.completedTasks.includes("link.reconnect")
        ? [...current.completedTasks, "link.reconnect"] : current.completedTasks,
      links: current.links.map((candidate) => candidate.id === original.id
        ? { ...candidate, sourceConceptId, targetConceptId,
          ...(position && { labelPositionX: position.x, labelPositionY: position.y }),
        }
        : candidate),
    }));
    if (!saved) throw new Error("練習の変更を保存できませんでした。");
  }

  const sbDirection = usePracticeLinkDirection(activeLink, storageBlocked || !!validReconnection || !!linkCreation,
    savePracticeReconnection);

  async function handleReconnectionUpdate(connector: PracticeReconnectionConnector) {
    const current = validReconnection;
    if (!current || current.id !== connector.id || current.saving) return;
    const next = { ...current, ...connector };
    if (next.error || !next.sourceConceptId || !next.targetConceptId) {
      setReconnectionDraft(next);
      return;
    }
    setReconnectionDraft({ ...next, saving: true, error: null });
    try {
      await savePracticeReconnection(current.original, next.sourceConceptId, next.targetConceptId, practiceReconnectionPosition(next));
      setReconnectionDraft((draft) => draft?.id === connector.id ? null : draft);
    } catch (error) {
      setReconnectionDraft((draft) => draft?.id === connector.id
        ? { ...next, saving: false, error: error instanceof Error ? error.message : "リンクを再接続できませんでした。" }
        : draft);
    }
  }

  const storageMessage = status === "corrupt"
    ? "この練習の保存データが破損しているため、編集を止めています。保存データを確認してください。"
    : status === "unavailable"
      ? "練習の保存領域を確認できません。保存領域を確認して再試行してください。"
      : status === "write-error"
        ? "練習の変更を保存できませんでした。表示と達成状況は保存前のままです。保存領域を確認してもう一度操作してください。"
        : null;

  function addConcept(event: FormEvent) {
    event.preventDefault();
    const label = conceptLabel.trim();
    if (!label) return;
    let slot = concepts.length;
    if (hasSeed) {
      slot = 0;
      while (concepts.some(({ positionX, positionY }) =>
        Math.abs(positionX - (80 + (slot % 4) * 200)) < 190 &&
        Math.abs(positionY - (80 + Math.floor(slot / 4) * 130)) < 100)) slot++;
    }
    const saved = update((current) => ({
      ...current,
      concepts: [...current.concepts, {
        id: id(),
        label,
        positionX: 80 + (slot % 4) * 200,
        positionY: 80 + Math.floor(slot / 4) * 130,
        createdAt: "",
        updatedAt: "",
      }],
      completedTasks: current.completedTasks.includes("concept.add")
        ? current.completedTasks
        : [...current.completedTasks, "concept.add"],
    }));
    if (!saved) return;
    setConceptLabel("");
    setDrawer({ kind: "closed" });
  }

  function startLinkCreation(event: FormEvent) {
    event.preventDefault();
    const label = linkLabel.trim();
    if (!label || linkCreation) return;
    if (!update((current) => ({ ...current, linkCreation: { id: id(), label } }))) return;
    setLinkLabel("");
    setDrawer({ kind: "closed" });
  }

  function createConnectedLink(sourceConceptId: string, targetConceptId: string, label: string) {
    const linkId = linkCreation?.id ?? id();
    const saved = update((current) => ({
      ...current,
      links: [...current.links, { id: linkId, mapId, sourceConceptId, targetConceptId, label }],
      linkCreation: null,
      completedTasks: current.completedTasks.includes("link.add")
        ? current.completedTasks
        : [...current.completedTasks, "link.add"],
    }));
    if (!saved) return "";
    return linkId;
  }

  function saveConceptLabel(conceptId: string, value: string) {
    const label = value.trim();
    if (!label || conceptId === practiceSbSeedId) return false;
    return update((current) => {
      const selected = current.concepts.find((concept) => concept.id === conceptId);
      if (!selected || selected.label === label) return current;
      const completed = current.completedTasks.includes("concept.rename")
        ? current.completedTasks
        : [...current.completedTasks, "concept.rename" as const];
      return {
        ...current,
        concepts: current.concepts.map((concept) => concept.id === conceptId ? { ...concept, label } : concept),
        completedTasks: completed,
      };
    });
  }

  function saveSelection(event: FormEvent) {
    event.preventDefault();
    const label = editLabel.trim();
    if (!label || storageBlocked) return;
    if (activeLink && (status === "ready" || status === "disabled") && label === activeLink.label) {
      setDrawer({ kind: "closed" });
      return;
    }
    const saved = activeConcept
      ? saveConceptLabel(activeConcept.id, label)
      : update((current) => ({
        ...current,
        links: activeLink ? current.links.map((link) => link.id === activeLink.id ? { ...link, label } : link) : current.links,
      }));
    if (!saved) return;
    setDrawer({ kind: "closed" });
  }

  function markDeletion(tasks: SbPracticeProgress["completedTasks"]): SbPracticeProgress["completedTasks"] {
    return tasks.includes("element.delete") ? tasks : [...tasks, "element.delete"];
  }

  const deletion = useMapDeletion([sessionId, progress, activeConcept, activeLink], storageBlocked || !!linkCreation);
  function dismissSelection() {
    if (!discardLinkName()) return false;
    setDrawer({ kind: "closed" });
    return true;
  }
  useDismissMapEditor(active && !storageBlocked && !linkCreation && !validReconnection
    ? activeConcept?.id ?? activeLink?.id : undefined, dismissSelection);
  function deleteSelection() {
    if (activeConcept?.id === practiceSbSeedId || (!activeConcept && !activeLink)) return;
    const target = activeConcept
      ? { ...conceptDeletion(activeConcept, links), unsavedName: editLabel !== activeConcept.label }
      : linkDeletion(activeLink!, concepts, false, editLabel !== activeLink!.label);
    deletion.ask(target, () => {
      const conceptId = activeConcept?.id;
      const linkId = activeLink?.id;
      if (!update((current) => ({
        ...current, completedTasks: markDeletion(current.completedTasks),
        concepts: current.concepts.filter((concept) => concept.id !== conceptId),
        links: current.links.filter((link) => link.id !== linkId &&
          link.sourceConceptId !== conceptId && link.targetConceptId !== conceptId),
      }))) throw new Error("練習状態を保存できませんでした。");
      setDrawer({ kind: "closed" });
    }, undefined, () => valueRef.current === progress);
  }

  return (
    <>
      <div className="map-editor-page is-experiment is-prior is-learner tutorial-map-editor">
        {deletion.dialog}
        <LearnerMapActions withViewControls>
          <BoardTools><div className="map-editor-tools" aria-label="マップ操作">
            <button
              type="button"
              disabled={storageBlocked}
              data-switch-editor
              onClick={() => {
                if (!discardLinkName()) return;
                setConceptLabel("");
                setDrawer({ kind: "add-concept" });
              }}
            >
              ＋ 概念
            </button>
            <button
              type="button"
              disabled={!!linkCreation || !!validReconnection || storageBlocked}
              data-switch-editor
              onClick={() => {
                if (!discardLinkName()) return;
                setLinkLabel("");
                setDrawer({ kind: "add-link" });
              }}
            >
              ＋ リンク
            </button>
          </div></BoardTools>
          <LearnerMapViewActions zoomTargetRef={setZoomTarget} />
          <PracticeSaveStatus saved={saved} />
        </LearnerMapActions>

        <PracticeTaskProgress tasks={tasks.map((task) => ({
          ...task,
          achieved: achievements.has(task.key),
          completed: completedTasks.includes(task.key),
        }))} />
        {storageMessage && <p role="alert">{storageMessage}{status === "unavailable" && <button type="button" onClick={retry}>保存を再確認</button>}</p>}
        {reconnectionNotice && <p role="status">{reconnectionNotice}</p>}
        {linkCreation && (
          <div className="map-editor-link-creation-status" role="status">
            <span>
            </span>
            <button type="button" onClick={() => update((current) => ({ ...current, linkCreation: null }))}>
              キャンセル
            </button>
          </div>
        )}

        <div className={`map-editor-workspace${drawer.kind !== "closed" ? " has-drawer" : ""}${activeLink ? " has-sb-link-editor" : ""}`}>
          <div className="map-editor-canvas-column">
            <ConceptCanvas
              autoPlaceLinkLabels
              mapId={mapId}
              mapType="PRIOR"
              showZoomControls
              zoomControlsTarget={zoomTarget}
              concepts={canvasConcepts}
              links={links}
              kitDefinitionName={null}
              kitConcepts={[]}
              kitLinks={[]}
              readOnly={storageBlocked}
              canEditConceptStructure
              canEditLinkLabel
              positionSaving={false}
              positionFeedback={null}
              onLabelSave={async (conceptId, label) => { saveConceptLabel(conceptId, label); }}
              onConceptDelete={async (conceptId) => {
                if (conceptId === practiceSbSeedId) return;
                if (!update((current) => ({ ...current,
                  completedTasks: markDeletion(current.completedTasks),
                  concepts: current.concepts.filter((concept) => concept.id !== conceptId),
                  links: current.links.filter((link) => link.sourceConceptId !== conceptId && link.targetConceptId !== conceptId),
                }))) throw new Error("練習状態を保存できませんでした。");
              }}
              onLinkLabelSave={async (link, label) => {
                update((current) => ({ ...current, links: current.links.map((candidate) => candidate.id === link.id ? { ...candidate, label } : candidate) }));
              }}
              onLinkReconnect={savePracticeReconnection}
              onLinkDelete={async (linkId) => {
                if (!update((current) => ({ ...current, completedTasks: markDeletion(current.completedTasks), links: current.links.filter((link) => link.id !== linkId) }))) {
                  throw new Error("練習状態を保存できませんでした。");
                }
              }}
              onKitConceptDrop={async () => undefined}
              onKitLinkCreate={async () => undefined}
              onDragStart={() => undefined}
              onLinkPositionSave={async (id, { x, y }) => update((current) => ({
                ...current,
                links: current.links.map((link) => link.id === id
                  ? { ...link, labelPositionX: x, labelPositionY: y }
                  : link),
              }))}
              onPositionSave={async (conceptId, position, originalPosition) => {
                if (
                  position.positionX !== originalPosition.positionX ||
                  position.positionY !== originalPosition.positionY
                ) {
                  const saved = update((current) => ({
                    ...current,
                    concepts: current.concepts.map((concept) => concept.id === conceptId ? { ...concept, ...position } : concept),
                    completedTasks: current.completedTasks.includes("concept.move") ? current.completedTasks : [...current.completedTasks, "concept.move"],
                  }));
                  return saved ? position : originalPosition;
                }
                const saved = update((current) => ({ ...current, concepts: current.concepts.map((concept) => concept.id === conceptId ? { ...concept, ...position } : concept) }));
                return saved ? position : originalPosition;
              }}
              linkCreation={linkCreation}
              onMapLinkCreate={async (source, target, label) =>
                createConnectedLink(source, target, label)
              }
              onMapLinkCreationCancel={() => update((current) => ({ ...current, linkCreation: null }))}
              onMapConceptSelect={(concept) => {
                if (activeConcept?.id === concept.id || linkCreation || concept.id === practiceSbSeedId || !discardLinkName()) return;
                setEditLabel(concept.label);
                setDrawer({ kind: "edit-concept", conceptId: concept.id });
              }}
              onMapLinkSelect={(link) => {
                if (linkCreation || validReconnection) return false;
                if (activeLink?.id === link.id) return;
                if (!discardLinkName()) return false;
                setEditLabel(link.label);
                setDrawer({ kind: "edit-link", linkId: link.id });
              }}
              learnerConnectionGestures
              selectedMapConceptId={activeConcept?.id}
              selectedMapLinkId={activeLink?.id ?? null}
              selectedSbLinkId={activeLink?.id}
              fitRef={canvasTools}
              practiceReconnectionDraft={validReconnection}
              onReconnectionStart={beginPracticeReconnection}
              onReconnectionUpdate={handleReconnectionUpdate}
              onReconnectionCancel={() => setReconnectionDraft(null)}
            />
          </div>

          {activeLink ? (
            <SbLinkEditorDrawer
              label={activeLink.label}
              value={editLabel}
              sourceLabel={concepts.find((concept) => concept.id === activeLink.sourceConceptId)?.label ?? "概念が見つかりません"}
              targetLabel={concepts.find((concept) => concept.id === activeLink.targetConceptId)?.label ?? "概念が見つかりません"}
              onChange={setEditLabel}
              onClose={dismissSelection}
              onDisconnect={() => canvasTools.current?.editConnection?.(activeLink)}
              {...sbDirection}
              onDelete={deleteSelection}
              onSave={saveSelection}
              disabled={storageBlocked}
              disconnectDisabled={!!validReconnection || !!linkCreation}
            />
          ) : drawer.kind !== "closed" && (
            <PracticeEditorDrawer
              drawer={drawer}
              close={dismissSelection}
              conceptLabel={conceptLabel}
              setConceptLabel={setConceptLabel}
              linkLabel={linkLabel}
              setLinkLabel={setLinkLabel}
              editLabel={editLabel}
              setEditLabel={setEditLabel}
              activeConcept={activeConcept}
              duplicateNameConcepts={concepts}
              activeLink={activeLink}
              links={links}
              addConcept={addConcept}
              startLinkCreation={startLinkCreation}
              editConnection={() => { if (activeLink) canvasTools.current?.editConnection?.(activeLink); }}
              connectionAction="disconnect"
              saveSelection={saveSelection}
              deleteSelection={deleteSelection}
            />
          )}
        </div>
      </div>
    </>
  );
}

function readKitPracticeResult(value: unknown): KitPracticeResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const result = value as Record<string, unknown>;
  if (
    !Object.hasOwn(result, "matched") ||
    !Object.hasOwn(result, "concepts") ||
    !Object.hasOwn(result, "relations") ||
    typeof result.matched !== "boolean"
  ) return null;
  const readCount = (candidate: unknown, total: number) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
    const count = candidate as Record<string, unknown>;
    if (
      Object.keys(count).length !== 2 ||
      !Object.hasOwn(count, "matched") ||
      !Object.hasOwn(count, "total") ||
      count.total !== total ||
      !Number.isInteger(count.matched) ||
      (count.matched as number) < 0 ||
      (count.matched as number) > total
    ) return null;
    return { matched: count.matched as number, total };
  };
  const concepts = readCount(result.concepts, 3);
  const relations = readCount(result.relations, 2);
  if (!concepts || !relations) return null;
  if (result.matched && (concepts.matched !== 3 || relations.matched !== 2)) return null;
  return { matched: result.matched, concepts, relations };
}

function kitPracticeStructure(progress: KitPracticeProgress) {
  return JSON.stringify([
    progress.placedConcepts.map(({ kitConceptItemId, concept }) =>
      [kitConceptItemId, concept.id, concept.label]).sort(),
    progress.placedLinks.map(({ kitLinkItemId, link }) =>
      [kitLinkItemId, link.id, link.label, link.sourceConceptId, link.targetConceptId]).sort(),
  ]);
}

function KitPracticeCanvas({
  active,
  visit,
  sessionId,
  onProgress,
  onComplete,
  retainedTasks,
}: {
  active: boolean;
  visit: number;
  sessionId?: string;
  onProgress: (progress: KitPracticeProgress) => void;
  onComplete: (step: PracticeStep) => void;
  retainedTasks: readonly string[];
}) {
  const [zoomTarget, setZoomTarget] = useState<HTMLDivElement | null>(null);
  const { value: progress, valueRef, update, status, storageBlocked, retry, saved } = usePracticeProgress(
    sessionId,
    "KB",
    createInitialKitPracticeProgress,
    isValidKitPracticeProgress,
  );
  const [error, setError] = useState<string | null>(null);
  const [checkingVisit, setCheckingVisit] = useState<number | null>(null);
  const [reconnectionDraft, setReconnectionDraft] = useState<PracticeReconnectionDraft | null>(null);
  const [reconnectionNotice, setReconnectionNotice] = useState<string | null>(null);
  const [linkFeedback, setLinkFeedback] = useState<{
    structure: string;
    results: ReadonlyMap<string, boolean> | null;
    hints?: ReadonlyMap<string, KitLinkHint>;
    draft: string;
    result: ReturnType<typeof readKitPracticeResult>;
  } | null>(null);
  const [feedbackHidden, setFeedbackHidden] = useState(false);
  const [kitDrafts, setKitDrafts] = useState<readonly PracticeReconnectionConnector[]>([]);
  const checking = checkingVisit === visit;
  const requestId = useRef(0);
  const checkingRequest = useRef<number | null>(null);
  const latestKitDraftKey = useRef("[]");
  const [practiceOwnerDigest] = useState(getPracticeOwnerDigest);
  const submitRetryRef = useRef<HTMLButtonElement>(null);
  const focusSubmitRetry = useRef(false);
  const kitCheckButtonRef = useRef<HTMLButtonElement>(null);
  const { placedConcepts, placedLinks, completedTasks } = progress;
  const achievements = new Set([...completedTasks, ...retainedTasks]);
  useLayoutEffect(() => onProgress(progress), [onProgress, progress]);
  const concepts = placedConcepts.map(({ concept }) => concept);
  // ConceptCanvas uses the link array to distinguish new saved data from local moves.
  const links = useMemo(() => placedLinks.map(({ link }) => link), [placedLinks]);
  const [selectedConceptId, setSelectedConceptId] = useState<string | null>(null);
  const [returnError, setReturnError] = useState<string | null>(null);
  const selectedConcept = !storageBlocked && !reconnectionDraft
    ? concepts.find(({ id }) => id === selectedConceptId) : undefined;
  const [selectedLinkId, setSelectedLinkId] = useState<string | null>(null);
  const selectedLink = !storageBlocked && !reconnectionDraft
    ? links.find((link) => link.id === selectedLinkId)
    : undefined;
  const canvasTools = useRef<{ fit: () => void; editConnection?: (link: MapLink) => void; hasUnsavedInteraction?: () => boolean }>(null);
  useCommandGuard(command => command === "skip-practice" && active &&
    (status !== "ready" || checking || checkingRequest.current !== null || !!reconnectionDraft ||
     kitDrafts.length > 0 || latestKitDraftKey.current !== "[]" ||
     !!selectedConcept || !!selectedLink || canvasTools.current?.hasUnsavedInteraction?.()) ?
    "判定中・編集中の練習内容を確認してください。" : null);
  const allPartsPlaced = placedConcepts.length === 3 && placedLinks.length === 2;
  const mapSignature = kitPracticeMapSignature(progress);
  const structure = kitPracticeStructure(progress);
  const draftKey = JSON.stringify([...kitDrafts, ...(reconnectionDraft ? [reconnectionDraft] : [])]
    .map(({ id, sourceConceptId, targetConceptId }) => [id, sourceConceptId, targetConceptId]));
  const visibleFeedback = !checking && !storageBlocked && !feedbackHidden && !error &&
    linkFeedback?.structure === structure && linkFeedback.draft === draftKey ? linkFeedback : null;
  const linkResults = visibleFeedback?.results ?? undefined;
  const result = visibleFeedback?.result ?? (
    !feedbackHidden && !checking && !error && !reconnectionDraft && !kitDrafts.length && progress.lastResult?.mapSignature === mapSignature
      ? progress.lastResult.result
      : null
  );

  const onKitDraftsChange = useCallback((drafts: readonly PracticeReconnectionConnector[]) => {
    const key = JSON.stringify(drafts.map(({ id, sourceConceptId, targetConceptId }) =>
      [id, sourceConceptId, targetConceptId]));
    if (key !== latestKitDraftKey.current) {
      latestKitDraftKey.current = key;
      requestId.current += 1;
      checkingRequest.current = null;
      setCheckingVisit(null);
      setLinkFeedback(null);
      setError(null);
    }
    setKitDrafts(drafts);
  }, []);

  // Preserve the original record and its legacy achievements. When a saved map
  // changes, invalidate its judgment atomically with that same saved change.
  function updateKitMap(change: (current: KitPracticeProgress) => KitPracticeProgress) {
    if (valueRef.current.completedTasks.includes("kit.submit")) return false;
    return update((current) => {
      const next = change(current);
      return kitPracticeMapSignature(next) === kitPracticeMapSignature(current)
        ? next : { ...next, lastResult: null };
    });
  }

  function beginPracticeReconnection(link: MapLink, position: { x: number; y: number }, positionWasAutomaticallyAdjusted = false) {
    if (reconnectionDraft || storageBlocked) return;
    invalidateResult();
    setSelectedLinkId(null);
    setSelectedConceptId(null);
    setReconnectionNotice(null);
    setReconnectionDraft({
      id: link.id,
      kind: "reconnect",
      kitLinkItemId: null,
      label: link.label,
      position,
      sourceConceptId: null,
      targetConceptId: null,
      saving: false,
      error: null,
      original: link,
      originalPosition: position,
      positionWasAutomaticallyAdjusted,
    });
  }

  async function savePracticeReconnection(
    link: MapLink,
    sourceConceptId: string,
    targetConceptId: string,
    position?: { x: number; y: number },
  ) {
    const saved = updateKitMap((current) => {
      return {
        ...current,
        placedLinks: current.placedLinks.map((placement) => placement.link.id === link.id
          ? { ...placement, link: {
            ...placement.link,
            sourceConceptId,
            targetConceptId,
            ...(position && { labelPositionX: position.x, labelPositionY: position.y }),
          } }
          : placement),
      };
    });
    if (!saved) throw new Error("練習の変更を保存できませんでした。");
    invalidateResult();
  }

  const kitDirection = usePracticeLinkDirection(selectedLink, completedTasks.includes("kit.submit") || checking || storageBlocked ||
    !!reconnectionDraft || kitDrafts.length > 0, savePracticeReconnection);

  async function handleReconnectionUpdate(connector: PracticeReconnectionConnector) {
    const current = reconnectionDraft;
    if (!current || current.id !== connector.id || current.saving) return;
    if (current.sourceConceptId !== connector.sourceConceptId || current.targetConceptId !== connector.targetConceptId) invalidateResult();
    const next = { ...current, ...connector };
    if (next.error || !next.sourceConceptId || !next.targetConceptId) {
      setReconnectionDraft(next);
      return;
    }
    setReconnectionDraft({ ...next, saving: true, error: null });
    try {
      await savePracticeReconnection(current.original, next.sourceConceptId, next.targetConceptId, practiceReconnectionPosition(next));
      setReconnectionDraft((draft) => draft?.id === connector.id ? null : draft);
      setReconnectionNotice("接続を保存しました。");
    } catch (error) {
      setReconnectionDraft((draft) => draft?.id === connector.id
        ? { ...next, saving: false, error: error instanceof Error ? error.message : "リンクを再接続できませんでした。" }
        : draft);
    }
  }
  useEffect(() => {
    if (isPracticeStepComplete("KB", progress) && (status === "ready" || status === "disabled")) onComplete("KB");
  }, [onComplete, progress, status]);

  useLayoutEffect(() => {
    // Visited panels stay mounted. Discard callbacks from an earlier visit.
    return () => {
      requestId.current += 1;
      checkingRequest.current = null;
    };
  }, [active, visit]);

  const storageMessage = status === "corrupt"
    ? "この練習の保存データが破損しているため、編集を止めています。保存データを確認してください。"
    : status === "unavailable"
      ? "練習の保存領域を確認できません。保存領域を確認して再試行してください。"
      : status === "write-error"
        ? "練習の変更を保存できませんでした。表示と達成状況は保存前のままです。保存領域を確認してもう一度操作してください。"
        : null;

  async function checkKit() {
    if (!active || checkingRequest.current !== null || checking || storageBlocked ||
        status === "write-error" || submitted || reconnectionDraft?.saving ||
        (sessionId && getPracticeOwnerDigest() !== practiceOwnerDigest)) return;
    const currentRequest = ++requestId.current;
    checkingRequest.current = currentRequest;
    const judgedStructure = structure;
    const judgedSignature = mapSignature;
    const judgedKitDrafts = latestKitDraftKey.current;
    const preview = Boolean(reconnectionDraft || judgedKitDrafts !== "[]");
    const isCurrent = () => requestId.current === currentRequest &&
      (!sessionId || getPracticeOwnerDigest() === practiceOwnerDigest) &&
      kitPracticeStructure(valueRef.current) === judgedStructure &&
      kitPracticeMapSignature(valueRef.current) === judgedSignature &&
      latestKitDraftKey.current === judgedKitDrafts &&
      (preview || !canvasTools.current?.hasUnsavedInteraction?.());
    setFeedbackHidden(false);
    setCheckingVisit(visit);
    setError(null);
    setLinkFeedback(null);
    const body = {
      concepts: placedConcepts.map(({ kitConceptItemId, concept }) => ({
        kitConceptItemId,
        id: concept.id,
      })),
      links: placedLinks.filter(({ link }) => link.id !== reconnectionDraft?.id).map(({ kitLinkItemId, link }) => ({
        kitLinkItemId,
        id: link.id,
        sourceConceptId: link.sourceConceptId,
        targetConceptId: link.targetConceptId,
      })),
    };
    try {
      const response = await fetch("/api/tutorial/kit-practice/check", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(!preview && { "X-SBKB-Kit-Hints": "1" }) },
        body: JSON.stringify(body),
      });
      const payload: unknown = await response.json();
      if (!response.ok) throw new Error("判定を完了できませんでした。もう一度お試しください。");
      const next = readKitPracticeResult(payload);
      if (!next) throw new Error("判定結果を読み取れませんでした。もう一度お試しください。");
      if (!isCurrent()) return;
      const details = readKitLinkResults(payload, body.links.map(({ id }) => id));
      const feedback = { structure: judgedStructure, results: details ?? null, hints: preview ? undefined : readKitLinkHints(payload, details), draft: draftKey, result: next };
      if (preview) {
        setLinkFeedback(feedback);
        return;
      }
      const saved = update((current) => {
        const completed = new Set(current.completedTasks);
        // Legacy mismatch records keep their historical kit.judge marker.
        // The new task is achieved only for a current complete match.
        if (allPartsPlaced && next.matched) completed.add("kit.judge");
        return {
          ...current,
          completedTasks: [...completed],
          lastResult: { result: next, mapSignature: kitPracticeMapSignature(current) },
        };
      });
      if (!saved) return;
      setLinkFeedback({ ...feedback, result: null });
    } catch (requestError) {
      if (!isCurrent()) return;
      setError(
        requestError instanceof Error
          ? requestError.message
          : "判定を完了できませんでした。もう一度お試しください。",
      );
    } finally {
      if (requestId.current === currentRequest) {
        checkingRequest.current = null;
        setCheckingVisit(null);
      }
    }
  }

  function invalidateResult() {
    requestId.current += 1;
    checkingRequest.current = null;
    setCheckingVisit(null);
    setLinkFeedback(null);
    setError(null);
  }

  function cancelKitReconnection() {
    if (!reconnectionDraft || reconnectionDraft.saving || storageBlocked) return;
    // After a failed write, confirm the saved local record before reporting
    // restoration. A failed re-read must not be presented as saved.
    if (status === "write-error" && !retry()) return;
    invalidateResult();
    setReconnectionDraft(null);
    setReconnectionNotice("接続編集を取消し、保存済みの接続へ戻しました。");
  }

  const submitted = completedTasks.includes("kit.submit");
  const kitReturn = useMapDeletion([sessionId, progress, selectedConcept, selectedLink, draftKey],
    !active || submitted || storageBlocked || !!reconnectionDraft);
  useDismissMapEditor(active && !submitted && !storageBlocked && !reconnectionDraft && kitDrafts.length === 0
    ? selectedConcept?.id ?? selectedLink?.id : undefined, () => {
    setSelectedConceptId(null);
    setSelectedLinkId(null);
    return true;
  });
  function returnPracticeConcept() {
    if (!selectedConcept) return;
    const id = selectedConcept.id;
    if ([...links, ...kitDrafts].some(link => link.sourceConceptId === id || link.targetConceptId === id)) {
      setReturnError("この概念に接続しているリンクを先にパレットに戻してください。");
      return;
    }
    kitReturn.ask(conceptDeletion(selectedConcept, links, true), () => {
      if (!updateKitMap((current) => ({
        ...current, placedConcepts: current.placedConcepts.filter(({ concept }) => concept.id !== id), lastResult: null,
      }))) throw new Error("練習状態を保存できませんでした。");
      invalidateResult();
      setSelectedConceptId(null);
    }, undefined, () => valueRef.current === progress);
  }

  function returnPracticeLink() {
    if (!selectedLink) return;
    const id = selectedLink.id;
    kitReturn.ask(linkDeletion(selectedLink, concepts, true), () => {
      if (!updateKitMap((current) => ({
        ...current, placedLinks: current.placedLinks.filter(({ link }) => link.id !== id), lastResult: null,
      }))) throw new Error("練習状態を保存できませんでした。");
      invalidateResult();
      setSelectedLinkId(null);
    }, undefined, () => valueRef.current === progress);
  }
  const previousCompletion = !submitted && isPracticeStepComplete("KB", progress);
  const submitDialog = useRef<HTMLDialogElement>(null);
  const currentMatch = submitted || (!checking && !error && !reconnectionDraft &&
    (status === "ready" || status === "disabled") &&
    kitDrafts.length === 0 && canSubmitKitPractice(progress));
  const ready = active && !submitted && currentMatch && (status === "ready" || status === "disabled") &&
    !selectedConcept && !selectedLink;
  function finalizePractice() {
    if (!submitDialog.current?.open || !ready || checkingRequest.current !== null ||
        latestKitDraftKey.current !== "[]" || progress !== valueRef.current ||
        canvasTools.current?.hasUnsavedInteraction?.() || !canSubmitKitPractice(valueRef.current)) return;
    const saved = update({ ...progress, completedTasks: [...completedTasks, "kit.submit"] });
    focusSubmitRetry.current = !saved;
    submitDialog.current.close();
  }

  useLayoutEffect(() => {
    if (focusSubmitRetry.current && status === "write-error") {
      focusSubmitRetry.current = false;
      submitRetryRef.current?.focus();
    }
  }, [status]);

  const taskProgress = (
    <PracticeTaskProgress tasks={photosynthesisPracticeTasks.map((task) => ({
      ...task,
      // A past check may describe a different graph or an incomplete match.
      achieved: task.key === "kit.judge" ? currentMatch || previousCompletion
        : task.key === "kit.place" ? allPartsPlaced || (previousCompletion && achievements.has(task.key)) : submitted,
      completed: task.key === "kit.place" ? allPartsPlaced
        : task.key === "kit.judge" ? currentMatch : submitted,
    }))} />
  );
  return (
    <>
      <div className="map-editor-page is-experiment is-kb is-learner tutorial-map-editor">
        {kitReturn.dialog}
        <LearnerMapActions withViewControls>
          <BoardTools />
          <LearnerMapViewActions zoomTargetRef={setZoomTarget} />
          {reconnectionDraft
            ? <span className="tutorial-save-status" role="status">接続編集中・未保存</span>
            : <PracticeSaveStatus saved={saved} />}
          <section className="kit-feedback-actions" aria-label="キットの一致確認">
            <KitBuildFeedbackCheckButton
              disabled={submitted || checking || storageBlocked || status === "write-error" || Boolean(reconnectionDraft?.saving)}
              loading={checking}
              label="一時提出"
              loadingLabel="一時提出"
              buttonRef={kitCheckButtonRef}
              onClick={() => void checkKit()}
            />
          </section>
          <button type="button" className="map-editor-submit-button" disabled={!ready}
            onClick={() => submitDialog.current?.showModal()}>{submitted ? "提出済み" : "最終提出"}</button>
        </LearnerMapActions>
        <dialog className="board-submit-confirm" ref={submitDialog} aria-labelledby="practice-submit-title">
          <h2 id="practice-submit-title">最終提出しますか？</h2>
          <p>このマップでKB練習を完了します。本編には提出されません。</p>
          <form method="dialog">
            <button className="session-secondary-button">キャンセル</button>
            <button type="button" className="session-primary-button" disabled={!ready} onClick={finalizePractice}>最終提出</button>
          </form>
        </dialog>
        {previousCompletion && <p role="status">以前の課題で練習を完了しています。再提出は不要です。</p>}
        {submitted ? (
          <div className="kb-practice-finish">
            <p className="kb-practice-complete learner-practice-wait" role="status">
              <strong>KB練習が完了しました。</strong>
              <span>実験者の合図があるまでお待ちください</span>
            </p>
            {taskProgress}
          </div>
        ) : taskProgress}
        {storageMessage && <p role="alert">{storageMessage}{(status === "unavailable" || status === "write-error") && <button type="button" ref={submitRetryRef} onClick={retry}>保存を再確認</button>}</p>}
        {checking && <p role="status">確認中…</p>}
        {error && <p role="alert">{error}</p>}
        {reconnectionNotice && <p role="status">{reconnectionNotice}</p>}
        {reconnectionDraft && (
          <LinkReconnectionStatus
            error={reconnectionDraft.error}
            disabled={storageBlocked || reconnectionDraft.saving}
            onRetry={reconnectionDraft.sourceConceptId && reconnectionDraft.targetConceptId
              ? () => void handleReconnectionUpdate({ ...reconnectionDraft, error: null })
              : undefined}
            onCancel={cancelKitReconnection}
          />
        )}
        <div className={`map-editor-workspace${selectedLink || selectedConcept ? " has-drawer" : ""}`}>
          <div className="map-editor-canvas-column">
            <ConceptCanvas
              autoPlaceLinkLabels
              mapId="tutorial-photosynthesis-kb"
              mapType="KB"
              practiceLinkResults={linkResults}
              practiceLinkHints={visibleFeedback?.hints}
              kitMismatchLabel="誤接続"
              kitFeedback={!storageMessage && !error && !submitted && (result || visibleFeedback) && (
                <section className="tutorial-kit-feedback kb-feedback-compact" tabIndex={0} aria-label="キットのフィードバック">
                  {result && (
                    <div className="kit-feedback-dialog-content" role="status" aria-live="polite" aria-atomic="true">
                      <KitBuildFeedbackResultDisplay result={result} relationsOnly showSymbol />
                      {visibleFeedback && (reconnectionDraft || kitDrafts.length > 0) && (
                        <p>接続編集中の確認です。練習の達成状況には反映されません。</p>
                      )}

                    </div>
                  )}
                  <KitLinkFeedbackLegend mismatchLabel="誤接続" />
                  <button type="button" className="session-secondary-button" onClick={() => {
                    invalidateResult();
                    setFeedbackHidden(true);
                    kitCheckButtonRef.current?.focus();
                  }}>フィードバックを消す</button>
                </section>
              )}
              onPracticeKitDraftsChange={onKitDraftsChange}
              fitRef={canvasTools}
              showZoomControls
              zoomControlsTarget={zoomTarget}
              concepts={concepts}
              links={links}
              learnerPalette
              kitDefinitionName="練習用キット：光合成"
              kitConcepts={photosynthesisKitConcepts.map((item) => ({
                ...item,
                imported: placedConcepts.some(
                  (placement) => placement.kitConceptItemId === item.kitConceptItemId,
                ),
              }))}
              kitLinks={photosynthesisKitLinks.map((item) => ({
                ...item,
                used: placedLinks.some(
                  (placement) => placement.kitLinkItemId === item.kitLinkItemId,
                ),
              }))}
              readOnly={storageBlocked || submitted}
              canEditConceptStructure={false}
              canEditLinkLabel={false}
              positionSaving={false}
              positionFeedback={null}
              onLabelSave={async () => undefined}
              onConceptDelete={async (conceptId) => {
                invalidateResult();
                updateKitMap((current) => ({
                  ...current,
                  placedConcepts: current.placedConcepts.filter(({ concept }) => concept.id !== conceptId),
                  placedLinks: current.placedLinks.filter(({ link }) => link.sourceConceptId !== conceptId && link.targetConceptId !== conceptId),
                }));
              }}
              onLinkLabelSave={async (link, label) => {
                updateKitMap((current) => ({
                  ...current,
                  placedLinks: current.placedLinks.map((placement) => placement.link.id === link.id
                    ? { ...placement, link: { ...placement.link, label } }
                    : placement),
                }));
                invalidateResult();
              }}
              onLinkReconnect={savePracticeReconnection}
              onLinkDelete={async (linkId) => {
                if (!updateKitMap((current) => ({ ...current, placedLinks: current.placedLinks.filter(({ link }) => link.id !== linkId) }))) {
                  throw new Error("練習状態を保存できませんでした。");
                }
                invalidateResult();
              }}
              onKitConceptDrop={async (itemId, position) => {
                const item = photosynthesisKitConcepts.find(
                  (candidate) => candidate.kitConceptItemId === itemId,
                );
                if (
                  !item ||
                  placedConcepts.some(
                    (placement) => placement.kitConceptItemId === itemId,
                  )
                ) return;
                const saved = updateKitMap((current) => {
                  const nextConcepts: KitConceptPlacement[] = [...current.placedConcepts, {
                    kitConceptItemId: itemId,
                    concept: {
                      id: id(),
                      label: item.label,
                      positionX: position.positionX,
                      positionY: position.positionY,
                      createdAt: "",
                      updatedAt: "",
                    },
                  }];
                  const completed = new Set(current.completedTasks);
                  if (nextConcepts.length === 3 && current.placedLinks.length === 2) completed.add("kit.place");
                  return { ...current, placedConcepts: nextConcepts, completedTasks: [...completed] as KitPracticeProgress["completedTasks"] };
                });
                if (!saved) return;
                invalidateResult();
              }}
              onKitLinkCreate={async (_targetMapId, itemId, source, target) => {
                const item = photosynthesisKitLinks.find(
                  (candidate) => candidate.kitLinkItemId === itemId,
                );
                if (
                  !item ||
                  placedLinks.some(
                    (placement) => placement.kitLinkItemId === itemId,
                  )
                ) return;
                const linkId = id();
                const saved = updateKitMap((current) => {
                  const nextLinks: KitLinkPlacement[] = [...current.placedLinks, {
                    kitLinkItemId: itemId,
                    link: {
                      id: linkId,
                      mapId: "tutorial-photosynthesis-kb",
                      sourceConceptId: source,
                      targetConceptId: target,
                      label: item.label,
                    },
                  }];
                  const completed = new Set(current.completedTasks);
                  if (current.placedConcepts.length === 3 && nextLinks.length === 2) completed.add("kit.place");
                  return { ...current, placedLinks: nextLinks, completedTasks: [...completed] as KitPracticeProgress["completedTasks"] };
                });
                if (!saved) throw new Error("リンクの配置を保存できませんでした。");
                invalidateResult();
                return linkId;
              }}
              onDragStart={() => undefined}
              onPositionSave={async (conceptId, position) => {
                const original = valueRef.current.placedConcepts.find(({ concept }) => concept.id === conceptId)?.concept;
                const saved = updateKitMap((current) => ({
                  ...current,
                  placedConcepts: current.placedConcepts.map((placement) => placement.concept.id === conceptId
                    ? { ...placement, concept: { ...placement.concept, ...position } }
                    : placement),
                }));
                if (saved) return position;
                return original ? { positionX: original.positionX, positionY: original.positionY } : position;
              }}
              onLinkPositionSave={async (id, { x, y }) => updateKitMap((current) => ({
                ...current,
                placedLinks: current.placedLinks.map((placement) => placement.link.id === id
                  ? { ...placement, link: { ...placement.link, labelPositionX: x, labelPositionY: y } }
                  : placement),
              }))}
              onMapLinkCreate={async () => undefined}
              onMapLinkSelect={(link) => {
                if (reconnectionDraft || storageBlocked) return false;
                setSelectedConceptId(null);
                setSelectedLinkId(link.id);
              }}
              onMapConceptSelect={(concept) => {
                if (reconnectionDraft || storageBlocked) return;
                setSelectedConceptId(concept.id);
                setSelectedLinkId(null);
                setReturnError(null);
              }}
              learnerConnectionGestures
              selectedMapConceptId={selectedConcept?.id}
              selectedMapLinkId={selectedLink?.id ?? null}
              selectedKitLinkId={selectedLink?.id}
              practiceReconnectionDraft={reconnectionDraft}
              onReconnectionStart={beginPracticeReconnection}
              onReconnectionUpdate={handleReconnectionUpdate}
              onReconnectionCancel={cancelKitReconnection}
            />
          </div>
          {selectedConcept && (
            <aside className="map-editor-drawer kit-part-drawer" aria-label="概念の操作">
              <div className="map-editor-drawer-heading">
                <h2>概念を編集</h2>
                <button type="button" aria-label="編集欄を閉じる" onClick={() => setSelectedConceptId(null)}>×</button>
              </div>
              <div className="map-editor-drawer-form">
                <p>選択中の概念：<strong>{selectedConcept.label}</strong></p>
                <KitPartActions onReturn={returnPracticeConcept} />
                {returnError && <p role="alert">{returnError}</p>}
              </div>
            </aside>
          )}
          {selectedLink && (
            <aside className="map-editor-drawer kit-part-drawer" aria-label="マップ編集">
              <div className="map-editor-drawer-heading">
                <h2>リンクを編集</h2>
                <button type="button" aria-label="編集欄を閉じる" onClick={() => setSelectedLinkId(null)}>×</button>
              </div>
              <KitLinkEditorFields
                label={selectedLink.label}
                sourceLabel={concepts.find(c => c.id === selectedLink.sourceConceptId)?.label ?? "概念が見つかりません"}
                targetLabel={concepts.find(c => c.id === selectedLink.targetConceptId)?.label ?? "概念が見つかりません"}
                onEditConnection={() => canvasTools.current?.editConnection?.(selectedLink)}
                {...kitDirection}
                onReturn={returnPracticeLink}
              />
            </aside>
          )}
        </div>
      </div>
    </>
  );
}
