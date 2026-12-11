import { LearnerMapActions, PracticeSaveStatus, PracticeTaskProgress } from "./LearnerMapControls";
import PracticeEditorDrawer from "./PracticeEditorDrawer";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { buildDuplicateConceptDisplayLabels } from "./concept-display-labels";
import {
  ConceptCanvas,
  IntegrationConceptMergeForm,
  ReadOnlyMapSnapshot,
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

function findExercisePhotosynthesis(concepts: IntegrationPracticeConcept[], side: "SB" | "KB") {
  return concepts.find((concept) => concept.label === "光合成" && exerciseSide(concept) === side);
}

type PracticeTask = { key: IntegrationPracticeProgress["completed"][number]; label: string };

const tasks: PracticeTask[] = [
  { key: "kit.import", label: "キットの概念を取り込む" },
  { key: "merge", label: "マージする" },
  { key: "submit", label: "練習内で提出する" },
];

export default function IntegrationPractice({
  sessionId,
  sbProgress,
  kbProgress,
  onComplete,
  retainedTasks,
}: {
  sessionId?: string;
  sbProgress: SbPracticeProgress;
  kbProgress: KitPracticeProgress;
  onComplete: (step: "INTEGRATION") => void;
  retainedTasks: readonly string[];
}) {
  const [optionalPracticeOpen, setOptionalPracticeOpen] = useState(false);
  const [initialSb] = useState(sbProgress);
  const { value: progress, valueRef, update, status, storageBlocked, retry, initiallyStored, saved } = usePracticeProgress(
    sessionId,
    "INTEGRATION",
    () => createInitialIntegrationPracticeProgress(initialSb),
    isValidIntegrationPracticeProgress,
  );
  const { concepts, completed, submitted } = progress;
  const usedKitConceptItemIds = new Set(concepts.flatMap(integrationConceptKitItemIds));
  const achievements = new Set([...completed, ...retainedTasks]);
  const links = progress.links ?? [];
  const linkCreation = progress.linkCreation ?? null;
  const [drawer, setDrawer] = useState<PracticeDrawer>({ kind: "closed" });
  const [conceptLabel, setConceptLabel] = useState("");
  const [linkLabel, setLinkLabel] = useState("");
  const canvasTools = useRef<{ fit: () => void; editConnection?: (link: MapLink) => void }>(null);
  const [editLabel, setEditLabel] = useState("");
  const [reconnectionDraft, setReconnectionDraft] = useState<PracticeReconnectionDraft | null>(null);
  const activeConcept = drawer.kind === "edit-concept" ? concepts.find(({ id }) => id === drawer.conceptId) : undefined;
  const activeLink = drawer.kind === "edit-link" ? links.find(({ id }) => id === drawer.linkId) : undefined;

  function editMap(change: (current: IntegrationPracticeProgress & {
    links: NonNullable<IntegrationPracticeProgress["links"]>;
  }) => IntegrationPracticeProgress) {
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
  const sbPhotosynthesis = findExercisePhotosynthesis(concepts, "SB");
  const kbPhotosynthesis = findExercisePhotosynthesis(concepts, "KB");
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

  function beginPracticeReconnection(link: MapLink, position: { x: number; y: number }) {
    if (linkCreation || reconnectionDraft) return;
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

  function deleteSelection() {
    if (!activeConcept && !activeLink) return;
    if (editMap((current) => ({
      ...current,
      concepts: current.concepts.filter((concept) => concept.id !== activeConcept?.id),
      links: current.links.filter((link) => link.id !== activeLink?.id &&
        link.sourceConceptId !== activeConcept?.id && link.targetConceptId !== activeConcept?.id),
    }))) setDrawer({ kind: "closed" });
  }

  function isExercisePair(ids: [string, string]) {
    if (ids[0] === ids[1]) return false;
    const [first, second] = ids.map((id) => valueRef.current.concepts.find((concept) => concept.id === id));
    if (!first || !second || first.label !== second.label) return false;
    const sides = [exerciseSide(first), exerciseSide(second)];
    return sides.includes("SB") && sides.includes("KB");
  }

  function restoreExerciseConcept() {
    const current = valueRef.current;
    if (current.submitted || current.completed.includes("merge") || linkCreation || reconnectionDraft) return;
    if (findExercisePhotosynthesis(current.concepts, "SB")) return;
    const id = current.concepts.some((concept) => concept.id === practiceSbPhotosynthesisId)
      ? `practice-integration-sb-recovered-${newClientId()}`
      : practiceSbPhotosynthesisId;
    const restored = createIntegrationExerciseConcept(current.concepts, id);
    if (editMap((value) => ({ ...value, concepts: [...value.concepts, restored] }))) {
      setDrawer({ kind: "closed" });
    }
  }

  async function mergeSelectedConcepts(ids: [string, string], label: string) {
    const currentConcepts = valueRef.current.concepts;
    const first = currentConcepts.find(({ id }) => id === ids[0]);
    const second = currentConcepts.find(({ id }) => id === ids[1]);
    if (!first || !second || first === second || first.label !== second.label || !label.trim()) {
      throw new Error("同じ名称の異なる概念を選択してください。");
    }

    if (!merged && !isExercisePair(ids)) {
      throw new Error("Scratch-Build由来とKit-Build由来の同名概念を選択してください。");
    }

    const graph = mergePracticeGraph(currentConcepts, valueRef.current.links ?? [], [first, second], label);
    if (!editMap((current) => ({
      ...current,
      ...graph,
      completed: [...new Set([...current.completed, "merge"] as const)],
    }))) throw new Error("練習状態を保存できませんでした。もう一度お試しください。");
    setDrawer({ kind: "closed" });
  }

  function submitPractice() {
    if (!merged || !kitImported || submitted || storageBlocked) return;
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

  const sbDisplayName = sbPhotosynthesis && displayLabelsByConceptId.get(sbPhotosynthesis.id);
  const kbDisplayName = kbPhotosynthesis && displayLabelsByConceptId.get(kbPhotosynthesis.id);

  if (optionalPracticeOpen) return (
    <>
      <button type="button" className="session-secondary-button" onClick={() => setOptionalPracticeOpen(false)}>
        必須練習へ戻る
      </button>
      <OptionalMergePractice />
    </>
  );

  return (
    <>
      <div className="map-editor-page is-experiment is-integration is-learner tutorial-map-editor">
        <LearnerMapActions>
          <div className="map-editor-tools" aria-label="マップ操作">
            <button type="button" disabled={storageBlocked || !!linkCreation || !!reconnectionDraft}
              onClick={() => { setConceptLabel(""); setDrawer({ kind: "add-concept" }); }}>＋ 概念</button>
            <button type="button" disabled={storageBlocked || !!linkCreation || !!reconnectionDraft}
              onClick={() => { setLinkLabel(""); setDrawer({ kind: "add-link" }); }}>＋ リンク</button>
          </div>
          <PracticeSaveStatus saved={saved} />
          <button
            type="button"
            className="map-editor-submit-button"
            disabled={!merged || !kitImported || submitted || storageBlocked}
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
        <button type="button" className="session-secondary-button" onClick={() => setOptionalPracticeOpen(true)}>
          異なる名前の概念で練習する
        </button>
        {storageMessage && <p role="alert">{storageMessage}{status === "unavailable" && <button type="button" onClick={retry}>保存を再確認</button>}</p>}
        {!merged && !kbPhotosynthesis && (
          <p className="tutorial-practice-description">キット一覧から「光合成」をマップにドラッグして、もう一つ追加します。</p>
        )}
        {sbDisplayName && kbDisplayName && (
          <p className="tutorial-practice-description" role="note">
            Scratch-Build由来：{sbDisplayName}{" / "}Kit-Build由来：{kbDisplayName}
          </p>
        )}
        {!merged && !submitted && !sbPhotosynthesis && (
          <div>
            <p>Scratch-Build由来の「光合成」がありません。</p>
            <button type="button" className="session-secondary-button"
              disabled={storageBlocked || !!linkCreation || !!reconnectionDraft} onClick={restoreExerciseConcept}>
              課題用の概念を復元
            </button>
          </div>
        )}
        <IntegrationConceptMergeForm
          concepts={concepts}
          displayLabelsByConceptId={displayLabelsByConceptId}
          disabled={submitted || storageBlocked || !!linkCreation || !!reconnectionDraft}
          localPractice
          onCancel={async () => undefined}
          onMerge={mergeSelectedConcepts}
        />
        {submitted && <p className="tutorial-practice-description" role="status">練習内で提出しました。</p>}

        {linkCreation && (
          <div className="map-editor-link-creation-status" role="status">
            「{linkCreation.label}」の中央をドラッグして配置し、両端を概念へ接続してください。
            <button type="button" onClick={() => editMap((current) => ({ ...current, linkCreation: null }))}>キャンセル</button>
          </div>
        )}
        <div className={`map-editor-workspace${drawer.kind !== "closed" ? " has-drawer" : ""}${drawer.kind === "edit-link" ? " is-integration-link-selection" : ""}`}>
          <div className="map-editor-canvas-column">
            <ConceptCanvas
              mapId={practiceIntegrationMapId}
              mapType="INTEGRATION"
              showZoomControls
              concepts={concepts}
              displayLabelsByConceptId={displayLabelsByConceptId}
              links={links}
              kitDefinitionName="練習用キット：光合成"
              kitPaletteCopy="kits"
              integrationKbReference={{ priorSnapshot: sbProgress.concepts.length ? {
                mapId: "tutorial-scratch-build",
                mapType: "PRIOR",
                concepts: sbProgress.concepts.map((concept) => ({
                  ...concept,
                  mapId: "tutorial-scratch-build",
                  mergedIntoConceptId: null,
                })),
                links: sbProgress.links.map((link) => ({ ...link, mapId: "tutorial-scratch-build" })),
              } : null, snapshot: kbProgress.placedConcepts.length ? {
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
              readOnly={storageBlocked}
              canEditConceptStructure
              canEditLinkLabel
              positionSaving={false}
              positionFeedback={null}
              onLabelSave={async () => undefined}
              onConceptDelete={async () => undefined}
              onLinkLabelSave={async () => undefined}
              onLinkDelete={async () => undefined}
              onLinkReconnect={savePracticeReconnection}
              linkCreation={linkCreation}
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
                if (linkCreation || reconnectionDraft) return;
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
              onLinkPositionSave={async (id, { x, y }) => update((current) => ({
                ...current,
                links: (current.links ?? []).map((link) => link.id === id
                  ? { ...link, labelPositionX: x, labelPositionY: y }
                  : link),
              }))}
              onPositionSave={async (conceptId, position) => {
                const original = valueRef.current.concepts.find((concept) => concept.id === conceptId);
                const saved = update((current) => ({ ...current, concepts: current.concepts.map((concept) =>
                  concept.id === conceptId ? { ...concept, ...position } : concept,
                ) }));
                return saved ? position : original ? { positionX: original.positionX, positionY: original.positionY } : position;
              }}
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

function mergePracticeGraph(
  concepts: IntegrationPracticeConcept[],
  links: PracticeLink[],
  [first, second]: [IntegrationPracticeConcept, IntegrationPracticeConcept],
  label: string,
) {
  const ids: [string, string] = [first.id, second.id];
  if (links.some((link) =>
    link.sourceConceptId !== link.targetConceptId &&
    ids.includes(link.sourceConceptId) && ids.includes(link.targetConceptId)
  )) throw new Error("マージするとリンクの両端が同じ概念になります。対象リンクの接続を見直してください。");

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
    concepts: [...concepts.filter((concept) => !ids.includes(concept.id)), mergedConcept],
    links: links.map((link) => ({
      ...link,
      sourceConceptId: remapEndpoint(link.sourceConceptId),
      targetConceptId: remapEndpoint(link.targetConceptId),
    })),
  };
}

const optionalMapId = "optional-merge-practice";
const optionalKitPart = { id: "optional-kit-sunlight-part", label: "日光" };
const optionalConcepts = ([
  { id: "optional-sb-light", label: "葉が受ける光", positionX: 80, positionY: 150, practiceOrigin: "SB" },
  { id: "optional-kit-light", label: optionalKitPart.label, positionX: 380, positionY: 150, practiceOrigin: "KIT", kitConceptItemId: optionalKitPart.id },
  { id: "optional-sb-plant", label: "植物", positionX: 80, positionY: 360, practiceOrigin: "SB" },
  { id: "optional-sb-leaf", label: "葉", positionX: 380, positionY: 360, practiceOrigin: "SB" },
] satisfies Array<Omit<IntegrationPracticeConcept, "createdAt" | "updatedAt">>).map((concept): IntegrationPracticeConcept => ({
  ...concept, createdAt: "", updatedAt: "",
}));
const optionalLinks: PracticeLink[] = [
  { id: "optional-receives", sourceConceptId: "optional-sb-plant", targetConceptId: "optional-sb-light", label: "受ける" },
  { id: "optional-illuminates", sourceConceptId: "optional-kit-light", targetConceptId: "optional-sb-leaf", label: "照らす" },
].map((link) => ({ ...link, mapId: optionalMapId }));

function OptionalMergePractice() {
  const [graph, setGraph] = useState({ concepts: optionalConcepts, links: optionalLinks });
  const displayLabels = buildDuplicateConceptDisplayLabels(graph.concepts);
  const kitUsed = graph.concepts.some((concept) => integrationConceptKitItemIds(concept).includes(optionalKitPart.id));

  return (
    <section className="tutorial-map-editor" aria-labelledby="optional-merge-heading">
      <h3 id="optional-merge-heading">異なる名前の概念をマージする（任意）</h3>
      <p>異なる名前の2つの概念を選び、統合後の名前を入力します。</p>
      <IntegrationConceptMergeForm
        concepts={graph.concepts}
        displayLabelsByConceptId={displayLabels}
        disabled={false}
        localPractice
        resultNameLabel="統合後の名前"
        onCancel={async () => undefined}
        onMerge={async ([firstId, secondId], label) => {
          const first = graph.concepts.find(({ id }) => id === firstId);
          const second = graph.concepts.find(({ id }) => id === secondId);
          if (!first || !second || first.label === second.label) {
            throw new Error("異なる名前の2つの概念を選択してください。");
          }
          setGraph(mergePracticeGraph(graph.concepts, graph.links, [first, second], label));
        }}
      />
      <p>キット部品：{optionalKitPart.label}（{kitUsed ? "使用済み" : "未使用"}）</p>
      <ReadOnlyMapSnapshot title="任意練習のマップ" allowZoom snapshot={{
        mapId: optionalMapId,
        mapType: "INTEGRATION",
        concepts: graph.concepts.map((concept) => ({ ...concept, mapId: optionalMapId, mergedIntoConceptId: null })),
        links: graph.links,
      }} />
    </section>
  );
}
