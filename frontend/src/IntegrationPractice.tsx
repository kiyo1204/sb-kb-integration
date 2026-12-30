import { confirmDiscardPartName, useDismissMapEditor } from "./useDismissMapEditor";
import { conceptDeletion, linkDeletion, useMapDeletion } from "./useMapDeletion";
import MergeReleaseDialog, { type MergeReleasePreview, type MergeReleaseSelection } from "./MergeReleaseDialog";
import { planPracticeMergeRelease } from "./practice-merge-release";
import { BoardTools } from "./MapBoard";
import { useCommandGuard } from "./learner-commands";
import { practiceReconnectionPosition } from "./link-label-placement";
import { LearnerMapActions, LearnerMapViewActions, PracticeSaveStatus, PracticeTaskProgress } from "./LearnerMapControls";
import PracticeEditorDrawer from "./PracticeEditorDrawer";
import { usePracticeLinkDirection } from "./use-practice-link-direction";
import type { IntegrationDisplaySettings } from "./integration-display-settings";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { buildDuplicateConceptDisplayLabels } from "./concept-display-labels";
import {
  ConceptCanvas,
  IntegrationConceptMergeForm,
  type MapLink,
  type PracticeReconnectionDraft,
  type PracticeReconnectionConnector,
} from "./MapPage";
import { newClientId } from "./client-identity";
import {
  createIntegrationExerciseConcept,
  createInitialIntegrationPracticeProgress,
  integrationConceptKitItemIds,
  isPracticeStepComplete,
  isValidIntegrationPracticeProgress,
  photosynthesisKitConcepts,
  photosynthesisKitLinks,
  practiceIntegrationMapId,
  practiceSbPhotosynthesisId,
  usePracticeProgress,
  type IntegrationPracticeConcept,
  type IntegrationPracticeProgress,
  type KitPracticeProgress,
  type PracticeLink,
  type SbPracticeProgress,
} from "./practice-progress";

type PracticeDrawer =
  | { kind: "closed" }
  | { kind: "add-concept" }
  | { kind: "add-link" }
  | { kind: "edit-concept"; conceptId: string }
  | { kind: "edit-link"; linkId: string };

function exerciseSide(concept: IntegrationPracticeConcept) {
  if (concept.practiceOrigin === "SB" || concept.practiceOrigin === "SB_COPY") return "SB";
  if (concept.practiceOrigin === "KB" || concept.practiceOrigin === "KIT") return "KB";
  return null;
}

function isExerciseConcept(concept: IntegrationPracticeConcept) {
  return exerciseSide(concept) === "SB" && concept.label === "光合成";
}

function practiceOriginLabel(concept: IntegrationPracticeConcept) {
  switch (exerciseSide(concept)) {
    case "SB": return "Scratch-Build由来";
    case "KB": return "キット由来";
    default: return concept.practiceOrigin === "MERGED" ? "マージした概念" : "自分で追加した概念";
  }
}

function validatePracticeMerge(progress: IntegrationPracticeProgress, ids: [string, string], label: string) {
  const [first, second] = ids.map((id) => progress.concepts.find((concept) => concept.id === id));
  if (!first || !second || first.id === second.id) return "異なる2つの概念を選んでください。";
  if (!progress.completed.includes("merge")) {
    const sides = [exerciseSide(first), exerciseSide(second)];
    if (!sides.includes("SB") || !sides.includes("KB")) {
      return "最初は、Scratch-Buildの概念とキットの概念を1つずつ選んでください。";
    }
  }
  if (progress.links?.some((link) =>
    link.sourceConceptId !== link.targetConceptId &&
    ids.includes(link.sourceConceptId) && ids.includes(link.targetConceptId)
  )) return "マージするとリンクの両端が同じ概念になります。対象リンクの接続を見直してください。";
  if (!label.trim()) return "統合後の名前を入力してください。";
  if (label.trim().length > 2_000) return "統合後の名前は2,000文字以内で入力してください。";
  return [first, second] as [IntegrationPracticeConcept, IntegrationPracticeConcept];
}

type PracticeTask = { key: IntegrationPracticeProgress["completed"][number]; label: string };

