import PracticeEditorDrawer from "./PracticeEditorDrawer";
import { readKitLinkResults } from "./kit-link-results";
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
import IntegrationPractice from "./IntegrationPractice";
import { markPracticeCompleted } from "./practice-completion";
import { newClientId } from "./client-identity";
import {
  createInitialIntegrationPracticeProgress,
  createInitialKitPracticeProgress,
  createInitialSbPracticeProgress,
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
const practiceSteps: { mode: PracticeStep; label: string }[] = [
  { mode: "PRIOR", label: "Scratch-Buildの練習" },
  { mode: "KB", label: "Kit-Buildの練習" },
  { mode: "INTEGRATION", label: "統合マップの練習" },
];
type SbPracticeTask = { key: SbPracticeProgress["completedTasks"][number]; label: string };
type KitPracticeTask = { key: "kit.place" | "kit.judge" | "kit.correct" | "kit.rejudge"; label: string };
const sbPracticeTasks: SbPracticeTask[] = [
  { key: "concept.add", label: "概念を追加する" },
  { key: "concept.rename", label: "概念の名前を変更する" },
  { key: "concept.move", label: "概念をドラッグで移動する" },
  { key: "link.add", label: "リンクの両端をつないで作成する" },
  { key: "link.reconnect", label: "リンクの接続先を変更する" },
  { key: "element.delete", label: "概念またはリンクを削除する" },
];

// The browser receives palette labels and opaque item IDs only. The fixed goal
// graph and its correct endpoints remain in backend/src/tutorial-kit-practice.ts.
const photosynthesisPracticeTasks: KitPracticeTask[] = [
  { key: "kit.place", label: "部品を配置する" },
  { key: "kit.judge", label: "配置後に一致状況を確認する" },
  { key: "kit.correct", label: "不一致を修正する" },
  { key: "kit.rejudge", label: "再判定で一致する" },
];

type TutorialPageProps = {
  returnHref: string;
  practiceSessionId?: string;
  onExit?: () => void;
  onCancel?: () => void;
};

export default function TutorialPage({
  returnHref,
  practiceSessionId,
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
  const [mode, setMode] = useState<PracticeStep>(initialMode);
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
  const completeStep = useCallback((step: PracticeStep) => {
    setCompletedSteps((current) =>
      current.includes(step) ? current : [...current, step],
    );
  }, []);
  const currentIndex = practiceSteps.findIndex((step) => step.mode === mode);
  const nextStep = practiceSteps[currentIndex + 1];
  const currentCompleted = completedSteps.includes(mode);
  const allCompleted = practiceSteps.every((step) => completedSteps.includes(step.mode));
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
    setMode(step);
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
    <main className="page tutorial-page">
      <section className="session-card tutorial-card">
        <header className="tutorial-heading">
          <h1>操作の練習</h1>
          <p className="tutorial-practice-note">
            Scratch-Build → Kit-Build → 統合マップの順で、各段階のすべての操作を完了すると次へ進めます。完了した段階へはいつでも戻り、練習内容を続けて確認できます。
          </p>
          {storageNotice && <p role="alert">{storageNotice}</p>}
          {finishError && <p role="alert">{finishError}</p>}
        </header>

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
              aria-label={step.label}
              aria-pressed={mode === step.mode}
              aria-current={mode === step.mode ? "step" : undefined}
              disabled={!canOpen(index)}
              onClick={() => advanceTo(step.mode)}
            >
              {step.label}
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
            ステップ {currentIndex + 1} / {practiceSteps.length}：
            {currentCompleted
              ? "このマップの操作タスクをすべて達成しました。"
              : retainedTasks[mode].length
                ? "以前の達成は課題一覧に残ります。次へ進むには、現在のマップで練習を完了してください。"
                : "すべての操作タスクを達成すると次へ進めます。"}
          </p>
          {nextStep ? (
            <button
              type="button"
              className="session-primary-button"
              disabled={!currentCompleted}
              onClick={() => advanceTo(nextStep.mode)}
            >
              次へ：{nextStep.label}
            </button>
          ) : currentCompleted ? (
            <p className="tutorial-all-complete" role="status">
              すべてのマップの操作練習が完了しました。
            </p>
          ) : null}
        </div>

        <section
          className="tutorial-practice-area"
          aria-labelledby="tutorial-practice-heading"
        >
          {practiceSteps.filter((step) => visitedSteps.includes(step.mode)).map((step) => (
            <div
              key={step.mode}
              className="tutorial-practice-panel"
              hidden={mode !== step.mode}
              inert={mode !== step.mode}
            >
              {step.mode === "INTEGRATION" ? (
                <IntegrationPractice key={`${practiceSessionId ?? "standalone"}:${ownerDigest ?? "unverified"}:INTEGRATION`} sessionId={practiceSessionId} sbProgress={latestSbPractice} kbProgress={latestKbPractice} onComplete={completeStep} retainedTasks={retainedTasks.INTEGRATION} />
              ) : step.mode === "PRIOR" ? (
                <SbPracticeCanvas key={`${practiceSessionId ?? "standalone"}:${ownerDigest ?? "unverified"}:PRIOR`} sessionId={practiceSessionId} onProgress={rememberSbPractice} onComplete={completeStep} retainedTasks={retainedTasks.PRIOR} />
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
            </div>
          ))}
        </section>
      </section>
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
  sessionId,
  onComplete,
  onProgress,
  retainedTasks,
}: {
  sessionId?: string;
  onComplete: (step: PracticeStep) => void;
  onProgress: (progress: SbPracticeProgress) => void;
  retainedTasks: readonly string[];
}) {
  const { value: progress, update, status, storageBlocked, retry } = usePracticeProgress(
    sessionId,
    "PRIOR",
    createInitialSbPracticeProgress,
    isValidSbPracticeProgress,
  );
  const { concepts, links, linkCreation, completedTasks } = progress;
  const achievements = new Set([...completedTasks, ...retainedTasks]);
  const [drawer, setDrawer] = useState<SbPracticeDrawer>({ kind: "closed" });
  const [conceptLabel, setConceptLabel] = useState("");
  const [linkLabel, setLinkLabel] = useState("");
  const [editLabel, setEditLabel] = useState("");
  const [reconnectionDraft, setReconnectionDraft] = useState<PracticeReconnectionDraft | null>(null);
  const tasks = sbPracticeTasks;
  const allTasksComplete = isPracticeStepComplete("PRIOR", progress);
  useLayoutEffect(() => onProgress(progress), [onProgress, progress]);
  useEffect(() => {
    if (allTasksComplete && (status === "ready" || status === "disabled")) onComplete("PRIOR");
  }, [allTasksComplete, onComplete, status]);

  const canvasTools = useRef<{ fit: () => void; editConnection?: (link: MapLink) => void }>(null);
  const activeConcept = drawer.kind === "edit-concept"
    ? concepts.find((concept) => concept.id === drawer.conceptId)
    : undefined;
  const activeLink = drawer.kind === "edit-link"
    ? links.find((link) => link.id === drawer.linkId)
    : undefined;

  function beginPracticeReconnection(link: MapLink, position: { x: number; y: number }) {
    if (reconnectionDraft) return;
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
    });
  }

  async function savePracticeReconnection(link: MapLink, sourceConceptId: string, targetConceptId: string, position?: { x: number; y: number }) {
    const saved = update((current) => ({
      ...current,
      completedTasks: (link.sourceConceptId !== sourceConceptId || link.targetConceptId !== targetConceptId) &&
        !current.completedTasks.includes("link.reconnect")
        ? [...current.completedTasks, "link.reconnect"] : current.completedTasks,
      links: current.links.map((candidate) => candidate.id === link.id
        ? { ...candidate, sourceConceptId, targetConceptId,
          ...(position && { labelPositionX: position.x, labelPositionY: position.y }),
        }
        : candidate),
    }));
    if (!saved) throw new Error("練習の変更を保存できませんでした。");
  }

  async function handleReconnectionUpdate(connector: PracticeReconnectionConnector) {
    const current = reconnectionDraft;
    if (!current || current.id !== connector.id || current.saving) return;
    const next = { ...current, ...connector };
    if (next.error || !next.sourceConceptId || !next.targetConceptId) {
      setReconnectionDraft(next);
      return;
    }
    setReconnectionDraft({ ...next, saving: true, error: null });
    try {
      await savePracticeReconnection(current.original, next.sourceConceptId, next.targetConceptId, next.position);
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
    const saved = update((current) => ({
      ...current,
      concepts: [...current.concepts, {
        id: id(),
        label,
        positionX: 80 + (current.concepts.length % 4) * 200,
        positionY: 80 + Math.floor(current.concepts.length / 4) * 130,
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
    if (!label) return false;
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
    if (!label) return;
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

  function deleteSelection() {
    if (activeConcept) {
      const conceptId = activeConcept.id;
      update((current) => ({
        ...current,
        completedTasks: markDeletion(current.completedTasks),
        concepts: current.concepts.filter((concept) => concept.id !== conceptId),
        links: current.links.filter((link) => link.sourceConceptId !== conceptId && link.targetConceptId !== conceptId),
      }));
    } else if (activeLink) {
      update((current) => ({ ...current, completedTasks: markDeletion(current.completedTasks), links: current.links.filter((link) => link.id !== activeLink.id) }));
    }
    setDrawer({ kind: "closed" });
  }

  return (
    <>
      <h2 id="tutorial-practice-heading">Scratch-Buildの練習</h2>
      <p className="tutorial-practice-description">
        概念をドラッグで移動します。リンクをダブルクリックすると両端の接続を解除できます。接続先を変更するときは、端を概念へつなぎ直してください。
      </p>
      {storageMessage && <p role="alert">{storageMessage}{status === "unavailable" && <button type="button" onClick={retry}>保存を再確認</button>}</p>}

      <div className="map-editor-page is-experiment is-prior is-learner tutorial-map-editor">
        <div className="map-editor-header-actions">
          <div className="map-editor-tools" aria-label="マップ操作">
            <span>追加</span>
            <button
              type="button"
              disabled={storageBlocked}
              onClick={() => {
                setConceptLabel("");
                setDrawer({ kind: "add-concept" });
              }}
            >
              ＋ 概念
            </button>
            <button
              type="button"
              disabled={!!linkCreation || storageBlocked}
              onClick={() => {
                setLinkLabel("");
                setDrawer({ kind: "add-link" });
              }}
            >
              ＋ リンク
            </button>
          </div>
        </div>

        <section className="tutorial-task-progress" aria-label="操作練習の課題">
          <h3>練習する操作</h3>
          <p role="status">
            {tasks.filter((task) => achievements.has(task.key)).length} / {tasks.length} 件達成
          </p>
          <ol>
            {tasks.map((task) => (
              <li key={task.key}>
                <span aria-hidden="true">{achievements.has(task.key) ? "✓" : "○"}</span>{" "}
                {task.label}
                <span className="tutorial-task-result">
                  {completedTasks.includes(task.key) ? "完了" : achievements.has(task.key) ? "以前に達成" : "未完了"}
                </span>
              </li>
            ))}
          </ol>
        </section>

        {linkCreation && (
          <div className="map-editor-link-creation-status" role="status">
            <span>
              「{linkCreation.label}」の中央をドラッグして配置し、両端を概念へ接続してください。
            </span>
            <button type="button" onClick={() => update((current) => ({ ...current, linkCreation: null }))}>
              キャンセル
            </button>
          </div>
        )}

        <div
          className={`map-editor-workspace${drawer.kind !== "closed" ? " has-drawer" : ""}${drawer.kind === "edit-link" ? " is-sb-link-selection" : ""}`}
        >
          <div className="map-editor-canvas-column">
            <ConceptCanvas
              mapId={mapId}
              mapType="PRIOR"
              showZoomControls
              concepts={concepts}
              links={links}
              kitDefinitionName={null}
              kitPaletteCopy="kits"
              kitConcepts={[]}
              kitLinks={[]}
              readOnly={storageBlocked}
              canEditConceptStructure
              canEditLinkLabel
              positionSaving={false}
              positionFeedback={null}
              onLabelSave={async (conceptId, label) => { saveConceptLabel(conceptId, label); }}
              onConceptDelete={async (conceptId) => {
                update((current) => ({ ...current,
                  completedTasks: markDeletion(current.completedTasks),
                  concepts: current.concepts.filter((concept) => concept.id !== conceptId),
                  links: current.links.filter((link) => link.sourceConceptId !== conceptId && link.targetConceptId !== conceptId),
                }));
              }}
              onLinkLabelSave={async (link, label) => {
                update((current) => ({ ...current, links: current.links.map((candidate) => candidate.id === link.id ? { ...candidate, label } : candidate) }));
              }}
              onLinkReconnect={savePracticeReconnection}
              onLinkDelete={async (linkId) => {
                update((current) => ({ ...current, completedTasks: markDeletion(current.completedTasks), links: current.links.filter((link) => link.id !== linkId) }));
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
                if (linkCreation) return;
                setEditLabel(concept.label);
                setDrawer({ kind: "edit-concept", conceptId: concept.id });
              }}
              onMapLinkSelect={(link) => {
                if (linkCreation || reconnectionDraft) return;
                setEditLabel(link.label);
                setDrawer({ kind: "edit-link", linkId: link.id });
              }}
              learnerConnectionGestures
              selectedMapConceptId={activeConcept?.id}
              fitRef={canvasTools}
              practiceReconnectionDraft={reconnectionDraft}
              onReconnectionStart={beginPracticeReconnection}
              onReconnectionUpdate={handleReconnectionUpdate}
              onReconnectionCancel={() => setReconnectionDraft(null)}
            />
          </div>

          {drawer.kind !== "closed" && (
            <PracticeEditorDrawer
              drawer={drawer}
              close={() => setDrawer({ kind: "closed" })}
              conceptLabel={conceptLabel}
              setConceptLabel={setConceptLabel}
              linkLabel={linkLabel}
              setLinkLabel={setLinkLabel}
              editLabel={editLabel}
              setEditLabel={setEditLabel}
              activeConcept={activeConcept}
              activeLink={activeLink}
              links={links}
              addConcept={addConcept}
              startLinkCreation={startLinkCreation}
              editConnection={() => { if (activeLink) canvasTools.current?.editConnection?.(activeLink); }}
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
  const { value: progress, valueRef, update, status, storageBlocked, retry } = usePracticeProgress(
    sessionId,
    "KB",
    createInitialKitPracticeProgress,
    isValidKitPracticeProgress,
  );
  const [error, setError] = useState<string | null>(null);
  const [checkingVisit, setCheckingVisit] = useState<number | null>(null);
  const [reconnectionDraft, setReconnectionDraft] = useState<PracticeReconnectionDraft | null>(null);
  const [linkFeedback, setLinkFeedback] = useState<{
    structure: string;
    results: ReadonlyMap<string, boolean> | null;
    missingPairs: Array<{ from: string; to: string }>;
    draft: string;
    result: ReturnType<typeof readKitPracticeResult>;
  } | null>(null);
  const [feedbackHidden, setFeedbackHidden] = useState(false);
  const [kitDrafts, setKitDrafts] = useState<readonly PracticeReconnectionConnector[]>([]);
  const checking = checkingVisit === visit;
  const requestId = useRef(0);
  const { placedConcepts, placedLinks, completedTasks, hasFullPlacementMismatch, correctedAfterMismatch } = progress;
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
  const canvasTools = useRef<{ fit: () => void; editConnection?: (link: MapLink) => void }>(null);
  const allPartsPlaced = placedConcepts.length === 3 && placedLinks.length === 2;
  const mapSignature = kitPracticeMapSignature(progress);
  const structure = kitPracticeStructure(progress);
  const draftKey = JSON.stringify([...kitDrafts, ...(reconnectionDraft ? [reconnectionDraft] : [])]
    .map(({ id, sourceConceptId, targetConceptId }) => [id, sourceConceptId, targetConceptId]));
  const visibleFeedback = !checking && !storageBlocked && !feedbackHidden &&
    linkFeedback?.structure === structure && linkFeedback.draft === draftKey ? linkFeedback : null;
  const linkResults = visibleFeedback?.results ?? undefined;
  const result = visibleFeedback?.result ?? (
    !feedbackHidden && !checking && !reconnectionDraft && progress.lastResult?.mapSignature === mapSignature
      ? progress.lastResult.result
      : null
  );
  const completedCount = photosynthesisPracticeTasks.filter((task) =>
    achievements.has(task.key),
  ).length;

  function beginPracticeReconnection(link: MapLink, position: { x: number; y: number }) {
    if (reconnectionDraft) return;
    requestId.current += 1;
    setCheckingVisit(null);
    setSelectedLinkId(null);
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
    });
  }

  async function savePracticeReconnection(
    link: MapLink,
    sourceConceptId: string,
    targetConceptId: string,
    position?: { x: number; y: number },
  ) {
    const saved = update((current) => {
      const completed = new Set(current.completedTasks);
      if (link.sourceConceptId !== sourceConceptId || link.targetConceptId !== targetConceptId) {
        if (current.hasFullPlacementMismatch) completed.add("kit.correct");
      }
      return {
        ...current,
        correctedAfterMismatch: current.correctedAfterMismatch ||
          (current.hasFullPlacementMismatch && (link.sourceConceptId !== sourceConceptId || link.targetConceptId !== targetConceptId)),
        completedTasks: [...completed] as KitPracticeProgress["completedTasks"],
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
      await savePracticeReconnection(current.original, next.sourceConceptId, next.targetConceptId, next.position);
      setReconnectionDraft((draft) => draft?.id === connector.id ? null : draft);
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
    if (!active || checking || storageBlocked || reconnectionDraft?.saving) return;
    const currentRequest = ++requestId.current;
    const judgedStructure = structure;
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
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload: unknown = await response.json();
      if (!response.ok) throw new Error("判定を完了できませんでした。もう一度お試しください。");
      const next = readKitPracticeResult(payload);
      if (!next) throw new Error("判定結果を読み取れませんでした。もう一度お試しください。");
      if (requestId.current !== currentRequest || !active || kitPracticeStructure(valueRef.current) !== judgedStructure) return;
      const details = readKitLinkResults(payload, body.links.map(({ id }) => id));
      const hints: unknown = (payload as { missingPairs?: unknown }).missingPairs;
      const missingPairs = Array.isArray(hints) ? hints.filter((pair): pair is { from: string; to: string } =>
        pair != null && typeof pair.from === "string" && typeof pair.to === "string") : [];
      const feedback = { structure: judgedStructure, results: details ?? null, missingPairs, draft: draftKey, result: next };
      if (reconnectionDraft || kitDrafts.length > 0) {
        setLinkFeedback(feedback);
        return;
      }
      let isCompleted = false;
      const saved = update((current) => {
        const isFullMismatch = allPartsPlaced && !next.matched &&
          next.concepts.matched === 3 && next.relations.matched === 1;
        const successfulRejudge = next.matched && current.hasFullPlacementMismatch && current.correctedAfterMismatch;
        const completed = new Set(current.completedTasks);
        if (allPartsPlaced) completed.add("kit.judge");
        if (successfulRejudge) completed.add("kit.rejudge");
        const nextProgress: KitPracticeProgress = {
          ...current,
          hasFullPlacementMismatch: current.hasFullPlacementMismatch || isFullMismatch,
          successfulRejudge: current.successfulRejudge || successfulRejudge,
          completedTasks: [...completed] as KitPracticeProgress["completedTasks"],
          lastResult: { result: next, mapSignature: kitPracticeMapSignature(current) },
        };
        isCompleted = isPracticeStepComplete("KB", nextProgress);
        return nextProgress;
      });
      if (!saved) return;
      setLinkFeedback({ ...feedback, result: null });
      if (isCompleted) onComplete("KB");
    } catch (requestError) {
      if (requestId.current !== currentRequest || !active) return;
      setError(
        requestError instanceof Error
          ? requestError.message
          : "判定を完了できませんでした。もう一度お試しください。",
      );
    } finally {
      if (requestId.current === currentRequest) {
        setCheckingVisit(null);
      }
    }
  }

  function invalidateResult() {
    requestId.current += 1;
    setCheckingVisit(null);
    setLinkFeedback(null);
    setError(null);
  }

  const resultMessage = result?.matched
    ? hasFullPlacementMismatch && correctedAfterMismatch
      ? "練習用キットと一致しました。"
      : !hasFullPlacementMismatch
        ? "最初の判定で一致しました。残りの課題も確認するには、「必要とする」の両端を一度逆に接続して判定し、不一致を確認してから正しい向きに戻し、もう一度判定してください。"
        : "一致しています。配置後の不一致を確認し、接続を見直してから再判定してください。"
    : "配置やリンクの向きを見直して、再度確認できます。";

  return (
    <>
      <h2 id="tutorial-practice-heading">Kit-Buildの練習</h2>
      <p className="tutorial-practice-description">
        光合成キットの部品を配置し、一致状況を確認します。不一致の結果を見てリンクの向きを修正し、もう一度判定してください。配置位置は判定に含まれません。
      </p>
      {storageMessage && <p role="alert">{storageMessage}{status === "unavailable" && <button type="button" onClick={retry}>保存を再確認</button>}</p>}

      <div className="map-editor-page is-experiment is-kb is-learner tutorial-map-editor">
        <div className="map-editor-header-actions">
          <section className="kit-feedback-actions" aria-label="キットの一致確認">
            <p>配置した部品の一致状況を確認できます。判定はこの練習用キットに対して行います。</p>
            <KitBuildFeedbackCheckButton
              disabled={checking || storageBlocked || Boolean(reconnectionDraft?.saving)}
              loading={checking}
              label="一時提出"
              loadingLabel="一時提出"
              onClick={() => void checkKit()}
            />
            {(result || visibleFeedback) && <button type="button" onClick={() => {
              invalidateResult();
              setFeedbackHidden(true);
            }}>フィードバックを消す</button>}
          </section>
        </div>
        <section className="tutorial-task-progress" aria-label="操作練習の課題">
          <h3>練習する操作</h3>
          <p role="status">{completedCount} / {photosynthesisPracticeTasks.length} 件達成</p>
          <ol>
            {photosynthesisPracticeTasks.map((task) => (
              <li key={task.key}>
                <span aria-hidden="true">
                  {achievements.has(task.key) ? "✓" : "○"}
                </span>{" "}
                {task.label}
                <span className="tutorial-task-result">
                  {completedTasks.includes(task.key) ? "完了" : achievements.has(task.key) ? "以前に達成" : "未完了"}
                </span>
              </li>
            ))}
          </ol>
        </section>
        {checking && <p role="status">練習用キットを確認しています…</p>}
        {error && <p role="alert">{error}</p>}
        {result && (
          <div className="kit-feedback-dialog-content" role="status" aria-live="polite" aria-atomic="true">
            {!result.matched && <h3 className="tutorial-kit-mismatch">不一致を確認してください</h3>}
            <KitBuildFeedbackResultDisplay
              result={{
                ...result,
                message: resultMessage,
              }}
            />
          </div>
        )}

        <p className="map-editor-operation-hint">キットから部品をキャンバスにドラッグして配置します。</p>
        {linkResults && linkResults.size > 0 && <KitLinkFeedbackLegend />}
        {visibleFeedback && (
          <section aria-label="接続のヒント" aria-live="polite">
            {visibleFeedback.missingPairs.map(({ from, to }, index) =>
              <p key={index}>不足する関係：{from} → {to}</p>
            )}
          </section>
        )}
        <div className={`map-editor-workspace${selectedLink || selectedConcept ? " has-drawer" : ""}`}>
          <div className="map-editor-canvas-column">
            <ConceptCanvas
              mapId="tutorial-photosynthesis-kb"
              mapType="KB"
              practiceLinkResults={linkResults}
              onPracticeKitDraftsChange={setKitDrafts}
              fitRef={canvasTools}
              showZoomControls
              concepts={concepts}
              links={links}
              kitDefinitionName="練習用キット：光合成"
              kitPaletteCopy="kits"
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
              readOnly={storageBlocked}
              canEditConceptStructure={false}
              canEditLinkLabel={false}
              positionSaving={false}
              positionFeedback={null}
              onLabelSave={async () => undefined}
              onConceptDelete={async (conceptId) => {
                invalidateResult();
                update((current) => ({
                  ...current,
                  placedConcepts: current.placedConcepts.filter(({ concept }) => concept.id !== conceptId),
                  placedLinks: current.placedLinks.filter(({ link }) => link.sourceConceptId !== conceptId && link.targetConceptId !== conceptId),
                }));
              }}
              onLinkLabelSave={async (link, label) => {
                update((current) => ({
                  ...current,
                  placedLinks: current.placedLinks.map((placement) => placement.link.id === link.id
                    ? { ...placement, link: { ...placement.link, label } }
                    : placement),
                }));
                invalidateResult();
              }}
              onLinkReconnect={savePracticeReconnection}
              onLinkDelete={async (linkId) => {
                update((current) => ({ ...current, placedLinks: current.placedLinks.filter(({ link }) => link.id !== linkId) }));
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
                const saved = update((current) => {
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
                const saved = update((current) => {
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
                const saved = update((current) => ({
                  ...current,
                  placedConcepts: current.placedConcepts.map((placement) => placement.concept.id === conceptId
                    ? { ...placement, concept: { ...placement.concept, ...position } }
                    : placement),
                }));
                if (saved) return position;
                return original ? { positionX: original.positionX, positionY: original.positionY } : position;
              }}
              onLinkPositionSave={async (id, { x, y }) => update((current) => ({
                ...current,
                placedLinks: current.placedLinks.map((placement) => placement.link.id === id
                  ? { ...placement, link: { ...placement.link, labelPositionX: x, labelPositionY: y } }
                  : placement),
              }))}
              onMapLinkCreate={async () => undefined}
              onMapLinkSelect={(link) => {
                if (!reconnectionDraft) {
                  setSelectedConceptId(null);
                  setSelectedLinkId(link.id);
                }
              }}
              onMapConceptSelect={(concept) => {
                setSelectedConceptId(concept.id);
                setSelectedLinkId(null);
                setReturnError(null);
              }}
              learnerConnectionGestures
              selectedMapConceptId={selectedConcept?.id}
              practiceReconnectionDraft={reconnectionDraft}
              onReconnectionStart={beginPracticeReconnection}
              onReconnectionUpdate={handleReconnectionUpdate}
              onReconnectionCancel={() => { invalidateResult(); setReconnectionDraft(null); }}
            />
          </div>
          {selectedConcept && (
            <aside className="map-editor-drawer" aria-label="概念の操作">
              <div className="map-editor-drawer-heading">
                <h2>概念を編集</h2>
                <button type="button" aria-label="編集欄を閉じる" onClick={() => setSelectedConceptId(null)}>×</button>
              </div>
              <div className="map-editor-drawer-form">
                <p>選択中の概念：<strong>{selectedConcept.label}</strong></p>
                <button type="button" onClick={() => {
                  const conceptId = selectedConcept.id;
                  if (links.some((link) => link.sourceConceptId === conceptId || link.targetConceptId === conceptId) ||
                      kitDrafts.some((link) => link.sourceConceptId === conceptId || link.targetConceptId === conceptId)) {
                    setReturnError("この概念に接続しているリンクを先にパレットに戻してください。");
                    return;
                  }
                  if (update((current) => ({
                    ...current,
                    placedConcepts: current.placedConcepts.filter(({ concept }) => concept.id !== conceptId),
                    lastResult: null,
                  }))) {
                    invalidateResult();
                    setSelectedConceptId(null);
                  }
                }}>パレットに戻す</button>
                {returnError && <p role="alert">{returnError}</p>}
              </div>
            </aside>
          )}
          {selectedLink && (
            <aside className="map-editor-drawer" aria-label="マップ編集">
              <div className="map-editor-drawer-heading">
                <h2>リンクを編集</h2>
                <button type="button" aria-label="編集欄を閉じる" onClick={() => setSelectedLinkId(null)}>×</button>
              </div>
              <div className="map-editor-drawer-form">
                <button type="button" onClick={() => canvasTools.current?.editConnection?.(selectedLink)}>接続を編集</button>
                <p className="link-label-fixed">キット由来のリンク名称：<strong>{selectedLink.label}</strong></p>
                <div className="map-editor-drawer-actions">
                  <button type="button" className="is-danger" onClick={() => {
                    if (update((current) => ({
                      ...current,
                      placedLinks: current.placedLinks.filter(({ link }) => link.id !== selectedLink.id),
                      lastResult: null,
                    }))) {
                      invalidateResult();
                      setSelectedLinkId(null);
                    }
                  }}>パレットに戻す</button>
                </div>
              </div>
            </aside>
          )}
        </div>
      </div>
    </>
  );
}