const tasks: PracticeTask[] = [
  { key: "kit.import", label: "キットの概念を取り込む" },
  { key: "merge", label: "SBとキットの概念をマージする" },
  { key: "submit", label: "練習内で提出する" },
];

export default function IntegrationPractice({
  active,
  sessionId,
  integrationDisplaySettings,
  sbProgress,
  kbProgress,
  onComplete,
  retainedTasks,
}: {
  active: boolean;
  sessionId?: string;
  integrationDisplaySettings?: IntegrationDisplaySettings;
  sbProgress: SbPracticeProgress;
  kbProgress: KitPracticeProgress;
  onComplete: (step: "INTEGRATION") => void;
  retainedTasks: readonly string[];
}) {
  const [zoomTarget, setZoomTarget] = useState<HTMLDivElement | null>(null);
  const [initialSb] = useState(sbProgress);
  const { value: progress, valueRef, update, status, storageBlocked, retry, initiallyStored, saved } = usePracticeProgress(
    sessionId,
    "INTEGRATION",
    () => createInitialIntegrationPracticeProgress(initialSb),
    isValidIntegrationPracticeProgress,
  );
  const { concepts, completed, submitted } = progress;
  const kitOnly = integrationDisplaySettings?.integrationKitDisplayMode === "kit_only";
  // Keep display attributes out of the strictly validated practice record.
  const canvasConcepts = useMemo(() => concepts.map(concept => ({
    ...concept,
    hasKbKitOrigin: exerciseSide(concept) === "KB" || integrationConceptKitItemIds(concept).length > 0,
  })), [concepts]);
  const usedKitConceptItemIds = new Set(concepts.flatMap(integrationConceptKitItemIds));
  const achievements = new Set([...completed, ...retainedTasks]);
  const links = progress.links ?? [];
  const linkCreation = progress.linkCreation ?? null;
  const [drawer, setDrawer] = useState<PracticeDrawer>({ kind: "closed" });
  const [conceptLabel, setConceptLabel] = useState("");
  const [linkLabel, setLinkLabel] = useState("");
  const canvasTools = useRef<{ fit: () => void; editConnection?: (link: MapLink) => void; hasUnsavedInteraction?: () => boolean }>(null);
  const [editLabel, setEditLabel] = useState("");
  const [reconnectionDraft, setReconnectionDraft] = useState<PracticeReconnectionDraft | null>(null);
  const [kitDrafts, setKitDrafts] = useState<readonly PracticeReconnectionConnector[]>([]);
  const readOnly = submitted || storageBlocked;
  const editingLink = !!linkCreation || !!reconnectionDraft || kitDrafts.length > 0;
  const busy = readOnly || editingLink || drawer.kind !== "closed";
  useCommandGuard(command => command === "skip-practice" && active && (status !== "ready" || editingLink || drawer.kind !== "closed" || canvasTools.current?.hasUnsavedInteraction?.()) ? "保存中・編集中の練習内容を確認してください。" : null);
  const activeConcept = drawer.kind === "edit-concept" ? concepts.find(({ id }) => id === drawer.conceptId) : undefined;
  const activeLink = drawer.kind === "edit-link" ? links.find(({ id }) => id === drawer.linkId) : undefined;
  const [releasePreview, setReleasePreview] = useState<{
    target: string; snapshot: IntegrationPracticeProgress; plan: MergeReleasePreview;
  } | null>(null);
  const [releaseFeedback, setReleaseFeedback] = useState("");

  function editMap(change: (current: IntegrationPracticeProgress & {
    links: NonNullable<IntegrationPracticeProgress["links"]>;
  }) => IntegrationPracticeProgress) {
    if (valueRef.current.submitted) return false;
    return update((current) => ({
      ...change({ ...current, links: current.links ?? [], linkCreation: current.linkCreation ?? null }),
      taskSetVersion: 4,
    }));
  }

  const savedInitial = useRef(false);
  useEffect(() => {
    if (!initiallyStored && !savedInitial.current && status === "ready") {
      savedInitial.current = update(valueRef.current);
    }
  }, [initiallyStored, status, update, valueRef]);
  const kitImported = completed.includes("kit.import");
  const merged = completed.includes("merge");
  const hasSb = concepts.some((concept) => exerciseSide(concept) === "SB");
  const hasKit = concepts.some((concept) => exerciseSide(concept) === "KB");
  const storageMessage = status === "corrupt"
    ? "この練習の保存データが破損しているため、編集を止めています。保存データを確認してください。"
    : status === "unavailable"
      ? "練習の保存領域を確認できません。保存領域を確認して再試行してください。"
      : status === "write-error"
        ? "練習の変更を保存できませんでした。表示と達成状況は保存前のままです。保存領域を確認してもう一度操作してください。"
        : null;
  const displayLabelsByConceptId = buildDuplicateConceptDisplayLabels(concepts);
  useEffect(() => {
    if (isPracticeStepComplete("INTEGRATION", progress) && (status === "ready" || status === "disabled")) onComplete("INTEGRATION");
  }, [onComplete, progress, status]);

  function beginPracticeReconnection(link: MapLink, position: { x: number; y: number }, positionWasAutomaticallyAdjusted = false) {
    if (readOnly || linkCreation || reconnectionDraft || !discardName()) return;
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
    const saved = editMap((current) => ({
      ...current,
      links: current.links.map((candidate) => candidate.id === link.id
        ? { ...candidate, sourceConceptId, targetConceptId,
          ...(position && { labelPositionX: position.x, labelPositionY: position.y }),
        }
        : candidate),
    }));
    if (!saved) throw new Error("練習の変更を保存できませんでした。");
  }

  const direction = usePracticeLinkDirection(activeLink, readOnly || editingLink, savePracticeReconnection);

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
      await savePracticeReconnection(current.original, next.sourceConceptId, next.targetConceptId, practiceReconnectionPosition(next));
      setReconnectionDraft((draft) => draft?.id === connector.id ? null : draft);
    } catch (error) {
      setReconnectionDraft((draft) => draft?.id === connector.id
        ? { ...next, saving: false, error: error instanceof Error ? error.message : "リンクを再接続できませんでした。" }
        : draft);
    }
  }

  function addConcept(event: FormEvent) {
    event.preventDefault();
    const label = conceptLabel.trim();
    if (!label) return;
    if (editMap((current) => ({
      ...current,
      concepts: [...current.concepts, {
        id: `practice-integration-added-${newClientId()}`, label, practiceOrigin: "ADDED",
        positionX: 80 + (current.concepts.length % 4) * 200,
        positionY: 80 + Math.floor(current.concepts.length / 4) * 130,
        createdAt: "", updatedAt: "",
      }],
    }))) setDrawer({ kind: "closed" });
  }

  function startLinkCreation(event: FormEvent) {
    event.preventDefault();
    const label = linkLabel.trim();
    if (!label || linkCreation || reconnectionDraft) return;
    if (editMap((current) => ({ ...current, linkCreation: { id: `practice-integration-link-${newClientId()}`, label } }))) {
      setDrawer({ kind: "closed" });
    }
  }

  function saveSelection(event: FormEvent) {
    event.preventDefault();
    const label = editLabel.trim();
    if (!label || (!activeConcept && !activeLink) || activeLink?.kitLinkItemId) return;
    if (editMap((current) => ({
      ...current,
      concepts: current.concepts.map((concept) => concept.id === activeConcept?.id ? { ...concept, label } : concept),
      links: current.links.map((link) => link.id === activeLink?.id ? { ...link, label } : link),
    }))) setDrawer({ kind: "closed" });
  }

  const deletion = useMapDeletion([sessionId, progress, activeConcept, activeLink, kitDrafts], !active || readOnly || !!linkCreation || !!reconnectionDraft || !!releasePreview);

  function discardName() {
    return confirmDiscardPartName(activeConcept?.label ?? activeLink?.label, editLabel);
  }
  function dismissSelection() {
    if (!discardName()) return false;
    setDrawer({ kind: "closed" });
    return true;
  }
  useDismissMapEditor(active && !readOnly && !editingLink && !releasePreview
    ? activeConcept?.id ?? activeLink?.id : undefined, dismissSelection);
  const returnKitConcept = !!activeConcept?.kitConceptItemId && !activeConcept.isMergeResult;
  const returnKitLink = !!activeLink?.kitLinkItemId;
  const linkedKitPart = !!activeConcept && links.some((link) => (returnKitConcept || !!link.kitLinkItemId) &&
    (link.sourceConceptId === activeConcept.id || link.targetConceptId === activeConcept.id));
  function deleteSelection() {
    if ((!activeConcept && !activeLink) || activeConcept?.isMergeResult || linkedKitPart) return;
    const target = activeConcept
      ? { ...conceptDeletion(activeConcept, links, returnKitConcept, displayLabelsByConceptId), unsavedName: editLabel !== activeConcept.label }
      : linkDeletion(activeLink!, concepts, returnKitLink, !activeLink!.kitLinkItemId && editLabel !== activeLink!.label, displayLabelsByConceptId);
    deletion.ask(target, () => {
      if (!editMap((current) => ({
        ...current,
        concepts: current.concepts.filter((concept) => concept.id !== activeConcept?.id),
        links: current.links.filter((link) => link.id !== activeLink?.id &&
          link.sourceConceptId !== activeConcept?.id && link.targetConceptId !== activeConcept?.id),
      }))) throw new Error("練習状態を保存できませんでした。");
      setDrawer({ kind: "closed" });
    }, undefined, () => valueRef.current === progress);
  }

  function restoreExerciseConcept() {
    const current = valueRef.current;
    if (busy || current.submitted || current.completed.includes("merge")) return;
    if (current.concepts.some(isExerciseConcept)) return;
    const id = current.concepts.some((concept) => concept.id === practiceSbPhotosynthesisId)
      ? `practice-integration-sb-recovered-${newClientId()}`
      : practiceSbPhotosynthesisId;
    const restored = createIntegrationExerciseConcept(current.concepts, id);
    if (editMap((value) => ({ ...value, concepts: [...value.concepts, restored] }))) {
      setDrawer({ kind: "closed" });
    }
  }

  function openMergeRelease() {
    if (!activeConcept?.isMergeResult || readOnly || editingLink) return;
    if (editLabel !== activeConcept.label &&
      !window.confirm("未保存の概念名を破棄して、マージ解除を確認しますか？")) return;
    setReleaseFeedback("");
    const snapshot = valueRef.current;
    try {
      const { preview } = planPracticeMergeRelease(snapshot, activeConcept.id);
      setReleasePreview({ target: activeConcept.id, snapshot, plan: preview });
    } catch (error) {
      setReleaseFeedback(error instanceof Error ? error.message : "マージ解除を確認できませんでした。");
    }
  }

  async function confirmMergeRelease(selection: MergeReleaseSelection) {
    if (!releasePreview || readOnly || editingLink || valueRef.current !== releasePreview.snapshot ||
      activeConcept?.id !== releasePreview.target) throw new Error("マップが変わりました。解除内容を再確認してください。");
    const { release } = planPracticeMergeRelease(valueRef.current, releasePreview.target);
    const next = release(selection);
    if (!editMap(() => next)) throw new Error("練習状態を保存できませんでした。");
    setReleasePreview(null);
    setDrawer({ kind: "closed" });
  }

  async function mergeSelectedConcepts(ids: [string, string], label: string) {
    const progress = valueRef.current;
    if (busy || progress.submitted || progress.linkCreation) throw new Error("現在はマージできません。");
    const pair = validatePracticeMerge(progress, ids, label);
    if (typeof pair === "string") throw new Error(pair);
    const graph = mergePracticeGraph(progress.concepts, progress.links ?? [], pair, label);
    if (!editMap((current) => ({
      ...current,
      concepts: graph.concepts,
      links: graph.links,
      mergeHistory: [...(current.mergeHistory ?? []), graph.record],
      completed: [...new Set([...current.completed, "merge"] as const)],
    }))) throw new Error("練習状態を保存できませんでした。もう一度お試しください。");
    setDrawer({ kind: "closed" });
  }

  function beforeOpenMerge() {
    if (drawer.kind === "closed") return true;
    const hasUnsavedInput = drawer.kind === "add-concept" ? conceptLabel !== ""
      : drawer.kind === "add-link" ? linkLabel !== ""
      : editLabel !== (activeConcept?.label ?? activeLink?.label);
    if (hasUnsavedInput && !window.confirm("未保存の入力を破棄して、マージ欄を開きますか？")) return false;
    setDrawer({ kind: "closed" });
    return true;
  }

  function submitPractice() {
    if (!merged || !kitImported || busy || valueRef.current.submitted) return;
    if (!update((current) => ({
      ...current,
      submitted: true,
      completed: current.completed.includes("submit") ? current.completed : [...current.completed, "submit"],
    }))) return;
  }

  async function importKitConcept(kitConceptItemId: string, position: { positionX: number; positionY: number }) {
    const item = photosynthesisKitConcepts.find((candidate) => candidate.kitConceptItemId === kitConceptItemId);
    if (!item || valueRef.current.concepts.some((concept) => integrationConceptKitItemIds(concept).includes(kitConceptItemId))) {
      throw new Error("この概念は取り込めません。");
    }
    const now = new Date().toISOString();
    const concept: IntegrationPracticeConcept = {
      ...position, id: `practice-integration-kit-${newClientId()}`, label: item.label,
      createdAt: now, updatedAt: now, practiceOrigin: "KIT", kitConceptItemId,
    };
    if (!editMap((current) => ({
      ...current,
      concepts: [...current.concepts, concept],
      completed: current.completed.includes("kit.import") ? current.completed : [...current.completed, "kit.import"],
    }))) throw new Error("取り込んだ概念を保存できませんでした。");
  }

  function openCreation(kind: "add-concept" | "add-link") {
    if (!discardName()) return;
    if (kind === "add-concept") setConceptLabel("");
    else setLinkLabel("");
    setDrawer({ kind });
  }

  const optionLabels = new Map(concepts.map((concept) => [
    concept.id, `${displayLabelsByConceptId.get(concept.id) ?? concept.label}（${practiceOriginLabel(concept)}）`,
  ]));

  return (
    <>
      <div className="map-editor-page is-experiment is-integration is-learner tutorial-map-editor">
        <LearnerMapActions withViewControls>
          <BoardTools beforeOpenMerge={beforeOpenMerge} mergeObscured={drawer.kind !== "closed"} mergeDisabled={editingLink}><div className="map-editor-tools" aria-label="マップ操作">
            <button type="button" disabled={readOnly || editingLink}
              data-switch-editor onClick={() => openCreation("add-concept")}>＋ 概念</button>
            <button type="button" disabled={readOnly || editingLink}
              data-switch-editor onClick={() => openCreation("add-link")}>＋ リンク</button>
          </div></BoardTools>
          <LearnerMapViewActions zoomTargetRef={setZoomTarget} />
          <PracticeSaveStatus saved={saved} />
          <button
            type="button"
            className="map-editor-submit-button"
            disabled={!merged || !kitImported || busy}
            onClick={submitPractice}
          >
            {submitted ? "練習内で提出済み" : "練習内で提出"}
          </button>
        </LearnerMapActions>
        <PracticeTaskProgress tasks={tasks.map((task) => ({
          ...task,
          achieved: achievements.has(task.key),
          completed: completed.includes(task.key),
        }))} />
        {storageMessage && <p role="alert">{storageMessage}{status === "unavailable" && <button type="button" onClick={retry}>保存を再確認</button>}</p>}
        {!submitted && (!kitImported || (!merged && !hasKit)) && (
          <p className="tutorial-practice-description">キット一覧から概念をマップにドラッグしてください。</p>
        )}
        {!merged && !submitted && (
          <p className="tutorial-practice-description">Scratch-Buildの概念とキットの概念を1つずつ選び、マージします。</p>
        )}
        {!merged && !submitted && !concepts.some(isExerciseConcept) && (
          <div>
            {!hasSb && <p>マージに使うScratch-Buildの概念がありません。</p>}
            <button type="button" className="session-secondary-button"
              disabled={busy} onClick={restoreExerciseConcept}>
              {hasSb ? "Scratch-Buildの「光合成」を復元" : "課題用の概念を復元"}
            </button>
          </div>
        )}
        <IntegrationConceptMergeForm
          concepts={concepts}
          displayLabelsByConceptId={displayLabelsByConceptId}
          disabled={busy}
          practice={{
            optionLabels,
            validate: (ids, label) => {
              const result = validatePracticeMerge(progress, ids, label);
              return typeof result === "string" ? result : null;
            },
          }}
          onCancel={async () => undefined}
          onMerge={mergeSelectedConcepts}
        />
        {submitted && <p className="tutorial-practice-description" role="status">練習内で提出しました。</p>}

        {!submitted && linkCreation && (
          <div className="map-editor-link-creation-status" role="status">
            <button type="button" onClick={() => editMap((current) => ({ ...current, linkCreation: null }))}>キャンセル</button>
          </div>
        )}
        <div className={`map-editor-workspace${drawer.kind !== "closed" ? " has-drawer" : ""}${drawer.kind === "edit-link" ? " is-integration-link-selection" : ""}`}>
          <div className="map-editor-canvas-column">
            <ConceptCanvas
              autoPlaceLinkLabels
              mapId={practiceIntegrationMapId}
              mapType="INTEGRATION"
              integrationDisplaySettings={integrationDisplaySettings}
              showZoomControls
              zoomControlsTarget={zoomTarget}
              concepts={canvasConcepts}
              displayLabelsByConceptId={displayLabelsByConceptId}
              links={links}
              learnerPalette
              kitDefinitionName="練習用キット：光合成"
              alignIntegrationCanvas
              integrationKbReference={{ snapshot: !kitOnly && kbProgress.placedConcepts.length ? {
                mapId: "tutorial-photosynthesis-kb",
                mapType: "KB",
                concepts: kbProgress.placedConcepts.map(({ concept }) => ({
                  ...concept,
                  mapId: "tutorial-photosynthesis-kb",
                  mergedIntoConceptId: null,
                })),
                links: kbProgress.placedLinks.map(({ link }) => link),
              } : null }}
              kitConcepts={photosynthesisKitConcepts.map((item) => ({
                ...item,
                imported: usedKitConceptItemIds.has(item.kitConceptItemId),
              }))}
              kitLinks={photosynthesisKitLinks.map((item) => ({
                ...item,
                used: links.some((link) => link.kitLinkItemId === item.kitLinkItemId),
              }))}
              readOnly={readOnly}
              onPracticeKitDraftsChange={setKitDrafts}
              canEditConceptStructure
              canEditLinkLabel
              positionSaving={false}
              positionFeedback={null}
              onLabelSave={async () => undefined}
              onConceptDelete={async () => undefined}
              onLinkLabelSave={async () => undefined}
              onLinkDelete={async () => undefined}
              onLinkReconnect={savePracticeReconnection}
              linkCreation={submitted ? null : linkCreation}
              onMapLinkCreationCancel={() => editMap((current) => ({ ...current, linkCreation: null }))}
              onMapLinkCreate={async (sourceConceptId, targetConceptId, label) => {
                if (!linkCreation) return "";
                const id = linkCreation.id;
                return editMap((current) => ({
                  ...current,
                  links: [...current.links, { id, mapId: practiceIntegrationMapId, sourceConceptId, targetConceptId, label }],
                  linkCreation: null,
                })) ? id : "";
              }}
              onMapConceptSelect={(concept) => {
                if (linkCreation || reconnectionDraft || activeConcept?.id === concept.id || !discardName()) return;
                setReleaseFeedback("");
                setEditLabel(concept.label);
                setDrawer({ kind: "edit-concept", conceptId: concept.id });
              }}
              onMapLinkSelect={(link) => {
                if (linkCreation || reconnectionDraft || activeLink?.id === link.id || !discardName()) return false;
                setEditLabel(link.label);
                setDrawer({ kind: "edit-link", linkId: link.id });
              }}
              learnerConnectionGestures
              selectedMapConceptId={activeConcept?.id}
              selectedMapLinkId={activeLink?.id ?? null}
              fitRef={canvasTools}
              practiceReconnectionDraft={reconnectionDraft}
              onReconnectionStart={beginPracticeReconnection}
              onReconnectionUpdate={handleReconnectionUpdate}
              onReconnectionCancel={() => setReconnectionDraft(null)}
              onKitConceptDrop={importKitConcept}
              onKitLinkCreate={async (_mapId, kitLinkItemId, sourceConceptId, targetConceptId) => {
                const item = photosynthesisKitLinks.find((part) => part.kitLinkItemId === kitLinkItemId);
                if (!item || valueRef.current.links?.some((link) => link.kitLinkItemId === kitLinkItemId)) {
                  throw new Error("このリンクは取り込めません。");
                }
                const id = `practice-integration-link-${newClientId()}`;
                if (!editMap((current) => ({
                  ...current,
                  links: [...current.links, { id, mapId: practiceIntegrationMapId,
                    sourceConceptId, targetConceptId, label: item.label, kitLinkItemId }],
                }))) throw new Error("取り込んだリンクを保存できませんでした。");
                return id;
              }}
              onDragStart={() => undefined}
              onLinkPositionSave={async (id, { x, y }) => editMap((current) => ({
                ...current,
                links: (current.links ?? []).map((link) => link.id === id
                  ? { ...link, labelPositionX: x, labelPositionY: y }
                  : link),
              }))}
              onPositionSave={async (conceptId, position) => {
                const original = valueRef.current.concepts.find((concept) => concept.id === conceptId);
                const saved = editMap((current) => ({ ...current, concepts: current.concepts.map((concept) =>
                  concept.id === conceptId ? { ...concept, ...position } : concept,
                ) }));
                return saved ? position : original ? { positionX: original.positionX, positionY: original.positionY } : position;
              }}
            />
          </div>
          {deletion.dialog}
          {releasePreview && <MergeReleaseDialog
            plan={releasePreview.plan}
            conceptLabels={displayLabelsByConceptId}
            disabled={readOnly || editingLink || valueRef.current !== releasePreview.snapshot}
            onCancel={() => setReleasePreview(null)}
            onConfirm={confirmMergeRelease}
          />}
          {drawer.kind !== "closed" && (
            <PracticeEditorDrawer
              drawer={drawer}
              close={dismissSelection}
              conceptLabels={optionLabels}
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
              {...direction}
              saveSelection={saveSelection}
              deleteSelection={deleteSelection}
              returnKitPart={returnKitConcept || returnKitLink}
              deleteBlocked={linkedKitPart}
              releaseMerge={openMergeRelease}
              releaseFeedback={releaseFeedback}
            />
          )}
        </div>
      </div>
    </>
  );
}

function mergePracticeGraph(
  concepts: IntegrationPracticeConcept[],
  links: PracticeLink[],
  [first, second]: [IntegrationPracticeConcept, IntegrationPracticeConcept],
  label: string,
) {
  const ids: [string, string] = [first.id, second.id];

  const now = new Date().toISOString();
  const mergedKitConceptItemIds = [first, second].flatMap(integrationConceptKitItemIds);
  const mergedConcept: IntegrationPracticeConcept = {
    id: `practice-integration-merged-${newClientId()}`,
    label: label.trim(),
    positionX: Math.round(
      (first.positionX + second.positionX) / 2,
    ),
    positionY: Math.round(
      (first.positionY + second.positionY) / 2,
    ),
    createdAt: now,
    updatedAt: now,
    isMergeResult: true,
    practiceOrigin: "MERGED",
    mergedSourceIds: ids,
    ...(mergedKitConceptItemIds.length > 0 && { mergedKitConceptItemIds }),
  };
  const remapEndpoint = (id: string) => ids.includes(id) ? mergedConcept.id : id;
  return {
    record: {
      targetId: mergedConcept.id,
      sources: [first, second] as [IntegrationPracticeConcept, IntegrationPracticeConcept],
      originalLinks: links.filter((link) => ids.includes(link.sourceConceptId) || ids.includes(link.targetConceptId)),
      originalLinkIds: links.map(({ id }) => id),
    },
    concepts: [...concepts.filter((concept) => !ids.includes(concept.id)), mergedConcept],
    links: links.map((link) => ({
      ...link,
      sourceConceptId: remapEndpoint(link.sourceConceptId),
      targetConceptId: remapEndpoint(link.targetConceptId),
    })),
  };
}
