import { confirmDiscardPartName, useDismissMapEditor } from "./useDismissMapEditor";
import { LinkEditorFields } from "./KitPartActions";
import { useResearcherOwner } from "./researcher-role";
import { useBoardBackgroundPan } from "./use-board-background-pan";
import { conceptDeletion, linkDeletion, useMapDeletion } from "./useMapDeletion";
import MergeReleaseDialog, { type MergeReleasePreview, type MergeReleaseSelection } from "./MergeReleaseDialog";
import { BoardMark, MapBoard, BoardTools } from "./MapBoard";
import { useMapBoard } from "./map-board-state";
import { usesKbOriginColor, usesMergedConceptColor } from "./integration-node-color";
import IntegrationMaterialsResizeHandle from "./IntegrationMaterialsResizeHandle";
import { materialsWidthPercent } from "./integration-materials-size";
import { RehearsalSkipNotice, useCommandGuard, useMapCommands } from "./learner-commands";
import {
  readIntegrationDisplaySettings,
  type IntegrationDisplaySettings,
  type IntegrationDisplaySettingsFields,
  type IntegrationNodeColorMode,
} from "./integration-display-settings";
import { HistoryReason, LearnerMapActions, LearnerMapViewActions } from "./LearnerMapControls";
import { Fragment } from "react";
import { createPortal, flushSync } from "react-dom";
import { KitLinkEditorFields, KitPartActions, LinkReconnectionStatus } from "./KitPartActions";
import ConceptNameField from "./ConceptNameField";
import SbLinkEditorDrawer from "./SbLinkEditorDrawer";
import { confirmDiscardSbLinkName } from "./sb-link-editor-confirmation";
import "./kb-link-hints.css";
import { kitLinkHintLabels, readKitLinkHints, readKitLinkResults, type KitLinkHint } from "./kit-link-results";
import {LearnerDeliveryStatus} from "./DeliveryStatus";
import {newClientId, requestDigest} from "./client-identity";
import { buildDuplicateConceptDisplayLabels } from "./concept-display-labels";
import { useAdaptiveConceptLabelSizes } from "./adaptive-concept-label-size";
import { useLinkLabelPlacement } from "./use-link-label-placement";
import MapContents, { type MapContentTarget } from "./MapContents";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  type Ref,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  apiFetch,
  captureObservationContext,
  getObservationRevision,
  isExperimentClientStale,
  isObservationContextCurrent,
  subscribeObservationContext,
  uiText,
  type ObservationContext,
} from "./auth-client";
import {
  useObservedLearningScreen,
} from "./learning-events";

type Concept = {
  id: string;
  label: string;
  positionX: number;
  positionY: number;
  createdAt: string;
  updatedAt: string;
  isMergeResult?: boolean;
  isSeed?: boolean;
  hasKbKitOrigin?: boolean;
  kitConceptItemId?: string;
};

type MergeConceptResponse = {
  concept: Concept & { mapId: string };
  mergedConceptIds: string[];
  incidentLinks: MapLink[];
};

const mergeReleaseNotice =
  "マージ前の接続を確認できる場合、選択した概念の直近のマージを1段階だけ解除します。後発リンクに接続先の指定が必要な場合は、解除できません。";

export type MapLink = {
  labelPositionX?: number | null;
  labelPositionY?: number | null;
  id: string;
  mapId: string;
  sourceConceptId: string;
  targetConceptId: string;
  label: string;
  kitLinkItemId?: string | null;
  provenance?: unknown;
};

class LinkReconnectError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
}
type ExpectedConnection = Pick<MapLink, "sourceConceptId" | "targetConceptId">;
type ReconnectionDraft = TemporaryConnector & { original: MapLink; originalPosition: Point; mapId: string; context: ObservationContext; conflicted?: boolean };
function sameSavedLink(a: MapLink | undefined, b: MapLink) {
  return !!a && a.id === b.id && a.mapId === b.mapId &&
    a.sourceConceptId === b.sourceConceptId && a.targetConceptId === b.targetConceptId &&
    a.label === b.label && a.labelPositionX === b.labelPositionX &&
    a.labelPositionY === b.labelPositionY && a.kitLinkItemId === b.kitLinkItemId &&
    JSON.stringify(a.provenance) === JSON.stringify(b.provenance);
}

type CancellableMapEventType =
  | "ADD_CONCEPT"
  | "EDIT_CONCEPT"
  | "DELETE_CONCEPT"
  | "MERGE_CONCEPT"
  | "ADD_LINK"
  | "EDIT_LINK"
  | "DELETE_LINK"
  | "RECONNECT_LINK"
  | "IMPORT_KIT_LINK"
  | "MAP_SUBMIT";

type KitLinkItem = {
  kitLinkItemId: string;
  label: string;
  used: boolean;
};

type KitConceptItem = {
  kitConceptItemId: string;
  label: string;
  imported: boolean;
};

type KitPalettePart =
  | { kind: "concept"; itemId: string; label: string }
  | { kind: "link"; itemId: string; label: string };

export type PracticeReconnectionConnector = {
  id: string;
  kind: "kit" | "map" | "reconnect";
  kitLinkItemId: string | null;
  label: string;
  position: Point;
  sourceConceptId: string | null;
  targetConceptId: string | null;
  saving: boolean;
  error: string | null;
};
type TemporaryConnector = PracticeReconnectionConnector;

export type PracticeReconnectionDraft = PracticeReconnectionConnector & {
  original: MapLink;
  originalPosition: Point;
  positionWasAutomaticallyAdjusted?: boolean;
};

const KIT_PALETTE_MIME = "application/x-kbcm-kit-part";

function createTemporaryId() {
  return newClientId();
}

type KitDefinitionOption = {
  id: string;
  name: string;
};

type CreatedMapLink = MapLink & { createdAt: string };
type UpdatedMapLink = MapLink & { updatedAt: string };

type LinkEdge = {
  id: string;
  source: string;
  target: string;
  label: string;
};

type NodeSize = { width: number; height: number };
type Point = { x: number; y: number };
type CanvasPointerFrame = { left: number; top: number; scaleX: number; scaleY: number };
type DragPointerSample<T> = { clientX: number; clientY: number; position: T; frame: CanvasPointerFrame | null };

function sameCanvasPointerFrame(a: CanvasPointerFrame | null, b: CanvasPointerFrame | null): boolean {
  return a === b || (!!a && !!b && a.left === b.left && a.top === b.top &&
    a.scaleX === b.scaleX && a.scaleY === b.scaleY);
}
type EdgeGeometry = { path: string; labelX: number; labelY: number };

function mapLinksToEdges(
  links: MapLink[],
  concepts: Concept[],
  mapId: string,
): LinkEdge[] {
  const conceptIds = new Set(concepts.map((concept) => concept.id));

  return links.flatMap((link) => {
    if (
      link.mapId !== mapId ||
      !conceptIds.has(link.sourceConceptId) ||
      !conceptIds.has(link.targetConceptId)
    ) {
      if (import.meta.env.DEV) {
        console.warn("Skipping Link with a missing or cross-Map Concept", link);
      }
      return [];
    }

    return [
      {
        id: link.id,
        source: link.sourceConceptId,
        target: link.targetConceptId,
        label: link.label,
      },
    ];
  });
}

function rectangleBoundaryPoint(
  position: ConceptPosition,
  size: NodeSize,
  toward: Point,
): Point {
  const center = {
    x: position.positionX + size.width / 2,
    y: position.positionY + size.height / 2,
  };
  const dx = toward.x - center.x;
  const dy = toward.y - center.y;
  // A saved connector may intentionally sit at an endpoint's centre.
  // Use a finite attachment point without moving that saved connector.
  if (dx === 0 && dy === 0) return { x: center.x, y: position.positionY + size.height };
  const scale =
    1 /
    Math.max(Math.abs(dx) / (size.width / 2), Math.abs(dy) / (size.height / 2));

  return { x: center.x + dx * scale, y: center.y + dy * scale };
}

function getEdgeGeometry(
  edge: LinkEdge,
  offset: number,
  positions: Map<string, ConceptPosition>,
  nodeSizes: Map<string, NodeSize>,
): EdgeGeometry | null {
  const sourcePosition = positions.get(edge.source);
  const targetPosition = positions.get(edge.target);
  const sourceSize = nodeSizes.get(edge.source);
  const targetSize = nodeSizes.get(edge.target);

  if (!sourcePosition || !targetPosition || !sourceSize || !targetSize) {
    return null;
  }

  if (edge.source === edge.target) {
    const left = sourcePosition.positionX;
    const top = sourcePosition.positionY;
    const bottom = top + sourceSize.height;
    const start = { x: left + sourceSize.width * 0.68, y: bottom };
    const end = { x: left + sourceSize.width * 0.32, y: bottom };
    const path = `M ${start.x} ${start.y} C ${left + sourceSize.width * 0.9} ${bottom + 44}, ${left + sourceSize.width * 0.1} ${bottom + 44}, ${end.x} ${end.y}`;

    return {
      path,
      labelX: left + sourceSize.width / 2,
      labelY: bottom + 34,
    };
  }

  const sourceCenter = {
    x: sourcePosition.positionX + sourceSize.width / 2,
    y: sourcePosition.positionY + sourceSize.height / 2,
  };
  const targetCenter = {
    x: targetPosition.positionX + targetSize.width / 2,
    y: targetPosition.positionY + targetSize.height / 2,
  };

  if (sourceCenter.x === targetCenter.x && sourceCenter.y === targetCenter.y) {
    const bottom = sourcePosition.positionY + sourceSize.height;
    const start = {
      x: sourcePosition.positionX + sourceSize.width * 0.68,
      y: bottom,
    };
    const end = {
      x: sourcePosition.positionX + sourceSize.width * 0.32,
      y: bottom,
    };

    return {
      path: `M ${start.x} ${start.y} C ${start.x + 24} ${bottom + 40}, ${end.x - 24} ${bottom + 40}, ${end.x} ${end.y}`,
      labelX: sourcePosition.positionX + sourceSize.width / 2,
      labelY: bottom + 30,
    };
  }

  const start = rectangleBoundaryPoint(
    sourcePosition,
    sourceSize,
    targetCenter,
  );
  const end = rectangleBoundaryPoint(targetPosition, targetSize, sourceCenter);

  if (offset === 0) {
    return {
      path: `M ${start.x} ${start.y} L ${end.x} ${end.y}`,
      labelX: (start.x + end.x) / 2,
      labelY: (start.y + end.y) / 2 - 9,
    };
  }

  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy) || 1;
  const control = {
    x: (start.x + end.x) / 2 - (dy / length) * offset,
    y: (start.y + end.y) / 2 + (dx / length) * offset,
  };

  return {
    path: `M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}`,
    labelX: (start.x + 2 * control.x + end.x) / 4,
    labelY: (start.y + 2 * control.y + end.y) / 4 - 9,
  };
}

type ConceptPosition = Pick<Concept, "positionX" | "positionY">;
type GoalEdit = { mapId: string; id: string } & (
  | { kind: "concept-position"; position: ConceptPosition }
  | { kind: "link-position"; position: Point }
  | { kind: "connection"; link: MapLink; sourceConceptId: string; targetConceptId: string }
);

function goalEditKey(edit: GoalEdit) {
  return `${edit.mapId}:${edit.kind}:${edit.id}`;
}

type PositionSaveFeedback = {
  type: "success" | "error" | "saving" | "unchanged";
  message: string;
};

type UpdatedConceptPosition = ConceptPosition & {
  id: string;
  mapId: string;
  updatedAt: string;
};

type UpdatedConceptLabel = Concept & { mapId: string };

type LabelEditFeedback = {
  conceptId: string;
  type: "success" | "error" | "saving";
  message: string;
};

type LinkLabelEditFeedback = {
  linkId: string;
  type: "success" | "error" | "saving";
  message: string;
};

type LinkReconnectFeedback = {
  linkId: string;
  type: "error" | "saving" | "success";
  message: string;
};

type ConceptDeleteFeedback = {
  conceptId: string;
  message: string;
};

type MapResponse = {
  id: string;
  type: "GOAL" | "PRIOR" | "KB" | "INTEGRATION";
  status: "DRAFT" | "SUBMITTED";
  title: string | null;
  createdAt: string;
  submittedAt: string | null;
  basedOnMapId: string | null;
  kitDefinitionId: string | null;
  kitDefinitionName: string | null;
  sessionStageId: string | null;
  sessionId: string | null;
  sessionStageStatus: string | null;
  sessionProtocolKey: string | null;
  concepts: Concept[];
  links: MapLink[];
  kitLinks: KitLinkItem[];
  kitConcepts: KitConceptItem[];
  availableKitDefinitions: KitDefinitionOption[];
};

function historyHighlightClass(
  highlighted: boolean,
  kind?: "ADDED" | "REMOVED" | "CHANGED",
) {
  if (!highlighted) return "";
  return kind
    ? ` is-history-${kind === "CHANGED" ? "modified" : kind.toLowerCase()}`
    : " is-history-changed";
}

export type HistoricalMapSnapshot = {
  mapId: string;
  mapType: "PRIOR" | "KB" | "INTEGRATION";
  concepts: Array<{
    id: string;
    mapId: string;
    label: string;
    positionX: number;
    positionY: number;
    mergedIntoConceptId: string | null;
    hasKbKitOrigin?: boolean;
    isMergeResult?: boolean;
  }>;
  links: Array<{
    labelPositionX?:number;
    labelPositionY?:number;
    id: string;
    mapId: string;
    sourceConceptId: string;
    targetConceptId: string;
    label: string;
  }>;
};

type SubmittedMapResponse = Pick<
  MapResponse,
  "id" | "type" | "status" | "submittedAt"
>;

function isSubmissionTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function submissionRejectionMessage(code: unknown): string | undefined {
  switch (code) {
    case "idempotency_conflict":
      return "送信が別の操作と競合しました。";
    case "kit_build_not_matched":
      return "Kit-Buildがゴールマップと一致するまで提出できません。一致状況を確認し、概念の配置と関係の接続を見直してください。";
    case "automatic_submission_required":
      return "統合マップは活動時間の終了時に自動で提出されます。";
    case "time_expired":
      return "活動時間が終了しました。セッション画面に戻ってください。";
    case "experiment_ended":
      return "研究者が実施を終了しました。研究者の指示を待ってください。";
    case "authentication_required":
    case "experiment_code_invalidated":
      return "アクセスコードを確認してください。";
    case "experiment_client_stale":
    case "experiment_client_in_use":
    case "experiment_origin_stale":
      return "コードまたは利用画面が更新されています。研究者に確認してください。";
    case "experiment_not_running":
      return "現在は実施中ではありません。研究者の指示を待ってください。";
    case "experiment_learner_flow_unavailable":
      return "参加者向けの公開を停止しています。研究者に確認してください。";
    case "map_not_found":
    case "not_found":
      return "マップを確認できないため、提出できませんでした。";
    case "forbidden":
      return "この操作を行う権限がありません。";
    case "invalid_map_id":
    case "map_type_not_supported":
    case "map_session_stage_not_found":
    case "map_session_stage_type_mismatch":
    case "session_not_in_progress":
    case "session_stage_not_in_progress":
    case "session_stage_not_current":
      return "現在の活動からこのマップを提出できません。セッション画面で活動の状態を確認してください。";
    case "operation_receipt_unavailable":
      return "提出の処理記録を確認できませんでした。提出状況を確認してください。";
    default:
      return undefined;
  }
}

const staleEditorMessage =
  `${submissionRejectionMessage("experiment_client_stale")} この画面では編集・提出できません。`;

type MapEditorSaveStatus = "saved" | "saving" | "error" | "unverified";
type EditorOperation = "change" | "position" | "history" | "submit" | "check" | "skip";

function newEditorTracking(mapId: string) {
  return {
    mapId, inFlight: 0, failed: false, deadlineConfirmed: false,
    operation: null as EditorOperation | null,
    unverified: false,
    change: "none" as "none" | "pending" | "refused" | "reading" | "applied",
  };
}
type SubmissionFeedback = {
  type: "success" | "error" | "saving";
  message: string;
  confirmed?: boolean;
  submittedGraphUnverified?: boolean;
  needsVerification?: boolean;
};

class MapAccessDenied extends Error {}

function sameMapTarget(map: MapResponse, target: MapResponse) {
  return map.id === target.id && map.type === target.type &&
    map.sessionId === target.sessionId && map.sessionStageId === target.sessionStageId;
}

type UndoRedoState = {
  mapId: string;
  status: "AVAILABLE" | "UNAVAILABLE" | "PARTIAL";
  sequenceNumber: number;
  canUndo: boolean;
  canRedo: boolean;
  undoOperation: { id: string; operationType: string } | null;
  redoOperation: { id: string; operationType: string } | null;
  reason: string | null;
};

const historyOperationLabels: Readonly<Record<string, string>> = {
  ADD_CONCEPT: "概念の追加",
  EDIT_CONCEPT: "概念名の変更",
  MOVE_CONCEPT: "概念の移動",
  DELETE_CONCEPT: "概念の削除",
  MERGE_CONCEPT: "概念のマージ",
  IMPORT_KIT_CONCEPT: "キットの概念の取り込み",
  ADD_LINK: "リンクの追加",
  EDIT_LINK: "リンク名の変更",
  MOVE_LINK: "リンクの移動",
  DELETE_LINK: "リンクの削除",
  RECONNECT_LINK: "リンクの再接続",
  IMPORT_KIT_LINK: "キットのリンクの取り込み",
};

type KitBuildFeedbackResult = {
  configurationComplete: boolean;
  matched: boolean;
  concepts: { matched: number; total: number };
  relations: { matched: number; total: number };
  message: string;
  mapSignature: string;
  missingPairs?: Array<{ from: string; to: string }>;
};

type InlineKitFeedback = {
  revision: number;
  draftKey: string | null;
  result: KitBuildFeedbackResult;
  links?: ReadonlyMap<string, boolean>;
};

type KitFeedbackDraft = { key: string; excludedLinkId?: string };

type KitBuildFeedbackState = {
  result: KitBuildFeedbackResult;
  verifiedSignature: string | null;
  structureRevision: number;
  requestId: number;
};

type KitFeedbackPanel =
  | { status: "loading" }
  | { status: "result"; preview: boolean }
  | { status: "error"; message: string };

type KitFeedbackFreshness = "current" | "stale" | "saving" | "unknown";

function kitMapSignature(map: MapResponse): string {
  const byId = (a: { id: string }, b: { id: string }) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  return JSON.stringify([
    map.id,
    map.kitDefinitionId,
    [...map.concepts].sort(byId).map(({ id, label }) => [id, label]),
    [...map.links]
      .sort(byId)
      .map(({ id, label, sourceConceptId, targetConceptId }) => [
        id,
        label,
        sourceConceptId,
        targetConceptId,
    ]),
  ]);
}

function isKitBuildFeedback(value: unknown): value is KitBuildFeedbackResult {
  if (typeof value !== "object" || value === null) return false;
  const result = value as Partial<KitBuildFeedbackResult>;
  return (
    typeof result.configurationComplete === "boolean" &&
    typeof result.matched === "boolean" &&
    typeof result.message === "string" &&
    typeof result.mapSignature === "string" &&
    Number.isInteger(result.concepts?.matched) &&
    Number.isInteger(result.concepts?.total) &&
    Number.isInteger(result.relations?.matched) &&
    Number.isInteger(result.relations?.total)
  );
}

type LoadState =
  | { status: "loading" }
  | { status: "success"; map: MapResponse }
  | {
      status: "stage-blocked";
      sessionId: string;
      currentStageType: string | null;
      inconsistent?: boolean;
    }
  | { status: "not-found" }
  | { status: "error"; message: string };

type SessionFlowResponse = {
  session: IntegrationDisplaySettingsFields & {
    id: string;
    status: "NOT_STARTED" | "IN_PROGRESS" | "COMPLETED";
    protocolKey: string;
    groupActivitySeconds: number | null;
    integrationDeadlineMode?: "timed" | "manual_only";
  };
  serverNow: string;
  currentMapSubmitted: boolean;
  canSkipKitBuild?: boolean;
  kitBuildSkipped?: boolean;
  currentIntegrationMapExists: boolean;
  currentMapAutoSubmittedAt: string | null;
  currentStage: {
    id: string;
    stageType: string;
    startedAt: string | null;
    mapId?: string | null;
    status?: string;
  } | null;
  stages: { id: string; mapId?: string | null; stageType?: string; status: "PENDING" | "IN_PROGRESS" | "COMPLETED" }[];
};

type CanvasTools = {
  fit: () => void;
  editConnection?: (link: MapLink) => void;
  hasUnsavedInteraction?: () => boolean;
  hasPendingKitLinkDrafts?: () => boolean;
};

function stageDisplayName(type: string) {
  return (
    (
      {
        LESSON: "授業動画",
        PRIOR_MAP: "Scratch-Build",
        KB_MAP: "Kit-Build",
        INTEGRATION_MAP: "統合マップ",
        PRE_ASSESSMENT: "事前評価",
        POST_ASSESSMENT: "事後評価",
        SELF_STUDY: "自主学習",
      } as Record<string, string>
    )[type] ?? type
  );
}

function mapDisplayName(type: MapResponse["type"]) {
  return {
    GOAL: "ゴールマップ",
    PRIOR: "Scratch-Build マップ",
    KB: "Kit-Build マップ",
    INTEGRATION: "統合マップ",
  }[type];
}

const navigateMap=(path:string)=>window.location.replace(path);
// Only visual state crosses the keyed remount on deadline confirmation.
type DeadlineCanvasView = {
  mapId: string;
  zoom: number;
  materialsSize: number;
  materialsOpen: boolean;
  viewport: { width: number; height: number };
  scrollLeft: number;
  scrollTop: number;
  height: string;
  guidanceHeight: string;
};

type DeadlineCanvasLayout = {
  capture: Ref<() => DeadlineCanvasView | null>;
  restore: DeadlineCanvasView | null;
};

export default function MapPage({
  mapId,
  isLearner = false,
  learnerSessionId,
  navigate = navigateMap,
  instructions,
}: {
  mapId: string;
  isLearner?: boolean;
  learnerSessionId?: string;
  navigate?: (path:string)=>void;
  instructions?: Record<string,string>;
}) {
  const isOwner = useResearcherOwner();
  const [online,setOnline]=useState(navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [integrationDisplayScope, setIntegrationDisplayScope] = useState<{
    mapId: string;
    sessionId: string;
    settings: IntegrationDisplaySettings | null;
    kitBuildSkipped: boolean;
  } | null>(null);
  const [activityLogWarning, setActivityLogWarning] = useState(false);
  const noteActivityLogFailure = useCallback(
    () => setActivityLogWarning(true),
    [],
  );
  const observationStageId =
    state.status === "success" ? state.map.sessionStageId : null;
  const observationMapId = state.status === "success" ? state.map.id : null;
  const observationMapType = state.status === "success" ? state.map.type : null;
  const postObservedLearningEvent=useObservedLearningScreen(
    learnerSessionId ?? "",
    observationStageId,
    observationMapId,
    isLearner && !!learnerSessionId && state.status === "success",
    noteActivityLogFailure,
    state.status === "success" && state.map.sessionProtocolKey === "SBKB_INTEGRATION_V1",
  );
  const [integrationDeadline, setIntegrationDeadline] = useState<number | null>(
    null,
  );
  const [integrationRemainingSeconds, setIntegrationRemainingSeconds] =
    useState<number | null>(null);
  const [integrationDeadlineCheck, setIntegrationDeadlineCheck] = useState<
    "checking" | "waiting" | "error" | null
  >(null);
  const captureDeadlineView = useRef<() => DeadlineCanvasView | null>(null);
  const [submittedView, setSubmittedView] = useState<DeadlineCanvasView | null>(null);
  const [deadlineSubmission, setDeadlineSubmission] =
    useState<"confirmed" | "graph-unverified" | null>(null);
  const deadlineSubmissionConfirmed = deadlineSubmission !== null;
  const [kitBuildFeedback, setKitBuildFeedback] =
    useState<KitBuildFeedbackState | null>(null);
  const [inlineKitFeedback, setInlineKitFeedback] = useState<InlineKitFeedback | null>(null);
  const [kitFeedbackChecking, setKitFeedbackChecking] = useState(false);
  const [kitFeedbackPanel, setKitFeedbackPanel] =
    useState<KitFeedbackPanel | null>(null);
  const [undoRedoState, setUndoRedoState] = useState<UndoRedoState | null>(
    null,
  );
  const [rehearsalSkipMapId, setRehearsalSkipMapId] = useState<string | null>(null);
  const [skipBusy, setSkipBusy] = useState(false);
  const [undoRedoBusy, setUndoRedoBusy] = useState(false);
  const [undoRedoFeedback, setUndoRedoFeedback] = useState<string | null>(null);
  const [canvasLinkCreation, setCanvasLinkCreation] = useState<{
    id: string;
    label: string;
  } | null>(null);
  const [positionSaving, setPositionSaving] = useState(false);
  const observationRevision = useSyncExternalStore(
    subscribeObservationContext,
    getObservationRevision,
  );
  const clientStale = useSyncExternalStore(subscribeObservationContext, isExperimentClientStale) && isLearner;
  const reconnectScope = isLearner &&
    (observationMapType === "PRIOR" || observationMapType === "KB" || observationMapType === "INTEGRATION") &&
    state.status === "success" && state.map.sessionProtocolKey === "SBKB_INTEGRATION_V1"
    ? observationRevision : null;
  const [editorScope, setEditorScope] = useState({ mapId, revision: reconnectScope });
  const [mapEditorSaveStatus, setMapEditorSaveStatus] =
    useState<MapEditorSaveStatus>("saved");
  const [submitting, setSubmitting] = useState(false);
  const [submitFeedback, setSubmitFeedback] = useState<SubmissionFeedback>();
  const [mergingConcepts, setMergingConcepts] = useState(false);
  const [positionFeedback, setPositionFeedback] =
    useState<PositionSaveFeedback | null>(null);
  const [checkingReboundGraph, setCheckingReboundGraph] = useState(false);
  const submissionLocked = submitFeedback?.confirmed || submitFeedback?.needsVerification;
  if (editorScope.mapId !== mapId || editorScope.revision !== reconnectScope) {
    setEditorScope({ mapId, revision: reconnectScope });
    const checkGraph = editorScope.mapId === mapId && editorScope.revision !== null &&
      reconnectScope !== null && state.status === "success" && state.map.status === "DRAFT" &&
      (positionSaving || mapEditorSaveStatus === "saving" || mapEditorSaveStatus === "unverified");
    setCheckingReboundGraph(checkGraph);
    setMapEditorSaveStatus(checkGraph ? "saving" : "saved");
    setSkipBusy(false);
    setUndoRedoBusy(false);
    setUndoRedoFeedback(null);
    setUndoRedoState(null);
    setPositionSaving(false);
    setPositionFeedback(null);
    setMergingConcepts(false);
    setKitFeedbackChecking(false);
    setKitFeedbackPanel(null);
    setSubmitting(false);
    if (editorScope.mapId !== mapId || !submissionLocked || checkGraph)
      setSubmitFeedback(undefined);
  }
  const [pendingGoalEdits, setPendingGoalEdits] = useState<Map<string, GoalEdit>>(() => new Map());
  const [goalSaveBusy, setGoalSaveBusy] = useState(false);
  const goalSaveInFlight = useRef(false);
  const mapEditorMutationsRef = useRef(newEditorTracking(mapId));
  const undoRedoRequestRef = useRef(0);
  // Flow can confirm submission, but carries no snapshot of the submitted graph.
  const graphUnverified = useRef(false);
  useCommandGuard(() => {
    const editor = mapEditorMutationsRef.current;
    if (editor.operation || editor.inFlight > 0 || submitting || checkingReboundGraph)
      return "処理中です。完了してからもう一度お試しください。";
    if (submitFeedback?.needsVerification || submitFeedback?.submittedGraphUnverified ||
        mapEditorSaveStatus === "unverified")
      return "提出・保存結果を確認してから操作してください。";
    return null;
  });
  useLayoutEffect(() => {
    graphUnverified.current = positionSaving || undoRedoBusy || mergingConcepts ||
      mapEditorSaveStatus !== "saved" || positionFeedback?.type === "error";
  }, [positionSaving, undoRedoBusy, mergingConcepts, mapEditorSaveStatus, positionFeedback]);
  useLayoutEffect(() => {
    mapEditorMutationsRef.current = newEditorTracking(mapId);
    return () => {
      mapEditorMutationsRef.current = newEditorTracking("");
      undoRedoRequestRef.current += 1;
    };
  }, [mapId, reconnectScope]);
  const kitFeedbackRequestRef = useRef(0);
  useEffect(()=>()=>{kitFeedbackRequestRef.current++;},[mapId]);
  const kitFeedbackSignature =
    state.status === "success" && state.map.type === "KB"
      ? kitMapSignature(state.map)
      : null;
  const [kitStructure, setKitStructure] = useState({
    signature: kitFeedbackSignature,
    revision: 0,
  });
  // Returning to a previous graph through Undo must not restore its old colors.
  const kitStructureChanged = kitStructure.signature !== kitFeedbackSignature;
  if (kitStructureChanged) {
    setKitStructure({
      signature: kitFeedbackSignature,
      revision: kitStructure.revision + 1,
    });
  }
  const kitFeedbackFreshness: KitFeedbackFreshness =
    kitBuildFeedback &&
    (kitBuildFeedback.structureRevision !== kitStructure.revision ||
      kitBuildFeedback.result.mapSignature !== kitFeedbackSignature ||
      (kitBuildFeedback.verifiedSignature !== null &&
        kitBuildFeedback.result.mapSignature !==
          kitBuildFeedback.verifiedSignature))
      ? "stale"
      : mapEditorSaveStatus === "saving" || undoRedoBusy
        ? "saving"
        : mapEditorSaveStatus === "error" ||
            !kitBuildFeedback?.verifiedSignature
          ? "unknown"
          : "current";

  async function recordMapOperationCancellation(
    targetMapId: string,
    eventType: CancellableMapEventType,
    targetId?: string,
  ) {
    if (
      !isLearner ||
      state.status !== "success" ||
      !state.map.sessionId ||
      !["STAGE1_4", "STAGE1_6", "STAGE1_5", "SBKB_INTEGRATION_V1"].includes(
        state.map.sessionProtocolKey ?? "",
      )
    )
      return;
    const idempotencyKey = newClientId();
    try {
      const targetPath = targetId ? `/${encodeURIComponent(targetId)}` : "";
      await apiFetch(
        `/api/maps/${encodeURIComponent(targetMapId)}/operation-cancellations/${eventType}${targetPath}`,
        {
          method: "POST",
          ...(idempotencyKey
            ? { headers: { "Idempotency-Key": idempotencyKey } }
            : {}),
        },
      );
    } catch {
      // A telemetry failure must not block the local cancellation action.
    }
  }

  async function fetchCurrentKitMapSignature(
    targetMapId: string,
  ): Promise<string> {
    const response = await apiFetch(
      `/api/maps/${encodeURIComponent(targetMapId)}/kit-graph-signature`,
    );
    if (!response.ok) throw new Error("マップの状態を確認できませんでした。");
    const result = (await response.json()) as { mapSignature?: unknown };
    if (typeof result.mapSignature !== "string") {
      throw new Error("マップの状態を確認できませんでした。");
    }
    return result.mapSignature;
  }

  async function checkKitBuildFeedback(draft?: KitFeedbackDraft) {
    if (
      state.status !== "success" ||
      state.map.type !== "KB" ||
      state.map.status !== "DRAFT" ||
      isExperimentClientStale() ||
      submissionLocked ||
      skipBusy ||
      kitFeedbackChecking ||
      submitting
    )
      return;
    const release = beginEditorOperation("check");
    if (!release) return;
    const targetMapId = state.map.id;
    const requestId = ++kitFeedbackRequestRef.current;
    const context=captureObservationContext(state.map.sessionId??"",state.map.sessionProtocolKey==="SBKB_INTEGRATION_V1");
    const current=()=>requestId===kitFeedbackRequestRef.current&&isObservationContextCurrent(context);
    setInlineKitFeedback(null);
    setKitFeedbackChecking(true);
    setKitFeedbackPanel({ status: "loading" });
    if (!draft) setKitBuildFeedback(null);
    try {
      const query = new URLSearchParams();
      if (draft) query.set("preview", "1");
      if (draft?.excludedLinkId) query.set("excludedLinkId", draft.excludedLinkId);
      const suffix = draft ? "?" + query.toString() : "";
      const response = await apiFetch(
        `/api/maps/${encodeURIComponent(targetMapId)}/kit-feedback${suffix}`,
        state.map.sessionProtocolKey === "SBKB_INTEGRATION_V1" && !draft
          ? { headers: { "X-SBKB-Kit-Hints": "1" } }
          : undefined,
      );
      const result: unknown = await response.json().catch(() => null);
      if(!current())return;
      if (!response.ok) {
        if (
          !draft && result &&
          typeof result === "object" &&
          "logSaved" in result &&
          result.logSaved === false
        )
          noteActivityLogFailure();
        if (current())
          setKitFeedbackPanel({
            status: "error",
            message:
              response.status < 500
                ? "一致状況の確認が受け付けられませんでした。現在の活動とキットの設定を確認してください。"
                : "一致状況の確認処理に失敗しました。もう一度試し、続く場合は研究者に連絡してください。",
          });
        return;
      }
      if (!isKitBuildFeedback(result))
        throw new Error("feedback request failed");
      if (
        !draft && (result as KitBuildFeedbackResult & { logSaved?: boolean }).logSaved ===
        false
      )
        noteActivityLogFailure();
      const verifiedSignature = await fetchCurrentKitMapSignature(
        targetMapId,
      ).catch(() => null);
      if (!current()) return;
      if (!draft) setKitBuildFeedback({
        result, verifiedSignature, structureRevision: kitStructure.revision, requestId,
      });
      if (
        result.mapSignature === kitFeedbackSignature &&
        result.mapSignature === verifiedSignature
      ) {
        const conceptIds = new Set(state.map.concepts.map(({ id }) => id));
        const linkIds = state.map.links
          .filter(({ id, sourceConceptId, targetConceptId }) =>
            id !== draft?.excludedLinkId && conceptIds.has(sourceConceptId) && conceptIds.has(targetConceptId),
          )
          .map(({ id }) => id);
        setInlineKitFeedback({
          revision: kitStructure.revision,
          draftKey: draft?.key ?? null,
          result,
          links: readKitLinkResults(result, linkIds) ?? undefined,
        });
        setKitFeedbackPanel({ status: "result", preview: Boolean(draft) });
      } else {
        setKitFeedbackPanel({ status: "error", message: "保存済みマップの状態が変わったか、確認できませんでした。再判定してください。" });
      }
    } catch {
      if (current()) {
        setKitFeedbackPanel({
          status: "error",
          message:
            "一致状況を確認できませんでした。接続を確認してもう一度お試しください。",
        });
      }
    } finally {
      release();
      if (current())
        setKitFeedbackChecking(false);
    }
  }

  useEffect(() => {
    if (
      !isLearner ||
      !learnerSessionId ||
      !observationStageId ||
      state.status !== "success" ||
      observationMapType !== "KB" ||
      kitFeedbackPanel?.status !== "result" || kitFeedbackPanel.preview || !inlineKitFeedback
    )
      return;
    void postObservedLearningEvent({
      eventType: "FEEDBACK_DISPLAY",
      targetType: "FEEDBACK",
      stageId: observationStageId!,
      mapId: observationMapId!,
    });
  }, [
    isLearner,
    kitFeedbackPanel,
    inlineKitFeedback,
    postObservedLearningEvent,
    state.status,
    learnerSessionId,
    observationStageId,
    observationMapId,
    observationMapType,
  ]);

  const reloadUndoRedoState = useCallback(
    async (targetMapId = mapId) => {
      if (isExperimentClientStale()) return null;
      const requestNumber = ++undoRedoRequestRef.current;
      try {
        const response = await apiFetch(
          `/api/maps/${encodeURIComponent(targetMapId)}/undo-redo`,
        );
        if (!response.ok) {
          if (requestNumber === undoRedoRequestRef.current)
            setUndoRedoState(null);
          return null;
        }
        const next = (await response.json()) as UndoRedoState;
        if (requestNumber === undoRedoRequestRef.current)
          setUndoRedoState(next);
        return next;
      } catch {
        if (requestNumber === undoRedoRequestRef.current)
          setUndoRedoState(null);
        return null;
      }
    },
    [mapId],
  );

  // Refresh Undo/Redo after the editor's observation scope settles.
  useEffect(() => {
    if (state.status !== "success" || reconnectScope === null) return;

    let cancelled = false;

    queueMicrotask(() => {
      if (!cancelled) {
        void reloadUndoRedoState(mapId);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [state.status, reconnectScope, reloadUndoRedoState, mapId]);


  // Expire the snapshot and its follow-up UI work together.
  function captureEditorCheck() {
    const editor = mapEditorMutationsRef.current;
    return () => editorIsCurrent(editor);
  }

  function editorIsCurrent(editor: ReturnType<typeof newEditorTracking>) {
    return editor === mapEditorMutationsRef.current &&
      editor.mapId === mapId && !editor.deadlineConfirmed &&
      (reconnectScope === null || getObservationRevision() === reconnectScope);
  }

  function assertCurrentEditor(current: () => boolean) {
    if (!current() || isExperimentClientStale()) throw new Error("利用画面が変わりました。");
  }

  // Claim before the first await, including the interval before React disables
  // the controls. A late finally can only release the editor it started in.
  function beginEditorOperation(operation: EditorOperation) {
    if (reconnectScope === null) return () => {};
    const editor = mapEditorMutationsRef.current;
    if (checkingReboundGraph || editor.operation || editor.unverified || submissionLocked ||
        !editorIsCurrent(editor) || isExperimentClientStale() ||
        state.status !== "success" || state.map.status !== "DRAFT" ||
        (state.map.type === "INTEGRATION" && integrationRemainingSeconds === 0)) return null;
    if (operation === "change") editor.change = "none";
    editor.operation = operation;
    return () => { editor.operation = null; };
  }

  function requireGraphVerification(subject: string) {
    if (reconnectScope === null || isExperimentClientStale()) return;
    mapEditorMutationsRef.current.unverified = true;
    setMapEditorSaveStatus("unverified");
    setUndoRedoFeedback(null);
    setInlineKitFeedback(null);
    setKitBuildFeedback(null);
    setKitFeedbackPanel(null);
    setSubmitFeedback({
      type: "error",
      needsVerification: true,
      message: subject + "を確認できません。「セッション画面へ戻る」で最新の状態を確認してください。",
    });
  }

  // Track only learner writes that may need a server snapshot after a failure.
  // A successful history read does not establish which graph was saved.
  async function requestGraphChange(path: string, options: RequestInit) {
    if (reconnectScope === null) return apiFetch(path, options);
    const editor = mapEditorMutationsRef.current;
    const current = captureEditorCheck();
    editor.change = "pending";
    const response = await apiFetch(path, options);
    assertCurrentEditor(current);
    if ([400, 422].includes(response.status) ||
        (response.status === 409 && (await response.clone().json().catch(() => null))?.operationCommitted === false)) {
      editor.change = "refused";
    }
    return response;
  }

  // Publish an acknowledged change together with the updated history controls.
  // A full map refresh already reads this metadata. Never unlock on metadata alone.
  async function prepareEditorUpdate(current: () => boolean) {
    assertCurrentEditor(current);
    if (reconnectScope === null) return;
    await reloadUndoRedoState();
    assertCurrentEditor(current);
  }

  async function trackMapEditorMutation<T>(
    operation: () => Promise<T>,
    isCurrent = captureEditorCheck(),
  ): Promise<T> {
    if (isExperimentClientStale())
      throw new Error(submissionRejectionMessage("experiment_client_stale"));
    const release = beginEditorOperation("change");
    if (!release) throw new Error("マップの状態を確認してから操作してください。");
    const tracking = mapEditorMutationsRef.current;
    if (reconnectScope !== null) setPositionFeedback(null);
    if (tracking.inFlight === 0) tracking.failed = false;
    tracking.inFlight += 1;
    setMapEditorSaveStatus("saving");

    try {
      const result = await operation();
      if (reconnectScope === null && isCurrent() && tracking === mapEditorMutationsRef.current) {
        await reloadUndoRedoState();
      }
      return result;
    } catch (error) {
      tracking.failed = true;
      if (reconnectScope !== null && isCurrent() && !isExperimentClientStale() &&
          tracking.change === "pending") {
        await reloadMapFromServer().catch(() => null);
        if (error instanceof TypeError) {
          throw new Error("変更結果を確認できませんでした。マップの内容を確認してください。", { cause: error });
        }
      }
      throw error;
    } finally {
      if (tracking === mapEditorMutationsRef.current && isCurrent() &&
          tracking.change === "reading") {
        requireGraphVerification("変更後のマップ");
      }
      release();
      tracking.inFlight -= 1;
      if (!tracking.unverified && tracking.inFlight === 0 &&
          tracking === mapEditorMutationsRef.current && isCurrent()) {
        setMapEditorSaveStatus(tracking.failed ? "error" : "saved");
      }
    }
  }

  function applyMapRefresh(map: MapResponse) {
    setState((current) =>
      current.status === "success" && sameMapTarget(current.map, map) &&
      current.map.status !== "SUBMITTED"
        ? { status: "success", map }
        : current,
    );
  }

  async function reloadMapFromServer(accept?: (map: MapResponse) => boolean) {
    const current = captureEditorCheck();
    if (!current() || isExperimentClientStale()) return null;
    const editor = mapEditorMutationsRef.current;
    if (editor.operation === "change") editor.change = "reading";
    const response = await apiFetch(`/api/maps/${encodeURIComponent(mapId)}`);
    if (!current()) return null;
    if ([401, 403, 404, 410].includes(response.status)) throw new MapAccessDenied();
    if (!response.ok) throw new Error("Map refresh failed");

    const map = (await response.json()) as MapResponse;
    if (!current()) return null;
    if (accept && !accept(map)) return null;
    if (!map || state.status !== "success" || !sameMapTarget(map, state.map) ||
        (reconnectScope !== null && (!Array.isArray(map.concepts) || !Array.isArray(map.links) ||
          !(map.status === "DRAFT" && map.submittedAt === null ||
            map.status === "SUBMITTED" && isSubmissionTimestamp(map.submittedAt)))))
      throw new Error("Map refresh rejected");
    if (editor.operation === "change") editor.change = "applied";
    applyMapRefresh(map);
    await reloadUndoRedoState(map.id);
    return current() ? map : null;
  }

  // On a change of client binding during a write, refresh the saved graph
  // before enabling the new editor. Preserve inputs in the existing drawer.
  const readReboundGraph = useEffectEvent(() => reloadMapFromServer());
  const finishReboundCheck = useEffectEvent((latest: MapResponse | null) => {
    if (latest) setMapEditorSaveStatus("saved");
    else requireGraphVerification("画面切替後のマップ");
    setCheckingReboundGraph(false);
  });
  useEffect(() => {
    if (!checkingReboundGraph) return;
    const editor = mapEditorMutationsRef.current;
    void readReboundGraph().catch(() => null).then((latest) => {
      if (editor === mapEditorMutationsRef.current && !editor.deadlineConfirmed &&
          getObservationRevision() === reconnectScope)
        finishReboundCheck(latest);
    });
  }, [checkingReboundGraph, reconnectScope]);

  async function performUndoRedo(action: "UNDO" | "REDO") {
    const currentMap = state.status === "success" ? state.map : null;
    const candidate =
      action === "UNDO"
        ? undoRedoState?.undoOperation
        : undoRedoState?.redoOperation;
    if (
      !isLearner ||
      !currentMap ||
      !["STAGE1_4", "STAGE1_6", "STAGE1_5", "SBKB_INTEGRATION_V1"].includes(
        currentMap.sessionProtocolKey ?? "",
      ) ||
      (currentMap.type !== "PRIOR" &&
        currentMap.type !== "KB" &&
        currentMap.type !== "INTEGRATION") ||
      currentMap.status !== "DRAFT" ||
      isExperimentClientStale() ||
      submissionLocked ||
      skipBusy ||
      !candidate ||
      undoRedoBusy ||
      mapEditorMutationsRef.current.inFlight > 0 ||
      positionSaving ||
      mergingConcepts ||
      submitting ||
      !undoRedoState
    ) {
      return;
    }

    const current = captureEditorCheck();
    if (!current()) return;
    const release = beginEditorOperation("history");
    if (!release) return;
    let refreshed: MapResponse | null = null;
    setUndoRedoBusy(true);
    if (reconnectScope !== null) setPositionFeedback(null);
    setUndoRedoFeedback(null);
    setMapEditorSaveStatus("saving");
    try {
      const response = await apiFetch(
        `/api/maps/${encodeURIComponent(currentMap.id)}/undo-redo`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            expectedSequenceNumber: undoRedoState.sequenceNumber,
            idempotencyKey: newClientId(),
            clientTimestamp: new Date().toISOString(),
          }),
        },
      );
      const result = (await response.json().catch(() => null)) as {
        state?: UndoRedoState;
        error?: string;
      } | null;
      if (!current()) return;
      if (!response.ok) {
        if (result?.state) setUndoRedoState(result.state);
        refreshed = await reloadMapFromServer().catch(() => null);
        if (!current()) return;
        setUndoRedoFeedback(
          !refreshed
            ? "操作を適用できませんでした。最新の状態を取得できませんでした。"
            : response.status === 409
            ? "履歴が更新されました。現在のマップを再取得しました。"
            : "操作を適用できませんでした。現在のマップを再取得しました。",
        );
        return;
      }
      if (result?.state) setUndoRedoState(result.state);
      refreshed = await reloadMapFromServer();
      if (!refreshed || !current()) return;
      setUndoRedoFeedback(
        action === "UNDO" ? "操作を元に戻しました。" : "操作をやり直しました。",
      );
    } catch {
      if (!current()) return;
      refreshed = await reloadMapFromServer().catch(() => null);
      if (!current()) return;
      if (refreshed && reconnectScope !== null) {
        setUndoRedoFeedback("履歴操作の結果を確認できませんでした。最新のマップを表示しています。");
        return;
      }
      setUndoRedoFeedback(
        `「${action === "UNDO" ? "元に戻す" : "やり直す"}」の結果を確認できませんでした。マップを再読み込みしてください。`,
      );
    } finally {
      release();
      if (current()) {
        setUndoRedoBusy(false);
        if (!refreshed && reconnectScope !== null) {
          requireGraphVerification("履歴操作後のマップ");
        } else {
          setMapEditorSaveStatus("saved");
        }
      }
    }
  }

  async function submitMap() {
    if (
      state.status !== "success" ||
      (state.map.type !== "PRIOR" &&
        state.map.type !== "KB" &&
        state.map.type !== "INTEGRATION") ||
      state.map.status !== "DRAFT" ||
      (state.map.type === "INTEGRATION" &&
        state.map.sessionProtocolKey === "STAGE1_6") ||
      submitting ||
      isExperimentClientStale() ||
      submissionLocked ||
      skipBusy ||
      undoRedoBusy ||
      kitFeedbackChecking ||
      mapEditorMutationsRef.current.inFlight > 0 ||
      positionSaving ||
      mergingConcepts
    ) {
      return;
    }

    const mapLabel =
      state.map.type === "KB"
        ? "Kit-Build マップ"
        : state.map.type === "INTEGRATION"
          ? "統合マップ"
          : "学習者マップ（Scratch-Build）";
    if (
      !window.confirm(`提出後はこの${mapLabel}を編集できません。提出しますか？`)
    ) {
      void recordMapOperationCancellation(state.map.id, "MAP_SUBMIT");
      return;
    }

    const release = beginEditorOperation("submit");
    if (!release) return;
    const target = state.map;
    const context = captureObservationContext(target.sessionId ?? "");
    const editor = mapEditorMutationsRef.current;
    const current = () =>
      editor === mapEditorMutationsRef.current &&
      isObservationContextCurrent(context);
    // The deadline check can confirm this map during the GET or its history read.
    const canApplyRecheck = () => current() && !editor.deadlineConfirmed;
    const submissionFeedbackRequestId = ++kitFeedbackRequestRef.current;
    setInlineKitFeedback(null);
    setKitFeedbackChecking(false);
    setSubmitting(true);
    setSubmitFeedback({ type: "saving", message: `${mapLabel}を提出中…` });

    const refreshFailed = "最新の状態を取得できませんでした。";
    const notSubmitted = "未提出です。内容を確認して再度提出してください。";
    const alreadySubmitted = "すでに提出済みです。";
    // An inaccessible draft must not accept new edits, but is not proof of submission.
    function requireVerification(message: string) {
      setSubmitFeedback({
        type: "error",
        needsVerification: true,
        message: message + "「セッション画面へ戻る」で提出状況を確認してください。",
      });
    }
    let accessDenied = false;

    async function refreshSubmission(submittedAt?: string, committed = false) {
      let contradicted = false;
      const latest = await reloadMapFromServer((map) => {
        if (!canApplyRecheck()) return false;
        if (!map || !sameMapTarget(map, target) ||
            !Array.isArray(map.concepts) || !Array.isArray(map.links)) {
          accessDenied = true;
          return false;
        }
        const submitted =
          map.status === "SUBMITTED" && isSubmissionTimestamp(map.submittedAt);
        const draft = map.status === "DRAFT" && map.submittedAt === null;
        if (!submitted && !draft) {
          accessDenied = true;
          return false;
        }
        if (
          (committed && draft) ||
          (submittedAt &&
            submitted &&
            Date.parse(submittedAt) !== Date.parse(map.submittedAt ?? ""))
        ) {
          contradicted = true;
          return false;
        }
        return true;
      }).catch((error: unknown) => {
        if (error instanceof MapAccessDenied) accessDenied = true;
        return null;
      });
      return { latest, contradicted };
    }

    function showSubmissionResult(
      latest: MapResponse | null,
      contradicted: boolean,
      committed: boolean,
      options: {
        rejection?: string;
        transportFailed?: boolean;
        historyUnavailable?: boolean;
        allowRetry?: boolean;
      } = {},
    ) {
      if (!canApplyRecheck()) return;
      const { rejection, transportFailed, allowRetry = !rejection } = options;
      const connectionHint = transportFailed
        ? "通信状況を確認してください。"
        : "";
      if (contradicted) {
        requireVerification("提出結果を確認できませんでした。");
      } else if (latest?.status === "SUBMITTED" || committed) {
        setSubmitFeedback({
          type: latest ? "success" : "error",
          confirmed: true,
          submittedGraphUnverified: !latest,
          message:
            (rejection ?? "") + alreadySubmitted + (latest ? "" : refreshFailed),
        });
      } else if (accessDenied) {
        requireVerification((options.historyUnavailable
          ? "操作履歴を確認できず、提出できませんでした。研究者に確認してください。"
          : "提出結果を確認できませんでした。") + refreshFailed + connectionHint);
      } else if (options.historyUnavailable) {
        setSubmitFeedback({
          type: "error",
          message:
            "操作履歴を確認できず、提出できませんでした。研究者に確認してください。" +
            (latest ? "" : refreshFailed),
        });
      } else if (latest?.status === "DRAFT") {
        setSubmitFeedback({
          type: "error",
          message:
            (rejection ?? "") +
            (allowRetry ? notSubmitted : "未提出です。") +
            connectionHint,
        });
      } else if (!isExperimentClientStale()) {
        // A stale binding already blocks edits. Do not carry that refusal into a new binding.
        requireVerification(
          (rejection ?? "提出結果を確認できませんでした。") +
            refreshFailed + connectionHint,
        );
      }
    }

    try {
      const response = await apiFetch(
        `/api/maps/${encodeURIComponent(target.id)}/submit`,
        { method: "POST" },
      );
      if (!current()) return;

      if (!response.ok) {
        const errorBody = (await response.json().catch(() => null)) as {
          error?: unknown;
          type?: unknown;
          submittedAt?: unknown;
          operationCommitted?: unknown;
          operationOutcome?: unknown;
          feedback?: unknown;
          logSaved?: boolean;
        } | null;
        if (!current()) return;
        if (errorBody?.logSaved === false) noteActivityLogFailure();
        if (editor.deadlineConfirmed) return;
        const code = errorBody?.error;
        const rejection =
          submissionRejectionMessage(code) ??
          (response.status === 401
            ? "アクセスコードを確認してください。"
            : response.status === 403
              ? "この操作を行う権限がありません。"
              : undefined);

        if ([401, 403, 404, 410].includes(response.status)) {
          requireVerification(rejection ?? "提出結果を確認できませんでした。");
        } else if (response.status === 409 && code === "kit_build_not_matched") {
          if (isKitBuildFeedback(errorBody?.feedback)) {
            const { latest } = await refreshSubmission();
            if (!current()) return;
            if (accessDenied) {
              requireVerification(rejection! + refreshFailed);
              return;
            }
            const verifiedSignature = await fetchCurrentKitMapSignature(
              target.id,
            ).catch(() => null);
            if (!current()) return;
            setKitBuildFeedback({
              result: errorBody.feedback,
              verifiedSignature,
              structureRevision: kitStructure.revision,
              requestId: submissionFeedbackRequestId,
            });
            if (errorBody.feedback.mapSignature === verifiedSignature) {
              setInlineKitFeedback({
                revision: kitStructure.revision,
                draftKey: null,
                result: errorBody.feedback,
              });
            }
            setKitFeedbackPanel({ status: "result", preview: false });
            setSubmitFeedback({
              type: "error",
              message: rejection! + (latest ? "" : refreshFailed),
            });
          } else {
            setKitFeedbackPanel({
              status: "error",
              message:
                "提出時の一致状況を確認できませんでした。一致状況を確認してください。",
            });
            setSubmitFeedback({ type: "error", message: rejection! });
          }
        } else if (response.status === 409) {
          const submittedAt =
            code === "map_already_submitted" &&
            errorBody?.type === target.type &&
            isSubmissionTimestamp(errorBody?.submittedAt)
              ? errorBody.submittedAt
              : undefined;
          const committed =
            submittedAt !== undefined ||
            (code === "operation_already_committed" &&
              errorBody?.operationCommitted === true &&
              errorBody.operationOutcome === "SUCCESS");
          const { latest, contradicted } = await refreshSubmission(
            submittedAt,
            committed,
          );
          showSubmissionResult(latest, contradicted, committed, {
            rejection,
            historyUnavailable: code === "map_history_unavailable",
            allowRetry: !rejection || code === "idempotency_conflict",
          });
        } else if (response.status >= 500 || response.status === 408 || !rejection) {
          // A receipt lookup can fail on replay after the original POST committed.
          // Only a verified draft may unlock editing after an uncertain result.
          const { latest, contradicted } = await refreshSubmission();
          showSubmissionResult(latest, contradicted, false);
        } else {
          setSubmitFeedback({ type: "error", message: rejection });
        }
        return;
      }

      const submittedMap = (await response
        .json()
        .catch(() => null)) as SubmittedMapResponse | null;
      if (!current()) return;
      if (
        submittedMap?.id !== target.id ||
        submittedMap.type !== target.type ||
        submittedMap.status !== "SUBMITTED" ||
        !isSubmissionTimestamp(submittedMap.submittedAt)
      ) {
        const { latest, contradicted } = await refreshSubmission();
        showSubmissionResult(latest, contradicted, false);
        return;
      }

      if (isLearner && learnerSessionId) {
        setState({ status: "loading" });
        navigate(`/sessions/${encodeURIComponent(learnerSessionId)}`);
        return;
      }

      setState((previous) =>
        previous.status === "success" && previous.map.id === submittedMap.id
          ? {
              status: "success",
              map: {
                ...previous.map,
                status: submittedMap.status,
                submittedAt: submittedMap.submittedAt,
              },
            }
          : previous,
      );
      setSubmitFeedback({
        type: "success",
        message: `${mapLabel}を提出しました。以後は読み取り専用です。`,
      });
    } catch {
      if (!current()) return;
      const { latest, contradicted } = await refreshSubmission();
      showSubmissionResult(latest, contradicted, false, {
        transportFailed: true,
      });
    } finally {
      release();
      if (editor === mapEditorMutationsRef.current) setSubmitting(false);
    }
  }

  // A rejected coordinate is different from a lost acknowledgement. Only
  // validation errors guarantee the position was rejected before the write.
  async function recoverPosition(
    target: { conceptId: string; position: ConceptPosition } | { linkId: string; position: Point },
    current: () => boolean,
    rejected: boolean,
    refreshed?: MapResponse | null,
  ) {
    if (!current() || isExperimentClientStale()) return null;
    const latest = refreshed ?? await reloadMapFromServer().catch(() => null);
    if (!current() || isExperimentClientStale()) return null;
    if (!latest && !rejected) {
      requireGraphVerification("位置保存後のマップ");
      setPositionFeedback(null);
      return null;
    }
    const concept = "conceptId" in target
      ? latest?.concepts.find((item) => item.id === target.conceptId)
      : undefined;
    const link = "linkId" in target
      ? latest?.links.find((item) => item.id === target.linkId)
      : undefined;
    const matches = "conceptId" in target
      ? concept?.positionX === target.position.positionX && concept.positionY === target.position.positionY
      : link?.labelPositionX === target.position.x && link.labelPositionY === target.position.y;
    const item = "conceptId" in target ? "概念" : "リンク";
    setPositionFeedback(matches ? {
      type: "success", message: item + "の保存済み位置を確認しました。",
    } : {
      type: "unchanged",
      message: rejected
        ? item + "の位置を保存できませんでした。移動前の状態を確認してください。"
        : item + "位置の保存を確認できません。取得したマップを確認してください。",
    });
    return { concept, matches };
  }

  // Compare only the edited field so collaborators can change unrelated data.
  function goalExpectation(kind: "concept" | "link", id: string, position = false) {
    if (state.status !== "success" || state.map.type !== "GOAL") return {};
    const item = kind === "concept" ? state.map.concepts.find(c => c.id === id)
      : state.map.links.find(l => l.id === id);
    // The connector saves its first position from the render preceding POST.
    // A new link starts with NULL coordinates. Still reject a concurrent move.
    if (!item && kind === "link" && position) return { expectedGoalValue: [null, null] };
    if (!item) throw new Error("再読み込みして最新のマップを確認してください。");
    const expectedGoalValue = !position ? item.label : "positionX" in item
      ? [item.positionX, item.positionY] : [item.labelPositionX, item.labelPositionY];
    return { expectedGoalValue };
  }

  const [goalConflicts, setGoalConflicts] = useState<Set<string>>(() => new Set());
  function markGoalConflict(id: string, conflict: boolean) {
    setGoalConflicts(previous => {
      const next = new Set(previous);
      if (conflict) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function saveConceptPosition(
    conceptId: string,
    position: ConceptPosition,
    originalPosition: ConceptPosition,
  ): Promise<ConceptPosition | null> {
    const stillCurrent = captureEditorCheck();
    if (!stillCurrent() || isExperimentClientStale()) return originalPosition;
    const release = beginEditorOperation("position");
    if (!release) return originalPosition;
    setPositionSaving(true);
    setPositionFeedback({ type: "saving", message: "位置を保存中…" });

    try {
      const response = await apiFetch(
        `/api/concepts/${encodeURIComponent(conceptId)}/position`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...goalExpectation("concept", conceptId, true),
            ...position,
            clientTimestamp: new Date().toISOString(),
          }),
        },
      );

      if (!response.ok) {
        if (reconnectScope !== null) {
          const rejected = response.status === 400 &&
            (await response.json().catch(() => null))?.error === "invalid_position";
          const result = await recoverPosition({ conceptId, position }, stillCurrent, rejected);
          return result?.concept ?? originalPosition;
        }
        const conflict = response.status === 409 &&
          (await response.json().catch(() => null))?.error === "goal_edit_conflict";
        if (conflict) markGoalConflict(conceptId, true);
        const message =
          response.status === 404
            ? `概念が見つからないため、位置を保存できませんでした。`
            : response.status === 400
              ? "座標が正しくないため、位置を保存できませんでした。"
              : `概念の位置を保存できませんでした。`;

        try {
          const latestMap = await reloadMapFromServer();
          if (!latestMap || !stillCurrent()) return null;
          const latestConcept = latestMap.concepts.find(
            (concept) => concept.id === conceptId,
          );
          setPositionFeedback({
            type: "error",
            message: `${message} サーバーから位置を再取得しました。`,
          });
          return latestConcept
            ? {
                positionX: latestConcept.positionX,
                positionY: latestConcept.positionY,
              }
            : null;
        } catch {
          if (!stillCurrent()) return null;
          setPositionFeedback({
            type: "error",
            message: `${message} 表示をドラッグ前の位置へ戻します。`,
          });
          return originalPosition;
        }
      }

      const updated = (await response.json()) as UpdatedConceptPosition;
      if (!stillCurrent()) return null;
      if (
        updated.id !== conceptId ||
        updated.mapId !== mapId ||
        !Number.isFinite(updated.positionX) ||
        !Number.isFinite(updated.positionY)
      ) {
        throw new Error("Unexpected position response");
      }

      setState((current) =>
        current.status === "success"
          ? {
              status: "success",
              map: {
                ...current.map,
                concepts: current.map.concepts.map((concept) =>
                  concept.id === conceptId
                    ? {
                        ...concept,
                        positionX: updated.positionX,
                        positionY: updated.positionY,
                        updatedAt: updated.updatedAt,
                      }
                    : concept,
                ),
              },
            }
          : current,
      );
      await reloadUndoRedoState(mapId);
      if (!stillCurrent()) return null;
      setPositionFeedback({
        type: "success",
        message: `概念の位置を保存しました。`,
      });
      return {
        positionX: updated.positionX,
        positionY: updated.positionY,
      };
    } catch {
      if (reconnectScope !== null) {
        const result = await recoverPosition({ conceptId, position }, stillCurrent, false);
        return result?.concept ?? originalPosition;
      }
      try {
        const latestMap = await reloadMapFromServer();
        if (!latestMap || !stillCurrent()) return null;
        const latestConcept = latestMap.concepts.find(
          (concept) => concept.id === conceptId,
        );
        setPositionFeedback({
          type: "error",
          message:
            "保存結果を確認できなかったため、サーバーから位置を再取得しました。",
        });
        return latestConcept
          ? {
              positionX: latestConcept.positionX,
              positionY: latestConcept.positionY,
            }
          : null;
      } catch {
        if (!stillCurrent()) return null;
        setPositionFeedback({
          type: "error",
          message:
            "位置を保存できませんでした。表示をドラッグ前へ戻し、ページを再読み込みして状態を確認してください。",
        });
        return originalPosition;
      }
    } finally {
      release();
      if (stillCurrent()) setPositionSaving(false);
    }
  }

  async function saveLinkPosition(
    linkId: string,
    position: Point,
    goalMapId?: string,
  ): Promise<boolean> {
    const stillCurrent = captureEditorCheck();
    if (!stillCurrent() || isExperimentClientStale()) return false;
    const release = beginEditorOperation("position");
    if (!release) return false;
    let rejected = false;
    setPositionSaving(true);
    setPositionFeedback({ type: "saving", message: "リンクの位置を保存中…" });
    try {
      const save = async () => {
        const r = await apiFetch(
          `/api/links/${encodeURIComponent(linkId)}/position`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...goalExpectation("link", linkId, true),
              ...(goalMapId ? { mapId: goalMapId } : {}),
              labelPositionX: position.x,
              labelPositionY: position.y,
              clientTimestamp: new Date().toISOString(),
            }),
          },
        );
        if (!r.ok) {
          if (goalMapId && r.status === 409 && (await r.clone().json().catch(() => null))?.error === "goal_edit_conflict")
            markGoalConflict(linkId, true);
          rejected = reconnectScope !== null && r.status === 400 &&
            (await r.json().catch(() => null))?.error === "invalid_link_position";
          throw new Error(
            "リンクの位置を保存できませんでした。サーバーの状態を再確認してください。",
          );
        }
        if (goalMapId) {
          const saved = (await r.json()) as { id?: string; mapId?: string; labelPositionX?: number; labelPositionY?: number };
          if (saved.id !== linkId || saved.mapId !== goalMapId ||
            saved.labelPositionX !== position.x || saved.labelPositionY !== position.y) {
            throw new Error("リンクの位置の保存結果を確認できませんでした。");
          }
        }
        if (!stillCurrent()) return null;
        return reloadMapFromServer();
      };
      if (reconnectScope !== null) {
        const latest = await save();
        if (!latest || !stillCurrent()) return false;
        const saved = latest.links.find((link) => link.id === linkId);
        if (saved?.labelPositionX !== position.x || saved.labelPositionY !== position.y) {
          await recoverPosition({ linkId, position }, stillCurrent, false, latest);
          return false;
        }
      } else {
        await trackMapEditorMutation(save);
      }
      if (!stillCurrent()) return false;
      if (reconnectScope === null) await reloadUndoRedoState(mapId);
      if (!stillCurrent()) return false;
      setPositionFeedback({
        type: "success",
        message: "リンクの位置を保存しました。",
      });
      return true;
    } catch {
      if (!stillCurrent()) return false;
      if (reconnectScope !== null) {
        const result = await recoverPosition({ linkId, position }, stillCurrent, rejected);
        return result?.matches ?? false;
      }
      await reloadMapFromServer().catch(() => undefined);
      if (!stillCurrent()) return false;
      setPositionFeedback({
        type: "error",
        message:
          "リンク位置の保存を確認できません。表示はドラッグ前の位置を保持します。通信復旧後に再読み込みして保存状態を確認してください。",
      });
      return false;
    } finally {
      release();
      if (stillCurrent()) setPositionSaving(false);
    }
  }

  function updatePendingGoalEdit(edit: GoalEdit, keep: boolean) {
    if (!keep) markGoalConflict(edit.id, false);
    setPendingGoalEdits((current) => {
      const next = new Map(current);
      const key = goalEditKey(edit);
      if (keep) next.set(key, edit);
      else next.delete(key);
      return next;
    });
  }

  async function runGoalSave<T>(
    edit: GoalEdit,
    save: () => Promise<T>,
    succeeded: (result: T) => boolean,
    blocked: () => T,
  ): Promise<T> {
    // The position endpoints can reload the whole map. Keep the editor locked
    // through that refresh so an older response cannot overwrite a newer edit.
    if (goalSaveInFlight.current) return blocked();
    goalSaveInFlight.current = true;
    setGoalSaveBusy(true);
    try {
      const result = await save();
      updatePendingGoalEdit(edit, !succeeded(result));
      return result;
    } catch (error) {
      updatePendingGoalEdit(edit, true);
      throw error;
    } finally {
      goalSaveInFlight.current = false;
      setGoalSaveBusy(false);
    }
  }

  function saveGoalLinkPosition(linkId: string, position: Point): Promise<boolean> {
    return runGoalSave(
      { kind: "link-position", mapId, id: linkId, position },
      () => saveLinkPosition(linkId, position, mapId),
      (saved) => saved,
      () => false,
    );
  }

  async function saveGoalConceptPosition(
    conceptId: string,
    position: ConceptPosition,
    originalPosition: ConceptPosition,
  ): Promise<ConceptPosition | null> {
    return runGoalSave(
      { kind: "concept-position", mapId, id: conceptId, position },
      () => saveConceptPosition(conceptId, position, originalPosition),
      (saved) => saved?.positionX === position.positionX && saved.positionY === position.positionY,
      () => originalPosition,
    );
  }

  async function saveConceptLabel(conceptId: string, label: string) {
    const stillCurrent = captureEditorCheck();
    const response = await requestGraphChange(
      `/api/concepts/${encodeURIComponent(conceptId)}/label`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...goalExpectation("concept", conceptId),
          label,
          clientTimestamp: new Date().toISOString(),
        }),
      },
    );

    if (!response.ok) {
      const errorBody = (await response.json().catch(() => null)) as {
        message?: unknown;
      } | null;
      const message =
        response.status === 404
          ? `概念が見つからないため、名前を保存できませんでした。`
          : typeof errorBody?.message === "string"
            ? uiText(errorBody.message)
            : `概念の名前を保存できませんでした。時間をおいて再度お試しください。`;

      throw new Error(message);
    }

    const updated = (await response.json()) as UpdatedConceptLabel;
    if (
      updated.id !== conceptId ||
      updated.mapId !== mapId ||
      updated.label !== label
    ) {
      throw new Error(
        "保存結果を確認できませんでした。マップを再読み込みして状態を確認してください。",
      );
    }

    await prepareEditorUpdate(stillCurrent);
    setState((current) =>
      current.status === "success"
        ? {
            status: "success",
            map: {
              ...current.map,
              concepts: current.map.concepts.map((concept) =>
                concept.id === conceptId
                  ? {
                      ...concept,
                      label: updated.label,
                      updatedAt: updated.updatedAt,
                    }
                  : concept,
              ),
            },
          }
        : current,
    );
  }

  async function deleteConcept(conceptId: string, returnToPalette = false, mergeRelease?: MergeReleaseSelection) {
    if (state.status !== "success") throw new Error("マップを再読み込みして確認してください。");
    const map = state.map;
    const concept = map.concepts.find(({ id }) => id === conceptId);
    if (!concept) throw new Error("対象の概念を確認できませんでした。");
    const expectedDeletion = mergeRelease ? undefined : {
      mapId: map.id, label: concept.label, positionX: concept.positionX, positionY: concept.positionY,
      incidentLinks: map.links.filter(link => link.sourceConceptId === conceptId || link.targetConceptId === conceptId)
        .sort((a, b) => a.id.localeCompare(b.id))
        .map(({ id, label, sourceConceptId, targetConceptId, labelPositionX, labelPositionY }) => ({
          id, label, sourceConceptId, targetConceptId,
          labelPositionX: labelPositionX ?? null, labelPositionY: labelPositionY ?? null,
        })),
    };
    const stillCurrent = captureEditorCheck();
    const response = await requestGraphChange(
      `/api/concepts/${encodeURIComponent(conceptId)}`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ returnToPalette, mergeRelease, expectedDeletion, clientTimestamp: new Date().toISOString() }),
      },
    );

    if (!response.ok) {
      const errorBody = (await response.json().catch(() => null)) as {
        message?: unknown;
      } | null;
      const message =
        response.status === 404
          ? `概念が見つからないため、削除できませんでした。マップを再読み込みしてください。`
          : typeof errorBody?.message === "string"
            ? uiText(errorBody.message)
            : `概念を削除できませんでした。時間をおいて再度お試しください。`;

      throw new Error(message);
    }

    const deleted = (await response.json()) as {
      id?: unknown;
      mergeReleased?: boolean;
    };
    if (deleted.id !== conceptId || (mergeRelease && deleted.mergeReleased !== true)) {
      throw new Error(
        "削除結果を確認できませんでした。マップを再読み込みして状態を確認してください。",
      );
    }

    if (deleted.mergeReleased || returnToPalette) {
      if (stillCurrent()) await reloadMapFromServer();
      return;
    }
    await prepareEditorUpdate(stillCurrent);
    setState((current) =>
      current.status === "success"
        ? {
            status: "success",
            map: {
              ...current.map,
              concepts: current.map.concepts.filter(
                (concept) => concept.id !== conceptId,
              ),
              links: current.map.links.filter(
                (link) =>
                  link.sourceConceptId !== conceptId &&
                  link.targetConceptId !== conceptId,
              ),
            },
          }
        : current,
    );
  }

  async function mergeConcepts(
    targetMapId: string,
    conceptIds: [string, string],
    label: string,
  ) {
    if (state.status === "success" && state.map.links.some((link) =>
      link.sourceConceptId !== link.targetConceptId &&
      conceptIds.includes(link.sourceConceptId) && conceptIds.includes(link.targetConceptId)
    )) throw new Error("マージするとリンクの両端が同じ概念になります。対象リンクの接続を見直してください。");
    const stillCurrent = captureEditorCheck();
    setMergingConcepts(true);

    try {
      const response = await requestGraphChange(
        `/api/maps/${encodeURIComponent(targetMapId)}/concepts/merge`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conceptIds,
            label,
            clientTimestamp: new Date().toISOString(),
          }),
        },
      );

      if (!response.ok) {
        const errorBody = (await response.json().catch(() => null)) as {
          message?: unknown;
        } | null;
        throw new Error(
          typeof errorBody?.message === "string"
            ? uiText(errorBody.message)
            : `概念をマージできませんでした。マップを再読み込みしてください。`,
        );
      }

      const result = (await response.json()) as MergeConceptResponse;
      if (!stillCurrent()) return;
      const expectedIds = new Set(conceptIds);
      const returnedIds = new Set(result.mergedConceptIds);
      const validResult =
        result.concept.mapId === targetMapId &&
        !expectedIds.has(result.concept.id) &&
        result.concept.label === label &&
        result.concept.isMergeResult === true &&
        Number.isFinite(result.concept.positionX) &&
        Number.isFinite(result.concept.positionY) &&
        typeof result.concept.createdAt === "string" &&
        typeof result.concept.updatedAt === "string" &&
        returnedIds.size === expectedIds.size &&
        [...expectedIds].every((id) => returnedIds.has(id)) &&
        Array.isArray(result.incidentLinks) &&
        result.incidentLinks.every(
          (link) =>
            link.mapId === targetMapId &&
            typeof link.id === "string" &&
            typeof link.sourceConceptId === "string" &&
            typeof link.targetConceptId === "string" &&
            typeof link.label === "string",
        );

      if (!validResult) {
        throw new Error(
          "マージ結果を確認できませんでした。マップを再読み込みしてください。",
        );
      }

      const updatedLinksById = new Map(
        result.incidentLinks.map((link) => [link.id, link]),
      );
      setState((current) =>
        current.status === "success" && current.map.id === targetMapId
          ? {
              status: "success",
              map: {
                ...current.map,
                concepts: [
                  ...current.map.concepts.filter(
                    (concept) => !expectedIds.has(concept.id),
                  ),
                  {
                    ...result.concept,
                    // The acknowledged merge records these exact parents.
                    // Preserve their projected origin until the server refresh.
                    hasKbKitOrigin: current.map.concepts.some(
                      (concept) => expectedIds.has(concept.id) && concept.hasKbKitOrigin === true,
                    ),
                  },
                ],
                links: current.map.links.map((link) => {
                  const updated = updatedLinksById.get(link.id);
                  return updated
                    ? {
                        ...link,
                        sourceConceptId: updated.sourceConceptId,
                        targetConceptId: updated.targetConceptId,
                      }
                    : link;
                }),
              },
            }
          : current,
      );

      await reloadMapFromServer().catch(() => undefined);
    } catch (error) {
      if (!stillCurrent()) return;
      await reloadMapFromServer().catch(() => undefined);
      if (!stillCurrent()) return;
      throw error instanceof Error
        ? error
        : new Error(
            `概念をマージできませんでした。マップを再読み込みしてください。`,
          );
    } finally {
      if (stillCurrent()) setMergingConcepts(false);
    }
  }

  async function createMapConcept(targetMapId: string, label: string) {
    const currentMap =
      state.status === "success" && state.map.id === targetMapId
        ? state.map
        : null;
    if (
      !currentMap ||
      (currentMap.type !== "PRIOR" && currentMap.type !== "INTEGRATION" && currentMap.type !== "GOAL")
    ) {
      throw new Error(`マップを読み込んでから概念を追加してください。`);
    }

    const stillCurrent = captureEditorCheck();
    const response = await requestGraphChange(
      `/api/maps/${encodeURIComponent(targetMapId)}/concepts`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label,
          ...(currentMap.type === "INTEGRATION"
            ? getNextPosition(currentMap.concepts)
            : getInitialConceptPosition(currentMap.concepts)),
          clientTimestamp: new Date().toISOString(),
        }),
      },
    );

    if (!response.ok) {
      const errorBody = (await response.json().catch(() => null)) as {
        message?: unknown;
      } | null;
      throw new Error(
        response.status === 404
          ? `マップが見つからないため、概念を保存できませんでした。`
          : typeof errorBody?.message === "string"
            ? uiText(errorBody.message)
            : `概念を保存できませんでした。時間をおいて再度お試しください。`,
      );
    }

    const created = (await response.json()) as Concept;
    if (
      typeof created.id !== "string" ||
      created.label !== label ||
      !Number.isFinite(created.positionX) ||
      !Number.isFinite(created.positionY) ||
      typeof created.createdAt !== "string" ||
      typeof created.updatedAt !== "string"
    ) {
      throw new Error(
        "保存結果を確認できませんでした。マップを再読み込みして状態を確認してください。",
      );
    }

    await prepareEditorUpdate(stillCurrent);
    setState((current) =>
      current.status === "success" && current.map.id === targetMapId
        ? {
            status: "success",
            map: {
              ...current.map,
              concepts: [...current.map.concepts, created],
            },
          }
        : current,
    );
    return created;
  }

  async function createLink(
    targetMapId: string,
    sourceConceptId: string,
    targetConceptId: string,
    label: string,
  ): Promise<string> {
    const stillCurrent = captureEditorCheck();
    const response = await requestGraphChange(
      `/api/maps/${encodeURIComponent(targetMapId)}/links`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceConceptId,
          targetConceptId,
          label,
          clientTimestamp: new Date().toISOString(),
        }),
      },
    );

    if (!response.ok) {
      const errorBody = (await response.json().catch(() => null)) as {
        message?: unknown;
      } | null;
      const message =
        response.status === 404
          ? `マップまたは選択した概念が見つかりません。マップを再読み込みしてください。`
          : response.status === 422
            ? `このマップ内の概念を選んでください。`
            : typeof errorBody?.message === "string"
              ? uiText(errorBody.message)
              : "リンクを保存できませんでした。時間をおいて再度お試しください。";

      throw new Error(message);
    }

    const created = (await response.json()) as CreatedMapLink;
    if (
      typeof created.id !== "string" ||
      created.mapId !== targetMapId ||
      created.sourceConceptId !== sourceConceptId ||
      created.targetConceptId !== targetConceptId ||
      created.label !== label ||
      typeof created.createdAt !== "string"
    ) {
      throw new Error(
        "保存結果を確認できませんでした。マップを再読み込みして状態を確認してください。",
      );
    }

    await prepareEditorUpdate(stillCurrent);
    setState((current) =>
      current.status === "success" && current.map.id === targetMapId
        ? {
            status: "success",
            map: {
              ...current.map,
              links: [...current.map.links, created],
            },
          }
        : current,
    );
    return created.id;
  }

  async function reconstructKitLink(
    targetMapId: string,
    kitLinkItemId: string,
    sourceConceptId: string,
    targetConceptId: string,
  ): Promise<string> {
    const kitLink =
      state.status === "success" && state.map.id === targetMapId
        ? state.map.kitLinks.find(
            (item) => item.kitLinkItemId === kitLinkItemId,
          )
        : undefined;
    if (!kitLink || kitLink.used) {
      throw new Error(
        "未使用のキットのリンク部品を選択してください。マップを再読み込みしてください。",
      );
    }

    const stillCurrent = captureEditorCheck();
    const response = await requestGraphChange(
      `/api/maps/${encodeURIComponent(targetMapId)}/kit-links/${encodeURIComponent(kitLinkItemId)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceConceptId,
          targetConceptId,
          clientTimestamp: new Date().toISOString(),
        }),
      },
    );

    if (!response.ok) {
      const errorBody = (await response.json().catch(() => null)) as {
        message?: unknown;
      } | null;
      throw new Error(
        typeof errorBody?.message === "string"
          ? uiText(errorBody.message)
          : "キットの部品でリンクを作成できませんでした。マップを再読み込みしてください。",
      );
    }

    const created = (await response.json()) as CreatedMapLink & {
      kitLinkItemId?: unknown;
    };
    if (
      typeof created.id !== "string" ||
      created.mapId !== targetMapId ||
      created.sourceConceptId !== sourceConceptId ||
      created.targetConceptId !== targetConceptId ||
      created.label !== kitLink.label ||
      created.kitLinkItemId !== kitLinkItemId ||
      typeof created.createdAt !== "string"
    ) {
      throw new Error(
        "保存結果を確認できませんでした。マップを再読み込みして状態を確認してください。",
      );
    }

    await prepareEditorUpdate(stillCurrent);
    setState((current) =>
      current.status === "success" && current.map.id === targetMapId
        ? {
            status: "success",
            map: {
              ...current.map,
              links: [...current.map.links, created],
              kitLinks: current.map.kitLinks.map((item) =>
                item.kitLinkItemId === kitLinkItemId
                  ? { ...item, used: true }
                  : item,
              ),
            },
          }
        : current,
    );
    return created.id;
  }

  async function importKitLink(
    targetMapId: string,
    kitLinkItemId: string,
    sourceConceptId: string,
    targetConceptId: string,
  ): Promise<string> {
    if (state.status !== "success" || state.map.type !== "INTEGRATION") {
      throw new Error("キットを取り込めるマップを読み込んでください。");
    }
    const kitLink = state.map.kitLinks.find(
      (item) => item.kitLinkItemId === kitLinkItemId,
    );
    if (!kitLink || kitLink.used) {
      throw new Error(
        "未使用のキットのリンク部品を選択してください。マップを再読み込みしてください。",
      );
    }

    const stillCurrent = captureEditorCheck();
    const response = await requestGraphChange(
      `/api/maps/${encodeURIComponent(targetMapId)}/kit-links/${encodeURIComponent(kitLinkItemId)}/import`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceConceptId,
          targetConceptId,
          clientTimestamp: new Date().toISOString(),
        }),
      },
    );

    if (!response.ok) {
      const errorBody = (await response.json().catch(() => null)) as {
        message?: unknown;
      } | null;
      if (response.status === 409) {
        if (stillCurrent()) await reloadMapFromServer().catch(() => undefined);
      }
      throw new Error(
        typeof errorBody?.message === "string"
          ? uiText(errorBody.message)
          : "キットのリンクを取り込めませんでした。マップを再読み込みしてください。",
      );
    }

    const created = (await response.json()) as CreatedMapLink & {
      kitLinkItemId?: unknown;
    };
    if (
      typeof created.id !== "string" ||
      created.mapId !== targetMapId ||
      created.sourceConceptId !== sourceConceptId ||
      created.targetConceptId !== targetConceptId ||
      created.label !== kitLink.label ||
      created.kitLinkItemId !== kitLinkItemId ||
      typeof created.createdAt !== "string"
    ) {
      if (stillCurrent()) await reloadMapFromServer().catch(() => undefined);
      throw new Error(
        "取り込み結果を確認できませんでした。マップを再読み込みして状態を確認してください。",
      );
    }

    await prepareEditorUpdate(stillCurrent);
    setState((current) =>
      current.status === "success" && current.map.id === targetMapId
        ? {
            status: "success",
            map: {
              ...current.map,
              links: [...current.map.links, created],
              kitLinks: current.map.kitLinks.map((item) =>
                item.kitLinkItemId === kitLinkItemId
                  ? { ...item, used: true }
                  : item,
              ),
            },
          }
        : current,
    );
    return created.id;
  }

  async function saveLinkLabel(link: MapLink, label: string) {
    const stillCurrent = captureEditorCheck();
    const response = await requestGraphChange(
      `/api/links/${encodeURIComponent(link.id)}/label`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...goalExpectation("link", link.id),
          label,
          clientTimestamp: new Date().toISOString(),
        }),
      },
    );

    if (!response.ok) {
      const errorBody = (await response.json().catch(() => null)) as {
        message?: unknown;
      } | null;
      const message =
        response.status === 404
          ? "リンクが見つからないため、リンク名を保存できませんでした。マップを再読み込みしてください。"
          : typeof errorBody?.message === "string"
            ? uiText(errorBody.message)
            : "リンク名を保存できませんでした。時間をおいて再度お試しください。";

      throw new Error(message);
    }

    const updated = (await response.json()) as UpdatedMapLink;
    if (
      updated.id !== link.id ||
      updated.mapId !== link.mapId ||
      updated.sourceConceptId !== link.sourceConceptId ||
      updated.targetConceptId !== link.targetConceptId ||
      updated.label !== label ||
      typeof updated.updatedAt !== "string"
    ) {
      throw new Error(
        "保存結果を確認できませんでした。マップを再読み込みして状態を確認してください。",
      );
    }

    await prepareEditorUpdate(stillCurrent);
    setState((current) =>
      current.status === "success"
        ? {
            status: "success",
            map: {
              ...current.map,
              links: current.map.links.map((currentLink) =>
                currentLink.id === link.id
                  ? { ...currentLink, label: updated.label }
                  : currentLink,
              ),
            },
          }
        : current,
    );
  }

  async function reconnectLink(
    link: MapLink,
    sourceConceptId: string,
    targetConceptId: string,
    expectedConnection?: ExpectedConnection,
    isCurrent = () => true,
  ) {
    const stillCurrent = captureEditorCheck();
    const response = await requestGraphChange(
      `/api/links/${encodeURIComponent(link.id)}/reconnect`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceConceptId,
          targetConceptId,
          clientTimestamp: new Date().toISOString(),
          ...(expectedConnection ? { expectedConnection } : {}),
        }),
      },
    );

    if (!response.ok) {
      const errorBody = (await response.json().catch(() => null)) as {
        message?: unknown;
        error?: unknown;
      } | null;
      const message =
        response.status === 404
          ? `リンクまたは概念が見つからないため、再接続できませんでした。マップを再読み込みしてください。`
          : typeof errorBody?.message === "string"
            ? uiText(errorBody.message)
            : "リンクを再接続できませんでした。時間をおいて再度お試しください。";

      throw new LinkReconnectError(message, response.status, typeof errorBody?.error === "string" ? errorBody.error : undefined);
    }

    const updated = (await response.json()) as UpdatedMapLink;
    if (
      updated.id !== link.id ||
      updated.mapId !== link.mapId ||
      updated.sourceConceptId !== sourceConceptId ||
      updated.targetConceptId !== targetConceptId ||
      updated.label !== link.label ||
      typeof updated.updatedAt !== "string"
    ) {
      throw new Error(
        "再接続結果を確認できませんでした。マップを再読み込みして状態を確認してください。",
      );
    }

    await prepareEditorUpdate(stillCurrent);
    setState((current) =>
      isCurrent() && current.status === "success" && current.map.id === link.mapId &&
      (!expectedConnection || current.map.status === "DRAFT")
        ? {
            status: "success",
            map: {
              ...current.map,
              links: current.map.links.map((currentLink) =>
                sameSavedLink(currentLink, link)
                  ? {
                      ...currentLink,
                      sourceConceptId: updated.sourceConceptId,
                      targetConceptId: updated.targetConceptId,
                    }
                  : currentLink,
              ),
            },
          }
        : current,
    );
  }

  async function deleteLink(linkId: string, returnToPalette = false) {
    if (state.status !== "success") throw new Error("マップを再読み込みして確認してください。");
    const map = state.map;
    const link = map.links.find(({ id }) => id === linkId);
    if (!link) throw new Error("対象のリンクを確認できませんでした。");
    const labels = new Map(map.concepts.map(({ id, label }) => [id, label]));
    const expectedDeletion = {
      mapId: map.id, label: link.label,
      sourceConceptId: link.sourceConceptId, targetConceptId: link.targetConceptId,
      sourceLabel: labels.get(link.sourceConceptId) ?? null,
      targetLabel: labels.get(link.targetConceptId) ?? null,
      labelPositionX: link.labelPositionX ?? null, labelPositionY: link.labelPositionY ?? null,
    };
    const stillCurrent = captureEditorCheck();
    const response = await requestGraphChange(
      `/api/links/${encodeURIComponent(linkId)}`,
      {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...(returnToPalette && { returnToPalette }), expectedDeletion, clientTimestamp: new Date().toISOString() }),
      },
    );

    if (!response.ok) {
      const errorBody = (await response.json().catch(() => null)) as {
        message?: unknown;
      } | null;
      const message =
        response.status === 404
          ? "リンクが見つからないため、削除できませんでした。マップを再読み込みしてください。"
          : typeof errorBody?.message === "string"
            ? uiText(errorBody.message)
            : "リンクを削除できませんでした。時間をおいて再度お試しください。";

      throw new Error(message);
    }

    const deleted = (await response.json()) as { id?: unknown };
    if (deleted.id !== linkId) {
      throw new Error(
        "削除結果を確認できませんでした。マップを再読み込みして状態を確認してください。",
      );
    }

    await prepareEditorUpdate(stillCurrent);
    setState((current) => {
      if (current.status !== "success") return current;
      const deletedLink = current.map.links.find((link) => link.id === linkId);
      return {
        status: "success",
        map: {
          ...current.map,
          links: current.map.links.filter((link) => link.id !== linkId),
          kitLinks: deletedLink?.kitLinkItemId
            ? current.map.kitLinks.map((item) =>
                item.kitLinkItemId === deletedLink.kitLinkItemId
                  ? { ...item, used: false }
                  : item,
              )
            : current.map.kitLinks,
        },
      };
    });
  }

  async function assignIntegrationKit(kitDefinitionId: string) {
    if (state.status !== "success" || state.map.type !== "INTEGRATION") {
      throw new Error("統合マップを読み込んでからキットを設定してください。");
    }

    const stillCurrent = captureEditorCheck();
    const response = await requestGraphChange(
      `/api/maps/${encodeURIComponent(state.map.id)}/kit-definition`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kitDefinitionId }),
      },
    );
    if (!response.ok) {
      const errorBody = (await response.json().catch(() => null)) as {
        message?: unknown;
      } | null;
      throw new Error(
        typeof errorBody?.message === "string"
          ? uiText(errorBody.message)
          : "キットを設定できませんでした。マップを再読み込みしてください。",
      );
    }

    const assigned = (await response.json()) as {
      mapId?: unknown;
      kitDefinitionId?: unknown;
      kitDefinitionName?: unknown;
    };
    if (
      assigned.mapId !== state.map.id ||
      assigned.kitDefinitionId !== kitDefinitionId ||
      typeof assigned.kitDefinitionName !== "string"
    ) {
      throw new Error(
        "キット設定の結果を確認できませんでした。マップを再読み込みしてください。",
      );
    }

    if (stillCurrent()) await reloadMapFromServer();
  }

  async function importKitConcept(
    kitConceptItemId: string,
    position: ConceptPosition,
  ) {
    if (
      state.status !== "success" ||
      (state.map.type !== "KB" && state.map.type !== "INTEGRATION")
    ) {
      throw new Error("キットを取り込めるマップを読み込んでください。");
    }
    const targetMapId = state.map.id;
    const stillCurrent = captureEditorCheck();
    const response = await requestGraphChange(
      `/api/maps/${encodeURIComponent(targetMapId)}/kit-concepts/${encodeURIComponent(kitConceptItemId)}/import`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...position,
          clientTimestamp: new Date().toISOString(),
        }),
      },
    );

    if (!response.ok) {
      const errorBody = (await response.json().catch(() => null)) as {
        message?: unknown;
      } | null;
      if (response.status === 409) {
        if (stillCurrent()) await reloadMapFromServer().catch(() => undefined);
      }
      throw new Error(
        typeof errorBody?.message === "string"
          ? uiText(errorBody.message)
          : `キットの概念を取り込めませんでした。マップを再読み込みしてください。`,
      );
    }

    const created = (await response.json()) as Concept & {
      mapId?: unknown;
      kitConceptItemId?: unknown;
    };
    if (
      created.kitConceptItemId !== kitConceptItemId ||
      created.mapId !== targetMapId ||
      typeof created.id !== "string" ||
      typeof created.label !== "string" ||
      !Number.isFinite(created.positionX) ||
      !Number.isFinite(created.positionY) ||
      typeof created.createdAt !== "string" ||
      typeof created.updatedAt !== "string"
    ) {
      throw new Error(
        "取り込み結果を確認できませんでした。マップを再読み込みして状態を確認してください。",
      );
    }

    await prepareEditorUpdate(stillCurrent);
    setState((current) =>
      current.status === "success" && current.map.id === targetMapId
        ? {
            status: "success",
            map: {
              ...current.map,
              concepts: [
                ...current.map.concepts,
                // A successful integration kit import creates IMPORTED_FROM.
                current.map.type === "INTEGRATION" ? { ...created, hasKbKitOrigin: true } : created,
              ],
              kitConcepts: current.map.kitConcepts.map((item) =>
                item.kitConceptItemId === kitConceptItemId
                  ? { ...item, imported: true }
                  : item,
              ),
            },
          }
        : current,
    );
  }

  // Refresh only an unfinished initial load when the client binding changes.
  // A mounted editor may already contain unsaved input.
  const [loadRevision, setLoadRevision] = useState(observationRevision);
  if (state.status === "loading" && loadRevision !== observationRevision)
    setLoadRevision(observationRevision);

  useEffect(() => {
    const controller = new AbortController();
    const context = captureObservationContext(learnerSessionId ?? "", false, loadRevision);
    const current = () => !controller.signal.aborted && isObservationContextCurrent(context);
    function blockEditing() {
      setState({
        status: "stage-blocked",
        sessionId: learnerSessionId!,
        currentStageType: null,
        inconsistent: true,
      });
    }

    async function loadMap() {
      setState({ status: "loading" });
      setIntegrationDisplayScope(null);
      setIntegrationDeadline(null);
      setIntegrationRemainingSeconds(null);
      setIntegrationDeadlineCheck(null);
      setDeadlineSubmission(null);
      setSubmittedView(null);

      try {
        const response = await apiFetch(
          `/api/maps/${encodeURIComponent(mapId)}`,
          {
          signal: controller.signal,
          },
        );

        if (!current()) return;
        if (response.status === 404) {
          if (isLearner && learnerSessionId) {
            navigate(`/sessions/${encodeURIComponent(learnerSessionId)}`);
            return;
          }
          setState({ status: "not-found" });
          return;
        }

        if (!response.ok) {
          setState({
            status: "error",
            message:
              response.status === 400
                ? "マップ IDの形式が正しくありません。"
                : "マップを読み込めませんでした。時間をおいて再度お試しください。",
          });
          return;
        }

        const map = (await response.json()) as MapResponse;
        if (!current()) return;
        const experimentMap = isLearner && learnerSessionId &&
          map.sessionProtocolKey === "SBKB_INTEGRATION_V1";
        if (experimentMap &&
            (map.id !== mapId || map.sessionId !== learnerSessionId ||
             !map.sessionStageId || (map.status === "DRAFT" && map.submittedAt !== null) ||
             (map.status === "SUBMITTED" && !isSubmissionTimestamp(map.submittedAt)) ||
             (map.status !== "DRAFT" && map.status !== "SUBMITTED"))) {
          blockEditing();
          return;
        }
        let displayScope: typeof integrationDisplayScope = null;
        if (map.sessionStageId && map.sessionId) {
          const flowRequestedAt = performance.now();
          const flowResponse = await apiFetch(
            `/api/sessions/${encodeURIComponent(map.sessionId)}/flow`,
            { signal: controller.signal },
          );
          if (!flowResponse.ok) throw new Error("Session flow refresh failed");
          const flow = (await flowResponse.json()) as SessionFlowResponse;
          if (!current()) return;
          const stage = flow.stages.find((item) => item.id === map.sessionStageId);
          if (experimentMap && (flow.session.id !== learnerSessionId ||
              flow.session.protocolKey !== map.sessionProtocolKey)) {
            blockEditing();
            return;
          }
          if (experimentMap && map.type === "INTEGRATION") {
            displayScope = {
              mapId: map.id,
              sessionId: map.sessionId,
              settings: readIntegrationDisplaySettings(flow.session),
              kitBuildSkipped: flow.kitBuildSkipped === true,
            };
          }
          const active = flow.currentStage;
          if (experimentMap && map.status === "DRAFT" && active?.id === map.sessionStageId) {
            // Only integration may hide a still-active draft at its deadline.
            const missingDraftId = (map.type === "PRIOR" || map.type === "KB") &&
              !active.mapId && !stage?.mapId;
            if (missingDraftId || active.stageType !== map.type + "_MAP" ||
                (stage?.stageType != null && stage.stageType !== active.stageType) ||
                (active.mapId != null && active.mapId !== map.id) ||
                (stage?.mapId != null && stage.mapId !== map.id)) {
              blockEditing();
              return;
            }
            if (map.type === "INTEGRATION") {
              const autoAt = flow.currentMapAutoSubmittedAt;
              const manualOnly = flow.session.integrationDeadlineMode === "manual_only";
              // Flow hides this stage's single map ID after submission or expiry.
              // Never render the previously read draft as a submitted snapshot.
              if (flow.session.status !== "IN_PROGRESS" || stage?.status !== "IN_PROGRESS" ||
                  (active.status != null && active.status !== stage.status) ||
                  flow.currentIntegrationMapExists !== true ||
                  typeof flow.currentMapSubmitted !== "boolean" ||
                  (autoAt != null && (!isSubmissionTimestamp(autoAt) ||
                    !flow.currentMapSubmitted || manualOnly)) ||
                  (manualOnly && !flow.currentMapSubmitted && !active.mapId && !stage.mapId)) {
                blockEditing();
                return;
              }
              if (flow.currentMapSubmitted) {
                navigate(`/sessions/${encodeURIComponent(map.sessionId)}`);
                return;
              }
            }
          }
          setRehearsalSkipMapId(isLearner && map.type === "KB" && flow.canSkipKitBuild &&
            flow.currentStage?.id === map.sessionStageId ? map.id : null);
          if (
            isLearner &&
            map.type === "INTEGRATION" &&
            map.status === "DRAFT" &&
            ["STAGE1_6", "STAGE1_5", "SBKB_INTEGRATION_V1"].includes(
              flow.session.protocolKey,
            ) &&
            flow.currentStage?.id === map.sessionStageId &&
            flow.currentStage.startedAt &&
            flow.session.integrationDeadlineMode !== "manual_only" &&
            flow.session.groupActivitySeconds !== null
          ) {
            const deadline =
              flowRequestedAt +
              Date.parse(flow.currentStage.startedAt) +
              flow.session.groupActivitySeconds * 1000 -
              Date.parse(flow.serverNow);
            setIntegrationDeadline(deadline);
            setIntegrationRemainingSeconds(
              Math.max(0, Math.ceil((deadline - performance.now()) / 1000)),
            );
            if (deadline <= performance.now()) {
              setIntegrationDeadlineCheck("checking");
            }
          }
          const submittedPastStage =
            map.status === "SUBMITTED" && stage?.status === "COMPLETED";
          const currentStageIsActive =
            flow.session.status === "IN_PROGRESS" &&
            flow.currentStage?.id === map.sessionStageId &&
            stage?.status === "IN_PROGRESS";
          if (!submittedPastStage && !currentStageIsActive) {
            setState({
              status: "stage-blocked",
              sessionId: map.sessionId,
              currentStageType: flow.currentStage?.stageType ?? null,
            });
            return;
          }
        }
        setIntegrationDisplayScope(displayScope);
        setState({ status: "success", map });
        await reloadUndoRedoState(map.id);
      } catch {
        if (current()) {
          setState({
            status: "error",
            message:
              "APIに接続できません。Docker Composeの状態を確認してください。",
          });
        }
      }
    }

    void loadMap();
    return () => controller.abort();
  }, [mapId, reloadUndoRedoState, isLearner, learnerSessionId, navigate, loadRevision]);

  const deadlineMap = state.status === "success" ? state.map : null;
  const deadlineMapId = deadlineMap?.id ?? null;
  const deadlineSessionId = deadlineMap?.sessionId ?? null;
  const deadlineStageId = deadlineMap?.sessionStageId ?? null;
  const deadlineMapStatus = deadlineMap?.status ?? null;
  const deadlineMapIsIntegration = deadlineMap?.type === "INTEGRATION";

  useEffect(() => {
    if (
      !isLearner ||
      !deadlineMapId ||
      !deadlineSessionId ||
      deadlineSessionId !== learnerSessionId ||
      !deadlineStageId ||
      !deadlineMapIsIntegration ||
      (deadlineMapStatus !== "DRAFT" && !deadlineSubmissionConfirmed) ||
      integrationDeadline === null
    ) {
      return;
    }

    const activeMapId = deadlineMapId as string;
    const activeSessionId = deadlineSessionId as string;
    const activeStageId = deadlineStageId as string;
    const activeDeadline = integrationDeadline as number;
    const controller = new AbortController();
    let checkingSubmission = false;
    let lastSubmissionCheck = Number.NEGATIVE_INFINITY;
    const checkInterval = deadlineSubmissionConfirmed ? 5000 : 1000;

    function leaveMap() {
      setState({ status: "loading" });
      navigate("/sessions/" + encodeURIComponent(activeSessionId));
    }

    async function checkServerSubmission() {
      if (
        controller.signal.aborted ||
        document.visibilityState !== "visible" ||
        checkingSubmission ||
        performance.now() - lastSubmissionCheck < checkInterval
      ) {
        return;
      }

      checkingSubmission = true;
      lastSubmissionCheck = performance.now();
      const editor = mapEditorMutationsRef.current;
      const context = captureObservationContext(activeSessionId);
      const currentCheck = () =>
        !controller.signal.aborted &&
        editor === mapEditorMutationsRef.current &&
        isObservationContextCurrent(context);
      if (!deadlineSubmissionConfirmed) setIntegrationDeadlineCheck("checking");
      try {
        const response = await apiFetch(
          "/api/sessions/" +
            encodeURIComponent(activeSessionId) +
            "/flow",
          { signal: controller.signal, cache: "no-store" },
        );
        if (!currentCheck() || (response.status === 409 && isExperimentClientStale())) return;
        if (!response.ok) {
          if (deadlineSubmissionConfirmed || [401, 403, 404, 409, 410].includes(response.status)) {
            leaveMap();
          } else {
            setIntegrationDeadlineCheck("error");
          }
          return;
        }

        const flow = (await response.json()) as SessionFlowResponse;
        if (!currentCheck()) return;
        if (
          flow.session.id !== activeSessionId ||
          flow.session.status !== "IN_PROGRESS" ||
          flow.currentStage?.id !== activeStageId ||
          flow.currentStage.stageType !== "INTEGRATION_MAP" ||
          !flow.currentIntegrationMapExists
        ) {
          leaveMap();
          return;
        }
        // Flow describes the current Stage's single Map. Its ID can be
        // hidden after expiry, so require the already loaded Map's Stage.
        if (deadlineSubmissionConfirmed) {
          if (!flow.currentMapSubmitted) leaveMap();
          return;
        }
        if (flow.currentMapSubmitted) {
          // Invalidate this editor's pending result before the next React render.
          editor.deadlineConfirmed = true;
          const unverified = editor.inFlight > 0 || editor.unverified || graphUnverified.current ||
            editor.operation === "history" || editor.operation === "position";
          setSubmittedView(unverified ? null : captureDeadlineView.current?.() ?? null);
          undoRedoRequestRef.current++;
          // Keep the read-only history controls in place for a synchronized graph.
          if (unverified) setUndoRedoState(null);
          setUndoRedoFeedback(null);
          setUndoRedoBusy(false);
          setPositionSaving(false);
          setPositionFeedback(null);
          setMergingConcepts(false);
          setMapEditorSaveStatus("saved");
          setSubmitFeedback((previous) => previous?.confirmed ? previous : undefined);
          setDeadlineSubmission(unverified ? "graph-unverified" : "confirmed");
          setIntegrationDeadlineCheck(null);
          setState((current) =>
            current.status === "success" &&
            current.map.id === activeMapId &&
            current.map.sessionId === activeSessionId &&
            current.map.sessionStageId === activeStageId
              ? {
                  status: "success",
                  map: {
                    ...current.map,
                    status: "SUBMITTED",
                    submittedAt:
                      flow.currentMapAutoSubmittedAt ?? current.map.submittedAt,
                  },
                }
              : current,
          );
        } else {
          setIntegrationDeadlineCheck("waiting");
        }
      } catch {
        if (currentCheck()) {
          if (deadlineSubmissionConfirmed) leaveMap();
          else setIntegrationDeadlineCheck("error");
        }
      } finally {
        checkingSubmission = false;
      }
    }

    function updateCountdown() {
      if (controller.signal.aborted) return;
      const seconds = Math.max(
        0,
        Math.ceil((activeDeadline - performance.now()) / 1000),
      );
      setIntegrationRemainingSeconds((current) =>
        current === seconds ? current : seconds,
      );
      if (seconds === 0) void checkServerSubmission();
    }

    const timer = window.setInterval(updateCountdown, deadlineSubmissionConfirmed ? checkInterval : 250);
    const onVisible = () => updateCountdown();
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    updateCountdown();

    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [
    integrationDeadline,
    isLearner,
    learnerSessionId,
    deadlineMapId,
    deadlineSessionId,
    deadlineStageId,
    deadlineMapStatus,
    deadlineMapIsIntegration,
    deadlineSubmissionConfirmed,
    navigate,
  ]);

  const isSubmittedMap =
    state.status === "success" && state.map.status === "SUBMITTED";
  const checkDeadlineWithFlow =
    deadlineMapIsIntegration &&
    deadlineMapId === mapId &&
    deadlineSessionId === learnerSessionId &&
    integrationDeadline !== null;

  useEffect(() => {
    if (!isLearner || !learnerSessionId || state.status !== "success") return;
    const controller = new AbortController();
    let checking = false;
    function leaveMap() {
      setState({ status: "loading" });
      navigate(`/sessions/${encodeURIComponent(learnerSessionId!)}`);
    }
    async function checkAccess() {
      if (checking || document.visibilityState !== "visible") return;
      checking = true;
      const context = captureObservationContext(learnerSessionId!);
      const current = () => !controller.signal.aborted && isObservationContextCurrent(context);
      try {
        const response = await apiFetch(
          `/api/maps/${encodeURIComponent(mapId)}/access`,
          {
          signal: controller.signal,
          cache: "no-store",
          },
        );
        // Access denies expired and submitted integration Maps. The Flow
        // check still validates the active Session and Stage in this tab.
        const expectedDeadlineDenial = response.status === 404 &&
          checkDeadlineWithFlow && performance.now() >= integrationDeadline;
        if (
          current() &&
          !response.ok &&
          !expectedDeadlineDenial &&
          !(response.status === 409 && isExperimentClientStale()) &&
          (isSubmittedMap || [401, 403, 404].includes(response.status) ||
            (checkDeadlineWithFlow && [409, 410].includes(response.status)))
        ) {
          leaveMap();
        }
      } catch {
        if (current() && isSubmittedMap) leaveMap();
      } finally {
        checking = false;
      }
    }
    const interval = window.setInterval(() => void checkAccess(), 5000);
    const recheck = () => void checkAccess();
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [
    isLearner,
    learnerSessionId,
    mapId,
    state.status,
    isSubmittedMap,
    checkDeadlineWithFlow,
    integrationDeadline,
    navigate,
  ]);

  const checkedKitMapId =
    state.status === "success" && state.map.type === "KB" ? state.map.id : null;
  const checkedFeedbackSignature = kitBuildFeedback?.result.mapSignature;
  const checkedFeedbackRequestId = kitBuildFeedback?.requestId;
  useEffect(() => {
    if (
      !checkedKitMapId ||
      !checkedFeedbackSignature ||
      checkedFeedbackRequestId === undefined
    )
      return;
    const controller = new AbortController();
    let checking = false;
    async function refreshGraphSignature() {
      if (checking || document.visibilityState !== "visible") return;
      checking = true;
      let signature: string | null = null;
      try {
        const response = await apiFetch(
          `/api/maps/${encodeURIComponent(checkedKitMapId!)}/kit-graph-signature`,
          {
          signal: controller.signal,
          },
        );
        if (response.ok) {
          const result = (await response.json()) as { mapSignature?: unknown };
          if (typeof result.mapSignature === "string")
            signature = result.mapSignature;
        }
      } catch {
        // Without a graph signature, the previous result cannot be called current.
      } finally {
        checking = false;
      }
      if (!controller.signal.aborted) {
        setKitBuildFeedback((current) =>
          current &&
          current.requestId === checkedFeedbackRequestId &&
          current.verifiedSignature !== signature
            ? { ...current, verifiedSignature: signature }
            : current,
        );
      }
    }
    const interval = window.setInterval(
      () => void refreshGraphSignature(),
      5000,
    );
    const recheck = () => void refreshGraphSignature();
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [checkedKitMapId, checkedFeedbackSignature, checkedFeedbackRequestId]);

  if (clientStale && state.status !== "success" && learnerSessionId) {
    return (
      <main className="page map-page">
        <h1>利用画面が無効です</h1>
        <p className="map-message is-error" role="alert">{staleEditorMessage}</p>
        <a className="back-link" href={`/sessions/${encodeURIComponent(learnerSessionId)}`}>セッション画面へ戻る</a>
      </main>
    );
  }
  if (state.status === "loading") {
    return (
      <MapPageFrame>
        <p className="map-message" role="status" aria-live="polite">
          マップを読み込んでいます…
        </p>
      </MapPageFrame>
    );
  }

  if (state.status === "not-found") {
    return (
      <MapPageFrame>
        <section className="map-message is-error" role="alert">
          <h2>マップが見つかりません</h2>
          <p>指定されたIDのマップは存在しません。</p>
        </section>
      </MapPageFrame>
    );
  }

  if (state.status === "stage-blocked") {
    return (
      <MapPageFrame>
        <section className="map-message" role="status">
          <h2>{state.inconsistent ? "マップの状態を確認できません" : "この活動はまだ開けません"}</h2>
          <p>
            {state.inconsistent ? "セッション画面で提出状況を確認してください。" : "セッション画面から現在の活動を開始してください。"}
            {!isLearner && state.currentStageType
              ? ` 現在の活動: ${stageDisplayName(state.currentStageType)}`
              : null}
          </p>
          <a className="back-link" href={`/sessions/${state.sessionId}`}>
            セッション画面へ
          </a>
        </section>
      </MapPageFrame>
    );
  }

  if (state.status === "error") {
    return (
      <MapPageFrame>
        <section className="map-message is-error" role="alert">
          <h2>読み込みエラー</h2>
          <p>{state.message}</p>
        </section>
      </MapPageFrame>
    );
  }

  const isReadOnlyPriorMap =
    state.map.type === "PRIOR" && state.map.status === "SUBMITTED";
  const isReadOnlyKBMap =
    state.map.type === "KB" && state.map.status === "SUBMITTED";
  const isReadOnlyIntegrationMap =
    state.map.type === "INTEGRATION" && state.map.status === "SUBMITTED";
  const isRegisteredGoalMap =
    state.map.type === "GOAL" && state.map.kitDefinitionId !== null;
  const isReadOnlyMap =
    (!isLearner && !isOwner && state.map.type !== "GOAL") ||
    submissionLocked === true ||
    isReadOnlyPriorMap ||
    isReadOnlyKBMap ||
    isReadOnlyIntegrationMap ||
    isRegisteredGoalMap;
  const submittedGraphUnverified = deadlineSubmission === "graph-unverified" ||
    submitFeedback?.submittedGraphUnverified === true;
  const isKBMap = state.map.type === "KB";
  const isIntegrationMap = state.map.type === "INTEGRATION";
  const integrationDeadlineReached =
    isLearner &&
    isIntegrationMap &&
    state.map.status === "DRAFT" &&
    integrationRemainingSeconds === 0;
  const integrationDeadlineLabel =
    isLearner && isIntegrationMap
      ? mapEditorSaveStatus === "unverified"
        ? "マップの反映を確認できません"
        : submitFeedback?.needsVerification
        ? "提出状態を確認してください"
        : isReadOnlyMap
        ? "提出済み"
        : integrationRemainingSeconds === null
          ? null
          : integrationRemainingSeconds > 0
            ? "編集中"
            : integrationDeadlineCheck === "error"
              ? "提出状態を確認できません"
              : "提出状態を確認中"
      : null;
  const canEditConceptStructure = !isReadOnlyMap && !isKBMap;
  const canEditLinkLabel = !isReadOnlyMap && !isKBMap;
  const showIntegrationKitAssignment =
    isIntegrationMap && state.map.kitDefinitionId === null;
  const reserveIntegrationDeadlineLayout =
    isLearner && isIntegrationMap && integrationDeadlineLabel !== null;
  const showIntegrationMerge =
    isIntegrationMap &&
    (state.map.status === "DRAFT" || reserveIntegrationDeadlineLayout);
  // Keep history and graph changes exclusive until the refreshed draft is applied.
  const integrationEditorSupplement = (editing: boolean) => {
    const disabled = editing || clientStale || isReadOnlyMap || undoRedoBusy || positionSaving ||
      submitting || mergingConcepts || integrationDeadlineReached || state.map.status !== "DRAFT";
    async function changeIntegration(operation: () => Promise<void>) {
      const current = captureEditorCheck();
      if (disabled || mapEditorMutationsRef.current.inFlight > 0 || !current())
        throw new Error("マップの状態を確認してから操作してください。");
      await trackMapEditorMutation(operation, current);
    }
    return showIntegrationKitAssignment || showIntegrationMerge ? (
      <div className="map-editor-supplement-grid">
        {showIntegrationKitAssignment && (
          <IntegrationKitAssignmentPanel
            availableKitDefinitions={state.map.availableKitDefinitions}
            disabled={disabled}
            onAssignKit={(kitDefinitionId) =>
              changeIntegration(() =>
                assignIntegrationKit(kitDefinitionId),
              )
            }
          />
        )}
        {showIntegrationMerge && (
          <IntegrationConceptMergeForm
            concepts={state.map.concepts}
            displayLabelsByConceptId={buildDuplicateConceptDisplayLabels(state.map.concepts)}
            disabled={disabled}
            onCancel={() =>
              recordMapOperationCancellation(state.map.id, "MERGE_CONCEPT")
            }
            onMerge={(conceptIds, label) =>
              changeIntegration(() =>
                mergeConcepts(state.map.id, conceptIds, label),
              )
            }
          />
        )}
      </div>
    ) : null;
  };

  const isEditableGoalMap = state.map.type === "GOAL" && !isReadOnlyMap;
  const goalRetries = [...pendingGoalEdits.values()].filter((edit) =>
    edit.mapId === state.map.id && (edit.kind === "concept-position" ? state.map.concepts : state.map.links)
      .some(({ id }) => id === edit.id),
  );
  function saveGoalConnection(link: MapLink, sourceConceptId: string, targetConceptId: string) {
    return runGoalSave(
      { kind: "connection", mapId: link.mapId, id: link.id, link, sourceConceptId, targetConceptId },
      () => trackMapEditorMutation(() => reconnectLink(link, sourceConceptId, targetConceptId, {
        sourceConceptId: link.sourceConceptId,
        targetConceptId: link.targetConceptId,
      })),
      () => true,
      () => { throw new Error("ゴールマップの保存が完了するまでお待ちください。"); },
    );
  }
  if (
    isEditableGoalMap ||
    state.map.type === "PRIOR" ||
    state.map.type === "KB" ||
    state.map.type === "INTEGRATION"
  ) {
    const displayScope = isLearner && integrationDisplayScope?.mapId === state.map.id &&
      integrationDisplayScope.sessionId === learnerSessionId ? integrationDisplayScope : null;
    return (
      <MapEditorShell
        key={state.map.id + (deadlineSubmissionConfirmed ? ":deadline-submitted" : "")}
        map={state.map}
        integrationDisplaySettings={displayScope?.settings ?? undefined}
        integrationKbSkipped={displayScope?.kitBuildSkipped}
        isLearner={isLearner && state.map.sessionId !== null}
        activityLogWarning={activityLogWarning}
        integrationDeadlineLabel={integrationDeadlineLabel}
        deadlineReached={integrationDeadlineReached}
        deadlineLayout={isLearner && isIntegrationMap && integrationDeadline !== null &&
          !submittedGraphUnverified ? {
            capture: captureDeadlineView,
            restore: deadlineSubmission === "confirmed" && submittedView?.mapId === state.map.id
              ? submittedView
              : null,
          } : undefined}
        submittedGraphUnverified={submittedGraphUnverified}
        clientStale={clientStale}
        readOnly={
          clientStale ||
          isReadOnlyMap ||
          submitting ||
          (state.map.sessionProtocolKey === "SBKB_INTEGRATION_V1" && !online) ||
          (isIntegrationMap && mergingConcepts)
        }
        canCreateConcept={!isKBMap}
        canCreateLink={!isKBMap}
        canEditConceptStructure={canEditConceptStructure}
        canEditLinkLabel={canEditLinkLabel}
        submitting={submitting}
        positionSaving={positionSaving}
        positionFeedback={positionFeedback}
        saveStatus={mapEditorSaveStatus}
        submitFeedback={submitFeedback}
        kitBuildFeedback={isKBMap ? kitBuildFeedback : null}
        inlineKitFeedback={
          isKBMap && !kitStructureChanged &&
          inlineKitFeedback?.revision === kitStructure.revision &&
          (inlineKitFeedback.draftKey !== null || kitFeedbackFreshness === "current")
            ? inlineKitFeedback
            : undefined
        }
        kitFeedbackFreshness={kitFeedbackFreshness}
        kitFeedbackChecking={kitFeedbackChecking}
        kitFeedbackPanel={kitFeedbackPanel}
        onCheckKitFeedback={checkKitBuildFeedback}
        onClearKitFeedback={() => {
          setInlineKitFeedback(null);
          setKitFeedbackPanel(null);
        }}
        canSubmit={
          !integrationDeadlineReached &&
          ["STAGE1_4", "STAGE1_6", "STAGE1_5", "SBKB_INTEGRATION_V1"].includes(
            state.map.sessionProtocolKey ?? "",
          ) &&
          state.map.sessionStageStatus === "IN_PROGRESS" &&
          (state.map.sessionProtocolKey !== "SBKB_INTEGRATION_V1" ||
            (online &&
              mapEditorSaveStatus === "saved" &&
              !positionSaving &&
              !undoRedoBusy &&
              !kitFeedbackChecking &&
              (!isKBMap ||
                (kitBuildFeedback?.result.matched === true &&
                  kitFeedbackFreshness === "current"))))
        }
        instructionsText={instructions?.[state.map.type]}
        supplementalContent={(reconnectionActive, editing) => (
          <>
            {isEditableGoalMap && goalRetries.map((edit) => {
              const concept = state.map.concepts.find(({ id }) => id === edit.id);
              const link = state.map.links.find(({ id }) => id === edit.id);
              const label = (edit.kind === "concept-position" ? concept : link)?.label;
              const connection = edit.kind === "connection";
              const region = connection ? "ゴールマップの未保存接続"
                : edit.kind === "link-position" ? "ゴールマップのリンクの未保存位置" : "ゴールマップの未保存位置";
              const retryLabel = connection ? "接続の保存を再試行"
                : edit.kind === "link-position" ? "リンク位置の保存を再試行" : "位置の保存を再試行";
              return (
                <section key={goalEditKey(edit)} aria-label={region}>
                  <p role="alert">「{label}」の{connection ? "接続" : "位置"}を保存できませんでした。編集内容を保持しています。</p>
                  {!connection && goalConflicts.has(edit.id) && (
                    <p role="alert">別の画面で位置が変更されました。再試行すると、取得した位置を上書きします。相手の位置を残すには移動を取り消してください。</p>
                  )}
                  <button type="button" disabled={editing} onClick={() => {
                    if (edit.kind === "concept-position" && concept) {
                      void saveGoalConceptPosition(edit.id, edit.position, concept);
                    } else if (edit.kind === "link-position" && link) {
                      void saveGoalLinkPosition(edit.id, edit.position);
                    } else if (edit.kind === "connection" && link) {
                      void saveGoalConnection({ ...edit.link, label: link.label }, edit.sourceConceptId, edit.targetConceptId)
                        .catch(() => undefined);
                    }
                  }}>{retryLabel}</button>
                  <button type="button" disabled={editing} onClick={() => updatePendingGoalEdit(edit, false)}>
                    {connection ? "付け替えを取り消す" : "移動を取り消す"}
                  </button>
                </section>
              );
            })}
            {isEditableGoalMap && (
              <GoalKitRegistrationPanel
                title={state.map.title ?? ""}
                conceptCount={state.map.concepts.length}
                linkCount={state.map.links.length}
                disabled={editing || reconnectionActive || goalRetries.length > 0}
                onRegister={async (name) => {
                  const byId = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
                  // This format matches the server's calculation under the map lock.
                  const expectedGoalMapSignature = requestDigest(JSON.stringify([
                    state.map.id,
                    [...state.map.concepts].sort(byId).map(({ id, label, positionX, positionY }) =>
                      [id, label, positionX, positionY]),
                    [...state.map.links].sort(byId).map(({ id, label, sourceConceptId, targetConceptId, labelPositionX, labelPositionY }) =>
                      [id, label, sourceConceptId, targetConceptId, labelPositionX ?? null, labelPositionY ?? null]),
                  ]));
                  const response = await apiFetch(
                    `/api/maps/${encodeURIComponent(state.map.id)}/kits`,
                    {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        name,
                        expectedGoalMapSignature,
                        conceptIds: state.map.concepts.map((concept) => concept.id),
                        linkIds: state.map.links.map((link) => link.id),
                      }),
                    },
                  );
                  const result = (await response.json().catch(() => null)) as {
                    message?: unknown;
                  } | null;
                  if (!response.ok) {
                    throw new Error(
                      typeof result?.message === "string"
                        ? uiText(result.message)
                        : "キットを登録できませんでした。ゴールマップを確認して再試行してください。",
                    );
                  }
                  await reloadMapFromServer();
                }}
              />
            )}
            {state.map.sessionProtocolKey === "SBKB_INTEGRATION_V1" &&
              !online && (
                <p role="alert">
                  オフライン：保存・提出はできません。未保存内容を別画面へ移さず、接続状態を確認してください。
                </p>
              )}
            {integrationEditorSupplement(reconnectionActive || editing)}
          </>
        )}
        additionalBusy={
          goalSaveBusy || mergingConcepts ||
          undoRedoBusy ||
          (state.map.sessionProtocolKey === "SBKB_INTEGRATION_V1" &&
            kitFeedbackChecking)
        }
        undoRedoState={
          isLearner &&
          ["STAGE1_4", "STAGE1_6", "STAGE1_5", "SBKB_INTEGRATION_V1"].includes(
            state.map.sessionProtocolKey ?? "",
          )
            ? undoRedoState
            : null
        }
        undoRedoFeedback={undoRedoFeedback}
        onUndoRedo={performUndoRedo}
        onSubmit={submitMap}
        skipBusy={skipBusy}
        onRehearsalSkip={rehearsalSkipMapId === state.map.id && online ? async () => {
          const { sessionId, sessionStageId } = state.map;
          if (!sessionId || !sessionStageId || isExperimentClientStale() || skipBusy || undoRedoBusy ||
              submitting || submissionLocked || kitFeedbackChecking) return;
          const release = beginEditorOperation("skip");
          if (!release) return;
          const editor = mapEditorMutationsRef.current;
          const context = captureObservationContext(sessionId);
          const current = () => editor === mapEditorMutationsRef.current &&
            !isExperimentClientStale() && isObservationContextCurrent(context);
          setSkipBusy(true);
          try {
            const flowPath = `/sessions/${encodeURIComponent(sessionId)}`;
            const response = await apiFetch(`/api/session-stages/${sessionStageId}/skip-rehearsal-kb`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ requestKey: newClientId() }),
            }).catch(() => null);
            if (!current()) return;
            if (response?.ok) {
              navigate(flowPath);
              return;
            }

            if (!response || response.status >= 500) {
              const latest = await apiFetch("/api" + flowPath + "/flow", { signal: AbortSignal.timeout(10000) })
                .then(result => result.ok ? result.json() as Promise<SessionFlowResponse> : null)
                .catch(() => null);
              if (!current()) return;
              if (latest?.session?.id === sessionId && latest.kitBuildSkipped === true &&
                  latest.stages?.some(stage => stage.id === sessionStageId && stage.status === "COMPLETED")) {
                navigate(flowPath);
                return;
              }
              throw new RehearsalSkipNotice(response
                ? "サーバーで処理を確認できませんでした。画面を再読み込みして進行状況を確認してください。"
                : "通信に失敗したため、スキップを確認できませんでした。接続を確認し、画面を再読み込みしてください。");
            }
            if (response.status === 401 || response.status === 403) {
              throw new RehearsalSkipNotice("ログイン状態を確認してください。必要に応じてアクセスコードを入力し直してください。");
            }
            if (response.status === 409 || response.status === 410) {
              throw new RehearsalSkipNotice("現在の進行状態ではKit-Buildをスキップできません。学習の進行画面で状況を確認してください。");
            }
            throw new RehearsalSkipNotice("スキップを確認できませんでした。対象の活動が変更されている場合があります。画面を再読み込みしてください。");
          } catch (error) {
            if (current()) throw error;
          } finally {
            release();
            if (current()) setSkipBusy(false);
          }
        } : undefined}
        onCancelOperation={(eventType, targetId) =>
          recordMapOperationCancellation(state.map.id, eventType, targetId)
        }
        onCreateConcept={(label) =>
          trackMapEditorMutation(() => createMapConcept(state.map.id, label))
        }
        onSaveConceptLabel={(conceptId, label) =>
          trackMapEditorMutation(() => saveConceptLabel(conceptId, label))
        }
        onDeleteConcept={(conceptId, release, returnToPalette) =>
          trackMapEditorMutation(() => deleteConcept(conceptId, isKBMap || returnToPalette, release))
        }
        onCreateLink={(sourceConceptId, targetConceptId, label) =>
          trackMapEditorMutation(() =>
            createLink(state.map.id, sourceConceptId, targetConceptId, label),
          )
        }
        onSaveLinkLabel={(link, label) =>
          trackMapEditorMutation(() => saveLinkLabel(link, label))
        }
        onSavedMapRefresh={(latest) => {
          if (!mapEditorMutationsRef.current.operation && editorIsCurrent(mapEditorMutationsRef.current) && !isExperimentClientStale())
            applyMapRefresh(latest);
        }}
        onReconnectLink={(link, sourceConceptId, targetConceptId, expectedConnection) => {
          if (isEditableGoalMap) {
            return saveGoalConnection(link, sourceConceptId, targetConceptId);
          }
          const context = captureObservationContext(state.map.sessionId ?? "", true);
          const scope = mapEditorMutationsRef.current;
          const isCurrent = () =>
            editorIsCurrent(scope) && isObservationContextCurrent(context);
          return trackMapEditorMutation(async () => {
            await reconnectLink(link, sourceConceptId, targetConceptId, expectedConnection, isCurrent);
            if (isKBMap && isCurrent() &&
                sourceConceptId === link.targetConceptId && targetConceptId === link.sourceConceptId) {
              // Restoring the old direction must not make a previous judgment current again.
              kitFeedbackRequestRef.current += 1;
              setKitFeedbackChecking(false);
              setKitBuildFeedback(null);
              setInlineKitFeedback(null);
              setKitFeedbackPanel(null);
            }
          }, isCurrent);
        }}
        onDeleteLink={(linkId, returnToPalette) =>
          trackMapEditorMutation(() => deleteLink(linkId, returnToPalette))
        }
        onKitConceptDrop={(kitConceptItemId, position) =>
          trackMapEditorMutation(() =>
            importKitConcept(kitConceptItemId, position),
          )
        }
        onKitLinkCreate={(targetMapId, kitLinkItemId, sourceId, targetId) =>
          trackMapEditorMutation(() =>
            (isKBMap ? reconstructKitLink : importKitLink)(
              targetMapId,
              kitLinkItemId,
              sourceId,
              targetId,
            ),
          )
        }
        onPositionSave={isEditableGoalMap ? saveGoalConceptPosition : saveConceptPosition}
        onLinkPositionSave={isEditableGoalMap ? saveGoalLinkPosition : saveLinkPosition}
      />
    );
  }

  return (
    <MapPageFrame isKBMap={isKBMap}>
      <section className="map-information" aria-labelledby="map-title">
        <div>
          <p className="eyebrow">{mapDisplayName(state.map.type)}</p>
          <h2 id="map-title">{state.map.title || "概念マップ"}</h2>
        </div>
        <dl className="map-metadata">
          <div>
            <dt>マップ ID</dt>
            <dd>{state.map.id}</dd>
          </div>
          <div>
            <dt>状態</dt>
            <dd>{state.map.status}</dd>
          </div>
          {state.map.submittedAt && (
            <div>
              <dt>提出日時</dt>
              <dd>
                <time dateTime={state.map.submittedAt}>
                  {new Date(state.map.submittedAt).toLocaleString()}
                </time>
              </dd>
            </div>
          )}
        </dl>
        {state.map.sessionId && (
          <a className="back-link" href={`/sessions/${state.map.sessionId}`}>
            セッション画面へ戻る
          </a>
        )}
        {state.map.type === "GOAL" && (
          <a className="back-link" href="/research/goal-maps">
            ゴールマップ一覧へ戻る
          </a>
        )}
      </section>

      {isReadOnlyMap && (
        <p className="map-read-only-notice" role="status">
          {isRegisteredGoalMap
            ? `キット「${state.map.kitDefinitionName ?? "登録済み"}」の原本です。キット登録後はゴールマップを編集できません。`
            : `提出済みの${mapDisplayName(state.map.type)}です。内容は読み取り専用です。`}
        </p>
      )}

      {state.map.type === "GOAL" && isRegisteredGoalMap && (
        <p className="goal-kit-registered-note" role="status">
          このゴールマップから作成したキットを、活動 1
          セッション作成時に選択できます。
        </p>
      )}

      {!isKBMap && (
        <>
          <AddConceptForm
            mapId={state.map.id}
            concepts={state.map.concepts}
            disabled={
              positionSaving || submitting || mergingConcepts || isReadOnlyMap
            }
            onCreated={(concept) => {
              setState((current) =>
                current.status === "success"
                  ? {
                      status: "success",
                      map: {
                        ...current.map,
                        concepts: [...current.map.concepts, concept],
                      },
                    }
                  : current,
              );
            }}
          />

          <AddLinkForm
            disabled={
              positionSaving ||
              submitting ||
              mergingConcepts ||
              isReadOnlyMap ||
              state.map.concepts.length === 0 ||
              canvasLinkCreation !== null
            }
            onStart={(label) =>
              setCanvasLinkCreation({ id: createTemporaryId(), label })
            }
          />
        </>
      )}

      {state.map.concepts.length === 0 && !state.map.kitDefinitionId ? (
        <p className="map-message">このマップには概念がありません。</p>
      ) : (
        <ConceptCanvas
          mapId={state.map.id}
          mapType={state.map.type}
          concepts={state.map.concepts}
          links={state.map.links}
          kitDefinitionName={state.map.kitDefinitionName}
          kitConcepts={state.map.kitConcepts}
          kitLinks={state.map.kitLinks}
          readOnly={isReadOnlyMap || submitting || mergingConcepts}
          canEditConceptStructure={canEditConceptStructure}
          canEditLinkLabel={canEditLinkLabel}
          positionSaving={positionSaving}
          positionFeedback={positionFeedback}
          onLabelSave={saveConceptLabel}
          onConceptDelete={(id) => deleteConcept(id, state.map.type === "INTEGRATION" && state.map.concepts.some((c) => c.id === id && !!c.kitConceptItemId && !c.isMergeResult))}
          onLinkLabelSave={saveLinkLabel}
          onLinkReconnect={reconnectLink}
          onLinkDelete={(id) => deleteLink(id, state.map.type === "INTEGRATION" && state.map.links.some((link) => link.id === id && !!link.kitLinkItemId))}
          onKitConceptDrop={importKitConcept}
          onKitLinkCreate={isKBMap ? reconstructKitLink : importKitLink}
          onDragStart={() => setPositionFeedback(null)}
          onPositionSave={saveConceptPosition}
          onLinkPositionSave={
            state.map.type === "GOAL" ? undefined : saveLinkPosition
          }
          linkCreation={canvasLinkCreation}
          onMapLinkCreate={async (sourceConceptId, targetConceptId, label) => {
            const createdLinkId = await trackMapEditorMutation(() =>
              createLink(state.map.id, sourceConceptId, targetConceptId, label),
            );
            setCanvasLinkCreation(null);
            return createdLinkId;
          }}
          onMapLinkCreationCancel={(id) => {
            if (canvasLinkCreation?.id === id) {
              void recordMapOperationCancellation(state.map.id, "ADD_LINK");
            }
            setCanvasLinkCreation((current) =>
              current?.id === id ? null : current,
            );
          }}
          onKitLinkCreationCancel={() => {
            void recordMapOperationCancellation(
              state.map.id,
              "IMPORT_KIT_LINK",
            );
          }}
        />
      )}
    </MapPageFrame>
  );
}

function GoalKitRegistrationPanel({
  title,
  conceptCount,
  linkCount,
  disabled,
  onRegister,
}: {
  title: string;
  conceptCount: number;
  linkCount: number;
  disabled: boolean;
  onRegister: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const kitName = name.trim();
    if (!kitName || saving || disabled || conceptCount === 0) return;
    setSaving(true);
    setError(null);
    try {
      await onRegister(kitName);
    } catch (registerError) {
      setError(
        registerError instanceof Error
          ? registerError.message
          : "キットを登録できませんでした。",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="goal-kit-registration" aria-labelledby="goal-kit-title">
      <div>
        <p className="home-card-kicker">Kit-Buildの教材</p>
        <h2 id="goal-kit-title">このゴールマップをキットとして登録</h2>
        <p>
          現在の概念とリンクをキットの部品として登録します。登録後のゴールマップは読み取り専用になります。
          セッションで使うには概念を1件以上登録してください。
        </p>
        <p className="goal-kit-counts">
          現在の内容：概念 {conceptCount}件・リンク {linkCount}件
        </p>
      </div>
      <form onSubmit={(event) => void submit(event)}>
        <label htmlFor="goal-kit-name">キット名</label>
        <div className="goal-map-create-control">
          <input
            id="goal-kit-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={120}
            required
          />
          <button
            type="submit"
            className="home-primary-button"
            disabled={disabled || saving || conceptCount === 0}
          >
            {saving ? "登録中…" : "キットとして登録"}
          </button>
        </div>
        {error && (
          <p className="goal-map-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}

type MapEditorDrawerState =
  | { kind: "closed" }
  | { kind: "add-concept" }
  | { kind: "add-link" }
  | { kind: "edit-concept"; conceptId: string }
  | { kind: "edit-link"; linkId: string };

function MapEditorShell({
  map,
  integrationDisplaySettings,
  integrationKbSkipped,
  isLearner,
  activityLogWarning,
  integrationDeadlineLabel,
  deadlineReached,
  deadlineLayout,
  submittedGraphUnverified,
  clientStale,
  readOnly,
  canCreateConcept,
  canCreateLink,
  canEditConceptStructure,
  canEditLinkLabel,
  submitting,
  positionSaving,
  positionFeedback,
  saveStatus,
  submitFeedback,
  kitBuildFeedback,
  inlineKitFeedback,
  kitFeedbackFreshness,
  kitFeedbackChecking,
  kitFeedbackPanel,
  onCheckKitFeedback,
  onClearKitFeedback,
  canSubmit,
  supplementalContent,
  instructionsText,
  additionalBusy,
  undoRedoState,
  undoRedoFeedback,
  onUndoRedo,
  onSubmit,
  onRehearsalSkip,
  skipBusy,
  onCancelOperation,
  onCreateConcept,
  onSaveConceptLabel,
  onDeleteConcept,
  onCreateLink,
  onSaveLinkLabel,
  onReconnectLink,
  onSavedMapRefresh,
  onDeleteLink,
  onKitConceptDrop,
  onKitLinkCreate,
  onPositionSave,
  onLinkPositionSave,
}: {
  map: MapResponse;
  integrationDisplaySettings?: IntegrationDisplaySettings;
  integrationKbSkipped?: boolean;
  isLearner: boolean;
  activityLogWarning: boolean;
  integrationDeadlineLabel: string | null;
  deadlineReached: boolean;
  deadlineLayout?: DeadlineCanvasLayout;
  submittedGraphUnverified: boolean;
  clientStale: boolean;
  readOnly: boolean;
  canCreateConcept: boolean;
  canCreateLink: boolean;
  canEditConceptStructure: boolean;
  canEditLinkLabel: boolean;
  submitting: boolean;
  positionSaving: boolean;
  positionFeedback: PositionSaveFeedback | null;
  saveStatus: MapEditorSaveStatus;
  submitFeedback: SubmissionFeedback | undefined;
  kitBuildFeedback: KitBuildFeedbackState | null;
  inlineKitFeedback?: InlineKitFeedback;
  kitFeedbackFreshness: KitFeedbackFreshness;
  kitFeedbackChecking: boolean;
  kitFeedbackPanel: KitFeedbackPanel | null;
  onCheckKitFeedback: (draft?: KitFeedbackDraft) => Promise<void>;
  onClearKitFeedback: () => void;
  canSubmit: boolean;
  supplementalContent?: React.ReactNode | ((reconnectionActive: boolean, editing: boolean) => React.ReactNode);
  instructionsText?: string;
  additionalBusy: boolean;
  undoRedoState?: UndoRedoState | null;
  undoRedoFeedback?: string | null;
  onUndoRedo?: (action: "UNDO" | "REDO") => Promise<void>;
  onSubmit: () => Promise<void>;
  onRehearsalSkip?: () => Promise<void>;
  skipBusy: boolean;
  onCancelOperation: (
    eventType: CancellableMapEventType,
    targetId?: string,
  ) => Promise<void>;
  onCreateConcept: (label: string) => Promise<Concept>;
  onSaveConceptLabel: (conceptId: string, label: string) => Promise<void>;
  onDeleteConcept: (conceptId: string, release?: MergeReleaseSelection, returnToPalette?: boolean) => Promise<void>;
  onCreateLink: (
    sourceConceptId: string,
    targetConceptId: string,
    label: string,
  ) => Promise<string>;
  onSaveLinkLabel: (link: MapLink, label: string) => Promise<void>;
  onReconnectLink: (
    link: MapLink,
    sourceConceptId: string,
    targetConceptId: string,
    expectedConnection?: ExpectedConnection,
  ) => Promise<void>;
  onSavedMapRefresh: (latest: MapResponse) => void;
  onDeleteLink: (linkId: string, returnToPalette?: boolean) => Promise<void>;
  onKitConceptDrop?: (
    kitConceptItemId: string,
    position: ConceptPosition,
  ) => Promise<void>;
  onKitLinkCreate?: (
    mapId: string,
    kitLinkItemId: string,
    sourceConceptId: string,
    targetConceptId: string,
  ) => Promise<string | void>;
  onPositionSave: (
    conceptId: string,
    position: ConceptPosition,
    originalPosition: ConceptPosition,
  ) => Promise<ConceptPosition | null>;
  onLinkPositionSave?: (linkId:string,position:Point)=>Promise<boolean>;
}) {
  const [drawer, setDrawer] = useState<MapEditorDrawerState>({
    kind: "closed",
  });
  const [conceptLabel, setConceptLabel] = useState("");
  const [linkLabel, setLinkLabel] = useState("");
  const [drawerSaving, setDrawerSaving] = useState(false);
  const [drawerFeedback, setDrawerFeedback] = useState<{
    type: "error" | "success";
    message: string;
  } | null>(null);
  const [releasePreview, setReleasePreview] = useState<{ conceptId: string; plan: MergeReleasePreview } | null>(null);
  const releaseBusy = useRef(false);
  const kitCheckButtonRef = useRef<HTMLButtonElement | null>(null);
  const [kitDrafts, setKitDrafts] = useState<readonly TemporaryConnector[]>([]);
  const [linkCreation, setLinkCreation] = useState<{
    id: string;
    label: string;
  } | null>(null);
  const [linkCreationSaving, setLinkCreationSaving] = useState(false);
  const [linkCreationFeedback, setLinkCreationFeedback] = useState<{
    type: "error" | "success";
    message: string;
  } | null>(null);

  const activeConcept =
    drawer.kind === "edit-concept"
      ? map.concepts.find((concept) => concept.id === drawer.conceptId)
      : undefined;
  const activeLink =
    drawer.kind === "edit-link"
      ? map.links.find((link) => link.id === drawer.linkId)
      : undefined;
  const sbLinkEditor = isLearner && map.type === "PRIOR" && map.sessionProtocolKey === "SBKB_INTEGRATION_V1";
  function discardEditName() {
    if (activeConcept && (isLearner || map.type === "GOAL")) {
      return confirmDiscardPartName(activeConcept.label, conceptLabel);
    }
    if (activeLink && (map.type === "GOAL" || (isLearner && map.type === "INTEGRATION"))) {
      return confirmDiscardPartName(activeLink.label, linkLabel);
    }
    return !sbLinkEditor || !activeLink || confirmDiscardSbLinkName(activeLink.label, linkLabel);
  }
  const conceptDisplayLabelsById =
    map.type === "INTEGRATION"
      ? buildDuplicateConceptDisplayLabels(map.concepts)
      : undefined;
  const [reconnectionDraft, setReconnectionDraft] = useState<ReconnectionDraft | null>(null);
  const isSaving =
    saveStatus === "saving" || positionSaving || drawerSaving || additionalBusy || !!reconnectionDraft?.saving;
  const savingGraph = isLearner && map.sessionProtocolKey === "SBKB_INTEGRATION_V1" &&
    (positionSaving || saveStatus === "saving" || reconnectionDraft?.saving === true);
  const interactionLocked = readOnly || deadlineReached || additionalBusy || skipBusy || savingGraph;
  const reserveIntegrationDeadlineLayout =
    isLearner &&
    map.type === "INTEGRATION" &&
    integrationDeadlineLabel !== null;
  const [reconnectionNotice, setReconnectionNotice] = useState<string | null>(null);
  const reconnectionRef = useRef<ReconnectionDraft | null>(null);
  const [reconnectionBlocked, setReconnectionBlocked] = useState(false);
  const reconnectionAllowed = map.sessionProtocolKey === "SBKB_INTEGRATION_V1" &&
    (map.type === "PRIOR" || map.type === "KB" || map.type === "INTEGRATION") && isLearner && !readOnly && !deadlineReached && !reconnectionBlocked && map.status === "DRAFT";
  const validReconnection = (reconnectionAllowed || clientStale) && reconnectionDraft?.mapId === map.id &&
    isObservationContextCurrent(reconnectionDraft.context) &&
    (sameSavedLink(map.links.find(l => l.id === reconnectionDraft?.id), reconnectionDraft.original) ||
      (reconnectionDraft.saving && sameSavedLink(map.links.find(l => l.id === reconnectionDraft.id), { ...reconnectionDraft.original, sourceConceptId: reconnectionDraft.sourceConceptId ?? "", targetConceptId: reconnectionDraft.targetConceptId ?? "" })))
    ? reconnectionDraft : null;
  const kitDraftConnections = map.type === "KB"
    ? [...kitDrafts, ...(validReconnection ? [validReconnection] : [])]
    : [];
  const draftSignature = kitDraftConnections.length ? JSON.stringify(kitDraftConnections.map(
    ({ id, sourceConceptId, targetConceptId }) => [id, sourceConceptId, targetConceptId],
  )) : null;
  const [draftRevision, setDraftRevision] = useState({ signature: draftSignature, version: 0 });
  const draftChanged = draftRevision.signature !== draftSignature;
  if (draftChanged) {
    setDraftRevision({ signature: draftSignature, version: draftRevision.version + 1 });
  }
  const draftKey = draftSignature === null ? null : String(draftRevision.version);
  const visibleKitFeedback =
    !readOnly && !kitFeedbackChecking && !draftChanged && !isSaving &&
    saveStatus === "saved" && positionFeedback?.type !== "error" &&
    inlineKitFeedback?.draftKey === draftKey
      ? inlineKitFeedback : undefined;
  const visibleKitLinkResults = visibleKitFeedback?.links;
  const protectIntegrationKitDrafts = map.type === "INTEGRATION" && isLearner && map.sessionProtocolKey === "SBKB_INTEGRATION_V1";
  const hasPendingIntegrationKitLink = protectIntegrationKitDrafts && kitDrafts.length > 0;
  const hasIncompleteSbLink = map.type === "PRIOR" && isLearner &&
    (linkCreation !== null || (validReconnection !== null &&
      (!validReconnection.sourceConceptId || !validReconnection.targetConceptId)));
  useLayoutEffect(() => { reconnectionRef.current = validReconnection; }, [validReconnection]);
  if (reconnectionDraft && !validReconnection) {
    setReconnectionDraft(null);
    setReconnectionNotice("接続編集を停止しました。保存済みリンクまたは画面の利用状態が変わりました。");
  }
  useEffect(() => () => { reconnectionRef.current = null; }, []);
  function beginReconnection(link: MapLink, position: Point) {
    if (!reconnectionAllowed || interactionLocked || drawerSaving || positionSaving || linkCreation) return;
    if (reconnectionRef.current) {
      setReconnectionNotice("接続編集中のリンクを完成または取り消してから、別の接続を編集してください。");
      return;
    }
    if (!discardEditName()) return;
    const draft: ReconnectionDraft = { id: link.id, mapId: map.id, original: { ...link }, originalPosition: { ...position }, context: captureObservationContext(map.sessionId ?? "", true),
      kind: "reconnect", kitLinkItemId: link.kitLinkItemId ?? null, label: link.label,
      position, sourceConceptId: null, targetConceptId: null, saving: false, error: null };
    reconnectionRef.current = draft;
    setReconnectionDraft(draft);
    setReconnectionNotice(null);
    setDrawer({ kind: "closed" });
  }
  async function cancelReconnection() {
    const current = reconnectionRef.current;
    if (interactionLocked || !current || current.saving || !isObservationContextCurrent(current.context)) return;
    if (current.conflicted) {
      const pending = { ...current, saving: true };
      reconnectionRef.current = pending;
      setReconnectionDraft(pending);
      try {
        const response = await apiFetch(`/api/maps/${encodeURIComponent(current.mapId)}`);
        if (!response.ok) throw new Error("最新の接続を確認できません。接続は未保存です。再読込して確認してください。");
        const latest = await response.json() as MapResponse;
        if (reconnectionRef.current !== pending || !isObservationContextCurrent(pending.context)) return;
        if (latest.id !== pending.mapId) throw new Error("最新のマップを確認できませんでした。");
        onSavedMapRefresh(latest);
      } catch (error) {
        if (reconnectionRef.current !== pending || !isObservationContextCurrent(pending.context)) return;
        const failed = { ...current, error: error instanceof Error ? error.message : "最新の接続を確認できませんでした。" };
        reconnectionRef.current = failed;
        setReconnectionDraft(failed);
        return;
      }
    }
    reconnectionRef.current = null;
    setReconnectionDraft(null);
    setReconnectionNotice("接続編集を取り消し、保存済みの接続へ戻しました。");
  }
  async function updateReconnection(connector: TemporaryConnector) {
    const before = reconnectionRef.current;
    if (interactionLocked || !before || before.id !== connector.id || before.saving || before.conflicted || !isObservationContextCurrent(before.context)) return;
    const next = { ...before, position: connector.position,
      sourceConceptId: connector.sourceConceptId,
      targetConceptId: connector.targetConceptId, error: connector.error };
    reconnectionRef.current = next;
    setReconnectionDraft(next);
    if (next.error || !next.sourceConceptId || !next.targetConceptId) return;
    const pending = { ...next, saving: true };
    reconnectionRef.current = pending;
    setReconnectionDraft(pending);
    try {
      const response = await apiFetch(`/api/maps/${encodeURIComponent(map.id)}`);
      if (reconnectionRef.current !== pending || !isObservationContextCurrent(pending.context)) return;
      if (!response.ok) throw new LinkReconnectError("保存元を確認できません。接続は未保存です。接続状態を確認してください。", response.status);
      const latest = await response.json() as MapResponse;
      if (reconnectionRef.current !== pending || !isObservationContextCurrent(pending.context)) return;
      if (latest.id !== map.id) throw new Error("保存元のマップを確認できませんでした。");
      if (latest.status !== "DRAFT" || !sameSavedLink(latest.links.find(l => l.id === pending.id), pending.original)) {
        reconnectionRef.current = null;
        setReconnectionDraft(null);
        onSavedMapRefresh(latest);
        setReconnectionNotice("保存元のリンクが変更または削除されたため、接続編集を停止しました。再読込して確認してください。");
        return;
      }
      await onReconnectLink(pending.original, next.sourceConceptId, next.targetConceptId, {
        sourceConceptId: pending.original.sourceConceptId,
        targetConceptId: pending.original.targetConceptId,
      });
      if (reconnectionRef.current !== pending || !isObservationContextCurrent(pending.context)) return;
      reconnectionRef.current = null;
      setReconnectionDraft(null);
      if (next.position.x !== next.originalPosition.x || next.position.y !== next.originalPosition.y) {
        if (!onLinkPositionSave) {
          setReconnectionNotice("接続は保存しましたが、リンク位置を保存できません。再読み込みして状態を確認してください。");
          return;
        }
        const positionSaved = await onLinkPositionSave(next.id, next.position);
        if (!isObservationContextCurrent(next.context)) return;
        setReconnectionNotice(positionSaved
          ? "接続とリンク位置を保存しました。"
          : "接続は保存しましたが、リンク位置の保存を確認できません。再読み込みして状態を確認してください。");
      } else {
        setReconnectionNotice("接続を保存しました。");
      }
    } catch (error) {
      if (reconnectionRef.current !== pending || !isObservationContextCurrent(pending.context)) return;
      if (error instanceof LinkReconnectError && error.status === 409 && error.code === "link_connection_conflict") {
        const conflicted = { ...next, conflicted: true, error: error.message };
        reconnectionRef.current = conflicted;
        setReconnectionDraft(conflicted);
        return;
      }
      if (error instanceof LinkReconnectError && [401, 403, 404, 409, 410].includes(error.status)) {
        reconnectionRef.current = null;
        setReconnectionDraft(null);
        setReconnectionBlocked(true);
        setReconnectionNotice("接続編集を停止しました。利用権限または保存元を確認できません。再読込して確認してください。");
        return;
      }
      const failed = { ...next, error: error instanceof Error ? error.message : "接続を保存できませんでした。" };
      reconnectionRef.current = failed;
      setReconnectionDraft(failed);
    }
  }
  const hasSaveError =
    saveStatus === "error" || positionFeedback?.type === "error";

  function closeDrawer() {
    if (drawerSaving) return;
    setDrawer({ kind: "closed" });
    setDrawerFeedback(null);
  }

  function cancelDrawer() {
    if (clientStale || drawerSaving || !discardEditName()) return false;
    return finishCancellation();
  }

  function finishCancellation() {
    if (drawerFeedback?.type !== "success") {
      const cancellation =
        drawer.kind === "add-concept"
          ? (["ADD_CONCEPT"] as const)
          : drawer.kind === "add-link"
            ? (["ADD_LINK"] as const)
            : drawer.kind === "edit-concept"
              ? (["EDIT_CONCEPT", drawer.conceptId] as const)
              : drawer.kind === "edit-link"
                ? canEditLinkLabel
                  ? (["EDIT_LINK", drawer.linkId] as const)
                  : null
                : null;
      if (cancellation)
        void onCancelOperation(cancellation[0], cancellation[1]);
    }
    closeDrawer();
    return true;
  }

  function beforeOpenMerge() {
    if (drawer.kind === "closed") return true;
    if (clientStale || drawerSaving) return false;
    const hasUnsavedInput = drawer.kind === "add-concept" ? conceptLabel !== ""
      : drawer.kind === "add-link" ? linkLabel !== ""
      : drawer.kind === "edit-concept" ? conceptLabel !== activeConcept?.label
      : linkLabel !== activeLink?.label;
    if (hasUnsavedInput && !window.confirm("未保存の入力を破棄して、マージ欄を開きますか？")) return false;
    return finishCancellation();
  }

  function openAddConcept() {
    if (interactionLocked || !canCreateConcept || drawerSaving || !discardEditName()) return;
    setConceptLabel("");
    setDrawerFeedback(null);
    setDrawer({ kind: "add-concept" });
  }

  function openAddLink() {
    if (interactionLocked || !canCreateLink || drawerSaving || reconnectionRef.current || !discardEditName()) return;
    setLinkCreation(null);
    setLinkCreationFeedback(null);
    setLinkLabel("");
    setDrawerFeedback(null);
    setDrawer({ kind: "add-link" });
  }

  const canReturnKitParts = isLearner && map.type === "KB" && !readOnly;
  const integrationKitConcept = map.type === "INTEGRATION" && !!activeConcept?.kitConceptItemId && !activeConcept.isMergeResult;
  const integrationKitLink = map.type === "INTEGRATION" && !!activeLink?.kitLinkItemId;
  const activeConceptLinks = activeConcept ? map.links.filter((link) =>
    link.sourceConceptId === activeConcept.id || link.targetConceptId === activeConcept.id) : [];
  const linkedKitPart = map.type === "INTEGRATION" && activeConceptLinks.some((link) => !!link.kitLinkItemId);
  const conceptDeleteBlocked = integrationKitConcept ? activeConceptLinks.length > 0 : linkedKitPart;
  const deletion = useMapDeletion([map, activeConcept, activeLink, canEditConceptStructure, canReturnKitParts],
    interactionLocked || clientStale || drawerSaving || isSaving || !!reconnectionDraft || !!linkCreation);
  function deletionContext() {
    const context = captureObservationContext(map.sessionId ?? "");
    return () => isObservationContextCurrent(context) && !isExperimentClientStale();
  }
  const keepNameInput = saveStatus === "unverified" && map.type !== "KB" && map.status === "DRAFT";

  function returnKitConcept() {
    if (!activeConcept || drawerSaving || interactionLocked || !(canReturnKitParts || integrationKitConcept)) return;
    const conceptId = activeConcept.id;
    if (map.links.some((link) => link.sourceConceptId === conceptId || link.targetConceptId === conceptId)) {
      setDrawerFeedback({ type: "error", message: "この概念に接続しているリンクを先にパレットに戻してください。" });
      return;
    }
    deletion.ask({ ...conceptDeletion(activeConcept, map.links, true),
      unsavedName: integrationKitConcept && conceptLabel !== activeConcept.label },
      () => commitDrawerDeletion(() => onDeleteConcept(conceptId, undefined, integrationKitConcept)), undefined, deletionContext());
  }

  function openConceptEditor(concept: Concept) {
    if (interactionLocked || drawerSaving || (!canEditConceptStructure && !canReturnKitParts) || linkCreation) return;
    if ((isLearner && activeConcept?.id === concept.id) || !discardEditName()) return;
    setConceptLabel(concept.label);
    setDrawerFeedback(null);
    setDrawer({ kind: "edit-concept", conceptId: concept.id });
  }

  function openLinkEditor(link: MapLink) {
    if (interactionLocked || drawerSaving || linkCreation || reconnectionRef.current) return sbLinkEditor ? false : undefined;
    if (isLearner && activeLink?.id === link.id) return;
    if (!discardEditName()) return false;

    setLinkLabel(link.label);
    setDrawerFeedback(null);
    setDrawer({ kind: "edit-link", linkId: link.id });
  }


  async function handleConceptCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const label = conceptLabel.trim();
    if (!label || drawerSaving || interactionLocked || !canCreateConcept)
      return;

    setDrawerSaving(true);
    setDrawerFeedback(null);
    try {
      await onCreateConcept(label);
      setConceptLabel("");
      setDrawer({ kind: "closed" });
    } catch (error) {
      setDrawerFeedback({
        type: "error",
        message:
          error instanceof Error
            ? error.message
            : `概念を追加できませんでした。時間をおいて再度お試しください。`,
      });
    } finally {
      setDrawerSaving(false);
    }
  }

  async function handleConceptSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const label = conceptLabel.trim();
    if (
      !activeConcept ||
      !label ||
      drawerSaving ||
      interactionLocked ||
      !canEditConceptStructure
    ) {
      return;
    }

    setDrawerSaving(true);
    setDrawerFeedback(null);
    try {
      await onSaveConceptLabel(activeConcept.id, label);
      setDrawer({ kind: "closed" });
    } catch (error) {
      setDrawerFeedback({
        type: "error",
        message:
          error instanceof Error
            ? error.message
            : "概念名を保存できませんでした。時間をおいて再度お試しください。",
      });
    } finally {
      setDrawerSaving(false);
    }
  }

  const canReleaseMerge = map.type === "INTEGRATION" &&
    ["STAGE1_5", "SBKB_INTEGRATION_V1"].includes(map.sessionProtocolKey ?? "");
  const mergeReleaseBlocked = interactionLocked || clientStale || !canEditConceptStructure || !canReleaseMerge;

  async function openMergeRelease() {
    if (!activeConcept?.isMergeResult || mergeReleaseBlocked || drawerSaving || releaseBusy.current) return;
    if (conceptLabel !== activeConcept.label &&
      !window.confirm("未保存の概念名を破棄して、マージ解除を確認しますか？")) return;
    releaseBusy.current = true;
    setDrawerSaving(true);
    setDrawerFeedback(null);
    try {
      const response = await apiFetch("/api/concepts/" + encodeURIComponent(activeConcept.id) + "/merge-release", { cache: "no-store" });
      if (!response.ok) {
        const failure = await response.json().catch(() => null) as { message?: string } | null;
        throw new Error(failure?.message ?? "マージ解除の内容を確認できませんでした。");
      }
      const plan = await response.json() as MergeReleasePreview;
      setReleasePreview({ conceptId: activeConcept.id, plan });
    } catch (error) {
      setDrawerFeedback({ type: "error", message: error instanceof Error ? error.message : "マージ解除を確認できませんでした。" });
    } finally {
      releaseBusy.current = false;
      setDrawerSaving(false);
    }
  }

  async function confirmMergeRelease(selection: MergeReleaseSelection) {
    if (!releasePreview || activeConcept?.id !== releasePreview.conceptId ||
      mergeReleaseBlocked || drawerSaving || releaseBusy.current) {
      throw new Error("現在はマージを解除できません。");
    }
    releaseBusy.current = true;
    setDrawerSaving(true);
    try {
      await onDeleteConcept(releasePreview.conceptId, selection);
      setReleasePreview(null);
      setDrawer({ kind: "closed" });
      setDrawerFeedback(null);
    } finally {
      releaseBusy.current = false;
      setDrawerSaving(false);
    }
  }

  async function commitDrawerDeletion(remove: () => Promise<void>) {
    setDrawerSaving(true);
    setDrawerFeedback(null);
    try {
      await remove();
      setDrawer({ kind: "closed" });
    } finally {
      setDrawerSaving(false);
    }
  }

  function handleConceptDelete() {
    if (!activeConcept || activeConcept.isSeed || activeConcept.isMergeResult || !canEditConceptStructure || conceptDeleteBlocked) return;
    if (integrationKitConcept) { returnKitConcept(); return; }
    const id = activeConcept.id;
    deletion.ask({ ...conceptDeletion(activeConcept, map.links, false, conceptDisplayLabelsById), unsavedName: conceptLabel !== activeConcept.label },
      () => commitDrawerDeletion(() => onDeleteConcept(id)),
      () => { void onCancelOperation("DELETE_CONCEPT", id); }, deletionContext());
  }

  function startLinkCreation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const label = linkLabel.trim();
    if (!label || drawerSaving || interactionLocked || !canCreateLink) return;
    if (map.concepts.length === 0) {
      setDrawerFeedback({
        type: "error",
        message: "接続する概念を先に追加してください。",
      });
      return;
    }

    setLinkCreation({ id: createTemporaryId(), label });
    setLinkCreationFeedback(null);
    setDrawer({ kind: "closed" });
  }

  async function handleMapLinkCreate(
    sourceConceptId: string,
    targetConceptId: string,
    label: string,
  ): Promise<string | void> {
    if (interactionLocked || !canCreateLink || linkCreationSaving) return;
    setLinkCreationSaving(true);
    setLinkCreationFeedback(null);
    try {
      const createdLinkId = await onCreateLink(
        sourceConceptId,
        targetConceptId,
        label,
      );
      setLinkCreation(null);
      setDrawer({ kind: "closed" });
      setLinkCreationFeedback({
        type: "success",
        message: "リンクを追加しました。",
      });
      return createdLinkId;
    } catch (error) {
      setLinkCreationFeedback({
        type: "error",
        message:
          error instanceof Error
            ? error.message
            : "リンクを作成できませんでした。両端を確認して再度お試しください。",
      });
      throw error;
    } finally {
      setLinkCreationSaving(false);
    }
  }

  const canReverseLink = isLearner && map.status === "DRAFT" &&
    (map.type === "PRIOR" || map.type === "KB" || map.type === "INTEGRATION") && !readOnly;
  const reverseLinkDisabled = !activeLink || !activeLink.sourceConceptId || !activeLink.targetConceptId ||
    activeLink.sourceConceptId === activeLink.targetConceptId ||
    isSaving || interactionLocked || clientStale || submitting || kitFeedbackChecking ||
    saveStatus === "unverified" || reconnectionBlocked || validReconnection !== null ||
    linkCreation !== null || kitDrafts.length > 0;

  async function handleLinkReverse() {
    if (!canReverseLink || reverseLinkDisabled || !activeLink) return;
    const context = captureObservationContext(map.sessionId ?? "", true);
    setDrawerFeedback(null);
    setDrawerSaving(true);
    try {
      await onReconnectLink(activeLink, activeLink.targetConceptId, activeLink.sourceConceptId, {
        sourceConceptId: activeLink.sourceConceptId,
        targetConceptId: activeLink.targetConceptId,
      });
      if (isObservationContextCurrent(context)) {
        setDrawerFeedback({ type: "success", message: "リンクの向きを反転しました。" });
      }
    } catch (error) {
      if (isObservationContextCurrent(context)) {
        setDrawerFeedback({
          type: "error",
          message: error instanceof Error ? error.message : "リンクの向きを反転できませんでした。",
        });
      }
    } finally {
      setDrawerSaving(false);
    }
  }

  async function handleLinkLabelSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const label = linkLabel.trim();
    if (
      !activeLink ||
      !label ||
      drawerSaving ||
      interactionLocked ||
      !canEditLinkLabel
    ) {
      return;
    }

    if (sbLinkEditor && saveStatus === "saved" && label === activeLink.label) {
      closeDrawer();
      return;
    }
    const context = sbLinkEditor ? captureObservationContext(map.sessionId ?? "", true) : null;
    setDrawerSaving(true);
    setDrawerFeedback(null);
    try {
      await onSaveLinkLabel(activeLink, label);
      if (sbLinkEditor) {
        if (context && isObservationContextCurrent(context)) {
          setDrawer({ kind: "closed" });
          setDrawerFeedback(null);
        }
        return;
      }
      setDrawerFeedback({
        type: "success",
        message: "リンク名を保存しました。",
      });
    } catch (error) {
      if (context && !isObservationContextCurrent(context)) return;
      setDrawerFeedback({
        type: "error",
        message:
          error instanceof Error
            ? error.message
            : "リンク名を保存できませんでした。時間をおいて再度お試しください。",
      });
    } finally {
      setDrawerSaving(false);
    }
  }

  function handleLinkDelete() {
    if (!activeLink) return;
    const id = activeLink.id;
    deletion.ask(linkDeletion(activeLink, map.concepts, canReturnKitParts || integrationKitLink,
      !canReturnKitParts && linkLabel !== activeLink.label, conceptDisplayLabelsById),
      () => commitDrawerDeletion(() => onDeleteLink(id, integrationKitLink)),
      canReturnKitParts ? undefined : () => { void onCancelOperation("DELETE_LINK", id); },
      deletionContext());
  }

  async function handleSubmitMap() {
    if (interactionLocked || reconnectionRef.current || (experimentLayout &&
        (isSaving || !canSubmit || drawer.kind !== "closed" || linkCreation ||
          (protectIntegrationKitDrafts && (hasPendingIntegrationKitLink || canvasFitRef.current?.hasPendingKitLinkDrafts?.()))))) return;
    const context = captureObservationContext(map.sessionId ?? "");
    await onSubmit();
    // A newly approved client may already be editing this same map.
    if (!isObservationContextCurrent(context)) return;
    setDrawer({ kind: "closed" });
    setLinkCreation(null);
  }

  const canvasFitRef=useRef<CanvasTools>(null);
  const [zoomTarget, setZoomTarget] = useState<HTMLDivElement | null>(null);
  // The same synchronized editor retains its toolbar through submission and
  // the deadline remount. A directly opened submitted map keeps inline zoom.
  const [toolbarZoom] = useState(() => isLearner &&
    map.sessionProtocolKey === "SBKB_INTEGRATION_V1" &&
    (map.status === "DRAFT" || Boolean(deadlineLayout?.restore)));
  const showToolbarZoom = toolbarZoom && !submittedGraphUnverified;
  useDismissMapEditor(!interactionLocked && !drawerSaving && !isSaving && !clientStale &&
    !validReconnection && !linkCreation && !releasePreview ? activeConcept?.id ?? activeLink?.id : undefined, explicit => {
    if (explicit) return cancelDrawer();
    if (!discardEditName()) return false;
    closeDrawer();
    return true;
  });
  useMapCommands({
    mapId: map.id,
    skip: !readOnly && !submitting ? onRehearsalSkip : undefined,
    busy: skipBusy,
    saving: isSaving,
  });
  useCommandGuard(() => {
    if (submitFeedback?.needsVerification || submittedGraphUnverified || deadlineReached)
      return "提出・保存結果を確認してから操作してください。";
    if (skipBusy || submitting || isSaving || kitFeedbackChecking || linkCreationSaving)
      return "処理中です。完了してからもう一度お試しください。";
    if (hasSaveError || saveStatus !== "saved" || drawer.kind !== "closed" || validReconnection ||
        linkCreation || canvasFitRef.current?.hasUnsavedInteraction?.())
      return "編集中の内容を保存するか、編集を取り消してから再度お試しください。保存エラーが続く場合は再読込で保存済みの状態を確認してください。";
    return null;
  });

  const experimentLayout=map.sessionProtocolKey==="SBKB_INTEGRATION_V1";
  const experimentKB = experimentLayout && isLearner && map.type === "KB";
  // A temporary interaction lock is not evidence of submission.
  const submissionConfirmed = map.status === "SUBMITTED" || submitFeedback?.confirmed === true;
  // A matching grade does not resolve a rejected or unconfirmed submission.
  const showKitSubmitHint = submitFeedback?.type !== "error";
  const kbSubmissionHint = clientStale
    ? "この画面では一時提出・最終提出はできません。"
    : submissionConfirmed
    ? "提出済みです。内容は変更できません。"
    : saveStatus === "unverified" ? "マップの反映を確認できません。セッション画面に戻ってください。"
    : skipBusy ? "スキップを確認中です。"
    : submitting ? "提出中です。"
    : kitFeedbackChecking
      ? "一致状況を確認中です。完了するまでお待ちください。"
      : validReconnection
        ? "接続編集中・未保存です。最終提出の前に接続編集を完了または取り消してください。"
      : hasSaveError
        ? "保存状態を確認できません。保存を確認してから一時提出してください。"
        : isSaving
          ? "保存中です。保存完了後に確認・提出できます。"
          : !kitBuildFeedback
            ? "未確認です。「一時提出」で一致状況を確認してください。"
            : kitFeedbackPanel === null && kitFeedbackFreshness === "current"
              ? (showKitSubmitHint && canSubmit ? "最終提出できます。必要なら「一時提出」で再確認できます。" : "「一時提出」で一致状況を確認できます。")
            : kitFeedbackFreshness === "stale"
              ? "構造が変わったため、前回の結果は古くなっています。この画面の最終提出は、「一時提出」で最新の一致を確認すると有効になります。"
              : kitFeedbackFreshness !== "current"
                ? "最新の保存状態の確認が必要です。「一時提出」で再確認してください。"
                : !kitBuildFeedback.result.matched
                  ? "確認結果：不一致。マップを編集し、「一時提出」で再確認してください。"
                  : !showKitSubmitHint
                    ? "確認結果：一致。"
                    : !canSubmit ||
                      drawer.kind !== "closed" ||
                      (linkCreation !== null || validReconnection !== null)
                      ? "確認結果：一致。編集中の操作を完了し、オンラインで保存状態を確認すると最終提出できます。"
                      : "確認結果：一致。「最終提出」でこのマップを提出できます。";
  const creationTools = (!interactionLocked || reserveIntegrationDeadlineLayout || savingGraph) &&
    (canCreateConcept || canCreateLink) && (
            <div className="map-editor-tools" aria-label="マップ操作">
              <span>追加</span>
              {canCreateConcept && (
                <button type="button" disabled={interactionLocked || drawerSaving} data-switch-editor onClick={openAddConcept}>
                  ＋ 概念
                </button>
              )}
              {canCreateLink && (
                <button type="button" disabled={interactionLocked || drawerSaving || validReconnection !== null} data-switch-editor onClick={openAddLink}>
                  ＋ リンク
                </button>
              )}
            </div>
          );
  const feedbackResult = visibleKitFeedback && (
    <section className={experimentKB ? "tutorial-kit-feedback learner-kb-feedback kb-feedback-compact" : "kit-feedback-inline"} tabIndex={experimentKB ? 0 : undefined} aria-label="Kit-Buildの判定結果">
      <div
        role="status"
        className={experimentKB ? "kit-feedback-dialog-content" : undefined}
        aria-live={experimentKB ? "polite" : undefined}
        aria-atomic={experimentKB ? true : undefined}
      >
        <KitBuildFeedbackResultDisplay result={visibleKitFeedback.result} relationsOnly showSymbol={experimentKB} />
        {!visibleKitFeedback.result.configurationComplete && <p>{uiText(visibleKitFeedback.result.message)}</p>}
        {draftKey !== null && <p>接続編集中のヒントです。最終提出の判定には反映されません。</p>}
      </div>
      <KitLinkFeedbackLegend mismatchLabel="誤接続" />
      {!experimentKB && (
        <section aria-label="接続のヒント">
          {visibleKitFeedback.result.missingPairs?.map(({ from, to }, index) =>
            <p key={index}>不足する関係：{uiText(from)} → {uiText(to)}</p>
          )}
        </section>
      )}
      <button type="button" className={experimentKB ? "session-secondary-button" : "kit-feedback-check-button"}
        onClick={() => {
          onClearKitFeedback();
          kitCheckButtonRef.current?.focus();
        }}
      >
        フィードバックを消す
      </button>
    </section>
  );
  const feedbackControls=map.type === "KB" && (
    <section
      className="kit-feedback-actions"
      aria-label="ゴールマップとの一致確認"
    >
      {isLearner && (
        <p>
          部品をマップに配置して接続した後、ボタンで一致状況を確認できます。
        </p>
      )}
      <KitBuildFeedbackCheckButton
        disabled={readOnly || skipBusy || isSaving || submitting || kitFeedbackChecking || kitDraftConnections.some(({ saving }) => saving)}
        loading={kitFeedbackChecking}
        loadingLabel={experimentKB ? "一時提出" : undefined}
        label={map.sessionProtocolKey === "SBKB_INTEGRATION_V1" ? "一時提出" : "一致状況を確認"}
        onClick={() => void onCheckKitFeedback(draftKey === null ? undefined : {
          key: draftKey,
          excludedLinkId: validReconnection?.id,
        })}
        ariaDescribedBy={experimentKB ? "kb-submission-guidance" : undefined}
        buttonRef={kitCheckButtonRef}
      />
      {kitFeedbackPanel?.status === "error" && <p role="alert">{kitFeedbackPanel.message}</p>}
      {!experimentKB && feedbackResult}
        </section>
      );
  const sourceLabel = activeLink
    ? (map.concepts.find((concept) => concept.id === activeLink.sourceConceptId)
        ?.label ?? "概念が見つかりません")
    : "";
  const targetLabel = activeLink
    ? (map.concepts.find((concept) => concept.id === activeLink.targetConceptId)
        ?.label ?? "概念が見つかりません")
    : "";
  const mapTitle = map.type === "GOAL"
    ? (map.title || "ゴールマップ")
    : isLearner
      ? map.type === "PRIOR" ? "Scratch-Build" : map.type === "KB" ? "Kit-Build" : "統合マップ"
    : map.type === "PRIOR"
      ? "学習者マップ（Scratch-Build）"
      : map.type === "INTEGRATION"
        ? "統合マップ"
        : "Kit-Build マップ";
  const submittedMapName = mapTitle;
  const observationWarning = (activityLogWarning || reserveIntegrationDeadlineLayout) && (
    <p className="session-error" role="status" aria-hidden={!activityLogWarning}>
      一部の操作記録の保存を確認できていません。送信状態を確認してください。
    </p>
  );

  // Reserve the history row from the first render of an editable experiment.
  // A delayed history response must not change the pointer-to-canvas mapping.
  const historyActions = isLearner && (undoRedoState || showToolbarZoom) ? (
    <div className="map-editor-history-actions" aria-label="編集履歴">
      <button
        type="button"
        disabled={
          interactionLocked ||
          isSaving ||
          submitting ||
          drawer.kind !== "closed" ||
          (linkCreation !== null || validReconnection !== null) ||
          !undoRedoState?.canUndo
        }
        title={undoRedoState?.undoOperation
          ? historyOperationLabels[undoRedoState.undoOperation.operationType] ?? "直前の操作を元に戻す"
          : undefined}
        onClick={() => void onUndoRedo?.("UNDO")}
      >
        元に戻す
      </button>
      <button
        type="button"
        disabled={
          interactionLocked ||
          isSaving ||
          submitting ||
          drawer.kind !== "closed" ||
          (linkCreation !== null || validReconnection !== null) ||
          !undoRedoState?.canRedo
        }
        title={undoRedoState?.redoOperation
          ? historyOperationLabels[undoRedoState.redoOperation.operationType] ?? "元に戻した操作をやり直す"
          : undefined}
        onClick={() => void onUndoRedo?.("REDO")}
      >
        やり直す
      </button>
      {showToolbarZoom ? (
        <HistoryReason text={uiText(undoRedoFeedback ?? undoRedoState?.reason ?? "")} />
      ) : (undoRedoFeedback || undoRedoState?.reason) && (
        <span role="status">{uiText(undoRedoFeedback ?? undoRedoState?.reason ?? "")}</span>
      )}
    </div>
  ) : null;

  const saveNotice = (
    <p
      className={`map-editor-save-status${hasSaveError ? " is-error" : isSaving ? " is-saving" : ""}`}
      role="status"
      aria-live="polite"
    >
      {clientStale ? "利用画面が無効です"
        : saveStatus === "unverified" ? "反映未確認"
        : savingGraph ? "保存中…"
        : validReconnection ? "接続編集中・未保存" : experimentLayout && drawer.kind !== "closed"
        ? "入力編集中：保存または閉じて確認"
        : hasSaveError
        ? "保存エラー"
        : isSaving
          ? "保存中…"
          : submissionConfirmed
            ? "提出済み"
            : submitting ? "提出中…"
            : positionFeedback?.type === "unchanged" ? "移動は未反映" : "保存済み"}
    </p>
  );
  const incompleteLinkWarning = hasIncompleteSbLink || hasPendingIntegrationKitLink ? (
    <p
      className="map-editor-submit-feedback is-error map-editor-unconnected-link-warning"
      role="status"
      aria-live="polite"
    >
      {hasPendingIntegrationKitLink
        ? "未確定のキットリンクがあります。接続を保存するか、取り消してから提出してください。"
        : "未接続のリンクがあります。両端を接続してから提出してください。"}
    </p>
  ) : null;

  const submissionNotices = (
    <>
      {clientStale && (
        <p className="map-editor-submit-feedback is-error" role="alert">
          {staleEditorMessage}
        </p>
      )}
      {submitFeedback && (!clientStale || submitFeedback.confirmed) && (
        <p
          className={`map-editor-submit-feedback is-${submitFeedback.type}${isLearner && submitFeedback.confirmed ? " learner-submission-receipt" : ""}${isLearner && submitFeedback.needsVerification ? " learner-submission-verification" : ""}`}
          role={submitFeedback.type === "error" ? "alert" : "status"}
          aria-live="polite"
        >
          {submitFeedback.message}
        </p>
      )}
    </>
  );

  return (
    <MapBoard enabled={toolbarZoom} kind={map.type} kitOnly={integrationDisplaySettings?.integrationKitDisplayMode === "kit_only"}>
    <main
      className={`map-editor-page${map.sessionProtocolKey==="SBKB_INTEGRATION_V1" ? " is-experiment" : ""} is-${map.type.toLowerCase()}${isLearner ? " is-learner" : ""}${integrationDeadlineLabel ? " has-integration-deadline" : ""}`}
    >
      {deletion.dialog}
      <header className="map-editor-header">
        <div className="map-editor-title">
          {toolbarZoom && <a className="board-home" aria-label={map.sessionId ? "セッション画面へ戻る" : "トップへ戻る"}
            href={map.sessionId ? `/sessions/${encodeURIComponent(map.sessionId)}` : "/"}>
            <BoardMark />
          </a>}
          <h1>{mapTitle}</h1>
          {toolbarZoom && saveNotice}
          {map.type === "PRIOR" && map.sessionProtocolKey === "STAGE1_5" && (
            <p>
              初期概念は移動・リンク作成ができます。名前変更・削除はできません。
            </p>
          )}
          {!isLearner && <span>{map.type === "GOAL" ? "ゴールマップ" : mapTitle}</span>}
        </div>
        <LearnerMapActions withViewControls={showToolbarZoom}>
          {experimentLayout && (
            <BoardTools beforeOpenMerge={beforeOpenMerge} mergeObscured={drawer.kind !== "closed"}
              mergeDisabled={interactionLocked || clientStale || isSaving || linkCreationSaving ||
                !!linkCreation || !!reconnectionDraft || kitDrafts.length > 0}
            >
              {creationTools}
            </BoardTools>
          )}
          {showToolbarZoom && (
            <LearnerMapViewActions history={historyActions} zoomTargetRef={setZoomTarget} />
          )}
          {experimentLayout && !isLearner && (
            <button
              type="button"
              className="experiment-fit session-secondary-button"
              onClick={() => canvasFitRef.current?.fit()}
            >
              全体表示
            </button>
          )}
          {experimentLayout && (
            <details className="experiment-task-instructions">
              <summary>課題説明</summary>
              <p>
                {instructionsText ??
                  "説明を取得できません。研究者に連絡してください。"}
              </p>
            </details>
          )}
          {experimentLayout && feedbackControls}
          {integrationDeadlineLabel && (
            <p
              className="integration-deadline-status"
              role="status"
            >
              {integrationDeadlineLabel}
            </p>
          )}
          {!toolbarZoom && !reserveIntegrationDeadlineLayout && isLearner && map.sessionId && (
            experimentLayout ? (
              <div className="map-editor-delivery-status">
                <LearnerDeliveryStatus sessionId={map.sessionId} />
              </div>
            ) : <LearnerDeliveryStatus sessionId={map.sessionId} />
          )}
          {!toolbarZoom && !reserveIntegrationDeadlineLayout && observationWarning}
          {!toolbarZoom && <>
          <a
            className="map-editor-back-link"
            href={
              map.sessionId
                ? `/sessions/${encodeURIComponent(map.sessionId)}`
                : map.type === "GOAL" ? "/research/goal-maps" : "/"
            }
          >
            ← {map.sessionId ? "セッション画面へ戻る" : map.type === "GOAL" ? "ゴールマップ一覧へ戻る" : "トップへ戻る"}
          </a>
          {saveNotice}
          </>}
          {!showToolbarZoom && historyActions}
          {!toolbarZoom && incompleteLinkWarning}
          {map.status === "DRAFT" &&
            !(
              map.type === "INTEGRATION" &&
              map.sessionProtocolKey === "STAGE1_6"
            ) && (
            <button
              className="map-editor-submit-button"
              type="button"
              disabled={
                interactionLocked ||
                isSaving ||
                submitting ||
                drawerSaving ||
                !canSubmit ||
                (experimentLayout && drawer.kind !== "closed") ||
                (linkCreation !== null || validReconnection !== null || hasPendingIntegrationKitLink)
              }
              onClick={() => void handleSubmitMap()}
            >
                {submitting
                  ? "提出中…"
                  : map.sessionProtocolKey === "SBKB_INTEGRATION_V1"
                    ? "最終提出"
                    : "提出"}
            </button>
          )}
          {!toolbarZoom && submissionNotices}
        </LearnerMapActions>
      </header>

      {toolbarZoom && incompleteLinkWarning}
      {toolbarZoom && submissionNotices}

      {(toolbarZoom || reserveIntegrationDeadlineLayout) && (
        <div className="map-editor-deadline-notices">
          <div className="map-editor-deadline-delivery">
            {map.sessionId && <LearnerDeliveryStatus sessionId={map.sessionId} />}
          </div>
          {observationWarning}
        </div>
      )}

      {validReconnection && (
        <LinkReconnectionStatus
          error={validReconnection.error}
          disabled={interactionLocked || validReconnection.saving}
          onRetry={!validReconnection.conflicted && validReconnection.sourceConceptId && validReconnection.targetConceptId
            ? () => void updateReconnection({ ...validReconnection, error: null })
            : undefined}
          onCancel={cancelReconnection}
        />
      )}
      {reconnectionNotice && <p role="status">{reconnectionNotice}</p>}
      {submissionConfirmed &&
        !(reserveIntegrationDeadlineLayout && map.status === "SUBMITTED") && (
        <p className={`map-editor-read-only${isLearner ? " learner-submission-receipt" : ""}`} role="status">
          提出済みの{submittedMapName}です。内容は読み取り専用です。
        </p>
      )}

      {experimentKB && (
        <div className="experiment-state-guidance">
          <p id="kb-submission-guidance" role="status" aria-live="polite">
            {kbSubmissionHint}
          </p>
        </div>
      )}
      {experimentLayout &&
        isLearner &&
        map.type === "PRIOR" &&
        map.concepts.some((c) => c.isSeed) && (
          <p className="experiment-state-guidance experiment-seed-guidance">
            初期概念は移動・リンク接続ができます。名前変更・削除はできません。
          </p>
        )}
      {!experimentLayout && feedbackControls}

      {submittedGraphUnverified ? (
        <p className="map-message" role="status">
          提出済みです。最新の提出内容を取得できないため、マップを非表示にしています。
          セッション画面へ戻り、セッション完了後に提出済みマップを確認してください。
        </p>
      ) : typeof supplementalContent === "function"
        ? supplementalContent(validReconnection !== null, isSaving || drawer.kind !== "closed" || linkCreation !== null)
        : supplementalContent}

      <section
        hidden={submittedGraphUnverified}
        style={submittedGraphUnverified ? { display: "none" } : undefined}
        className={`map-editor-workspace${drawer.kind !== "closed" ? " has-drawer" : ""}${sbLinkEditor && activeLink ? " has-sb-link-editor" : ""}${map.sessionProtocolKey === "SBKB_INTEGRATION_V1" && isLearner && map.type === "INTEGRATION" && drawer.kind === "edit-link" ? " is-integration-link-selection" : ""}`}
      >
        <div className="map-editor-canvas-column">
          {((isLearner && !readOnly && !deadlineReached && !(experimentLayout && (map.type === "PRIOR" || map.type === "KB"))) || reserveIntegrationDeadlineLayout) && (
            <p className={reserveIntegrationDeadlineLayout && (readOnly || deadlineReached) ? "map-editor-operation-hint board-deadline" : "map-editor-operation-hint"}>
              {reserveIntegrationDeadlineLayout && (readOnly || deadlineReached)
                ? submissionConfirmed
                  ? "提出済みの統合マップです。内容は読み取り専用です。"
                  : deadlineReached
                    ? "期限到達後は編集できません。提出状態を確認してください。"
                    : submitting ? "提出中です。" : "現在は編集できません。"
                : <>
                    {map.type === "KB"
                      ? "部品をマップへドラッグし、リンクの両端を概念へ接続します。"
                      : "概念とリンクを追加し、リンクの両端を概念へドラッグして接続します。"}{" "}
                    リンクを選択して編集します。
                    {reconnectionAllowed && " 線またはラベルのダブルクリック、または選択欄の「接続を解除」で両端を接続し直せます。"}
                    {canEditConceptStructure && " 概念もクリックすると編集・削除できます（初期概念は保護されます）。"}
                  </>}
            </p>
          )}
          {!experimentLayout && creationTools}
          {linkCreation && (
            <div className="map-editor-link-creation-status" role="status">
              {map.type === "GOAL" && !onLinkPositionSave && (
                <span>「{linkCreation.label}」の両端を概念へ接続してください。</span>
              )}
              <button
                type="button"
                disabled={clientStale || linkCreationSaving || additionalBusy}
                onClick={() => {
                  if (clientStale) return;
                  if (linkCreation) void onCancelOperation("ADD_LINK");
                  setLinkCreation(null);
                  setLinkCreationFeedback(null);
                }}
              >
                キャンセル
              </button>
            </div>
          )}
          {linkCreationFeedback && (
            <p
              className={`map-editor-inline-feedback is-${linkCreationFeedback.type}`}
              role={linkCreationFeedback.type === "error" ? "alert" : "status"}
            >
              {linkCreationFeedback.message}
            </p>
          )}

          <ConceptCanvas
            mapId={map.id}
            mapType={map.type}
            fitRef={canvasFitRef}
            kitFeedback={experimentKB ? feedbackResult : undefined}
            alignIntegrationCanvas={isLearner && map.type === "INTEGRATION" &&
              (map.status === "DRAFT" || Boolean(deadlineLayout?.restore))}
            deadlineLayout={deadlineLayout}
            integrationDisplaySettings={integrationDisplaySettings}
            integrationKbReference={isLearner && map.type === "INTEGRATION" &&
              map.sessionId && map.sessionStageId
              ? {
                sessionId: map.sessionId,
                available: !readOnly && !deadlineReached,
                showLegacySb: map.sessionProtocolKey !== "SBKB_INTEGRATION_V1",
                skipped: integrationKbSkipped,
              }
              : undefined}
            showZoomControls={(isLearner || map.type === "GOAL") && !submittedGraphUnverified}
            zoomControlsTarget={showToolbarZoom ? zoomTarget : undefined}
            concepts={map.concepts}
            displayLabelsByConceptId={conceptDisplayLabelsById}
            links={map.links}
            autoPlaceLinkLabels={experimentLayout && isLearner && map.status === "DRAFT" &&
              (map.type === "PRIOR" || map.type === "KB" || map.type === "INTEGRATION")}
            learnerPalette={experimentLayout && isLearner}
            kitDefinitionName={map.kitDefinitionName}
            kitConcepts={map.kitConcepts}
            kitLinks={map.kitLinks}
            readOnly={interactionLocked}
            preserveAdaptiveLabelSizes={interactionLocked && map.status === "DRAFT"}
            reserveReadOnlyConnectionArea={reserveIntegrationDeadlineLayout}
            canEditConceptStructure={canEditConceptStructure}
            canEditLinkLabel={canEditLinkLabel}
            positionSaving={positionSaving || linkCreationSaving}
            positionFeedback={positionFeedback}
            onLabelSave={onSaveConceptLabel}
            onConceptDelete={onDeleteConcept}
            onLinkLabelSave={onSaveLinkLabel}
            onLinkReconnect={onReconnectLink}
            onLinkDelete={onDeleteLink}
            onKitConceptDrop={onKitConceptDrop ?? (async () => undefined)}
            onKitLinkCreate={onKitLinkCreate ?? (async () => undefined)}
            onDragStart={() => undefined}
            onPositionSave={onPositionSave}
            onLinkPositionSave={onLinkPositionSave}
            practiceLinkResults={visibleKitLinkResults}
            practiceLinkHints={experimentKB && visibleKitFeedback?.draftKey === null
              ? readKitLinkHints(visibleKitFeedback.result, visibleKitLinkResults) : undefined}
            kitMismatchLabel="誤接続"
            onPracticeKitDraftsChange={map.type === "KB" || protectIntegrationKitDrafts ? setKitDrafts : undefined}
            learnerConnectionGestures={reconnectionAllowed}
            selectedMapConceptId={activeConcept?.id}
            selectedMapLinkId={toolbarZoom ? activeLink?.id ?? null : undefined}
            selectedSbLinkId={sbLinkEditor ? activeLink?.id : undefined}
            selectedKitLinkId={canReturnKitParts ? activeLink?.id : undefined}
            reconnectionDraft={validReconnection}
            onReconnectionStart={reconnectionAllowed ? beginReconnection : undefined}
            onReconnectionUpdate={updateReconnection}
            onReconnectionCancel={cancelReconnection}
            linkCreation={linkCreation}
            onMapLinkCreate={handleMapLinkCreate}
            onMapLinkCreationCancel={(id) => {
              if (linkCreation?.id === id) void onCancelOperation("ADD_LINK");
              setLinkCreation((current) =>
                current?.id === id ? null : current,
              );
              setLinkCreationFeedback(null);
            }}
            onKitLinkCreationCancel={() => {
              void onCancelOperation("IMPORT_KIT_LINK");
            }}
            onCancelOperation={(eventType, targetId) =>
              void onCancelOperation(eventType, targetId)
            }
            onMapConceptSelect={
              canEditConceptStructure || canReturnKitParts ? openConceptEditor : undefined
            }
            onMapLinkSelect={openLinkEditor}
          />
        </div>

        {releasePreview && (
          <MergeReleaseDialog
            plan={releasePreview.plan}
            conceptLabels={conceptDisplayLabelsById ?? new Map(map.concepts.map(({ id, label }) => [id, label]))}
            disabled={mergeReleaseBlocked || activeConcept?.id !== releasePreview.conceptId}
            onCancel={() => setReleasePreview(null)}
            onConfirm={confirmMergeRelease}
          />
        )}
        {sbLinkEditor && activeLink ? (
          <SbLinkEditorDrawer
            inputId="map-editor-link-edit-label"
            label={activeLink.label}
            value={linkLabel}
            sourceLabel={sourceLabel}
            targetLabel={targetLabel}
            onChange={(value) => { setLinkLabel(value); setDrawerFeedback(null); }}
            onClose={cancelDrawer}
            onDisconnect={() => canvasFitRef.current?.editConnection?.(activeLink)}
            onReverse={canReverseLink ? () => void handleLinkReverse() : undefined}
            reverseDisabled={reverseLinkDisabled}
            onDelete={() => void handleLinkDelete()}
            onSave={(event) => void handleLinkLabelSave(event)}
            disabled={drawerSaving || interactionLocked || !canEditLinkLabel}
            closeDisabled={clientStale || drawerSaving || additionalBusy}
            disconnectDisabled={!reconnectionAllowed || validReconnection !== null || linkCreation !== null}
            saving={drawerSaving}
            feedback={saveStatus !== "unverified" ? drawerFeedback : null}
          />
        ) : drawer.kind !== "closed" && (
          <aside
            className={`map-editor-drawer${canReturnKitParts || toolbarZoom ? " kit-part-drawer" : ""}`}
            aria-label="マップ編集"
          >
            <div className="map-editor-drawer-heading">
              <h2>
                {drawer.kind === "add-concept"
                  ? "概念を追加"
                  : drawer.kind === "add-link"
                    ? "リンクを追加"
                    : drawer.kind === "edit-concept"
                      ? "概念を編集"
                      : "リンクを編集"}
              </h2>
              <button
                type="button"
                aria-label="編集欄を閉じる"
                disabled={clientStale || drawerSaving || additionalBusy}
                onClick={cancelDrawer}
              >
                ×
              </button>
            </div>

            {drawer.kind === "add-concept" && (
              <form
                className="map-editor-drawer-form"
                onSubmit={(event) => void handleConceptCreate(event)}
              >
                <label htmlFor="map-editor-concept-name">概念名</label>
                <ConceptNameField
                  id="map-editor-concept-name"
                  autoFocus
                  value={conceptLabel}
                  concepts={isLearner && map.type === "PRIOR" ? map.concepts : undefined}
                  onChange={(event) => setConceptLabel(event.target.value)}
                  disabled={drawerSaving || interactionLocked}
                />
                <div className="map-editor-drawer-actions">
                  <button
                    type="button"
                    className="is-secondary"
                    disabled={clientStale || drawerSaving || additionalBusy}
                    onClick={cancelDrawer}
                  >
                    キャンセル
                  </button>
                  <button
                    type="submit"
                    disabled={
                      drawerSaving || interactionLocked || !conceptLabel.trim()
                    }
                  >
                    {drawerSaving ? "追加中…" : "概念を追加"}
                  </button>
                </div>
              </form>
            )}

            {drawer.kind === "add-link" && (
              <form
                className="map-editor-drawer-form"
                onSubmit={startLinkCreation}
              >
                <label htmlFor="map-editor-link-label">リンク名</label>
                <input
                  id="map-editor-link-label"
                  type="text"
                  autoComplete="off"
                  autoFocus
                  value={linkLabel}
                  onChange={(event) => setLinkLabel(event.target.value)}
                  disabled={drawerSaving || interactionLocked}
                  required
                />
                {map.type === "GOAL" && !onLinkPositionSave && (
                  <p className="map-editor-drawer-hint">リンク名を入力し、両端を概念へドラッグして接続します。</p>
                )}
                <div className="map-editor-drawer-actions">
                  <button
                    type="button"
                    className="is-secondary"
                    disabled={clientStale || drawerSaving || additionalBusy}
                  onClick={cancelDrawer}
                  >
                    キャンセル
                  </button>
                  <button
                    type="submit"
                    disabled={
                      drawerSaving || interactionLocked || !linkLabel.trim()
                    }
                  >
                    接続を開始
                  </button>
                </div>
              </form>
            )}

            {drawer.kind === "edit-concept" && activeConcept && canReturnKitParts && (
              <div className="map-editor-drawer-form">
                <p>選択中の概念：<strong>{activeConcept.label}</strong></p>
                <KitPartActions
                  onReturn={() => void returnKitConcept()}
                  returnDisabled={drawerSaving || interactionLocked}
                />
              </div>
            )}

            {drawer.kind === "edit-concept" &&
              activeConcept &&
              (canEditConceptStructure || keepNameInput) && (
                <form
                  className="map-editor-drawer-form"
                  onSubmit={(event) => void handleConceptSave(event)}
                >
                  <p>選択中の概念：<strong>{activeConcept.label}</strong></p>
                  {!activeConcept.isMergeResult && conceptDeleteBlocked && (
                    <p className="map-editor-drawer-hint">{integrationKitConcept
                      ? "この概念に接続しているリンクを先に取り除くか、別の概念へつなぎ直してください。"
                      : "接続しているキット由来のリンクを先にパレットに戻すか、別の概念へつなぎ直してください。"}</p>
                  )}
                  {!activeConcept.isSeed && !activeConcept.isMergeResult && !integrationKitConcept && !conceptDeleteBlocked && (
                    <p className="map-editor-drawer-hint">削除すると、この概念に接続するリンク
                      {map.links.filter((link) => link.sourceConceptId === activeConcept.id || link.targetConceptId === activeConcept.id).length}件も削除されます。</p>
                  )}
                  <label htmlFor="map-editor-concept-edit-label">概念名</label>
                  <ConceptNameField
                    key={activeConcept.id}
                    id="map-editor-concept-edit-label"
                    value={conceptLabel}
                    concepts={isLearner && map.type === "PRIOR" ? map.concepts : undefined}
                    editedConcept={activeConcept}
                    onChange={(event) => {
                      setConceptLabel(event.target.value);
                      setDrawerFeedback(null);
                    }}
                    disabled={
                      drawerSaving || interactionLocked || activeConcept?.isSeed
                    }
                  />
                  <div className="map-editor-drawer-actions">
                    {activeConcept.isMergeResult && canReleaseMerge ? (
                      <button type="button" disabled={mergeReleaseBlocked || drawerSaving}
                        onClick={() => void openMergeRelease()}>
                        マージを解除
                      </button>
                    ) : (
                      <button type="button" className="is-danger"
                        disabled={drawerSaving || interactionLocked || activeConcept.isSeed || activeConcept.isMergeResult || conceptDeleteBlocked}
                        onClick={() => void handleConceptDelete()}>
                        {integrationKitConcept ? "パレットに戻す" : "削除"}
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={
                        drawerSaving ||
                        interactionLocked ||
                        activeConcept?.isSeed ||
                        !conceptLabel.trim()
                      }
                    >
                      {drawerSaving ? "保存中…" : "保存"}
                    </button>
                  </div>
                  {activeConcept.isSeed && (
                    <p>
                      初期概念の名前変更・削除はできません。移動・リンク作成はできます。
                    </p>
                  )}
                  {activeConcept.isMergeResult && (
                    <p className="map-editor-drawer-hint">
                      {map.type === "INTEGRATION" &&
                      ["STAGE1_5", "SBKB_INTEGRATION_V1"].includes(
                        map.sessionProtocolKey ?? "",
                      )
                        ? "選択した概念の直近のマージを解除できます。"
                        : "マージの履歴を保持するため、この概念は削除できません。"}
                    </p>
                  )}
                </form>
              )}

            {drawer.kind === "edit-link" && activeLink && canReturnKitParts && (
              <KitLinkEditorFields
                label={activeLink.label}
                sourceLabel={sourceLabel}
                targetLabel={targetLabel}
                onEditConnection={reconnectionAllowed
                  ? () => canvasFitRef.current?.editConnection?.(activeLink)
                  : undefined}
                editDisabled={drawerSaving || interactionLocked ||
                  validReconnection !== null || linkCreation !== null}
                onReverse={canReverseLink ? () => void handleLinkReverse() : undefined}
                reverseDisabled={reverseLinkDisabled}
                onReturn={() => void handleLinkDelete()}
                returnDisabled={drawerSaving || interactionLocked}
              />
            )}

            {drawer.kind === "edit-link" && activeLink && !canReturnKitParts && (
              <form
                className="map-editor-drawer-form"
                onSubmit={(event) => void handleLinkLabelSave(event)}
              >
                {toolbarZoom ? (
                  <LinkEditorFields label={activeLink.label}
                    sourceLabel={conceptDisplayLabelsById?.get(activeLink.sourceConceptId) ?? sourceLabel}
                    targetLabel={conceptDisplayLabelsById?.get(activeLink.targetConceptId) ?? targetLabel}
                    onEditConnection={reconnectionAllowed ? () => canvasFitRef.current?.editConnection?.(activeLink) : undefined}
                    editDisabled={drawerSaving || interactionLocked || validReconnection !== null || linkCreation !== null}
                    onReverse={canReverseLink ? () => void handleLinkReverse() : undefined}
                    reverseDisabled={reverseLinkDisabled} />
                ) : <>
                  <p className="map-editor-drawer-hint">
                    選択中のリンク：<strong>{activeLink.label}</strong>
                    {map.type === "KB" && `。削除すると対応するキットのリンク部品をパレットから再配置できます。`}
                  </p>
                  {reconnectionAllowed && <button type="button" disabled={drawerSaving || interactionLocked || validReconnection !== null || linkCreation !== null}
                    onClick={() => canvasFitRef.current?.editConnection?.(activeLink)}>接続を解除</button>}
                  {canReverseLink && <button type="button" disabled={reverseLinkDisabled}
                    onClick={() => void handleLinkReverse()}>向きを反転</button>}
                </>}
                {canEditLinkLabel || keepNameInput ? (
                  <>
                    <label htmlFor="map-editor-link-edit-label">
                      リンク名
                    </label>
                    <input
                      id="map-editor-link-edit-label"
                      type="text"
                      autoComplete="off"
                      value={linkLabel}
                      onChange={(event) => {
                        setLinkLabel(event.target.value);
                        setDrawerFeedback(null);
                      }}
                      disabled={drawerSaving || interactionLocked}
                      required
                    />
                  </>
                ) : toolbarZoom ? (
                  <p className="map-editor-drawer-hint">キット由来のリンク名：変更できません。</p>
                ) : (
                  <p className="link-label-fixed">
                    キット由来のリンク名：<strong>{activeLink.label}</strong>
                  </p>
                )}
                {!toolbarZoom && <>
                  <dl className="map-editor-link-endpoints">
                    <div>
                      <dt>接続元</dt>
                      <dd>{sourceLabel}</dd>
                    </div>
                    <div>
                      <dt>接続先</dt>
                      <dd>{targetLabel}</dd>
                    </div>
                  </dl>
                  <p className="map-editor-drawer-hint">
                    接続元・接続先を変えるには、キャンバス上でリンクの端をドラッグします。
                  </p>
                </>}
                <div className="map-editor-drawer-actions">
                  <button
                    type="button"
                    className="is-danger"
                    disabled={drawerSaving || interactionLocked}
                    onClick={() => void handleLinkDelete()}
                  >
                    {integrationKitLink ? "パレットに戻す" : "リンクを削除"}
                  </button>
                  {canEditLinkLabel && (
                    <button
                      type="submit"
                      disabled={
                        drawerSaving || interactionLocked || !linkLabel.trim()
                      }
                    >
                      {drawerSaving ? "保存中…" : "保存"}
                    </button>
                  )}
                </div>
              </form>
            )}

            {drawerFeedback && saveStatus !== "unverified" && (
              <p
                className={`map-editor-drawer-feedback is-${drawerFeedback.type}`}
                role={drawerFeedback.type === "error" ? "alert" : "status"}
                aria-live="polite"
              >
                {drawerFeedback.message}
              </p>
            )}
          </aside>
        )}
      </section>
    </main>
    </MapBoard>
  );
}

function kitFeedbackFreshnessText(freshness: KitFeedbackFreshness): string {
  switch (freshness) {
    case "current":
      return "前回の結果は最新です。";
    case "stale":
      return "前回の結果は古くなっています。";
    case "saving":
      return "保存中のため結果の新しさを確認できません。";
    case "unknown":
      return "マップの最新状態を確認できていません。";
  }
}

export type KitBuildFeedbackDisplayResult = {
  matched: boolean;
  concepts: { matched: number; total: number };
  relations: { matched: number; total: number };
  message?: string;
};

export function KitBuildFeedbackCheckButton({
  disabled,
  loading,
  label,
  loadingLabel = "確認中…",
  onClick,
  onActivate,
  ariaDescribedBy,
  buttonRef,
}: {
  disabled: boolean;
  loading: boolean;
  label: string;
  loadingLabel?: string;
  onClick: () => void;
  onActivate?: (button: HTMLButtonElement) => void;
  ariaDescribedBy?: string;
  buttonRef?: React.Ref<HTMLButtonElement>;
}) {
  return (
    <button
      type="button"
      className="kit-feedback-check-button"
      ref={buttonRef}
      aria-describedby={ariaDescribedBy}
      disabled={disabled}
      onClick={(event) => {
        onActivate?.(event.currentTarget);
        onClick();
      }}
    >
      {loading ? loadingLabel : label}
    </button>
  );
}

export function KitLinkFeedbackLegend({ mismatchLabel = "不一致" }: { mismatchLabel?: string } = {}) {
  return (
    <p className="kit-practice-link-legend" aria-label="関係判定の凡例">
      <span className="is-match">✓ 一致（緑）</span>
      <span className="is-mismatch">! {mismatchLabel}（赤）</span>
      <span>青い枠は選択中のリンクです。</span>
    </p>
  );
}

export function KitBuildFeedbackResultDisplay({
  result,
  freshness,
  relationsOnly = false,
  showSymbol = false,
}: {
  result: KitBuildFeedbackDisplayResult;
  freshness?: KitFeedbackFreshness;
  relationsOnly?: boolean;
  showSymbol?: boolean;
}) {
  return (
    <>
      <p className={`kit-feedback-result-heading ${result.matched ? "is-matched" : "is-unmatched"}`}>
        {showSymbol && <span className="kit-feedback-symbol" aria-hidden="true" />}
        {result.matched ? "一致" : "不一致"}
      </p>
      {result.message && !relationsOnly && <p>{uiText(result.message)}</p>}
      <p className="kit-feedback-counts">
        {!relationsOnly && `概念 ${result.concepts.matched}/${result.concepts.total}、`}関係{" "}
        {result.relations.matched}/{result.relations.total}
      </p>
      {freshness && (
        <p className={`kit-feedback-freshness is-${freshness}`}>
          {kitFeedbackFreshnessText(freshness)}
        </p>
      )}
    </>
  );
}

function MapPageFrame({
  children,
  isKBMap = false,
}: {
  children: React.ReactNode;
  isKBMap?: boolean;

}) {
  return (
    <main className="page map-page">
      <a className="back-link" href="/">
        ← 研究用システム
      </a>
      <header className="map-page-heading">
        <p className="eyebrow">
          {isKBMap
            ? "Kit-Buildの概念・リンクの再構成"
            : "概念マップ"}
        </p>
        <h1>{isKBMap ? "Kit-Build マップ" : "概念マップ"}</h1>
        <p className="description">
          {isKBMap
            ? "パレットから概念と関係語を配置し、リンクの端を概念につなぎます。"
            : "概念やリンクを追加・編集でき、リンクの接続先も変更できます。"}
        </p>
      </header>
      {children}
    </main>
  );
}

function KitPaletteHeading({ kind, total, visible, searching }: {
  kind: "concept" | "link";
  total: number;
  visible: number;
  searching: boolean;
}) {
  const concept = kind === "concept";
  const name = concept ? "概念パレット" : "リンクパレット";
  const count = searching ? `全${total}件中${visible}件を表示` : `全${total}件`;
  return (
    <h3 className="kit-group-title" aria-label={`${name}、${count}`}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6">
        {concept ? <rect x="2" y="2" width="14" height="14" rx="3" /> : (
          <>
            <circle cx="4" cy="12" r="2.5" />
            <circle cx="14" cy="6" r="2.5" />
            <path d="M6 11l6-4" />
          </>
        )}
      </svg>
      {concept ? "概念" : "関係語"}
      <span className="kit-group-count">{searching ? `${visible}/${total}` : total}</span>
    </h3>
  );
}

export function ConceptCanvas({
  mapId,
  mapType,
  allowMergeRelease = false,
  fitRef,
  concepts,
  displayLabelsByConceptId,
  links,
  practiceLinkResults,
  practiceLinkHints,
  kitFeedback,
  kitMismatchLabel = "不一致",
  kitDefinitionName,
  learnerPalette = false,
  kitConcepts,
  kitLinks,
  integrationKbReference,
  integrationDisplaySettings,
  integrationNodeColorMode = integrationDisplaySettings?.integrationNodeColorMode,
  alignIntegrationCanvas = false,
  deadlineLayout,
  readOnly,
  preserveAdaptiveLabelSizes = false,
  snapshotZoom,
  completedReview,
  showZoomControls = false,
  zoomControlsTarget,
  showMapContents = false,
  reserveReadOnlyConnectionArea = false,
  canEditConceptStructure,
  canEditLinkLabel,
  positionSaving,
  positionFeedback,
  onLabelSave,
  onConceptDelete,
  onLinkLabelSave,
  onLinkReconnect,
  onLinkDelete,
  onKitConceptDrop,
  onKitLinkCreate,
  onDragStart,
  onPositionSave,
  onLinkPositionSave,
  onMapConceptSelect,
  onMapLinkSelect,
  reconnectionDraft = null,
  practiceReconnectionDraft = null, onPracticeKitDraftsChange,
  learnerConnectionGestures = false,
  autoPlaceLinkLabels = false,
  selectedMapConceptId,
  selectedMapLinkId,
  selectedSbLinkId,
  selectedKitLinkId,
  onReconnectionStart,
  onReconnectionUpdate,
  onReconnectionCancel,
  linkCreation = null,
  onMapLinkCreate,
  onMapLinkCreationCancel,
  onKitLinkCreationCancel,
  onCancelOperation,
  highlightedConceptIds,
  highlightedLinkIds,
  historyConceptChangeKinds,
  historyLinkChangeKinds,
}: {
  mapId: string;
  mapType: MapResponse["type"];
  allowMergeRelease?: boolean;
  fitRef?: Ref<CanvasTools>;
  concepts: Concept[];
  displayLabelsByConceptId?: ReadonlyMap<string, string>;
  links: MapLink[];
  practiceLinkResults?: ReadonlyMap<string, boolean>;
  practiceLinkHints?: ReadonlyMap<string, KitLinkHint>;
  kitFeedback?: React.ReactNode;
  kitMismatchLabel?: string;
  kitDefinitionName: string | null;
  learnerPalette?: boolean;
  kitConcepts: KitConceptItem[];
  kitLinks: KitLinkItem[];
  integrationKbReference?: {
    sessionId: string;
    available: boolean;
    showLegacySb: boolean;
    skipped?: boolean;
  } | { snapshot: HistoricalMapSnapshot | null };
  integrationDisplaySettings?: IntegrationDisplaySettings;
  integrationNodeColorMode?: IntegrationNodeColorMode | null;
  alignIntegrationCanvas?: boolean;
  deadlineLayout?: DeadlineCanvasLayout;
  readOnly: boolean;
  preserveAdaptiveLabelSizes?: boolean;
  /** External zoom is reserved for read-only research snapshots. */
  snapshotZoom?: number;
  completedReview?: boolean;
  showZoomControls?: boolean;
  /** Undefined keeps the standalone canvas controls; null waits for the toolbar host. */
  zoomControlsTarget?: HTMLElement | null;
  showMapContents?: boolean;
  reserveReadOnlyConnectionArea?: boolean;
  highlightedConceptIds?: ReadonlySet<string>;
  highlightedLinkIds?: ReadonlySet<string>;
  historyConceptChangeKinds?: ReadonlyMap<
    string,
    "ADDED" | "REMOVED" | "CHANGED"
  >;
  historyLinkChangeKinds?: ReadonlyMap<string, "ADDED" | "REMOVED" | "CHANGED">;
  canEditConceptStructure: boolean;
  canEditLinkLabel: boolean;
  positionSaving: boolean;
  positionFeedback: PositionSaveFeedback | null;
  onLabelSave: (conceptId: string, label: string) => Promise<void>;
  onConceptDelete: (conceptId: string) => Promise<void>;
  onLinkLabelSave: (link: MapLink, label: string) => Promise<void>;
  onLinkReconnect: (
    link: MapLink,
    sourceConceptId: string,
    targetConceptId: string,
  ) => Promise<void>;
  onLinkDelete: (linkId: string) => Promise<void>;
  onKitConceptDrop: (
    kitConceptItemId: string,
    position: ConceptPosition,
  ) => Promise<void>;
  onKitLinkCreate: (
    mapId: string,
    kitLinkItemId: string,
    sourceConceptId: string,
    targetConceptId: string,
  ) => Promise<string | void>;
  onDragStart: () => void;
  onPositionSave: (
    conceptId: string,
    position: ConceptPosition,
    originalPosition: ConceptPosition,
  ) => Promise<ConceptPosition | null>;
  onLinkPositionSave?: (linkId: string, position: Point) => Promise<boolean>;
  onMapConceptSelect?: (concept: Concept) => void;
  onMapLinkSelect?: (link: MapLink) => void | false;
  reconnectionDraft?: ReconnectionDraft | null;
  practiceReconnectionDraft?: PracticeReconnectionDraft | null;
  onPracticeKitDraftsChange?: (drafts: readonly PracticeReconnectionConnector[]) => void;
  learnerConnectionGestures?: boolean;
  autoPlaceLinkLabels?: boolean;
  selectedMapConceptId?: string;
  selectedMapLinkId?: string | null;
  selectedSbLinkId?: string;
  selectedKitLinkId?: string;
  onReconnectionStart?: (link: MapLink, position: Point, automaticallyAdjusted?: boolean) => void;
  onReconnectionUpdate?: (connector: PracticeReconnectionConnector) => void | Promise<void>;
  onReconnectionCancel?: () => void;
  linkCreation?: { id: string; label: string } | null;
  onMapLinkCreate?: (
    sourceConceptId: string,
    targetConceptId: string,
    label: string,
  ) => Promise<string | void>;
  onMapLinkCreationCancel?: (id: string) => void;
  onKitLinkCreationCancel?: (id: string) => void;
  onCancelOperation?: (
    eventType: CancellableMapEventType,
    targetId?: string,
  ) => void;
}) {
  const kitOnly = mapType === "INTEGRATION" &&
    integrationDisplaySettings?.integrationKitDisplayMode === "kit_only";
  const [showKbReference, setShowKbReference] = useState(() =>
    !kitOnly && Boolean(integrationKbReference && "sessionId" in integrationKbReference),
  );
  const restoredView = deadlineLayout?.restore;
  const board = useMapBoard();
  const boardCanvas = !!board && zoomControlsTarget !== undefined;
  const backgroundPan = useBoardBackgroundPan(boardCanvas);
  const [localMaterialsOpen, setMaterialsOpen] = useState(restoredView?.materialsOpen ?? false);
  const [materialsSize, setMaterialsSize] = useState(restoredView?.materialsSize ?? 2);
  const materialsId = useId();
  const referenceButton = useRef<HTMLButtonElement>(null);
  const showLegacySb = integrationKbReference && "sessionId" in integrationKbReference && integrationKbReference.showLegacySb;
  const materialsOpen = boardCanvas ? board?.panel === "materials" : localMaterialsOpen;
  const canShowKbReference = !kitOnly && integrationKbReference &&
    (!("sessionId" in integrationKbReference) || integrationKbReference.available);
  const kbReferenceVisible = canShowKbReference && showKbReference;
  const alignIntegration = alignIntegrationCanvas && mapType === "INTEGRATION" && Boolean(integrationKbReference);
  const conceptDisplayLabelsById = useMemo(
    () => displayLabelsByConceptId ??
      (mapType === "INTEGRATION" ? buildDuplicateConceptDisplayLabels(concepts) : undefined),
    [displayLabelsByConceptId, mapType, concepts],
  );
  const edges = useMemo(
    () => mapLinksToEdges(links.filter(l => l.id !== (reconnectionDraft?.id ?? practiceReconnectionDraft?.id)), concepts, mapId),
    [concepts, links, mapId, practiceReconnectionDraft, reconnectionDraft],
  );
  const [contentHighlight, setContentHighlight] = useState<MapContentTarget | null>(null);
  if (contentHighlight && (!showMapContents ||
    !(contentHighlight.kind === "concept" ? concepts : edges).some(({ id }) => id === contentHighlight.id))) {
    setContentHighlight(null);
  }
  const contentsConcepts = useMemo(() => {
    if (!showMapContents) return null;
    const labels = displayLabelsByConceptId ?? buildDuplicateConceptDisplayLabels(concepts);
    return concepts.map(({ id, label }) => ({ id, label: labels.get(id) ?? label }));
  }, [concepts, displayLabelsByConceptId, showMapContents]);
  const conceptsById = useMemo(
    () => new Map(concepts.map((concept) => [concept.id, concept])),
    [concepts],
  );
  const [positionState, setPositionState] = useState(() => ({
    concepts,
    positions: new Map(
      concepts.map((concept) => [
        concept.id,
        { positionX: concept.positionX, positionY: concept.positionY },
      ]),
    ),
  }));
  const positions = useMemo(() =>
    positionState.concepts === concepts
      ? positionState.positions
      : new Map(concepts.map(concept => [
          concept.id, { positionX: concept.positionX, positionY: concept.positionY },
        ])),
    [positionState, concepts],
  );
  const [draggingConceptId, setDraggingConceptId] = useState<string | null>(
    null,
  );
  const [editingConceptId, setEditingConceptId] = useState<string | null>(null);
  const [editingLabel, setEditingLabel] = useState("");
  const [labelSaving, setLabelSaving] = useState(false);
  const [labelFeedback, setLabelFeedback] = useState<LabelEditFeedback | null>(
    null,
  );
  const [deletingConceptId, setDeletingConceptId] = useState<string | null>(
    null,
  );
  const [confirmingDeleteConceptId, setConfirmingDeleteConceptId] = useState<
    string | null
  >(null);
  const [deleteFeedback, setDeleteFeedback] =
    useState<ConceptDeleteFeedback | null>(null);
  const [localSelectedLinkId, setSelectedLinkId] = useState<string | null>(null);
  const selectedLinkId = selectedMapLinkId === undefined ? localSelectedLinkId : selectedMapLinkId;
  const [editingLinkLabel, setEditingLinkLabel] = useState("");
  const [linkLabelSaving, setLinkLabelSaving] = useState(false);
  const [linkLabelFeedback, setLinkLabelFeedback] =
    useState<LinkLabelEditFeedback | null>(null);
  const [reconnectSourceConceptId, setReconnectSourceConceptId] = useState("");
  const [reconnectTargetConceptId, setReconnectTargetConceptId] = useState("");
  const [reconnectingLinkId, setReconnectingLinkId] = useState<string | null>(
    null,
  );
  const [linkReconnectFeedback, setLinkReconnectFeedback] =
    useState<LinkReconnectFeedback | null>(null);
  const [deletingLinkId, setDeletingLinkId] = useState<string | null>(null);
  const canvasDeletion = useMapDeletion([mapId, concepts, links, selectedLinkId, canEditConceptStructure, canEditLinkLabel],
    readOnly || positionSaving || labelSaving || linkLabelSaving || reconnectingLinkId !== null ||
    deletingConceptId !== null || deletingLinkId !== null);
  function canvasDeletionContext() {
    const context = captureObservationContext("");
    return () => isObservationContextCurrent(context);
  }
  const [kitTemporaryConnectors, setKitTemporaryConnectors] = useState<
    TemporaryConnector[]
  >([]);
  const [mapTemporaryConnectorState, setMapTemporaryConnectorState] =
    useState<TemporaryConnector | null>(null);
  const savedLinkPositions = useMemo(() =>
    new Map(
      links.flatMap((link) =>
        typeof link.labelPositionX === "number" &&
        typeof link.labelPositionY === "number"
          ? [
              [
                link.id,
                { x: link.labelPositionX, y: link.labelPositionY },
              ] as const,
            ]
          : [],
      ),
    ), [links],
  );
  const [linkPositionState, setLinkPositionState] = useState(() => ({
    links,
    positions: savedLinkPositions,
  }));
  const linkConnectorPositions =
    linkPositionState.links === links
      ? linkPositionState.positions
      : savedLinkPositions;
  function setLinkConnectorPositions(
    update: (current: Map<string, Point>) => Map<string, Point>,
  ) {
    setLinkPositionState((current) => ({
      links,
      positions: update(
        current.links === links ? current.positions : savedLinkPositions,
      ),
    }));
  }
  const [kitConceptSavingId, setKitConceptSavingId] = useState<string | null>(
    null,
  );
  const [paletteFeedback, setPaletteFeedback] = useState<{
    type: "success" | "error" | "saving";
    message: string;
  } | null>(null);
  const [kitPartQuery, setKitPartQuery] = useState("");
  const paletteRef = useRef<HTMLElement>(null);
  const [paletteSearchSize, setPaletteSearchSize] = useState<{ width: number; height: number }>();
  const [connectionPreview, setConnectionPreview] = useState<{
    start: Point;
    current: Point;
    kind: "temporary" | "saved";
    id: string;
    endpoint: "source" | "target";
    hoveredConceptId?: string | null;
  } | null>(null);
  const canvasSectionRef = useRef<HTMLElement>(null);
  const canvasViewportRef = useRef<HTMLDivElement>(null);
  // The feedback is a separate overlay. Reserve scroll room in the palette
  // when the actual visible feedback crosses its lower rows.
  const paletteHasFeedback = Boolean(kitFeedback);
  useLayoutEffect(() => {
    if (!boardCanvas || mapType !== "KB" || !learnerPalette || !materialsOpen || !paletteHasFeedback) return;
    const canvas = canvasSectionRef.current;
    const palette = paletteRef.current;
    const groups = palette?.querySelector<HTMLElement>(".kit-palette-groups");
    const slot = palette?.closest<HTMLElement>(".canvas-palette-slot");
    const feedback = canvas?.querySelector<HTMLElement>(".kb-feedback-compact");
    const notices = feedback?.closest<HTMLElement>(".map-editor-page");
    if (!groups || !slot || !feedback || !notices) return;

    const updateClearance = () => {
      const list = groups.getBoundingClientRect();
      const visible = slot.getBoundingClientRect();
      const result = feedback.getBoundingClientRect();
      const column = notices.getBoundingClientRect();
      const top = Math.max(result.top, column.top);
      const bottom = Math.min(result.bottom, column.bottom);
      const overlaps = list.right > result.left && list.left < result.right &&
        Math.min(list.bottom, visible.bottom, bottom) > Math.max(list.top, visible.top, top);
      if (overlaps && getComputedStyle(groups).overflowY === "auto") {
        groups.style.setProperty("--kb-palette-clearance", `${Math.ceil(list.bottom - top + 4)}px`);
      } else {
        groups.style.removeProperty("--kb-palette-clearance");
      }
    };
    updateClearance();
    const observer = new ResizeObserver(updateClearance);
    for (const element of [slot, groups, feedback, notices]) observer.observe(element);
    window.addEventListener("resize", updateClearance);
    slot.addEventListener("scroll", updateClearance);
    notices.addEventListener("scroll", updateClearance);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updateClearance);
      slot.removeEventListener("scroll", updateClearance);
      notices.removeEventListener("scroll", updateClearance);
      groups.style.removeProperty("--kb-palette-clearance");
    };
  }, [boardCanvas, mapType, learnerPalette, materialsOpen, paletteHasFeedback]);
  const sbDrawerScroll = useRef<{ before: number; revealed: number } | null>(null);
  useLayoutEffect(() => {
    const viewport = canvasViewportRef.current;
    if (!viewport) return;
    if (!selectedSbLinkId) {
      const previous = sbDrawerScroll.current;
      sbDrawerScroll.current = null;
      if (previous && viewport.scrollLeft === previous.revealed) viewport.scrollLeft = previous.before;
      return;
    }
    const label = connectorElementsRef.current.get(selectedSbLinkId)?.querySelector(".link-connector-label");
    if (!label) return;
    const bounds = label.getBoundingClientRect();
    const frame = viewport.getBoundingClientRect();
    const left = frame.left + viewport.clientLeft;
    const right = left + viewport.clientWidth;
    const offset = bounds.right > right ? bounds.right - right : bounds.left < left ? bounds.left - left : 0;
    if (offset) {
      const previous = sbDrawerScroll.current;
      const before = previous && viewport.scrollLeft === previous.revealed ? previous.before : viewport.scrollLeft;
      viewport.scrollLeft += offset;
      sbDrawerScroll.current = { before, revealed: viewport.scrollLeft };
    }
  }, [selectedSbLinkId]);
  const canvasRef = useRef<HTMLDivElement>(null);
  useAdaptiveConceptLabelSizes(canvasRef, concepts, conceptDisplayLabelsById, readOnly, preserveAdaptiveLabelSizes || (readOnly && positionSaving));
  const [canvasZoom, setCanvasZoom] = useState(restoredView?.zoom ?? 1);
  const usesSnapshotFit = readOnly && snapshotZoom !== undefined;
  const arrowMarkerId = `concept-arrow-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [canvasViewportSize, setCanvasViewportSize] = useState(restoredView?.viewport ?? { width: 960, height: 0 });
  const [compactConnectorError, setCompactConnectorError] = useState(false);

  useImperativeHandle(deadlineLayout?.capture, () => () => {
    const section = canvasSectionRef.current;
    const viewport = canvasViewportRef.current;
    if (!section || !viewport || !alignIntegration) return null;
    return {
      mapId, zoom: canvasZoom, materialsOpen, materialsSize, viewport: canvasViewportSize,
      scrollLeft: viewport.scrollLeft, scrollTop: viewport.scrollTop,
      height: section.style.getPropertyValue("--integration-unlocked-height"),
      guidanceHeight: section.style.getPropertyValue("--integration-unlocked-guidance-height"),
    };
  });

  useLayoutEffect(() => {
    const section = canvasSectionRef.current;
    if (!restoredView || !section) return;
    section.style.setProperty("--integration-unlocked-height", restoredView.height);
    section.style.setProperty("--integration-unlocked-guidance-height", restoredView.guidanceHeight);
    canvasViewportRef.current?.scrollTo(restoredView.scrollLeft, restoredView.scrollTop);
  }, [restoredView]);

  const nodeElementsRef = useRef(new Map<string, HTMLElement>());
  const [nodeSizes, setNodeSizes] = useState(new Map<string, NodeSize>());
  const geometryByEdge = useMemo(() => {
    const parallels = new Map<string, LinkEdge[]>();
    for (const edge of edges) {
      const key = JSON.stringify([edge.source, edge.target]);
      const group = parallels.get(key);
      if (group) group.push(edge);
      else parallels.set(key, [edge]);
    }
    const result = new Map<string, EdgeGeometry | null>();
    for (const group of parallels.values()) {
      group.forEach((edge, index) => {
        const offset = (index - (group.length - 1) / 2) * 24;
        result.set(edge.id, getEdgeGeometry(edge, offset, positions, nodeSizes));
      });
    }
    return result;
  }, [edges, positions, nodeSizes]);
  // Saved connectors mount only after the node measurements produce geometry.
  // Observe that transition as well as changes to the graph itself.
  const renderedSavedConnectorIds = autoPlaceLinkLabels ? edges.filter(edge => geometryByEdge.get(edge.id)).map(edge => edge.id).join(",") : "";
  const connectorElementsRef = useRef(new Map<string, HTMLElement>());
  const [connectorSizes, setConnectorSizes] = useState(
    new Map<string, NodeSize>(),
  );
  const deletingConceptRef = useRef<string | null>(null);
  const selectedLink = links.find((link) => link.id === selectedLinkId) ?? null;
  const selectedSourceConcept = selectedLink
    ? concepts.find((concept) => concept.id === selectedLink.sourceConceptId)
    : undefined;
  const selectedTargetConcept = selectedLink
    ? concepts.find((concept) => concept.id === selectedLink.targetConceptId)
    : undefined;
  const activeDragRef = useRef<{
    conceptId: string;
    pointerId: number;
    offsetX: number;
    offsetY: number;
    originalPosition: ConceptPosition;
    boardSample?: DragPointerSample<ConceptPosition>;
    editorStart?: Point;
  } | null>(null);
  const activeConnectionRef = useRef<{
    kind: "temporary" | "saved";
    id: string;
    endpoint: "source" | "target";
    pointerId: number;
    start: Point;
  } | null>(null);
  const activeConnectorDragRef = useRef<{
    kind: "temporary" | "saved";
    id: string;
    pointerId: number;
    offsetX: number;
    offsetY: number;
    startClientX: number;
    startClientY: number;
    originalPosition: Point;
    originalStoredPosition?: Point;
    moved: boolean;
    boardSample?: DragPointerSample<Point>;
  } | null>(null);
  const [draggingConnector, setDraggingConnector] = useState(false);
  const suppressConnectorClickRef = useRef(false);
  const cancelPendingLinkClick = useRef<(() => void) | null>(null);
  const connectorDragCleanupRef = useRef<(() => void) | null>(null);
  const narrowTouchActionRef = useRef<{ key: string; pointerId: number; x: number; y: number } | null>(null);
  const handledNarrowTouch = useRef<string | null>(null);
  const touchPaletteDragRef = useRef<{
    pointerId: number;
    part: KitPalettePart;
  } | null>(null);
  const mapTemporaryConnector = linkCreation
    ? mapTemporaryConnectorState?.id === linkCreation.id
      ? { ...mapTemporaryConnectorState, label: linkCreation.label }
      : {
          id: linkCreation.id,
          kind: "map" as const,
          kitLinkItemId: null,
          label: linkCreation.label,
          position: { x: 480, y: 280 },
          sourceConceptId: null,
          targetConceptId: null,
          saving: false,
          error: null,
        }
    : null;
  const creationConnectors = mapTemporaryConnector
    ? [...kitTemporaryConnectors, mapTemporaryConnector]
    : kitTemporaryConnectors;
  useEffect(() => {
    onPracticeKitDraftsChange?.(kitTemporaryConnectors);
  }, [kitTemporaryConnectors, onPracticeKitDraftsChange]);
  const activeReconnectionDraft = reconnectionDraft ?? practiceReconnectionDraft;
  const editingKitLinkId = mapType === "KB" ? activeReconnectionDraft?.id ?? selectedKitLinkId : undefined;
  const previousKitLinkId = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const previous = previousKitLinkId.current;
    previousKitLinkId.current = editingKitLinkId;
    // Closing the drawer or removing the cancel button can leave focus on body.
    if (!previous || editingKitLinkId || document.activeElement !== document.body) return;
    connectorElementsRef.current.get(previous)?.querySelector<HTMLButtonElement>(".link-connector-label")
      ?.focus({ preventScroll: true });
  }, [editingKitLinkId]);
  const temporaryConnectors = activeReconnectionDraft ? [...creationConnectors, activeReconnectionDraft] : creationConnectors;
  // Reveal drafts on the narrow full-screen board without moving their map coordinates.
  // At high browser zoom a new relation can start behind the notices or view controls.
  const revealDraftRef = useRef<{ id: string; zoom: number; width: number; height: number; retry: boolean } | null>(null);
  const latestKitDraftId = kitTemporaryConnectors.at(-1)?.id;
  const latestAnyDraftId = temporaryConnectors.at(-1)?.id;
  const mapDraftId = mapTemporaryConnector?.id;
  useLayoutEffect(() => {
    const viewport = canvasViewportRef.current;
    const root = viewport?.closest(".learner-board");
    const extreme = !!root && root.clientWidth <= 270;
    const revealMapDraft = mapDraftId !== undefined && latestAnyDraftId === mapDraftId;
    const trackViewport = extreme || revealMapDraft;
    const latestDraftId = trackViewport ? latestAnyDraftId : latestKitDraftId;
    const width = trackViewport ? root?.clientWidth ?? 0 : 0;
    const height = trackViewport ? root?.clientHeight ?? 0 : 0;
    // Do not adjust the view while a pointer gesture is in progress.
    if (trackViewport && (draggingConceptId !== null || draggingConnector || connectionPreview)) return;
    if (!boardCanvas || readOnly || !latestDraftId || !viewport || !root ||
        root.clientWidth > (revealMapDraft ? 760 : 720)) {
      revealDraftRef.current = null;
      return;
    }
    const previous = revealDraftRef.current;
    if (previous?.id === latestDraftId && previous.zoom === canvasZoom && previous.width === width && previous.height === height &&
        !(previous.retry && (extreme ? !board?.panel : !materialsOpen))) return;
    revealDraftRef.current = { id: latestDraftId, zoom: canvasZoom, width, height, retry: false };
    const connector = connectorElementsRef.current.get(latestDraftId);
    if (!connector) return;
    const controls = [...connector.querySelectorAll<HTMLElement>(
      ".link-connector-handle, .link-connector-label, .temporary-connector-cancel",
    )];
    if (!controls.length) return;
    const controlBounds = controls.map((control) => control.getBoundingClientRect());
    // Keep the circle and arrow fully visible in the newly covered width range.
    // Retain the small central hit area used in the tightest layouts.
    const showEntireEndpoints = revealMapDraft && !extreme;
    const bounds = controlBounds.map((rect, index) => {
      if (showEntireEndpoints && controls[index].classList.contains("link-connector-handle")) {
        return rect;
      }
      const halfWidth = Math.min(4, rect.width / 4);
      const halfHeight = Math.min(4, rect.height / 4);
      return new DOMRect(rect.x + rect.width / 2 - halfWidth,
        rect.y + rect.height / 2 - halfHeight, halfWidth * 2, halfHeight * 2);
    });
    const view = viewport.getBoundingClientRect();
    const left = view.left + viewport.clientLeft + 2;
    const top = view.top + viewport.clientTop + 2;
    const right = left + viewport.clientWidth - 4;
    const bottom = top + viewport.clientHeight - 4;
    const obstacles = [...root.querySelectorAll<HTMLElement>(
      ".map-editor-title,.tutorial-map-heading,.map-editor-header-actions,.board-tools," +
      ".learner-map-view-actions,.tutorial-task-progress,.map-editor-drawer,.board-legend," +
      ".map-editor-supplement-grid,.integration-materials,.canvas-palette-slot," +
      ".tutorial-kit-feedback,.map-editor-unconnected-link-warning,.board-steps," +
      ".canvas-connection-area:has(p),.map-editor-link-creation-status,.canvas-feedback," +
      ".map-editor-inline-feedback,.map-editor-deadline-notices,.map-editor-submit-feedback" +
      (root.clientWidth <= 365 ? ",.map-editor-submit-button" : ""),
    )].filter((element) => {
      if (viewport.contains(element)) return false;
      const style = getComputedStyle(element);
      return style.display !== "none" && style.visibility !== "hidden" &&
        style.pointerEvents !== "none" && element.getClientRects().length > 0;
    }).map((element) => element.getBoundingClientRect());
    const fits = (dx: number, dy: number) => bounds.every((rect) =>
      rect.left - dx >= left && rect.right - dx <= right &&
      rect.top - dy >= top && rect.bottom - dy <= bottom &&
      obstacles.every((obstacle) => rect.right - dx <= obstacle.left ||
        rect.left - dx >= obstacle.right || rect.bottom - dy <= obstacle.top ||
        rect.top - dy >= obstacle.bottom),
    );
    const actuallyReachable = controls.every((control, index) => {
      const rect = controlBounds[index];
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return hit !== null && control.contains(hit);
    });
    if (actuallyReachable && (!showEntireEndpoints || fits(0, 0))) return;
    const minX = -viewport.scrollLeft;
    const maxX = viewport.scrollWidth - viewport.clientWidth - viewport.scrollLeft;
    const minY = -viewport.scrollTop;
    const maxY = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    const axis = (min: number, max: number) => {
      const values = new Set([min, max, 0]);
      // Search only translations that can bring the connector into the viewport.
      for (let value = Math.ceil(min / 8) * 8; value <= max; value += 8) values.add(value);
      return [...values].filter((value) => value >= min && value <= max);
    };
    const xs = axis(Math.max(minX, Math.max(...bounds.map((r) => r.right - right))),
      Math.min(maxX, Math.min(...bounds.map((r) => r.left - left))));
    const ys = axis(Math.max(minY, Math.max(...bounds.map((r) => r.bottom - bottom))),
      Math.min(maxY, Math.min(...bounds.map((r) => r.top - top))));
    let best: { dx: number; dy: number; distance: number } | null = null;
    for (const dx of xs) for (const dy of ys) {
      const distance = dx * dx + dy * dy;
      if ((!best || distance < best.distance) && fits(dx, dy) && (dx || dy)) {
        best = { dx, dy, distance };
      }
    }
    if (best) {
      viewport.scrollBy({ left: best.dx, top: best.dy, behavior: "instant" });
      return;
    }
    // At fit scale the open material panel can cover the entire available scroll range.
    if ((materialsOpen && board?.panel === "materials") || (extreme && board?.panel === "tasks")) {
      revealDraftRef.current.retry = true;
      board.toggle(board.panel);
    }
  }, [boardCanvas, readOnly, latestKitDraftId, latestAnyDraftId, mapDraftId, canvasZoom, materialsOpen, board, canvasViewportSize.width, canvasViewportSize.height, draggingConceptId, draggingConnector, connectionPreview]);
  const automaticLinkCenters = useLinkLabelPlacement({
    mapId, enabled: autoPlaceLinkLabels,
    paused: readOnly || positionSaving || draggingConceptId !== null || draggingConnector ||
      connectionPreview !== null || temporaryConnectors.length > 0,
    concepts, edges, positions, nodeSizes, connectorSizes,
    fixedPositions: linkConnectorPositions, geometry: geometryByEdge,
  });
  const pendingConnectors = temporaryConnectors.filter(
    (connector) => !connector.sourceConceptId || !connector.targetConceptId,
  );
  useEffect(
    () => () => {
    connectorDragCleanupRef.current?.();
    activeConnectorDragRef.current = null;
    cancelPendingLinkClick.current?.();
    },
    [],
  );

  useEffect(() => {
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === canvasViewportRef.current) {
          const width = Math.ceil(entry.contentRect.width);
          const height = entry.target.clientHeight;
          setCanvasViewportSize((previous) =>
            previous.width === width && previous.height === height ? previous : { width, height },
          );
          const root = entry.target.closest(".learner-board");
          setCompactConnectorError(!!root && root.clientWidth <= 270);
        }
      }

      setNodeSizes((current) => {
        let next = current;
        if (autoPlaceLinkLabels) {
          for (const id of current.keys()) {
            if (nodeElementsRef.current.has(id)) continue;
            if (next === current) next = new Map(current);
            next.delete(id);
          }
        }
        for (const entry of entries) {
          const element = entry.target as HTMLElement;
          if (element === canvasViewportRef.current) continue;

          const conceptId = element.dataset.conceptId;
          if (!conceptId || (autoPlaceLinkLabels && nodeElementsRef.current.get(conceptId) !== element)) continue;

          // SVG paths and node positions share unzoomed canvas coordinates.
          const bounds = entry.borderBoxSize[0];
          const size = {
            width: bounds?.inlineSize ?? element.offsetWidth,
            height: bounds?.blockSize ?? element.offsetHeight,
          };
          const previous = next.get(conceptId);
          if (
            previous?.width === size.width &&
            previous.height === size.height
          ) {
            continue;
          }

          if (next === current) next = new Map(current);
          next.set(conceptId, size);
        }

        return next;
      });
    });

    const viewport = canvasViewportRef.current;
    if (viewport) observer.observe(viewport);
    nodeElementsRef.current.forEach((element) => observer.observe(element, { box: "border-box" }));
    return () => observer.disconnect();
  }, [concepts, autoPlaceLinkLabels]);

  useEffect(() => {
    const observer = new ResizeObserver((entries) => {
      setConnectorSizes((current) => {
        let next = current;
        if (autoPlaceLinkLabels) {
          for (const id of current.keys()) {
            if (connectorElementsRef.current.has(id)) continue;
            if (next === current) next = new Map(current);
            next.delete(id);
          }
        }
        for (const entry of entries) {
          const element = entry.target as HTMLElement;
          const id = element.dataset.connectorId;
          if (!id || (autoPlaceLinkLabels && connectorElementsRef.current.get(id) !== element)) continue;
          const measured = autoPlaceLinkLabels ? entry.borderBoxSize[0] : undefined;
          const size = {
            width: measured?.inlineSize ?? element.offsetWidth,
            height: measured?.blockSize ?? element.offsetHeight,
          };
          const previous = next.get(id);
          if (previous?.width === size.width && previous.height === size.height)
            continue;
          if (next === current) next = new Map(current);
          next.set(id, size);
        }
        return next;
      });
    });
    connectorElementsRef.current.forEach((element) =>
      observer.observe(element, autoPlaceLinkLabels ? { box: "border-box" } : undefined),
    );
    return () => observer.disconnect();
  }, [links, kitTemporaryConnectors, mapTemporaryConnectorState, linkCreation, reconnectionDraft, practiceReconnectionDraft, autoPlaceLinkLabels, renderedSavedConnectorIds]);

  useEffect(() => {
    const section = canvasSectionRef.current;
    if (!alignIntegration || !section) return;

    // While locked, the reference maps may be replaced by a shorter kit list.
    // Keep the last unlocked layout without changing which contents are available.
    const desktop = window.matchMedia("(width > 720px)");
    const viewport = canvasViewportRef.current;
    const controls = section.querySelector(":scope > .concept-canvas-view-controls");
    const observer = new ResizeObserver(() => {
      if (!desktop.matches || section.dataset.editorLocked === "true") return;
      const frame = section.getBoundingClientRect();
      const guidanceHeight = (zoomControlsTarget !== undefined ? viewport : controls)?.getBoundingClientRect().top ?? frame.top;
      const guidanceOffset = guidanceHeight - frame.top;
      section.style.setProperty("--integration-unlocked-height", frame.height + "px");
      section.style.setProperty("--integration-unlocked-guidance-height", guidanceOffset + "px");
    });
    observer.observe(section, { box: "border-box" });
    if (viewport) observer.observe(viewport, { box: "border-box" });
    return () => observer.disconnect();
  }, [alignIntegration, zoomControlsTarget]);

  const canvasWidth = Math.max(
    960,
    // The completed snapshot should not grow a blank margin when its viewport widens.
    completedReview && usesSnapshotFit ? 0 : canvasViewportSize.width,
    ...concepts.map((concept) => {
      const position = positions.get(concept.id) ?? concept;
      return (
        position.positionX + (nodeSizes.get(concept.id)?.width ?? 190) + 120
      );
    }),
    ...temporaryConnectors.map((connector) => connector.position.x + 140),
    ...Array.from(
      linkConnectorPositions,
      ([id, position]) =>
        position.x + Math.max(140, (connectorSizes.get(id)?.width ?? 190) / 2 + 32),
    ),
  );

  const canvasHeight = Math.max(
    560,
    ...concepts.map((concept) => {
      const position = positions.get(concept.id) ?? {
        positionX: concept.positionX,
        positionY: concept.positionY,
      };
      return (
        position.positionY + (nodeSizes.get(concept.id)?.height ?? 150) + 100
      );
    }),
    ...temporaryConnectors.map((connector) => connector.position.y + 100),
    ...Array.from(
      linkConnectorPositions.values(),
      (position) => position.y + 100,
    ),
  );

  // Convert the scrollport from screen pixels without changing the fit bounds.
  // Integration keeps the same surface policy during temporary editing locks.
  const fillViewport = boardCanvas || alignIntegration || (mapType === "KB" && !readOnly);
  const surfaceWidth = fillViewport
    ? Math.max(canvasWidth, Math.ceil(canvasViewportSize.width / canvasZoom))
    : canvasWidth;
  const surfaceHeight = fillViewport
    ? Math.max(canvasHeight, Math.ceil(canvasViewportSize.height / canvasZoom))
    : canvasHeight;

  useLayoutEffect(() => {
    const viewport = canvasViewportRef.current;
    const canvas = canvasRef.current;
    if (!readOnly || snapshotZoom === undefined || !viewport || !canvas) return;
    const relativeZoom = snapshotZoom;

    const fitReference = () => {
      const frame = viewport.getBoundingClientRect();
      const border = getComputedStyle(viewport);
      // Zooming in may add scrollbars. The 100% baseline uses the full inner frame.
      const width =
        frame.width - parseFloat(border.borderLeftWidth) - parseFloat(border.borderRightWidth);
      const height =
        frame.height - parseFloat(border.borderTopWidth) - parseFloat(border.borderBottomWidth);
      const canvasBounds = canvas.getBoundingClientRect();
      if (width <= 0 || height <= 0 || canvasBounds.width <= 0) return;

      // Labels without saved positions still contribute their rendered bounds.
      const renderedScale = canvasBounds.width / canvasWidth;
      const elements = canvas.querySelectorAll(".concept-node, .link-connector, .concept-edge-path");
      const crop = completedReview && elements.length > 0;
      let left = crop ? Infinity : 0;
      let top = crop ? Infinity : 0;
      let right = crop ? -Infinity : canvasWidth;
      let bottom = crop ? -Infinity : canvasHeight;
      for (const element of elements) {
        const bounds = element.getBoundingClientRect();
        left = Math.min(left, (bounds.left - canvasBounds.left) / renderedScale);
        top = Math.min(top, (bounds.top - canvasBounds.top) / renderedScale);
        right = Math.max(right, (bounds.right - canvasBounds.left) / renderedScale);
        bottom = Math.max(bottom, (bounds.bottom - canvasBounds.top) / renderedScale);
      }
      // Round outwards to absorb subpixel noise when measuring a transformed snapshot.
      if (completedReview) {
        left = Math.floor(left + 0.001);
        top = Math.floor(top + 0.001);
        right = Math.ceil(right - 0.001);
        bottom = Math.ceil(bottom - 0.001);
      }
      const inset = completedReview ? 14 : 4;
      const fitWidth = right - left + 2 * inset;
      const fitHeight = bottom - top + 2 * inset;
      const zoom = Math.min(completedReview ? 1.5 : 1, width / fitWidth, height / fitHeight) * relativeZoom;
      let x = inset - left;
      let y = inset - top;
      if (completedReview) {
        // Size the scrollable region separately. Scaling the artwork must not
        // trigger another layout of the labels observed by ResizeObserver.
        viewport.style.setProperty("--review-width", fitWidth * zoom + "px");
        viewport.style.setProperty("--review-height", fitHeight * zoom + "px");
        x += Math.max(0, width / zoom - fitWidth) / 2;
        y += Math.max(0, height / zoom - fitHeight) / 2;
      }
      canvas.style.setProperty("--reference-fit-x", x + "px");
      canvas.style.setProperty("--reference-fit-y", y + "px");
      canvas.style.setProperty("--reference-fit-zoom", String(zoom));
      if (relativeZoom === 1) viewport.scrollTo(0, 0);
    };
    fitReference();
    // Apply the new scale before paint when the reference columns reflow.
    const observer = new ResizeObserver(fitReference);
    observer.observe(viewport, { box: "border-box" });
    return () => observer.disconnect();
  }, [
    canvasHeight,
    canvasWidth,
    concepts,
    connectorSizes,
    links,
    nodeSizes,
    positionState,
    readOnly,
    snapshotZoom,
    completedReview,
  ]);

  const supportsKitPalette = mapType === "KB" || mapType === "INTEGRATION";
  function updateKitPartQuery(query: string) {
    if (!query.trim()) setPaletteSearchSize(undefined);
    setKitPartQuery(query);
  }

  const sizingSearch = learnerPalette && supportsKitPalette && Boolean(kitDefinitionName) &&
    !kbReferenceVisible && Boolean(kitPartQuery.trim());
  // Let the existing keyed lists take their unfiltered height before paint, once
  // per layout. Never invalidate the measurement in response to our own height.
  useLayoutEffect(() => {
    const palette = paletteRef.current;
    if (!sizingSearch || !palette) return;
    const viewportHeight = window.innerHeight;
    const checkLayout = () => {
      const { width, height } = palette.getBoundingClientRect();
      if (!width) return;
      if (!paletteSearchSize) setPaletteSearchSize({ width, height });
      else if (width !== paletteSearchSize.width) {
        setPaletteSearchSize(undefined);
      }
    };
    if (!paletteSearchSize) checkLayout();
    const observer = new ResizeObserver(checkLayout);
    observer.observe(palette, { box: "border-box" });
    const checkHeightLimit = () => {
      if (window.innerHeight !== viewportHeight) setPaletteSearchSize(undefined);
    };
    window.addEventListener("resize", checkHeightLimit);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", checkHeightLimit);
    };
  }, [sizingSearch, paletteSearchSize]);

  const normalizedKitPartQuery = sizingSearch && !paletteSearchSize ? "" : kitPartQuery.trim().toLowerCase();
  const visibleKitConcepts = normalizedKitPartQuery
    ? kitConcepts.filter((item) =>
        item.label.toLowerCase().includes(normalizedKitPartQuery),
      )
    : kitConcepts;
  const visibleKitLinks = normalizedKitPartQuery
    ? kitLinks.filter((item) =>
        item.label.toLowerCase().includes(normalizedKitPartQuery),
      )
    : kitLinks;
  const usesMapEditorDrawers =
    mapType === "PRIOR" || mapType === "KB" || mapType === "INTEGRATION" ||
    (mapType === "GOAL" && onMapConceptSelect !== undefined);
  useDismissMapEditor(!readOnly && !usesMapEditorDrawers && !labelSaving && !linkLabelSaving &&
    !positionSaving && !reconnectingLinkId && !confirmingDeleteConceptId
    ? editingConceptId ?? localSelectedLinkId ?? undefined : undefined, () => {
    const concept = concepts.find(({ id }) => id === editingConceptId);
    const link = links.find(({ id }) => id === localSelectedLinkId);
    if (!confirmDiscardPartName(concept?.label ?? link?.label,
      concept ? editingLabel : editingLinkLabel)) return false;
    setEditingConceptId(null);
    setEditingLabel("");
    setSelectedLinkId(null);
    setEditingLinkLabel("");
    return true;
  });
  const canMoveConnector = mapType !== "GOAL" || !!onLinkPositionSave;
  const canOpenConceptDrawer =
    usesMapEditorDrawers &&
    !readOnly &&
    onMapConceptSelect !== undefined;

  function clientToCanvasPoint(clientX: number, clientY: number): Point | null {
    const bounds = canvasRef.current?.getBoundingClientRect();
    if (!bounds) return null;
    return {
      x: Math.max(
        0,
        Math.round(
          (clientX - bounds.left) *
            (canvasRef.current!.offsetWidth / bounds.width),
        ),
      ),
      y: Math.max(
        0,
        Math.round(
          (clientY - bounds.top) *
            (canvasRef.current!.offsetHeight / bounds.height),
        ),
      ),
    };
  }

  function canvasPointerFrame(): CanvasPointerFrame | null {
    const canvas = canvasRef.current;
    const bounds = canvas?.getBoundingClientRect();
    if (!canvas || !bounds?.width || !bounds.height) return null;
    return {
      left: bounds.left,
      top: bounds.top,
      scaleX: canvas.offsetWidth / bounds.width,
      scaleY: canvas.offsetHeight / bounds.height,
    };
  }

  function conceptAtPoint(clientX: number, clientY: number) {
    const element = document.elementFromPoint(clientX, clientY);
    const elementConceptId =
      element instanceof Element
        ? element.closest<HTMLElement>("[data-concept-id]")?.dataset.conceptId
        : undefined;
    if (elementConceptId) return elementConceptId;

    const point = clientToCanvasPoint(clientX, clientY);
    if (!point) return null;
    return (
      concepts.find((concept) => {
        const position = positions.get(concept.id) ?? concept;
        const size = nodeSizes.get(concept.id);
        return (
          size !== undefined &&
          point.x >= position.positionX &&
          point.x <= position.positionX + size.width &&
          point.y >= position.positionY &&
          point.y <= position.positionY + size.height
        );
      })?.id ?? null
    );
  }

  function updateTemporaryConnector(
    id: string,
    update: (connector: TemporaryConnector) => TemporaryConnector,
  ) {
    const connector = temporaryConnectors.find((item) => item.id === id);
    if (!connector) return;
    if (connector.kind === "kit") {
      setKitTemporaryConnectors((current) =>
        current.map((item) => (item.id === id ? update(item) : item)),
      );
    } else {
      setMapTemporaryConnectorState((current) =>
        update(current?.id === id ? current : connector),
      );
    }
  }

  async function dropKitPart(part: KitPalettePart, point: Point) {
    if (readOnly || !supportsKitPalette) return;
    setPaletteFeedback(null);

    if (part.kind === "concept") {
      const item = kitConcepts.find(
        (candidate) => candidate.kitConceptItemId === part.itemId,
      );
      if (!item || item.imported || kitConceptSavingId !== null) return;

      const position = {
        positionX: Math.max(0, point.x - 95),
        positionY: Math.max(0, point.y - 44),
      };
      setKitConceptSavingId(item.kitConceptItemId);
      setPaletteFeedback({
        type: "saving",
        message: `「${item.label}」を配置中…`,
      });
      try {
        await onKitConceptDrop(item.kitConceptItemId, position);
        setPaletteFeedback({
          type: "success",
          message: `「${item.label}」を配置しました。`,
        });
      } catch (error) {
        setPaletteFeedback({
          type: "error",
          message:
            error instanceof Error
              ? error.message
              : mapType === "INTEGRATION" ? "キットの概念を取り込めませんでした。" : "キットの概念を配置できませんでした。",
        });
      } finally {
        setKitConceptSavingId(null);
      }
      return;
    }

    const item = kitLinks.find(
      (candidate) => candidate.kitLinkItemId === part.itemId,
    );
    if (!item || item.used) return;
    setKitTemporaryConnectors((current) => {
      const existing = current.find(
        (connector) => connector.kitLinkItemId === item.kitLinkItemId,
      );
      if (existing) {
        return current.map((connector) =>
          connector.id === existing.id
            ? { ...connector, position: point, error: null }
            : connector,
        );
      }
      return [
        ...current,
        {
          id: `temporary-${item.kitLinkItemId}`,
          kind: "kit",
          kitLinkItemId: item.kitLinkItemId,
          label: item.label,
          position: point,
          sourceConceptId: null,
          targetConceptId: null,
          saving: false,
          error: null,
        },
      ];
    });
    setPaletteFeedback(null);
  }

  function handleCanvasDragOver(event: ReactDragEvent<HTMLDivElement>) {
    if (readOnly || !event.dataTransfer.types.includes(KIT_PALETTE_MIME)) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }

  function handleCanvasDrop(event: ReactDragEvent<HTMLDivElement>) {
    if (readOnly) return;
    event.preventDefault();
    const point = clientToCanvasPoint(event.clientX, event.clientY);
    if (!point) return;
    try {
      const part = JSON.parse(
        event.dataTransfer.getData(KIT_PALETTE_MIME),
      ) as KitPalettePart;
      if (
        (part.kind === "concept" || part.kind === "link") &&
        typeof part.itemId === "string" &&
        typeof part.label === "string"
      ) {
        void dropKitPart(part, point);
      }
    } catch {
      setPaletteFeedback({
        type: "error",
        message: "キット部品を読み取れませんでした。もう一度ドラッグしてください。",
      });
    }
  }

  function beginConnection(
    event: ReactPointerEvent<HTMLButtonElement>,
    kind: "temporary" | "saved",
    id: string,
    endpoint: "source" | "target",
    start: Point,
  ) {
    if (readOnly || (kind === "saved" && activeReconnectionDraft) || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const handleBounds = event.currentTarget.getBoundingClientRect();
    const handleCenter =
      clientToCanvasPoint(
        handleBounds.left + handleBounds.width / 2,
        handleBounds.top + handleBounds.height / 2,
      ) ?? start;
    const connection = {
      kind,
      id,
      endpoint,
      pointerId: event.pointerId,
      start: handleCenter,
    } as const;
    activeConnectionRef.current = connection;
    setConnectionPreview({
      start: handleCenter,
      current: handleCenter,
      kind,
      id,
      endpoint,
    });

    const handleMove = (pointerEvent: PointerEvent) => {
      if (pointerEvent.pointerId !== connection.pointerId) return;
      const point = clientToCanvasPoint(
        pointerEvent.clientX,
        pointerEvent.clientY,
      );
      if (point)
        setConnectionPreview({
          start: connection.start,
          current: point,
          kind: connection.kind,
          id: connection.id,
          endpoint: connection.endpoint,
          hoveredConceptId: conceptAtPoint(
            pointerEvent.clientX,
            pointerEvent.clientY,
          ),
        });
    };
    const finish = (pointerEvent: PointerEvent) => {
      if (pointerEvent.pointerId !== connection.pointerId) return;
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", handleKeyDown);
      if (activeConnectionRef.current === connection) {
        activeConnectionRef.current = null;
        setConnectionPreview(null);
        void finishConnectionAt(
          connection,
          pointerEvent.clientX,
          pointerEvent.clientY,
        );
      }
    };
    const cancel = (pointerEvent: PointerEvent) => {
      if (pointerEvent.pointerId !== connection.pointerId) return;
      cancelConnection();
    };
    const handleKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== "Escape") return;
      keyEvent.preventDefault();
      cancelConnection();
    };
    const cancelConnection = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", handleKeyDown);
      activeConnectionRef.current = null;
      setConnectionPreview(null);
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", handleKeyDown);
  }

  async function finishConnectionAt(
    connection: NonNullable<typeof activeConnectionRef.current>,
    clientX: number,
    clientY: number,
  ) {
    if (readOnly) return;
    const conceptId = conceptAtPoint(clientX, clientY);
    if (!conceptId || !conceptsById.has(conceptId)) return;

    if (connection.kind === "saved") {
      const link = links.find((candidate) => candidate.id === connection.id);
      if (!link) return;
      const sourceConceptId =
        connection.endpoint === "source" ? conceptId : link.sourceConceptId;
      const targetConceptId =
        connection.endpoint === "target" ? conceptId : link.targetConceptId;
      if (
        sourceConceptId === link.sourceConceptId &&
        targetConceptId === link.targetConceptId
      ) {
        return;
      }
      if (sourceConceptId && sourceConceptId === targetConceptId) {
        setLinkReconnectFeedback({ linkId: link.id, type: "error", message: "同じ概念には両端を接続できません。別の概念を選んでください。" });
        return;
      }
      setReconnectingLinkId(link.id);
      setLinkReconnectFeedback({
        linkId: link.id,
        type: "saving",
        message: "リンクを再接続中…",
      });
      try {
        await onLinkReconnect(link, sourceConceptId, targetConceptId);
        setLinkReconnectFeedback({
          linkId: link.id,
          type: "success",
        message: "リンクを再接続しました。",
        });
      } catch (error) {
        setLinkReconnectFeedback({
          linkId: link.id,
          type: "error",
          message:
            error instanceof Error ? error.message : "再接続できませんでした。",
        });
      } finally {
        setReconnectingLinkId(null);
      }
      return;
    }

    const connector = temporaryConnectors.find(
      (candidate) => candidate.id === connection.id,
    );
    if (!connector || connector.saving) return;
    const updated: TemporaryConnector = {
      ...connector,
      [connection.endpoint === "source" ? "sourceConceptId" : "targetConceptId"]: conceptId,
      error: null,
    };
    if (updated.sourceConceptId && updated.sourceConceptId === updated.targetConceptId) {
      const rejected = { ...connector, error: "同じ概念には両端を接続できません。別の概念を選んでください。" };
      if (connector.kind === "reconnect") onReconnectionUpdate?.(rejected);
      else updateTemporaryConnector(connector.id, () => rejected);
      return;
    }
    if (connector.kind === "reconnect") {
      if (!readOnly) {
        if (practiceReconnectionDraft?.id === connector.id && mapType !== "KB" && updated.sourceConceptId && updated.targetConceptId) {
          await onReconnectionUpdate?.(updated);
          setLinkConnectorPositions((current) => new Map(current).set(connector.id, updated.position));
        } else {
          onReconnectionUpdate?.(updated);
        }
      }
      return;
    }
    updateTemporaryConnector(connector.id, () => updated);
    if (!updated.sourceConceptId || !updated.targetConceptId) return;

    updateTemporaryConnector(connector.id, (candidate) => ({
      ...candidate,
      saving: true,
    }));
    try {
      let createdLinkId: string | void;
      if (updated.kind === "kit") {
        if (!updated.kitLinkItemId) {
          throw new Error("キットのリンク部品を確認できませんでした。");
        }
        createdLinkId = await onKitLinkCreate(
          mapId,
          updated.kitLinkItemId,
          updated.sourceConceptId,
          updated.targetConceptId,
        );
      } else {
        if (!onMapLinkCreate) {
          throw new Error("リンクを作成できませんでした。");
        }
        createdLinkId = await onMapLinkCreate(
          updated.sourceConceptId,
          updated.targetConceptId,
          updated.label,
        );
      }
      if (createdLinkId && onLinkPositionSave)
        await onLinkPositionSave(createdLinkId, updated.position);
      if (createdLinkId && canMoveConnector) {
        setLinkConnectorPositions((current) => {
          const next = new Map(current);
          next.set(createdLinkId, updated.position);
          return next;
        });
      }
      if (updated.kind === "kit") {
        setKitTemporaryConnectors((current) =>
          current.filter((candidate) => candidate.id !== connector.id),
        );
      } else {
        setMapTemporaryConnectorState((current) =>
          current?.id === connector.id ? null : current,
        );
      }
      if (updated.kind === "kit") {
        setPaletteFeedback({
          type: "success",
          message: `「${updated.label}」を保存しました。`,
        });
      }
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "キットのリンクを保存できませんでした。";
      updateTemporaryConnector(connector.id, (candidate) => ({
        ...candidate,
        saving: false,
        error: message,
      }));
    }
  }

  function cancelTemporaryConnector(connector: TemporaryConnector) {
    if (readOnly || connector.saving) return;
    if (connector.kind === "reconnect") {
      onReconnectionCancel?.();
    } else if (connector.kind === "map") {
      setMapTemporaryConnectorState((current) => current?.id === connector.id ? null : current);
      onMapLinkCreationCancel?.(connector.id);
    } else {
      setKitTemporaryConnectors((current) => current.filter((candidate) => candidate.id !== connector.id));
      onKitLinkCreationCancel?.(connector.id);
    }
  }

  // Some narrow-screen touch sequences deliver pointerup without a compatibility
  // click. Use the same existing action on a genuine tap, never on a swipe.
  function narrowTouchAction(key: string, connector?: TemporaryConnector) {
    const activate = () => {
      if (connector) cancelTemporaryConnector(connector);
      else if (key === "zoom:out") adjustCanvasZoom(-0.1);
      else if (key === "zoom:in") adjustCanvasZoom(0.1);
      else if (key === "zoom:fit") fitCanvas();
    };
    return {
      onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => {
        handledNarrowTouch.current = null;
        narrowTouchActionRef.current = null;
        const root = event.currentTarget.closest(".learner-board");
        if (!boardCanvas || !root || root.clientWidth > 270 || event.pointerType !== "touch" ||
            !event.isPrimary || event.button !== 0 || event.currentTarget.disabled) return;
        narrowTouchActionRef.current = { key, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
        handledNarrowTouch.current = key;
        if (connector) event.preventDefault();
      },
      onPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => {
        const down = narrowTouchActionRef.current;
        if (down?.pointerId === event.pointerId &&
            Math.hypot(event.clientX - down.x, event.clientY - down.y) > 8) narrowTouchActionRef.current = null;
      },
      onPointerUp: (event: ReactPointerEvent<HTMLButtonElement>) => {
        const down = narrowTouchActionRef.current;
        if (!down || down.pointerId !== event.pointerId || down.key !== key) return;
        narrowTouchActionRef.current = null;
        const hit = event.currentTarget.ownerDocument.elementFromPoint(event.clientX, event.clientY);
        if (event.currentTarget.disabled || !hit || !event.currentTarget.contains(hit) ||
            Math.hypot(event.clientX - down.x, event.clientY - down.y) > 8) return;
        event.preventDefault();
        activate();
      },
      onPointerCancel: (event: ReactPointerEvent<HTMLButtonElement>) => {
        if (narrowTouchActionRef.current?.pointerId === event.pointerId) narrowTouchActionRef.current = null;
      },
      onClick: (event: ReactMouseEvent<HTMLButtonElement>) => {
        if (event.detail > 0 && handledNarrowTouch.current === key) {
          handledNarrowTouch.current = null;
          return;
        }
        activate();
      },
    };
  }

  function beginTouchPaletteDrag(
    event: ReactPointerEvent<HTMLButtonElement>,
    part: KitPalettePart,
  ) {
    if (event.pointerType === "mouse" || readOnly) return;
    event.preventDefault();
    touchPaletteDragRef.current = { pointerId: event.pointerId, part };
    event.currentTarget.setPointerCapture(event.pointerId);
    setPaletteFeedback({
      type: "saving",
      message: `「${part.label}」を押したままキャンバスへ移動してください。`,
    });
  }

  function finishTouchPaletteDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = touchPaletteDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    touchPaletteDragRef.current = null;
    const point = clientToCanvasPoint(event.clientX, event.clientY);
    const canvas = canvasRef.current;
    const hit = canvas?.ownerDocument.elementFromPoint(event.clientX, event.clientY);
    if (!point || !canvas?.contains(hit ?? null)) {
      setPaletteFeedback({
        type: "error",
      message: "キャンバス内で指を離してください。部品はまだ使用されていません。",
      });
      return;
    }
    void dropKitPart(drag.part, point);
  }

  function setConceptPosition(conceptId: string, position: ConceptPosition) {
    setPositionState((current) => {
      const next = new Map(
        current.concepts === concepts
          ? current.positions
          : concepts.map((concept) => [
              concept.id,
              {
                positionX: concept.positionX,
                positionY: concept.positionY,
              },
            ]),
      );
      next.set(conceptId, position);
      return { concepts, positions: next };
    });
  }

  function beginLabelEdit(concept: Concept) {
    if (concept.isSeed) return;
    if (
      readOnly ||
      !canEditConceptStructure ||
      positionSaving ||
      labelSaving ||
      confirmingDeleteConceptId !== null ||
      editingConceptId !== null
    ) {
      return;
    }

    setEditingConceptId(concept.id);
    setEditingLabel(concept.label);
    setLabelFeedback(null);
  }

  function cancelLabelEdit() {
    if (labelSaving) return;
    if (editingConceptId) onCancelOperation?.("EDIT_CONCEPT", editingConceptId);

    setEditingConceptId(null);
    setEditingLabel("");
    setLabelFeedback(null);
  }

  function selectLink(link: MapLink) {
    if (
      (mapType === "KB" && activeReconnectionDraft) ||
      positionSaving ||
      labelSaving ||
      deletingConceptId !== null ||
      confirmingDeleteConceptId !== null ||
      linkLabelSaving ||
      reconnectingLinkId !== null ||
      deletingLinkId !== null
    ) {
      return;
    }

    const currentLink = links.find((candidate) => candidate.id === link.id);
    if (!currentLink) return;
    link = currentLink;
    if (!usesMapEditorDrawers) {
      if (editingConceptId) {
        const concept = conceptsById.get(editingConceptId);
        if (!confirmDiscardPartName(concept?.label, editingLabel)) return;
        setEditingConceptId(null);
        setEditingLabel("");
      } else if (localSelectedLinkId && localSelectedLinkId !== link.id &&
        !confirmDiscardPartName(links.find(({ id }) => id === localSelectedLinkId)?.label, editingLinkLabel)) return;
    }
    if (usesMapEditorDrawers && onMapLinkSelect?.(link) === false) return;
    if (selectedMapLinkId !== undefined) return;
    setSelectedLinkId(link.id);
    setEditingLinkLabel(link.label);
    setLinkLabelFeedback(null);
    setReconnectSourceConceptId(link.sourceConceptId);
    setReconnectTargetConceptId(link.targetConceptId);
    setLinkReconnectFeedback(null);
  }
  const selectLinkRef = useRef(selectLink);
  useLayoutEffect(() => { selectLinkRef.current = selectLink; });

  function cancelLinkLabelEdit() {
    if (
      linkLabelSaving ||
      reconnectingLinkId !== null ||
      deletingLinkId !== null
    ) {
      return;
    }
    if (selectedLink && canEditLinkLabel) {
      onCancelOperation?.("EDIT_LINK", selectedLink.id);
    }

    setSelectedLinkId(null);
    setEditingLinkLabel("");
    setLinkLabelFeedback(null);
    setReconnectSourceConceptId("");
    setReconnectTargetConceptId("");
    setLinkReconnectFeedback(null);
  }

  function cancelLinkReconnect(link: MapLink) {
    if (reconnectingLinkId !== null) return;
    if (
      reconnectSourceConceptId !== link.sourceConceptId ||
      reconnectTargetConceptId !== link.targetConceptId
    ) {
      onCancelOperation?.("RECONNECT_LINK", link.id);
    }

    setReconnectSourceConceptId(link.sourceConceptId);
    setReconnectTargetConceptId(link.targetConceptId);
    setLinkReconnectFeedback(null);
  }

  async function handleLinkReconnect(link: MapLink) {
    if (
      reconnectingLinkId !== null ||
      linkLabelSaving ||
      deletingLinkId !== null ||
      (reconnectSourceConceptId === link.sourceConceptId &&
        reconnectTargetConceptId === link.targetConceptId)
    ) {
      return;
    }

    const sourceConceptId = reconnectSourceConceptId;
    const targetConceptId = reconnectTargetConceptId;
    if (sourceConceptId && sourceConceptId === targetConceptId) {
      setLinkReconnectFeedback({ linkId: link.id, type: "error", message: "同じ概念には両端を接続できません。別の概念を選んでください。" });
      return;
    }
    setReconnectingLinkId(link.id);
    setLinkReconnectFeedback({
      linkId: link.id,
      type: "saving",
        message: "リンクを再接続中…",
    });

    try {
      await onLinkReconnect(link, sourceConceptId, targetConceptId);
      setReconnectSourceConceptId(sourceConceptId);
      setReconnectTargetConceptId(targetConceptId);
      setLinkReconnectFeedback({
        linkId: link.id,
        type: "success",
        message: "リンクを再接続しました。",
      });
    } catch (error) {
      setReconnectSourceConceptId(link.sourceConceptId);
      setReconnectTargetConceptId(link.targetConceptId);
      setLinkReconnectFeedback({
        linkId: link.id,
        type: "error",
        message:
          error instanceof Error
            ? error.message
            : "リンクを再接続できませんでした。時間をおいて再度お試しください。",
      });
    } finally {
      setReconnectingLinkId(null);
    }
  }

  function beginLinkDeleteConfirmation(link: MapLink) {
    canvasDeletion.ask(linkDeletion(link, concepts, mapType === "KB" || (mapType === "INTEGRATION" && !!link.kitLinkItemId),
      canEditLinkLabel && editingLinkLabel !== link.label, displayLabelsByConceptId),
    async () => {
      setDeletingLinkId(link.id);
      try {
        await onLinkDelete(link.id);
        setSelectedLinkId(null);
        setEditingLinkLabel("");
      } finally {
        setDeletingLinkId(null);
      }
    }, () => { onCancelOperation?.("DELETE_LINK", link.id); }, canvasDeletionContext());
  }

  async function handleLinkLabelSubmit(
    event: FormEvent<HTMLFormElement>,
    link: MapLink,
  ) {
    event.preventDefault();
    const label = editingLinkLabel.trim();

    if (
      positionSaving ||
      labelSaving ||
      linkLabelSaving ||
      reconnectingLinkId !== null ||
      deletingLinkId !== null
    ) {
      return;
    }
    if (!label) {
      setLinkLabelFeedback({
        linkId: link.id,
        type: "error",
      message: `リンク名を入力してください。`,
      });
      return;
    }

    setLinkLabelSaving(true);
    setLinkLabelFeedback({
      linkId: link.id,
      type: "saving",
      message: `リンク名を保存中…`,
    });

    try {
      await onLinkLabelSave(link, label);
      setEditingLinkLabel(label);
      setLinkLabelFeedback({
        linkId: link.id,
        type: "success",
      message: `リンク名を保存しました。`,
      });
    } catch (error) {
      setLinkLabelFeedback({
        linkId: link.id,
        type: "error",
        message:
          error instanceof Error
            ? error.message
            : `リンク名を保存できませんでした。時間をおいて再度お試しください。`,
      });
    } finally {
      setLinkLabelSaving(false);
    }
  }

  async function handleLabelSubmit(
    event: FormEvent<HTMLFormElement>,
    concept: Concept,
  ) {
    event.preventDefault();
    const label = editingLabel.trim();

    if (positionSaving || labelSaving) return;
    if (!label) {
      setLabelFeedback({
        conceptId: concept.id,
        type: "error",
      message: `概念名を入力してください。`,
      });
      return;
    }

    setLabelSaving(true);
    setLabelFeedback({
      conceptId: concept.id,
      type: "saving",
      message: `概念名を保存中…`,
    });

    try {
      await onLabelSave(concept.id, label);
      setEditingConceptId(null);
      setEditingLabel("");
      setLabelFeedback({
        conceptId: concept.id,
        type: "success",
      message: `概念名を保存しました。`,
      });
    } catch (error) {
      setLabelFeedback({
        conceptId: concept.id,
        type: "error",
        message:
          error instanceof Error
            ? error.message
            : `概念名を保存できませんでした。時間をおいて再度お試しください。`,
      });
    } finally {
      setLabelSaving(false);
    }
  }

  function beginConceptDelete(concept: Concept) {
    if (concept.isSeed) return;
    if (
      !canEditConceptStructure ||
      (concept.isMergeResult && !allowMergeRelease) ||
      positionSaving ||
      labelSaving ||
      deletingConceptRef.current !== null ||
      confirmingDeleteConceptId !== null ||
      editingConceptId !== null
    ) {
      return;
    }

    setDeleteFeedback(null);
    if (concept.isMergeResult && allowMergeRelease) {
      setConfirmingDeleteConceptId(concept.id);
      return;
    }
    canvasDeletion.ask(conceptDeletion(concept, links, false, displayLabelsByConceptId), async () => {
      deletingConceptRef.current = concept.id;
      setDeletingConceptId(concept.id);
      try {
        await onConceptDelete(concept.id);
      } finally {
        deletingConceptRef.current = null;
        setDeletingConceptId(null);
      }
    }, () => { onCancelOperation?.("DELETE_CONCEPT", concept.id); }, canvasDeletionContext());
  }

  function cancelConceptDelete() {
    if (deletingConceptRef.current !== null) return;
    if (confirmingDeleteConceptId) {
      onCancelOperation?.("DELETE_CONCEPT", confirmingDeleteConceptId);
    }

    setConfirmingDeleteConceptId(null);
    setDeleteFeedback(null);
  }

  async function confirmConceptDelete(concept: Concept) {
    if (
      !canEditConceptStructure ||
      (concept.isMergeResult && !allowMergeRelease) ||
      confirmingDeleteConceptId !== concept.id ||
      positionSaving ||
      labelSaving ||
      deletingConceptRef.current !== null ||
      editingConceptId !== null
    ) {
      return;
    }

    deletingConceptRef.current = concept.id;
    setDeletingConceptId(concept.id);

    try {
      await onConceptDelete(concept.id);
    } catch (error) {
      setDeleteFeedback({
        conceptId: concept.id,
        message:
          error instanceof Error
            ? error.message
            : `概念を削除できませんでした。時間をおいて再度お試しください。`,
      });
    } finally {
      deletingConceptRef.current = null;
      setDeletingConceptId(null);
      setConfirmingDeleteConceptId(null);
    }
  }

  function scrollCanvasAtPointer(clientX: number) {
    const viewport = canvasViewportRef.current;
    if (!viewport) return;
    const bounds = viewport.getBoundingClientRect();
    const edgeSize = Math.min(56, bounds.width / 4);
    const maxScrollLeft = viewport.scrollWidth - viewport.clientWidth;

    if (clientX >= bounds.right - edgeSize) {
      viewport.scrollLeft = Math.min(maxScrollLeft, viewport.scrollLeft + 28);
    } else if (clientX <= bounds.left + edgeSize) {
      viewport.scrollLeft = Math.max(0, viewport.scrollLeft - 28);
    }
  }

  function positionForPointer(
    event: ReactPointerEvent<HTMLElement>,
    drag: NonNullable<typeof activeDragRef.current>,
  ): ConceptPosition {
    const canvas = canvasRef.current;
    const canvasBounds = canvas?.getBoundingClientRect();
    if (!canvas || !canvasBounds || !canvasBounds.width || !canvasBounds.height)
      return drag.originalPosition;
    const scaleX = canvas.offsetWidth / canvasBounds.width;
    const scaleY = canvas.offsetHeight / canvasBounds.height;

    return {
      positionX: Math.max(
        0,
        Math.round((event.clientX - canvasBounds.left - drag.offsetX) * scaleX),
      ),
      positionY: Math.max(
        0,
        Math.round((event.clientY - canvasBounds.top - drag.offsetY) * scaleY),
      ),
    };
  }

  function positionForDragEvent(
    event: ReactPointerEvent<HTMLElement>,
    drag: NonNullable<typeof activeDragRef.current>,
  ): ConceptPosition {
    const sample = drag.boardSample;
    if (sample) {
      // A resize or a floating panel may change the frame without moving the pointer.
      if (event.clientX === sample.clientX && event.clientY === sample.clientY)
        return sample.position;
      const frame = canvasPointerFrame();
      if (frame && !sameCanvasPointerFrame(frame, sample.frame)) {
        drag.offsetX = sample.clientX - frame.left - sample.position.positionX / frame.scaleX;
        drag.offsetY = sample.clientY - frame.top - sample.position.positionY / frame.scaleY;
      }
    }
    // In board mode, only actual pointer movement can trigger edge scrolling.
    scrollCanvasAtPointer(event.clientX);
    const position = positionForPointer(event, drag);
    if (sample) {
      drag.boardSample = {
        clientX: event.clientX,
        clientY: event.clientY,
        position,
        frame: canvasPointerFrame(),
      };
    }
    return position;
  }

  function handlePointerDown(
    event: ReactPointerEvent<HTMLElement>,
    concept: Concept,
  ) {
    const target = event.target;
    if (
      readOnly ||
      positionSaving ||
      labelSaving ||
      deletingConceptId !== null ||
      confirmingDeleteConceptId !== null ||
      editingConceptId === concept.id ||
      !event.isPrimary ||
      event.button !== 0 ||
      (target instanceof HTMLElement && target.closest("button, input, form"))
    ) {
      return;
    }

    event.preventDefault();
    const nodeBounds = event.currentTarget.getBoundingClientRect();
    const originalPosition = positions.get(concept.id) ?? {
      positionX: concept.positionX,
      positionY: concept.positionY,
    };
    activeDragRef.current = {
      conceptId: concept.id,
      pointerId: event.pointerId,
      offsetX: event.clientX - nodeBounds.left,
      offsetY: event.clientY - nodeBounds.top,
      originalPosition,
      editorStart: editingConceptId || selectedMapConceptId || selectedLinkId
        ? { x: event.clientX, y: event.clientY } : undefined,
      boardSample: boardCanvas ? {
        clientX: event.clientX,
        clientY: event.clientY,
        position: originalPosition,
        frame: canvasPointerFrame(),
      } : undefined,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDraggingConceptId(concept.id);
    onDragStart();
  }

  function handlePointerMove(
    event: ReactPointerEvent<HTMLElement>,
    conceptId: string,
  ) {
    const drag = activeDragRef.current;
    if (readOnly) {
      if (drag?.conceptId === conceptId && drag.pointerId === event.pointerId) {
        activeDragRef.current = null;
        setDraggingConceptId(null);
        setConceptPosition(conceptId, drag.originalPosition);
      }
      return;
    }

    if (
      !drag ||
      drag.conceptId !== conceptId ||
      drag.pointerId !== event.pointerId
    ) {
      return;
    }

    if (drag.editorStart && Math.hypot(event.clientX - drag.editorStart.x, event.clientY - drag.editorStart.y) < 5) return;
    if (drag.boardSample?.clientX === event.clientX && drag.boardSample.clientY === event.clientY)
      return;
    setConceptPosition(conceptId, positionForDragEvent(event, drag));
  }

  function handlePointerUp(
    event: ReactPointerEvent<HTMLElement>,
    conceptId: string,
  ) {
    const drag = activeDragRef.current;
    if (readOnly) {
      if (drag?.conceptId === conceptId && drag.pointerId === event.pointerId) {
        activeDragRef.current = null;
        setDraggingConceptId(null);
        setConceptPosition(conceptId, drag.originalPosition);
      }
      return;
    }

    if (
      !drag ||
      drag.conceptId !== conceptId ||
      drag.pointerId !== event.pointerId
    ) {
      return;
    }

    const position = drag.editorStart &&
      Math.hypot(event.clientX - drag.editorStart.x, event.clientY - drag.editorStart.y) < 5
      ? drag.originalPosition : positionForDragEvent(event, drag);
    activeDragRef.current = null;
    setDraggingConceptId(null);
    setConceptPosition(conceptId, position);

    if (
      position.positionX === drag.originalPosition.positionX &&
      position.positionY === drag.originalPosition.positionY
    ) {
      if (canOpenConceptDrawer) {
        const concept = conceptsById.get(conceptId);
        if (concept) onMapConceptSelect?.(concept);
      }
      return;
    }

    const revision = getObservationRevision();
    void onPositionSave(conceptId, position, drag.originalPosition)
      .catch(() => null)
      .then((savedPosition) => {
        if (getObservationRevision() === revision)
          setConceptPosition(conceptId, savedPosition ?? drag.originalPosition);
      });
  }

  function handlePointerCancel(
    event: ReactPointerEvent<HTMLElement>,
    conceptId: string,
  ) {
    const drag = activeDragRef.current;
    if (
      !drag ||
      drag.conceptId !== conceptId ||
      drag.pointerId !== event.pointerId
    ) {
      return;
    }

    activeDragRef.current = null;
    setDraggingConceptId(null);
    setConceptPosition(conceptId, drag.originalPosition);
  }

  function editConnection(link: MapLink) {
    if (readOnly || positionSaving || activeConnectorDragRef.current?.moved || suppressConnectorClickRef.current) return;
    const edge = edges.find(e => e.id === link.id);
    if (!edge) return;
    const geometry = geometryForEdge(edge);
    if (!geometry) return;
    onReconnectionStart?.(link, displayedConnectorCenter(edge, geometry),
      !linkConnectorPositions.has(edge.id) && automaticLinkCenters.has(edge.id));
  }
  function handleLinkDoubleClick(link: MapLink, event: ReactMouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    cancelPendingLinkClick.current?.();
    if (learnerConnectionGestures && activeReconnectionDraft?.id === link.id) {
      onReconnectionUpdate?.({ ...activeReconnectionDraft, sourceConceptId: null, targetConceptId: null, error: null });
      return;
    }
    editConnection(link);
  }
  function handleLinkClick(link: MapLink) {
    if (!learnerConnectionGestures) {
      selectLink(link);
      return;
    }
    cancelPendingLinkClick.current?.();
    // A second interaction supersedes the delayed single click, even if
    // the drawer has not mounted yet (e.g. Escape or selecting a concept).
    const timer = window.setTimeout(() => {
      cancel();
      // Install the drawer's dismissal handler in the same task as selection.
      flushSync(() => selectLinkRef.current(link));
    }, 280);
    function cancel() {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", cancel, true);
      document.removeEventListener("keydown", cancel, true);
      document.removeEventListener("wheel", cancel, true);
      cancelPendingLinkClick.current = null;
    }
    cancelPendingLinkClick.current = cancel;
    document.addEventListener("pointerdown", cancel, true);
    document.addEventListener("keydown", cancel, true);
    document.addEventListener("wheel", cancel, { capture: true, passive: true });
  }
  function geometryForEdge(edge: LinkEdge) {
    return geometryByEdge.get(edge.id) ?? null;
  }

  function displayedConnectorCenter(edge: LinkEdge, geometry: EdgeGeometry): Point {
    return linkConnectorPositions.get(edge.id) ?? automaticLinkCenters.get(edge.id) ??
      { x: geometry.labelX, y: geometry.labelY };
  }

  function fitCanvas() {
    const viewport = canvasViewportRef.current;
    if (!viewport || !viewport.clientWidth || !viewport.clientHeight) return;
    const style = getComputedStyle(viewport);
    const reservedX = boardCanvas ? parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) : 0;
    const reservedY = boardCanvas ? parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) : 0;
    setCanvasZoom(
      Math.min(
        1,
        Math.max(1, viewport.clientWidth - reservedX) / canvasWidth,
        Math.max(1, viewport.clientHeight - reservedY) / canvasHeight,
      ),
    );
    viewport.scrollTo({ left: 0, top: 0 });
  }

  useImperativeHandle(
    fitRef,
    () => ({
      editConnection: (link: MapLink) => editConnection(link),
      fit: fitCanvas,
      hasPendingKitLinkDrafts: () => kitTemporaryConnectors.length > 0,
      hasUnsavedInteraction: () => Boolean(
        kitTemporaryConnectors.length || activeDragRef.current || activeConnectorDragRef.current ||
        touchPaletteDragRef.current || editingConceptId
      ),
    }),
  );

  function adjustCanvasZoom(delta: number) {
    setCanvasZoom((current) =>
      Math.min(1.5, Math.max(0.5, Math.round((current + delta) * 10) / 10)),
    );
  }

  const zoomControls = (
    <div className="concept-canvas-view-controls" role="group" aria-label="マップの表示倍率">
      <button
        type="button"
        className="session-secondary-button"
        aria-label="マップを縮小"
        disabled={canvasZoom <= 0.5}
        {...narrowTouchAction("zoom:out")}
      >
        −
      </button>
      <span aria-live="polite" aria-label="現在の倍率">
        {Math.round(canvasZoom * 100)}%
      </span>
      <button
        type="button"
        className="session-secondary-button"
        aria-label="マップを拡大"
        disabled={canvasZoom >= 1.5}
        {...narrowTouchAction("zoom:in")}
      >
        ＋
      </button>
      <button
        type="button"
        className="session-secondary-button"
        {...narrowTouchAction("zoom:fit")}
      >
        全体表示
      </button>
    </div>
  );

  function updateConnectorPosition(
    kind: "temporary" | "saved",
    id: string,
    position: Point,
  ) {
    if (kind === "temporary") {
      const connector = temporaryConnectors.find((item) => item.id === id);
      if (connector?.kind === "reconnect" && (mapType === "PRIOR" || learnerConnectionGestures)) {
        onReconnectionUpdate?.({ ...connector, position });
        return;
      }
      if (connector?.kind === "reconnect") return;
      updateTemporaryConnector(id, (connector) => ({
        ...connector,
        position,
      }));
      return;
    }

    setLinkConnectorPositions((current) => {
      const next = new Map(current);
      next.set(id, position);
      return next;
    });
  }

  function beginConnectorDrag(
    event: ReactPointerEvent<HTMLButtonElement>,
    kind: "temporary" | "saved",
    id: string,
    position: Point,
  ) {
    if (
      readOnly ||
      !canMoveConnector ||
      (mapType === "KB" && kind === "saved" && activeReconnectionDraft) ||
      activeConnectorDragRef.current !== null ||
      positionSaving ||
      !event.isPrimary ||
      event.button !== 0 ||
      (kind === "temporary" &&
        (temporaryConnectors.find((connector) => connector.id === id)?.saving ||
          (temporaryConnectors.find((connector) => connector.id === id)?.kind === "reconnect" && mapType !== "PRIOR" && !learnerConnectionGestures)))
    ) {
      return;
    }
    const point = clientToCanvasPoint(event.clientX,event.clientY);
    if (!point) return;
    event.stopPropagation();
    activeConnectorDragRef.current = {
      kind,
      id,
      pointerId: event.pointerId,
      offsetX: point.x - position.x,
      offsetY: point.y - position.y,
      startClientX: event.clientX,
      startClientY: event.clientY,
      originalPosition: position,
      originalStoredPosition: kind === "saved" ? linkConnectorPositions.get(id) : undefined,
      moved: false,
      boardSample: boardCanvas ? {
        clientX: event.clientX,
        clientY: event.clientY,
        position,
        frame: canvasPointerFrame(),
      } : undefined,
    };
    setDraggingConnector(true);
    const cleanup = () => {
      window.removeEventListener("pointermove", moveConnectorWithPointer);
      window.removeEventListener("pointerup", finishConnectorDrag);
      window.removeEventListener("pointercancel", cancelConnectorDrag);
      if (connectorDragCleanupRef.current === cleanup)
        connectorDragCleanupRef.current = null;
    };
    connectorDragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", moveConnectorWithPointer);
    window.addEventListener("pointerup", finishConnectorDrag);
    window.addEventListener("pointercancel", cancelConnectorDrag);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Window listeners continue tracking if the browser cannot capture the pointer.
    }
  }

  function moveConnectorWithPointer(event: PointerEvent) {
    const drag = activeConnectorDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const sample = drag.boardSample;
    if (sample?.clientX === event.clientX && sample.clientY === event.clientY) return;
    if (
      !drag.moved &&
      Math.hypot(
        event.clientX - drag.startClientX,
        event.clientY - drag.startClientY,
      ) < 3
    ) {
      return;
    }
    drag.moved = true;
    const point = clientToCanvasPoint(event.clientX, event.clientY);
    if (!point) return;
    const frame = sample ? canvasPointerFrame() : null;
    if (sample && frame && !sameCanvasPointerFrame(frame, sample.frame)) {
      const previousPointer = clientToCanvasPoint(sample.clientX, sample.clientY);
      if (previousPointer) {
        drag.offsetX = previousPointer.x - sample.position.x;
        drag.offsetY = previousPointer.y - sample.position.y;
      }
    }
    const position = {
      x: Math.max(0, point.x - drag.offsetX),
      y: Math.max(0, point.y - drag.offsetY),
    };
    if (sample) {
      drag.boardSample = { clientX: event.clientX, clientY: event.clientY, position, frame };
    }
    updateConnectorPosition(drag.kind, drag.id, position);
  }

  function finishConnectorDrag(event: PointerEvent) {
    const drag = activeConnectorDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    moveConnectorWithPointer(event);
    connectorDragCleanupRef.current?.();
    activeConnectorDragRef.current = null;
    setDraggingConnector(false);
    if (drag.moved && drag.kind === "saved" && onLinkPositionSave) {
      const point = drag.boardSample ? null : clientToCanvasPoint(event.clientX,event.clientY);
      const next = drag.boardSample?.position ?? (point ? {
          x: Math.max(0, point.x - drag.offsetX),
          y: Math.max(0, point.y - drag.offsetY),
        } : null);
      if (next) {
        const revision = getObservationRevision();
        void onLinkPositionSave(drag.id, next).catch(() => false).then((saved) => {
          if (!saved && getObservationRevision() === revision)
            restoreStoredConnectorPosition(drag.id, drag.originalStoredPosition);
        });
      }
    }
    if (drag.moved) {
      suppressConnectorClickRef.current = true;
      window.setTimeout(() => {
        suppressConnectorClickRef.current = false;
      }, 0);
    }
  }

  function restoreStoredConnectorPosition(id: string, original: Point | undefined) {
    setLinkConnectorPositions(current => {
      const next = new Map(current);
      if (original) next.set(id, original);
      else next.delete(id);
      return next;
    });
  }

  function cancelConnectorDrag(event: PointerEvent) {
    const drag = activeConnectorDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    connectorDragCleanupRef.current?.();
    activeConnectorDragRef.current = null;
    setDraggingConnector(false);
    if (!drag.moved) return;
    if (drag.kind === "saved") restoreStoredConnectorPosition(drag.id, drag.originalStoredPosition);
    else updateConnectorPosition(drag.kind, drag.id, drag.originalPosition);
  }

  function connectorEndpointPoints(edge: LinkEdge, center: Point) {
    const sourcePosition = positions.get(edge.source);
    const targetPosition = positions.get(edge.target);
    const sourceSize = nodeSizes.get(edge.source);
    const targetSize = nodeSizes.get(edge.target);
    if (!sourcePosition || !targetPosition || !sourceSize || !targetSize) {
      return null;
    }

    if (edge.source === edge.target) {
      const left = sourcePosition.positionX;
      const bottom = sourcePosition.positionY + sourceSize.height;
      return {
        source: { x: left + sourceSize.width * 0.68, y: bottom },
        target: { x: left + sourceSize.width * 0.32, y: bottom },
      };
    }

    return {
      source: rectangleBoundaryPoint(sourcePosition, sourceSize, center),
      target: rectangleBoundaryPoint(targetPosition, targetSize, center),
    };
  }

  // Follow the same outgoing segment as the SVG. Rotate only the icon:
  // the port and its pointer target stay on the same side of the label.
  function targetIconStyle(
    kind: "saved" | "temporary",
    id: string,
    start: Point,
    target: Point | null,
  ) {
    if (connectionPreview?.kind === kind && connectionPreview.id === id &&
        connectionPreview.endpoint === "target") {
      start = connectionPreview.start;
      target = connectionPreview.current;
    }
    if (!target) return undefined;
    return {
      "--endpoint-angle": `${Math.atan2(target.y - start.y, target.x - start.x)}rad`,
    } as React.CSSProperties;
  }

  function temporaryEndpoint(
    conceptId: string | null,
    connectorPosition: Point,
  ) {
    if (!conceptId) return null;
    const position = positions.get(conceptId);
    const size = nodeSizes.get(conceptId);
    if (!position || !size) return null;
    return rectangleBoundaryPoint(position, size, connectorPosition);
  }

  const paletteHeader = supportsKitPalette && kitDefinitionName && !kbReferenceVisible && (
    <>
      <div className="kit-palette-heading">
        <div>
          <h2>{mapType === "INTEGRATION" ? "キット一覧" : "パレット"}</h2>
        </div>
      </div>
      <p className="kit-palette-instructions">キットから部品をドラッグして配置します。</p>
      <label className="kit-palette-search">
        {!learnerPalette && <span>{mapType === "INTEGRATION" ? "キット一覧を検索" : "パレットを検索"}</span>}
        <input
          type="search"
          value={kitPartQuery}
          onChange={(event) => updateKitPartQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (!learnerPalette || event.key !== "Escape") return;
            event.stopPropagation();
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            updateKitPartQuery("");
          }}
          placeholder="概念名・関係語"
          aria-label={mapType === "INTEGRATION" ? "キット一覧を検索" : "パレットを検索"}
        />
      </label>
    </>
  );

  function isContentTargetInView({ kind, id }: MapContentTarget) {
    const element = (kind === "concept" ? nodeElementsRef : connectorElementsRef).current.get(id);
    const viewport = canvasViewportRef.current;
    if (!element || !viewport) return false;
    const target = element.getBoundingClientRect();
    const visible = viewport.getBoundingClientRect();
    return target.right > Math.max(0, visible.left) &&
      target.left < Math.min(window.innerWidth, visible.right) &&
      target.bottom > Math.max(0, visible.top) &&
      target.top < Math.min(window.innerHeight, visible.bottom);
  }

  const ReviewFrame = completedReview && usesSnapshotFit ? "div" : Fragment;
  const canvasSection = (
    <section
      className={`concept-canvas-section${mapType === "KB" ? " is-kb-canvas" : ""}${usesMapEditorDrawers ? " is-map-editor-canvas" : ""}${integrationKbReference ? " has-integration-sources" : ""}${alignIntegration ? " align-integration-canvas" : ""}${zoomControlsTarget !== undefined ? " has-toolbar-zoom" : ""}`}
      ref={canvasSectionRef}
      data-editor-locked={alignIntegration ? readOnly : undefined}
      data-integration-kit-display-mode={integrationDisplaySettings?.integrationKitDisplayMode}
      data-integration-node-color-mode={integrationDisplaySettings?.integrationNodeColorMode}
      aria-label="マップ表示領域"
      style={integrationKbReference ? {
        "--integration-materials-width": `${materialsWidthPercent(materialsSize)}%`,
        "--integration-reference-height": `${144 + materialsSize * 48}px`,
      } as React.CSSProperties : undefined}
    >
      <div className={integrationKbReference ? "integration-materials" : "canvas-palette-slot"}
        role={integrationKbReference || (boardCanvas && mapType === "KB") ? "region" : undefined}
        aria-label={integrationKbReference ? "統合に使う資料" : boardCanvas && mapType === "KB" ? "キットを表示する領域" : undefined}
        tabIndex={boardCanvas && mapType === "KB" ? 0 : undefined}>
        {integrationKbReference && !boardCanvas && (
          <div className="integration-materials-heading">
            <button type="button" className="session-secondary-button integration-materials-toggle"
              aria-controls={materialsId} aria-expanded={materialsOpen}
              onClick={() => setMaterialsOpen((open) => !open)}>
              {(kitOnly ? "キット" : "資料") + (materialsOpen ? "を閉じる" : "を開く")}
            </button>
          </div>
        )}
        <div id={materialsId} className="integration-materials-content" data-open={materialsOpen}>
          {integrationKbReference && !kitOnly && (
            <div className="integration-source-tabs" role="group" aria-label="表示する資料">
              <button ref={referenceButton} type="button" className="session-secondary-button" aria-pressed={Boolean(kbReferenceVisible)}
                disabled={!canShowKbReference} onClick={() => {
                  setPaletteSearchSize(undefined);
                  setShowKbReference(true);
                }}>{showLegacySb ? "参照マップ" : "KBマップを参照"}</button>
              <button type="button" className="session-secondary-button" aria-pressed={!kbReferenceVisible}
                onClick={() => setShowKbReference(false)}>キット一覧</button>
            </div>
          )}
          {integrationKbReference && kbReferenceVisible && (
            <section className="integration-reference-maps" aria-label={showLegacySb ? "参照マップ" : "KB参照マップ"}
              onKeyDown={showLegacySb ? undefined : (event) => {
                if (event.key !== "Escape" || event.defaultPrevented) return;
                event.preventDefault();
                event.stopPropagation();
                setShowKbReference(false);
                referenceButton.current?.focus();
              }}>
              {"sessionId" in integrationKbReference ? (
                <>
                  {showLegacySb && <SubmittedMapReference key={`prior:${integrationKbReference.sessionId}`} sessionId={integrationKbReference.sessionId} mapType="PRIOR" />}
                  {integrationKbReference.skipped
                    ? <p role="status">{skippedKbReferenceMessage}</p>
                    : <SubmittedMapReference key={`kb:${integrationKbReference.sessionId}`} sessionId={integrationKbReference.sessionId} mapType="KB" />}
                </>
              ) : integrationKbReference.snapshot ? (
                <ReadOnlyMapSnapshot snapshot={integrationKbReference.snapshot} title="本人のKit-Build練習マップ" allowZoom />
              ) : <p role="status">このタブに参照できるKit-Build練習マップがありません。</p>}
            </section>
          )}
          {supportsKitPalette && kitDefinitionName && !kbReferenceVisible && (
            <section ref={paletteRef} style={sizingSearch && paletteSearchSize ? { height: paletteSearchSize.height } : undefined}
              className={`kit-palette${mapType === "KB" ? " is-kb-palette" : ""}${learnerPalette ? " learner-kit-palette" : ""}`} aria-label={mapType === "INTEGRATION" ? "キット一覧" : "パレット"}>
              {learnerPalette ? <div className="kit-palette-top">{paletteHeader}</div> : paletteHeader}
              <div className="kit-palette-groups">
                <div className="kit-palette-concepts">
                  {learnerPalette ? (
                    <KitPaletteHeading kind="concept" total={kitConcepts.length} visible={visibleKitConcepts.length}
                      searching={Boolean(normalizedKitPartQuery)} />
                  ) : <h3>概念パレット ({visibleKitConcepts.length}/{kitConcepts.length})</h3>}
                  <ul className="kit-palette-list" aria-label="概念パレット">
                    {visibleKitConcepts.map((item) => {
                      const status = kitConceptSavingId === item.kitConceptItemId ? "配置中" : item.imported ? "使用済み" : "未使用";
                      const part: KitPalettePart = {
                        kind: "concept",
                        itemId: item.kitConceptItemId,
                        label: item.label,
                      };
                      return (
                        <li key={item.kitConceptItemId}>
                          <button
                            type="button"
                            className="kit-palette-part is-concept"
                            data-part-state={learnerPalette ? status : undefined}
                            draggable={!readOnly && !item.imported}
                            disabled={
                              readOnly ||
                              item.imported ||
                              kitConceptSavingId === item.kitConceptItemId
                            }
                            onDragStart={(event) => {
                              // A resize can put the palette beneath an active connector drag.
                              if (activeConnectorDragRef.current) {
                                event.preventDefault();
                                return;
                              }
                              event.dataTransfer.effectAllowed = "copy";
                              event.dataTransfer.setData(
                                KIT_PALETTE_MIME,
                                JSON.stringify(part),
                              );
                            }}
                            onPointerDown={(event) =>
                              beginTouchPaletteDrag(event, part)
                            }
                            onPointerUp={finishTouchPaletteDrag}
                          >
                            <span title={mapType === "KB" ? item.label : undefined}>{item.label}</span>
                            <small className={status === "未使用" ? "kit-palette-part-available" : undefined}>
                              {status}
                            </small>
                          </button>
                        </li>
                      );
                    })}
                    {visibleKitConcepts.length === 0 && (
                      <li className="kit-palette-empty" role="status">
                        該当する概念はありません。
                      </li>
                    )}
                  </ul>
                </div>
                <div className="kit-palette-links">
                  {learnerPalette ? (
                    <KitPaletteHeading kind="link" total={kitLinks.length} visible={visibleKitLinks.length}
                      searching={Boolean(normalizedKitPartQuery)} />
                  ) : <h3>リンクパレット ({visibleKitLinks.length}/{kitLinks.length})</h3>}
                  <ul className="kit-palette-list" aria-label="リンクパレット">
                    {visibleKitLinks.map((item) => {
                      const temporary = temporaryConnectors.some(
                        (connector) =>
                          connector.kitLinkItemId === item.kitLinkItemId,
                      );
                      const status = item.used ? "使用済み" : temporary ? "接続中" : "未使用";
                      const part: KitPalettePart = {
                        kind: "link",
                        itemId: item.kitLinkItemId,
                        label: item.label,
                      };
                      return (
                        <li key={item.kitLinkItemId}>
                          <button
                            type="button"
                            className="kit-palette-part is-link"
                            data-part-state={learnerPalette ? status : undefined}
                            draggable={!readOnly && !item.used}
                            disabled={readOnly || item.used}
                            onDragStart={(event) => {
                              // A resize can put the palette beneath an active connector drag.
                              if (activeConnectorDragRef.current) {
                                event.preventDefault();
                                return;
                              }
                              event.dataTransfer.effectAllowed = "copy";
                              event.dataTransfer.setData(
                                KIT_PALETTE_MIME,
                                JSON.stringify(part),
                              );
                            }}
                            onPointerDown={(event) =>
                              beginTouchPaletteDrag(event, part)
                            }
                            onPointerUp={finishTouchPaletteDrag}
                          >
                            <span title={mapType === "KB" ? item.label : undefined}>{item.label}</span>
                            <small className={status === "未使用" ? "kit-palette-part-available" : undefined}>
                              {status}
                            </small>
                          </button>
                        </li>
                      );
                    })}
                    {visibleKitLinks.length === 0 && (
                      <li className="kit-palette-empty" role="status">
                        該当する関係語はありません。
                      </li>
                    )}
                  </ul>
                </div>
              </div>
              {paletteFeedback && (
                <p
                  className={`kit-palette-feedback is-${paletteFeedback.type}`}
                  role={paletteFeedback.type === "error" ? "alert" : "status"}
                >
                  {paletteFeedback.message}
                </p>
              )}
            </section>
          )}
        </div>
        {integrationKbReference && mapType === "INTEGRATION" && !readOnly && (
          <IntegrationMaterialsResizeHandle
            size={materialsSize}
            onChange={setMaterialsSize}
            controls={materialsId}
          />
        )}
      </div>
      {kitFeedback}
      {(!readOnly || reserveReadOnlyConnectionArea) && (
        <div className="canvas-connection-area">
          <div
            className="canvas-connection-guidance"
            role="status"
            aria-live="polite"
          >
            {readOnly && reserveReadOnlyConnectionArea ? (
              <span aria-hidden="true">&nbsp;</span>
            ) : connectionPreview ? (
              <p>
                選択したリンクの端を接続する概念へドラッグしてください。
                {connectionPreview.endpoint === "source" ? " 始点を接続中。" : " 終点を接続中。"}
                {connectionPreview.hoveredConceptId
                  ? ` 接続先候補：${conceptsById.get(connectionPreview.hoveredConceptId)?.label ?? "概念"}。離すと接続します。`
                  : ""}{" "}
                Escでこの接続操作を中止できます。
              </p>
            ) : (
              pendingConnectors.map((connector) => (
                <p key={connector.id}>
                  「{connector.label}」の始点：
                  {connector.sourceConceptId
                    ? (conceptsById.get(connector.sourceConceptId)?.label ??
                      "接続済み")
                    : "未接続"}{" "}
                  {" → 終点："}
                  {connector.targetConceptId
                    ? (conceptsById.get(connector.targetConceptId)?.label ??
                      "接続済み")
                    : "未接続"}
                  。
                  {!connector.sourceConceptId || !connector.targetConceptId
                    ? " リンクの両端を対応する概念へドラッグしてください。"
                    : " 保存中です。"}
                </p>
              ))
            )}
            {compactConnectorError && temporaryConnectors.map((connector) =>
              connector.error && (connector.kind !== "reconnect" || (mapType !== "KB" && practiceReconnectionDraft?.id === connector.id))
                ? <p key={"error:" + connector.id} className="temporary-connector-error-notice" role="alert">{connector.error}</p>
                : null,
            )}
          </div>
        </div>
      )}
      {showZoomControls && (zoomControlsTarget === undefined
        ? zoomControls
        : zoomControlsTarget && createPortal(zoomControls, zoomControlsTarget))}
      {boardCanvas && mapType === "INTEGRATION" && integrationNodeColorMode === "by_origin" && (
        <div className="board-legend" aria-label="概念の配色"><span>通常</span><span>KB由来</span><span>マージ済み</span></div>
      )}
      <div
        className="concept-canvas-viewport"
        ref={canvasViewportRef}
        {...backgroundPan}
        role="region"
        aria-label={`概念キャンバス。横スクロールして右側へ移動できます。`}
        tabIndex={0}
      >
        <ReviewFrame>
        <div
          className={`concept-canvas${readOnly ? " is-read-only" : ""}`}
          role="list"
          aria-label={`概念一覧`}
          style={{
            width: `${surfaceWidth}px`,
            height: `${surfaceHeight}px`,
            left: usesSnapshotFit && !completedReview ? "var(--reference-fit-x, 0px)" : undefined,
            top: usesSnapshotFit && !completedReview ? "var(--reference-fit-y, 0px)" : undefined,
            zoom: usesSnapshotFit ? (completedReview ? 1 : "var(--reference-fit-zoom, 1)") : canvasZoom,
            "--board-link-inverse-zoom": boardCanvas ? Math.max(1, 1 / canvasZoom) : 1,
          } as React.CSSProperties}
          ref={canvasRef}
          onDragOver={handleCanvasDragOver}
          onDrop={handleCanvasDrop}
        >
          <svg
            className="concept-edges"
            role="group"
            aria-label={`概念間のリンク`}
            width={surfaceWidth}
            height={surfaceHeight}
            viewBox={`0 0 ${surfaceWidth} ${surfaceHeight}`}
          >
            <defs>
              <marker
                id={`${arrowMarkerId}-normal`}
                viewBox="0 0 14 12"
                markerWidth="14"
                markerHeight="12"
                refX="15"
                refY="6"
                orient="auto"
                markerUnits="userSpaceOnUse"
                overflow="visible"
              >
                <path
                  className="concept-arrowhead"
                  d="M 1 1 L 13 6 L 1 11 L 4 6 Z"
                />
              </marker>
              <marker
                id={`${arrowMarkerId}-selected`}
                viewBox="0 0 14 12"
                markerWidth="14"
                markerHeight="12"
                refX="15"
                refY="6"
                orient="auto"
                markerUnits="userSpaceOnUse"
                overflow="visible"
              >
                <path
                  className="concept-arrowhead is-selected"
                  d="M 1 1 L 13 6 L 1 11 L 4 6 Z"
                />
              </marker>
              {practiceLinkResults && (["match", "mismatch"] as const).map((status) => (
                <marker
                  key={status}
                  id={`${arrowMarkerId}-practice-${status}`}
                  viewBox="0 0 14 12"
                  markerWidth="14"
                  markerHeight="12"
                  refX="15"
                  refY="6"
                  orient="auto"
                  markerUnits="userSpaceOnUse"
                  overflow="visible"
                >
                  <path className={`concept-arrowhead kit-practice-feedback is-${status}`} d="M 1 1 L 13 6 L 1 11 L 4 6 Z" />
                </marker>
              ))}
            </defs>
            {edges.map((edge) => {
              const geometry = geometryForEdge(edge);

              if (!geometry) return null;
              const center = displayedConnectorCenter(edge, geometry);
              const endpoints = connectorEndpointPoints(edge, center);

              const sourceLabel =
                conceptsById.get(edge.source)?.label ?? edge.source;
              const targetLabel =
                conceptsById.get(edge.target)?.label ?? edge.target;
              const judged = practiceLinkResults?.get(edge.id);
              const status = judged === undefined ? null : judged ? "match" : "mismatch";
              const resultLabel = judged === undefined ? undefined : judged ? "判定：一致" : "判定：" + kitMismatchLabel;
              const selected = selectedLinkId === edge.id;
              const pathClass = `concept-edge-path${selected ? " is-selected" : ""}${status ? ` kit-practice-feedback is-${status}` : ""}`;
              const marker = `url(#${arrowMarkerId}-${status ? `practice-${status}` : selected ? "selected" : "normal"})`;

              return (
                <g
                  key={edge.id}
                  data-practice-link-result={status ?? undefined}
                  className={
                    historyHighlightClass(
                      !!highlightedLinkIds?.has(edge.id),
                      historyLinkChangeKinds?.get(edge.id),
                    ) || undefined
                  }
                >
                  <path
                    className="concept-edge-hit-target"
                    d={automaticLinkCenters.has(edge.id) && endpoints &&
                      [endpoints.source.x, endpoints.source.y, center.x, center.y, endpoints.target.x, endpoints.target.y].every(Number.isFinite)
                      ? `M ${endpoints.source.x} ${endpoints.source.y} L ${center.x} ${center.y} L ${endpoints.target.x} ${endpoints.target.y}`
                      : geometry.path}
                    role="button"
                    tabIndex={0}
                    aria-label={`リンク ${edge.id}: ${sourceLabel} → ${edge.label} → ${targetLabel}`}
                    aria-description={resultLabel}
                    aria-pressed={selectedLinkId === edge.id}
                    onClick={() => {
                      const link = links.find(
                        (candidate) => candidate.id === edge.id,
                      );
                      if (link) handleLinkClick(link);
                    }}
                    onDoubleClick={(event) => { const link = links.find(l => l.id === edge.id); if (link) handleLinkDoubleClick(link, event); }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        const link = links.find(
                          (candidate) => candidate.id === edge.id,
                        );
                        if (link) selectLink(link);
                      }
                    }}
                  />
                  {endpoints ? (
                    <>
                      {!(
                        connectionPreview?.kind === "saved" &&
                        connectionPreview.id === edge.id &&
                        connectionPreview.endpoint === "source"
                      ) && (
                        <path
                        className={pathClass}
                        d={`M ${endpoints.source.x} ${endpoints.source.y} L ${center.x} ${center.y}`}
                        aria-hidden="true"
                        />
                      )}
                      {!(
                        connectionPreview?.kind === "saved" &&
                        connectionPreview.id === edge.id &&
                        connectionPreview.endpoint === "target"
                      ) && (
                        <path
                        className={pathClass}
                        d={`M ${center.x} ${center.y} L ${endpoints.target.x} ${endpoints.target.y}`}
                        markerEnd={marker}
                        aria-hidden="true"
                        />
                      )}
                    </>
                  ) : (
                    <path
                      className={pathClass}
                      d={geometry.path}
                      markerEnd={marker}
                      aria-hidden="true"
                    />
                  )}
                  {historyLinkChangeKinds?.has(edge.id) && (
                    <text
                      className="history-change-marker"
                      x={center.x}
                      y={center.y - 18}
                      textAnchor="middle"
                    >
                      {historyLinkChangeKinds.get(edge.id) === "ADDED"
                        ? "＋ 追加"
                        : historyLinkChangeKinds.get(edge.id) === "REMOVED"
                          ? "− 削除"
                          : "↔ 変更"}
                    </text>
                  )}
                </g>
              );
            })}
            {temporaryConnectors.map((connector) => {
              const directionPending = learnerConnectionGestures &&
                (!connector.sourceConceptId || !connector.targetConceptId);
              const source = temporaryEndpoint(
                connector.sourceConceptId,
                connector.position,
              );
              const target = temporaryEndpoint(
                connector.targetConceptId,
                connector.position,
              );
              const halfWidth =
                (connectorSizes.get(connector.id)?.width ?? 48) / 2;
              return (
                <g key={`${connector.id}-paths`}>
                  {source &&
                    !(
                      connectionPreview?.kind === "temporary" &&
                      connectionPreview.id === connector.id &&
                      connectionPreview.endpoint === "source"
                    ) && (
                    <path
                      className="temporary-connector-path"
                      d={`M ${source.x} ${source.y} L ${connector.position.x - 10} ${connector.position.y}`}
                    />
                  )}
                  {target &&
                    !(
                      connectionPreview?.kind === "temporary" &&
                      connectionPreview.id === connector.id &&
                      connectionPreview.endpoint === "target"
                    ) && (
                    <path
                      className="temporary-connector-path"
                      d={`M ${connector.position.x + 10} ${connector.position.y} L ${target.x} ${target.y}`}
                      markerEnd={directionPending ? undefined : `url(#${arrowMarkerId}-normal)`}
                    />
                  )}
                  {!source &&
                    !(
                      connectionPreview?.kind === "temporary" &&
                      connectionPreview.id === connector.id &&
                      connectionPreview.endpoint === "source"
                    ) && (
                      <path
                        className="connection-preview-path connection-handle-guide"
                        d={`M ${connector.position.x - halfWidth - 46} ${connector.position.y} L ${connector.position.x - halfWidth - 8} ${connector.position.y}`}
                        markerEnd={directionPending ? undefined : `url(#${arrowMarkerId}-normal)`}
                        aria-hidden="true"
                      />
                    )}
                  {!target &&
                    !(
                      connectionPreview?.kind === "temporary" &&
                      connectionPreview.id === connector.id &&
                      connectionPreview.endpoint === "target"
                    ) && (
                      <path
                        className="connection-preview-path connection-handle-guide"
                        d={`M ${connector.position.x + halfWidth + 8} ${connector.position.y} L ${connector.position.x + halfWidth + 46} ${connector.position.y}`}
                        markerEnd={directionPending ? undefined : `url(#${arrowMarkerId}-normal)`}
                        aria-hidden="true"
                      />
                    )}
                </g>
              );
            })}
            {connectionPreview && (
              <path
                className="connection-preview-path"
                d={(() => {
                  const from =
                    connectionPreview.endpoint === "source"
                      ? connectionPreview.current
                      : connectionPreview.start;
                  const to =
                    connectionPreview.endpoint === "source"
                      ? connectionPreview.start
                      : connectionPreview.current;
                  const middle = {
                    x: from.x + (to.x - from.x) * 0.72,
                    y: from.y + (to.y - from.y) * 0.72,
                  };
                  return `M ${from.x} ${from.y} L ${middle.x} ${middle.y} L ${to.x} ${to.y}`;
                })()}
                markerMid={learnerConnectionGestures && connectionPreview.kind === "temporary"
                  ? undefined : `url(#${arrowMarkerId}-normal)`}
                aria-hidden="true"
              />
            )}
          </svg>
          {edges.map((edge) => {
            const geometry = geometryForEdge(edge);
            if (!geometry) return null;
            const link = links.find((candidate) => candidate.id === edge.id);
            if (!link) return null;
            const judged = practiceLinkResults?.get(edge.id);
            const hint = practiceLinkHints?.get(edge.id);
            const hintLabel = hint && kitLinkHintLabels[hint];
            const resultLabel = judged === undefined ? undefined : judged ? "判定：一致" :
              "判定：" + kitMismatchLabel + (hintLabel ? "。 " + hintLabel : "");
            const center = displayedConnectorCenter(edge, geometry);
            return (
              <div
                className={`link-connector${selectedLinkId === edge.id ? " is-selected" : ""}${showMapContents && contentHighlight?.kind === "link" && contentHighlight.id === edge.id ? " is-content-highlighted" : ""}${historyHighlightClass(!!highlightedLinkIds?.has(edge.id), historyLinkChangeKinds?.get(edge.id))}`}
                key={`${edge.id}-connector`}
                data-connector-id={edge.id}
                ref={(element) => {
                  if (element)
                    connectorElementsRef.current.set(edge.id, element);
                  else connectorElementsRef.current.delete(edge.id);
                }}
                style={{
                  left: `${center.x}px`,
                  top: `${center.y}px`,
                }}
              >
                <button
                  type="button"
                  className={`link-connector-handle is-source${connectionPreview?.kind === "saved" && connectionPreview.id === edge.id && connectionPreview.endpoint === "source" ? " is-connecting" : ""}`}
                  data-endpoint-label="始点"
                  data-kb-hint={hint === "source" ? "match" : undefined}
                  aria-label={`${edge.label}の始点を再接続`}
                  disabled={readOnly || reconnectingLinkId === edge.id}
                  onPointerDown={(event) =>
                    beginConnection(event, "saved", edge.id, "source", {
                      x: center.x - 12,
                      y: center.y,
                    })
                  }
                />
                <button
                  type="button"
                  className="link-connector-label"
                    aria-label={canMoveConnector
                    ? `リンク ${edge.label}の中央をドラッグして移動。クリックで選択`
                    : `リンク ${edge.label}を選択`}
                  aria-description={resultLabel}
                  title={
                    readOnly
                      ? edge.label
                      : canMoveConnector ? "ドラッグで位置を移動、クリックで選択" : "クリックで選択"
                  }
                  style={canMoveConnector ? undefined : { cursor: readOnly ? "default" : "pointer" }}
                  onPointerDown={(event) =>
                    beginConnectorDrag(event, "saved", edge.id, center)
                  }
                  onDoubleClick={(event) => handleLinkDoubleClick(link, event)}
                  onClick={() => {
                    if (suppressConnectorClickRef.current) {
                      suppressConnectorClickRef.current = false;
                      return;
                    }
                    handleLinkClick(link);
                  }}
                >
                  {judged !== undefined && (
                    <span aria-hidden="true" className={`kit-practice-feedback is-${judged ? "match" : "mismatch"}`} />
                  )}
                  {edge.label}
                </button>
                {hintLabel && <span className="kb-link-hint" aria-hidden="true">{hintLabel}</span>}
                <button
                  type="button"
                  className={`link-connector-handle is-target${connectionPreview?.kind === "saved" && connectionPreview.id === edge.id && connectionPreview.endpoint === "target" ? " is-connecting" : ""}`}
                  data-endpoint-label="矢印の先"
                  style={targetIconStyle("saved", edge.id, center, connectorEndpointPoints(edge, center)?.target ?? null)}
                  data-kb-hint={hint === "target" ? "match" : undefined}
                  aria-label={`${edge.label}の矢印の先を再接続`}
                  disabled={readOnly || reconnectingLinkId === edge.id}
                  onPointerDown={(event) =>
                    beginConnection(event, "saved", edge.id, "target", {
                      x: center.x + 12,
                      y: center.y,
                    })
                  }
                />
              </div>
            );
          })}
          {temporaryConnectors.map((connector) => (
            <div
              className={`link-connector ${connector.kind === "reconnect" ? "is-reconnecting" : "is-temporary"}${connector.saving ? " is-saving" : ""}`}
              key={connector.id}
              data-connector-id={connector.id}
              data-kit-draft={connector.kind === "kit" ? "true" : undefined}
              ref={(element) => {
                if (element)
                  connectorElementsRef.current.set(connector.id, element);
                else connectorElementsRef.current.delete(connector.id);
              }}
              style={{
                left: `${connector.position.x}px`,
                top: `${connector.position.y}px`,
              }}
            >
              <button
                type="button"
                className={`link-connector-handle is-source${connector.sourceConceptId ? " is-connected" : ""}${connectionPreview?.kind === "temporary" && connectionPreview.id === connector.id && connectionPreview.endpoint === "source" ? " is-connecting" : ""}`}
                data-endpoint-label="始点"
                aria-label={`${connector.label}の始点を接続${connector.sourceConceptId ? "済み" : "、未接続"}`}
                disabled={readOnly || connector.saving}
                onPointerDown={(event) =>
                  beginConnection(event, "temporary", connector.id, "source", {
                    x: connector.position.x - 12,
                    y: connector.position.y,
                  })
                }
              />
              <button
                type="button"
                className="link-connector-label"
                aria-label={connector.kind === "reconnect" && mapType !== "PRIOR" && (mapType === "KB" || practiceReconnectionDraft?.id !== connector.id)
                  ? `${connector.label}の接続編集中`
                  : canMoveConnector ? `${connector.label}の中央をドラッグして移動` : connector.label}
                style={canMoveConnector ? undefined : { cursor: "default" }}
                disabled={readOnly || connector.saving}
                onPointerDown={(event) =>
                  beginConnectorDrag(
                    event,
                    "temporary",
                    connector.id,
                    connector.position,
                  )
                }
                onDoubleClick={(event) => {
                  if (!learnerConnectionGestures || connector.kind !== "reconnect") return;
                  event.preventDefault();
                  event.stopPropagation();
                  onReconnectionUpdate?.({ ...connector, sourceConceptId: null, targetConceptId: null, error: null });
                }}
              >
                {connector.saving ? "保存中…" : connector.label}
              </button>
              <button
                type="button"
                className={`link-connector-handle is-target${connector.targetConceptId ? " is-connected" : ""}${connectionPreview?.kind === "temporary" && connectionPreview.id === connector.id && connectionPreview.endpoint === "target" ? " is-connecting" : ""}`}
                data-endpoint-label="矢印の先"
                style={targetIconStyle(
                  "temporary", connector.id,
                  { x: connector.position.x + 10, y: connector.position.y },
                  temporaryEndpoint(connector.targetConceptId, connector.position),
                )}
                aria-label={`${connector.label}の終点（矢印の先）を接続${connector.targetConceptId ? "済み" : "、未接続"}`}
                disabled={readOnly || connector.saving}
                onPointerDown={(event) =>
                  beginConnection(event, "temporary", connector.id, "target", {
                    x: connector.position.x + 12,
                    y: connector.position.y,
                  })
                }
              />
              <button
                type="button"
                className="temporary-connector-cancel"
                aria-label={connector.kind === "reconnect" ? `${connector.label}の接続編集を取消` : `${connector.label}をキャンセル`}
                disabled={readOnly || connector.saving}
                {...narrowTouchAction("cancel:" + connector.id, connector)}
              >
                ×
              </button>
              {!compactConnectorError && connector.error && (connector.kind !== "reconnect" || (mapType !== "KB" && practiceReconnectionDraft?.id === connector.id)) && (
                <span className="temporary-connector-error" role="alert">
                  {connector.error}
                </span>
              )}
            </div>
          ))}
          {concepts.map((concept) => {
            const displayLabel =
              conceptDisplayLabelsById?.get(concept.id) ?? concept.label;
            const position = positions.get(concept.id) ?? {
              positionX: concept.positionX,
              positionY: concept.positionY,
            };
            const isDragging = draggingConceptId === concept.id;

            return (
              <article
                className={`concept-node${usesMergedConceptColor(mapType, integrationNodeColorMode, concept.isMergeResult) ? " is-merged-origin" : usesKbOriginColor(mapType, integrationNodeColorMode, concept.hasKbKitOrigin) ? " is-kb-kit-origin" : ""}${isDragging ? " is-dragging" : ""}${connectionPreview?.hoveredConceptId === concept.id ? " is-connection-target" : ""}${editingConceptId === concept.id || selectedMapConceptId === concept.id ? " is-editing" : ""}${positionSaving ? " is-position-saving" : ""}${showMapContents && contentHighlight?.kind === "concept" && contentHighlight.id === concept.id ? " is-content-highlighted" : ""}${historyHighlightClass(!!highlightedConceptIds?.has(concept.id), historyConceptChangeKinds?.get(concept.id))}`}
                key={concept.id}
                role="listitem"
                tabIndex={canOpenConceptDrawer ? 0 : undefined}
                aria-label={canOpenConceptDrawer ? `${displayLabel} 概念` : undefined}
                data-concept-id={concept.id}
                ref={(element) => {
                  if (element) {
                    nodeElementsRef.current.set(concept.id, element);
                  } else {
                    nodeElementsRef.current.delete(concept.id);
                  }
                }}
                style={{
                  left: `${position.positionX}px`,
                  top: `${position.positionY}px`,
                }}
                onPointerDown={(event) => handlePointerDown(event, concept)}
                onPointerMove={(event) => handlePointerMove(event, concept.id)}
                onPointerUp={(event) => handlePointerUp(event, concept.id)}
                onPointerCancel={(event) =>
                  handlePointerCancel(event, concept.id)
                }
                onKeyDown={(event) => {
                  if (
                    canOpenConceptDrawer &&
                    (event.key === "Enter" || event.key === " ")
                  ) {
                    event.preventDefault();
                    onMapConceptSelect?.(concept);
                  }
                }}
              >
                {!usesMapEditorDrawers && (
                  <span className="concept-node-label">概念</span>
                )}
                {concept.isSeed && (
                  <span className="concept-seed-tag">初期概念</span>
                )}
                {historyConceptChangeKinds?.has(concept.id) && (
                  <span className="history-change-tag">
                    {historyConceptChangeKinds.get(concept.id) === "ADDED"
                      ? "＋ 追加"
                      : historyConceptChangeKinds.get(concept.id) === "REMOVED"
                        ? "− 削除"
                        : "↔ 変更"}
                  </span>
                )}
                {usesMapEditorDrawers ? (
                  <h3>{displayLabel}</h3>
                ) : readOnly || !canEditConceptStructure || concept.isSeed ? (
                  <h3>{displayLabel}</h3>
                ) : editingConceptId === concept.id ? (
                  <form
                    className="concept-label-edit-form"
                    onSubmit={(event) => void handleLabelSubmit(event, concept)}
                    onPointerDown={(event) => event.stopPropagation()}
                  >
                    <input
                      type="text"
                      aria-label={`${concept.label}の名前`}
                      value={editingLabel}
                      autoComplete="off"
                      autoFocus
                      disabled={labelSaving || positionSaving}
                      onChange={(event) => setEditingLabel(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          cancelLabelEdit();
                        }
                      }}
                    />
                    <div className="concept-label-edit-actions">
                      <button
                        type="submit"
                        disabled={labelSaving || positionSaving}
                      >
                        {labelSaving ? "保存中…" : "保存"}
                      </button>
                      <button
                        type="button"
                        disabled={labelSaving || positionSaving}
                        onClick={cancelLabelEdit}
                      >
                        キャンセル
                      </button>
                    </div>
                  </form>
                ) : confirmingDeleteConceptId === concept.id ? (
                  <div
                    className="concept-delete-confirmation"
                    role="group"
                    aria-label={`${concept.label}の削除確認`}
                    onPointerDown={(event) => event.stopPropagation()}
                  >
                    <p>
                      {concept.isMergeResult && allowMergeRelease
                        ? mergeReleaseNotice
                        : "この概念を削除しますか？"}
                    </p>
                    <p className="concept-delete-id">
                      ID末尾: {concept.id.slice(-6)}
                    </p>
                    <div className="concept-node-actions">
                      <button
                        className="concept-delete-confirm-button"
                        type="button"
                        disabled={
                          positionSaving ||
                          labelSaving ||
                          deletingConceptId !== null ||
                          editingConceptId !== null
                        }
                        onClick={() => void confirmConceptDelete(concept)}
                      >
                        {deletingConceptId === concept.id
                          ? "削除中…"
                          : "削除する"}
                      </button>
                      <button
                        className="concept-delete-cancel-button"
                        type="button"
                        disabled={deletingConceptId !== null}
                        onClick={cancelConceptDelete}
                      >
                        キャンセル
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <h3>{displayLabel}</h3>
                    <div className="concept-node-actions">
                      <button
                        className="concept-edit-button"
                        type="button"
                        disabled={
                          positionSaving ||
                          labelSaving ||
                          deletingConceptId !== null ||
                          confirmingDeleteConceptId !== null ||
                          editingConceptId !== null
                        }
                        onClick={() => beginLabelEdit(concept)}
                      >
                        編集
                      </button>
                      <button
                        className="concept-delete-button"
                        type="button"
                        aria-label={`「${concept.label}」を削除`}
                        title={
                          concept.isMergeResult && !allowMergeRelease
                        ? "マージの由来情報を保持するため削除できません。"
                            : undefined
                        }
                        disabled={
                          positionSaving ||
                          labelSaving ||
                          deletingConceptId !== null ||
                          confirmingDeleteConceptId !== null ||
                          editingConceptId !== null ||
                          (concept.isMergeResult === true && !allowMergeRelease)
                        }
                        onClick={() => beginConceptDelete(concept)}
                      >
                        {concept.isMergeResult && !allowMergeRelease
                          ? "削除不可"
                          : deletingConceptId === concept.id
                            ? "削除中…"
                            : "削除"}
                      </button>
                    </div>
                    {concept.isMergeResult && (
                      <p className="concept-merge-protected-notice">
                        {allowMergeRelease
                          ? mergeReleaseNotice
                          : "マージの履歴を保持するため、この概念は削除できません。"}
                      </p>
                    )}
                  </>
                )}
                {labelFeedback?.conceptId === concept.id && (
                  <p
                    className={`concept-label-feedback is-${labelFeedback.type}`}
                    role={labelFeedback.type === "error" ? "alert" : "status"}
                    aria-live="polite"
                  >
                    {labelFeedback.message}
                  </p>
                )}
                {deleteFeedback?.conceptId === concept.id && (
                  <p
                    className="concept-delete-feedback"
                    role="alert"
                    aria-live="polite"
                  >
                    {deleteFeedback.message}
                  </p>
                )}
              </article>
            );
          })}
        </div>
        </ReviewFrame>
      </div>
      {!usesMapEditorDrawers && edges.length > 0 && !readOnly && (
        <label className="link-selection-control" htmlFor="link-selection">
          リンク選択
          <select
            id="link-selection"
            value={selectedLinkId ?? ""}
            disabled={
              linkLabelSaving ||
              positionSaving ||
              reconnectingLinkId !== null ||
              deletingLinkId !== null
            }
            onChange={(event) => {
              const link = links.find(
                (candidate) => candidate.id === event.target.value,
              );
              if (link) selectLink(link);
              else cancelLinkLabelEdit();
            }}
          >
            <option value="">リンクを選択してください</option>
            {edges.map((edge) => (
              <option key={edge.id} value={edge.id}>
                {conceptsById.get(edge.source)?.label ?? edge.source} →{" "}
                {edge.label} →{" "}
                {conceptsById.get(edge.target)?.label ?? edge.target}（ID末尾{" "}
                {edge.id.slice(-8)}）
              </option>
            ))}
          </select>
        </label>
      )}
      {!usesMapEditorDrawers && selectedLink && !readOnly && (
        <form
          className="link-label-edit-panel"
          aria-label="リンク名の編集"
          onSubmit={(event) => {
            if (!canEditLinkLabel) {
              event.preventDefault();
              return;
            }
            void handleLinkLabelSubmit(event, selectedLink);
          }}
        >
          <div className="link-label-edit-context">
            <p className="eyebrow">選択中のリンク</p>
            <p className="link-label-edit-summary">
              {selectedSourceConcept?.label ?? selectedLink.sourceConceptId}
              <span aria-hidden="true"> → </span>
              {selectedTargetConcept?.label ?? selectedLink.targetConceptId}
            </p>
            <p className="link-label-edit-id">リンクID: {selectedLink.id}</p>
          </div>
          {canEditLinkLabel ? (
            <>
              <label htmlFor="link-label-edit-input">リンク名</label>
              <input
                id="link-label-edit-input"
                type="text"
                autoComplete="off"
                value={editingLinkLabel}
                disabled={
                  linkLabelSaving ||
                  reconnectingLinkId === selectedLink.id ||
                  deletingLinkId === selectedLink.id
                }
                onChange={(event) => setEditingLinkLabel(event.target.value)}
              />
            </>
          ) : (
            <p className="link-label-fixed">
              キット由来のリンク名：<strong>{selectedLink.label}</strong>
            </p>
          )}
          <div className="link-label-edit-actions">
            {canEditLinkLabel && (
              <>
                <button
                  type="submit"
                  disabled={
                    linkLabelSaving ||
                    reconnectingLinkId === selectedLink.id ||
                    deletingLinkId === selectedLink.id ||
                    !editingLinkLabel.trim()
                  }
                >
                  {linkLabelSaving ? "保存中…" : "保存"}
                </button>
                <button
                  type="button"
                  disabled={
                    linkLabelSaving ||
                    reconnectingLinkId === selectedLink.id ||
                    deletingLinkId === selectedLink.id
                  }
                  onClick={cancelLinkLabelEdit}
                >
                  キャンセル
                </button>
              </>
            )}
            <button
              className="link-delete-button"
              type="button"
              disabled={
                linkLabelSaving ||
                reconnectingLinkId === selectedLink.id ||
                deletingLinkId === selectedLink.id
              }
              onClick={() => beginLinkDeleteConfirmation(selectedLink)}
            >
              リンクを削除
            </button>
          </div>
          {linkLabelFeedback?.linkId === selectedLink.id && (
            <p
              className={`link-label-edit-feedback is-${linkLabelFeedback.type}`}
              role={linkLabelFeedback.type === "error" ? "alert" : "status"}
              aria-live="polite"
            >
              {linkLabelFeedback.message}
            </p>
          )}
          <section className="link-reconnect-panel" aria-label="リンク再接続">
            <h3>接続先変更</h3>
            <div className="link-reconnect-fields">
              <label htmlFor="link-reconnect-source">
                <select
                  id="link-reconnect-source"
                  aria-label="始点"
                  value={reconnectSourceConceptId}
                  disabled={
                    linkLabelSaving ||
                    reconnectingLinkId === selectedLink.id ||
                    deletingLinkId === selectedLink.id
                  }
                  onChange={(event) => {
                    setReconnectSourceConceptId(event.target.value);
                    setLinkReconnectFeedback(null);
                  }}
                >
                  {concepts.map((concept) => (
                    <option key={concept.id} value={concept.id}>
                      {concept.label}（ID末尾 {concept.id.slice(-8)}）
                    </option>
                  ))}
                </select>
              </label>
              <label htmlFor="link-reconnect-target">
                <select
                  id="link-reconnect-target"
                  aria-label="矢印の先"
                  value={reconnectTargetConceptId}
                  disabled={
                    linkLabelSaving ||
                    reconnectingLinkId === selectedLink.id ||
                    deletingLinkId === selectedLink.id
                  }
                  onChange={(event) => {
                    setReconnectTargetConceptId(event.target.value);
                    setLinkReconnectFeedback(null);
                  }}
                >
                  {concepts.map((concept) => (
                    <option key={concept.id} value={concept.id}>
                      {concept.label}（ID末尾 {concept.id.slice(-8)}）
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="link-label-edit-actions">
              <button
                className="link-reconnect-save-button"
                type="button"
                disabled={
                  linkLabelSaving ||
                  reconnectingLinkId === selectedLink.id ||
                  deletingLinkId === selectedLink.id ||
                  (reconnectSourceConceptId === selectedLink.sourceConceptId &&
                    reconnectTargetConceptId === selectedLink.targetConceptId)
                }
                onClick={() => void handleLinkReconnect(selectedLink)}
              >
                {reconnectingLinkId === selectedLink.id
                  ? "再接続中…"
                  : "再接続を保存"}
              </button>
              <button
                type="button"
                disabled={
                  reconnectingLinkId === selectedLink.id ||
                  deletingLinkId === selectedLink.id
                }
                onClick={() => cancelLinkReconnect(selectedLink)}
              >
                接続変更をキャンセル
              </button>
            </div>
            {linkReconnectFeedback?.linkId === selectedLink.id && (
              <p
                className={`link-label-edit-feedback is-${linkReconnectFeedback.type}`}
                role={
                  linkReconnectFeedback.type === "error" ? "alert" : "status"
                }
                aria-live="polite"
              >
                {linkReconnectFeedback.message}
              </p>
            )}
          </section>
        </form>
      )}
      {positionFeedback && (
        <p
          className={`canvas-feedback is-${positionFeedback.type}`}
          role={positionFeedback.type === "error" || positionFeedback.type === "unchanged" ? "alert" : "status"}
          aria-live="polite"
        >
          {positionFeedback.message}
        </p>
      )}
      {canvasDeletion.dialog}
      <p className="canvas-caption">
        {readOnly
          ? "提出済みマップは読み取り専用です。"
          : onLinkPositionSave
            ? `概念やリンクの文字部分は、ドラッグを離した位置で保存します。`
            : `概念をドラッグすると、移動後の位置を保存します。`}
      </p>
    </section>
  );
  return (
    <>
      {canvasSection}
      {contentsConcepts && (
        <MapContents
          key={mapId}
          concepts={contentsConcepts}
          links={edges}
          highlight={contentHighlight}
          onHighlight={setContentHighlight}
          isInView={isContentTargetInView}
        />
      )}
    </>
  );
}

const skippedKbReferenceMessage = "Kit-Buildをスキップしたため、参照マップはありません。";

function SubmittedMapReference({ sessionId, mapType }: { sessionId: string; mapType: "PRIOR" | "KB" }) {
  const name = mapType === "PRIOR" ? "Scratch-Build" : "Kit-Build";
  const route = mapType === "PRIOR" ? "integration-prior-reference" : "integration-kb-reference";
  const [reference, setReference] = useState<HistoricalMapSnapshot | "unavailable" | "skipped" | "error" | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await apiFetch(
          `/api/sessions/${encodeURIComponent(sessionId)}/${route}`,
          { signal: controller.signal },
        );
        if (response.status === 404) {
          const reason = await response.json().catch(() => null);
          if (!controller.signal.aborted) setReference(
            mapType === "KB" && reason?.error === "integration_kb_reference_skipped" ? "skipped" : "unavailable",
          );
          return;
        }
        if (!response.ok) throw new Error("Map reference fetch failed");
        const snapshot: HistoricalMapSnapshot = await response.json();
        if (snapshot.mapType !== mapType || !snapshot.mapId ||
          !Array.isArray(snapshot.concepts) || !Array.isArray(snapshot.links)) {
          throw new Error("invalid map reference");
        }
        if (!controller.signal.aborted) setReference(snapshot);
      } catch {
        if (!controller.signal.aborted) setReference("error");
      }
    }
    void load();
    return () => controller.abort();
  }, [sessionId, mapType, route]);

  if (reference === null) return <p role="status">{name}マップを読み込んでいます…</p>;
  if (reference === "skipped") return <p role="status">{skippedKbReferenceMessage}</p>;
  if (reference === "unavailable") return <p role="status">参照できる提出済み{name}マップがありません。</p>;
  if (reference === "error") return <p role="alert">{name}マップを取得できませんでした。接続を確認してください。</p>;
  return <ReadOnlyMapSnapshot snapshot={reference} title={`本人が提出した${name}マップ`} allowZoom />;
}

export function ReadOnlyMapSnapshot({
  snapshot,
  title,
  allowZoom = false,
  completedReview = false,
  integrationNodeColorMode,
  highlightedConceptIds,
  highlightedLinkIds,
  historyConceptChangeKinds,
  historyLinkChangeKinds,
}: {
  snapshot: HistoricalMapSnapshot;
  title: string;
  allowZoom?: boolean;
  completedReview?: boolean;
  integrationNodeColorMode?: IntegrationNodeColorMode | null;
  highlightedConceptIds?: ReadonlySet<string>;
  highlightedLinkIds?: ReadonlySet<string>;
  historyConceptChangeKinds?: ReadonlyMap<
    string,
    "ADDED" | "REMOVED" | "CHANGED"
  >;
  historyLinkChangeKinds?: ReadonlyMap<string, "ADDED" | "REMOVED" | "CHANGED">;
}) {
  const [zoom, setZoom] = useState(1);
  const maximumZoom = completedReview ? 3 : 1.5;
  // Keep merged-away ancestors in research data, but not in the current visual graph.
  const concepts: Concept[] = snapshot.concepts
    .filter((item) => item.mergedIntoConceptId == null)
    .map((item) => ({
      ...item,
      createdAt: "",
      updatedAt: "",
    }));
  const links: MapLink[] = snapshot.links;
  return (
    <section
      className={`map-history-preview${allowZoom ? " map-study-preview" : ""}`}
      aria-label={title}
    >
      <h4>{title}</h4>
      {allowZoom && (
        <div className="map-study-controls" aria-label={`${title}の表示操作`}>
          <button
            type="button"
            className="session-secondary-button"
            disabled={zoom <= 0.5}
            onClick={() =>
              setZoom((value) =>
                Math.max(0.5, Math.round((value - 0.1) * 10) / 10),
              )
            }
            aria-label={`${title}を縮小`}
          >
            −
          </button>
          <span aria-live="polite">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="session-secondary-button"
            disabled={zoom >= maximumZoom}
            onClick={() =>
              setZoom((value) =>
                Math.min(maximumZoom, Math.round((value + 0.1) * 10) / 10),
              )
            }
            aria-label={`${title}を拡大`}
          >
            ＋
          </button>
          <button
            type="button"
            className="session-secondary-button"
            onClick={() => setZoom(1)}
          >
            全体表示
          </button>
        </div>
      )}
      {allowZoom && (
        <p className="map-study-instructions">
          スクロールバーで上下左右に移動できます。
        </p>
      )}
      <ConceptCanvas
        mapId={snapshot.mapId}
        mapType={snapshot.mapType}
        integrationNodeColorMode={integrationNodeColorMode}
        concepts={concepts}
        links={links}
        highlightedConceptIds={highlightedConceptIds}
        highlightedLinkIds={highlightedLinkIds}
        historyConceptChangeKinds={historyConceptChangeKinds}
        historyLinkChangeKinds={historyLinkChangeKinds}
        kitDefinitionName={null}
        kitConcepts={[]}
        kitLinks={[]}
        readOnly
        snapshotZoom={allowZoom ? zoom : undefined}
        completedReview={completedReview}
        canEditConceptStructure={false}
        canEditLinkLabel={false}
        positionSaving={false}
        positionFeedback={null}
        onLabelSave={async () => undefined}
        onConceptDelete={async () => undefined}
        onLinkLabelSave={async () => undefined}
        onLinkReconnect={async () => undefined}
        onLinkDelete={async () => undefined}
        onKitConceptDrop={async () => undefined}
        onKitLinkCreate={async () => undefined}
        onDragStart={() => undefined}
        onPositionSave={async () => null}
      />
    </section>
  );
}

export function IntegrationConceptMergeForm({
  concepts,
  displayLabelsByConceptId,
  disabled,
  onCancel,
  onMerge,
  onSelectionChange,
  practice,
}: {
  concepts: Concept[];
  displayLabelsByConceptId?: ReadonlyMap<string, string>;
  disabled: boolean;
  onCancel: () => Promise<void>;
  onMerge: (conceptIds: [string, string], label: string) => Promise<void>;
  onSelectionChange?: (conceptIds: [string, string]) => void;
  practice?: {
    optionLabels: ReadonlyMap<string, string>;
    validate: (ids: [string, string], label: string) => string | null;
  };
}) {
  const [firstConceptId, setFirstConceptId] = useState("");
  const [secondConceptId, setSecondConceptId] = useState("");
  const [nameSourceId, setNameSourceId] = useState("");
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<
    { type: "success" | "error" | "saving"; message: string } | undefined
  >();

  const firstConcept = concepts.find(
    (concept) => concept.id === firstConceptId,
  );
  const secondConcept = concepts.find(
    (concept) => concept.id === secondConceptId,
  );
  useCommandGuard(() => saving || firstConceptId || secondConceptId || label
    ? "マージを完了するか、選択と入力を解除してから操作してください。"
    : null);
  const practiceIssue = firstConcept && secondConcept
    ? practice?.validate([firstConcept.id, secondConcept.id], label)
    : null;
  const canMerge =
    !practiceIssue &&
    concepts.length >= 2 &&
    firstConcept !== undefined &&
    secondConcept !== undefined &&
    firstConcept.id !== secondConcept.id &&
    label.trim().length > 0;

  function updateConcept(slot: "first" | "second", conceptId: string) {
    const previousId = slot === "first" ? firstConceptId : secondConceptId;
    const otherId = slot === "first" ? secondConceptId : firstConceptId;
    if (slot === "first") setFirstConceptId(conceptId);
    else setSecondConceptId(conceptId);
    onSelectionChange?.(slot === "first" ? [conceptId, otherId] : [otherId, conceptId]);

    // Keep a manually edited name while its original selection remains.
    if (!nameSourceId || nameSourceId === previousId) {
      const nextSource = concepts.find((concept) => concept.id === (otherId || conceptId));
      setNameSourceId(nextSource?.id ?? "");
      setLabel(nextSource?.label ?? "");
    }
    setFeedback(undefined);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || disabled || !canMerge || !firstConcept || !secondConcept) {
      return;
    }

    const finalLabel = label.trim();
    const firstDisplayLabel =
      displayLabelsByConceptId?.get(firstConcept.id) ?? firstConcept.label;
    const secondDisplayLabel =
      displayLabelsByConceptId?.get(secondConcept.id) ?? secondConcept.label;
    const confirmed = window.confirm(
      `「${firstDisplayLabel}」と「${secondDisplayLabel}」をマージし、「${finalLabel}」として表示します。
${practice ? "元の概念はマージ解除に備えて保持されます。マージしますか？" : "元の概念はマージ済み状態で保持されます。確定しますか？"}`,
    );
    if (!confirmed) {
      void onCancel();
      return;
    }

    setSaving(true);
    setFeedback({ type: "saving", message: "概念をマージ中…" });
    try {
      await onMerge([firstConcept.id, secondConcept.id], finalLabel);
      setFirstConceptId("");
      setSecondConceptId("");
      setNameSourceId("");
      setLabel("");
      setFeedback({ type: "success", message: "概念をマージしました。" });
    } catch (error) {
      setFeedback({
        type: "error",
        message:
          error instanceof Error
            ? error.message
            : "概念をマージできませんでした。マップを再読み込みしてください。",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="integration-concept-merge" aria-label="概念をマージ">
      <div className="integration-concept-merge-heading">
        <h3>概念をマージ</h3>
        <p>
          {practice
            ? "同じ名前でも、異なる名前でもマージできます。2つの概念が同じ内容を表していると思ったら、統合後の名前を決めてください。"
            : "2つの概念を選択し、新しい概念として統合します。候補の自動選択は行いません。"}
        </p>
      </div>
      {concepts.length < 2 ? (
        <p className="integration-concept-merge-empty">
          マージには概念が2件以上必要です。
        </p>
      ) : (
        <form
          className="integration-concept-merge-form"
          onSubmit={handleSubmit}
        >
          <label>
            概念A
            <select
              value={firstConceptId}
              onChange={(event) => updateConcept("first", event.target.value)}
              disabled={saving || disabled}
              required
            >
              <option value="">概念を選択</option>
              {concepts.map((concept) => (
                <option
                  key={concept.id}
                  value={concept.id}
                  disabled={concept.id === secondConceptId}
                >
                  {practice?.optionLabels.get(concept.id) ?? displayLabelsByConceptId?.get(concept.id) ?? concept.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            概念B
            <select
              value={secondConceptId}
              onChange={(event) => updateConcept("second", event.target.value)}
              disabled={saving || disabled}
              required
            >
              <option value="">概念を選択</option>
              {concepts.map((concept) => (
                <option
                  key={concept.id}
                  value={concept.id}
                  disabled={concept.id === firstConceptId}
                >
                  {practice?.optionLabels.get(concept.id) ?? displayLabelsByConceptId?.get(concept.id) ?? concept.label}
                </option>
              ))}
            </select>
          </label>
          <label className="integration-concept-merge-label">
            統合後の名前
            <input
              type="text"
              value={label}
              onChange={(event) => {
                setLabel(event.target.value);
                setFeedback(undefined);
              }}
              autoComplete="off"
              disabled={saving || disabled || !firstConcept || !secondConcept}
              required
            />
          </label>
          {firstConcept && secondConcept && (practice ? (
            <p className="integration-concept-merge-summary" role="status">
              {practiceIssue ?? "統合後の名前は自由に変更できます。"}
            </p>
          ) : (
            <p className="integration-concept-merge-summary">
              「{displayLabelsByConceptId?.get(firstConcept.id) ?? firstConcept.label}」と「{displayLabelsByConceptId?.get(secondConcept.id) ?? secondConcept.label}
              」から新しい概念を作成します。
              元の概念と由来情報はDBに保持されます。
            </p>
          ))}
          <button type="submit" disabled={saving || disabled || !canMerge}>
            {saving ? "マージ中…" : "マージ"}
          </button>
        </form>
      )}
      {feedback && (
        <p
          className={`integration-concept-merge-feedback is-${feedback.type}`}
          role={feedback.type === "error" ? "alert" : "status"}
          aria-live="polite"
        >
          {feedback.message}
        </p>
      )}
    </section>
  );
}

function AddConceptForm({
  mapId,
  concepts,
  disabled = false,
  onCreated,
}: {
  mapId: string;
  concepts: Concept[];
  disabled?: boolean;
  onCreated: (concept: Concept) => void;
}) {
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<
    { type: "success" | "error"; message: string } | undefined
  >();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedLabel = label.trim();

    if (!trimmedLabel || saving) return;

    setSaving(true);
    setFeedback(undefined);
    const position = getNextPosition(concepts);

    try {
      const response = await apiFetch(
        `/api/maps/${encodeURIComponent(mapId)}/concepts`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            label: trimmedLabel,
            ...position,
            clientTimestamp: new Date().toISOString(),
          }),
        },
      );

      if (!response.ok) {
        const errorBody = (await response.json().catch(() => null)) as {
          message?: unknown;
        } | null;
        const message =
          response.status === 404
            ? `マップが見つからないため、概念を保存できませんでした。`
            : typeof errorBody?.message === "string"
              ? uiText(errorBody.message)
              : `概念を保存できませんでした。時間をおいて再度お試しください。`;

        setFeedback({ type: "error", message });
        return;
      }

      const concept = (await response.json()) as Concept;
      onCreated(concept);
      setLabel("");
      setFeedback({ type: "success", message: `概念を追加しました。` });
    } catch {
      setFeedback({
        type: "error",
        message:
          "保存結果を確認できませんでした。接続を確認してからマップを再読み込みしてください。",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="add-concept-form" onSubmit={handleSubmit}>
      <label htmlFor="concept-label">概念を追加</label>
      <div className="add-concept-controls">
        <input
          id="concept-label"
          name="label"
          type="text"
          autoComplete="off"
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          placeholder="概念名を入力"
          disabled={saving || disabled}
          required
        />
        <button type="submit" disabled={saving || disabled || !label.trim()}>
          {saving ? "保存中…" : "追加"}
        </button>
      </div>
      {feedback && (
        <p
          className={`form-feedback is-${feedback.type}`}
          role={feedback.type === "error" ? "alert" : "status"}
          aria-live="polite"
        >
          {feedback.message}
        </p>
      )}
    </form>
  );
}

function AddLinkForm({
  disabled,
  onStart,
}: {

  disabled: boolean;
  onStart: (label: string) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [feedback, setFeedback] = useState<
    { type: "success" | "error"; message: string } | undefined
  >();

  function cancel() {
    setIsOpen(false);
    setLabel("");
    setFeedback(undefined);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;

    if (!label.trim()) {
      setFeedback({ type: "error", message: `リンク名を入力してください。` });
      return;
    }

    onStart(label.trim());
    setIsOpen(false);
    setLabel("");
    setFeedback({
      type: "success",
      message:
        `リンクをキャンバスへ追加しました。`,
    });
  }

  return (
    <section className="add-link-section" aria-label="リンク作成">
      {!isOpen && (
        <button
          className="add-link-open-button"
          type="button"
          disabled={disabled}
          onClick={() => {
            setFeedback(undefined);
            setIsOpen(true);
          }}
        >
          リンクを追加
        </button>
      )}
      {isOpen && (
        <form className="add-link-form" onSubmit={handleSubmit}>
          <div className="add-link-fields">
            <label htmlFor="link-label">
              リンク名
              <input
                id="link-label"
                name="label"
                type="text"
                autoComplete="off"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder="例: 行う"
                disabled={disabled}
                required
              />
            </label>
          </div>
          <div className="add-link-actions">
            <button
              className="add-link-submit-button"
              type="submit"
              disabled={disabled || !label.trim()}
            >
              リンクを追加
            </button>
            <button
              className="add-link-cancel-button"
              type="button"
              onClick={cancel}
              disabled={disabled}
            >
              キャンセル
            </button>
          </div>
          {feedback && (
            <p
              className={`form-feedback is-${feedback.type}`}
              role={feedback.type === "error" ? "alert" : "status"}
              aria-live="polite"
            >
              {feedback.message}
            </p>
          )}
        </form>
      )}
      {!isOpen && feedback && (
        <p
          className={`form-feedback is-${feedback.type}`}
          role={feedback.type === "error" ? "alert" : "status"}
          aria-live="polite"
        >
          {feedback.message}
        </p>
      )}
    </section>
  );
}

function IntegrationKitAssignmentPanel({
  availableKitDefinitions,
  disabled,
  onAssignKit,
}: {
  availableKitDefinitions: KitDefinitionOption[];

  disabled: boolean;
  onAssignKit: (kitDefinitionId: string) => Promise<void>;
}) {
  const [selectedKitDefinitionId, setSelectedKitDefinitionId] = useState(
    availableKitDefinitions[0]?.id ?? "",
  );
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<
    { type: "success" | "error" | "saving"; message: string } | undefined
  >();

  async function handleAssignKit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedKitDefinitionId || saving || disabled) return;

    setSaving(true);
    setFeedback({ type: "saving", message: "キットを設定中…" });
    try {
      await onAssignKit(selectedKitDefinitionId);
      setFeedback({
        type: "success",
        message: "キットを設定しました。",
      });
    } catch (error) {
      setFeedback({
        type: "error",
        message:
          error instanceof Error
            ? error.message
            : "キットを設定できませんでした。",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="integration-kit-concepts" aria-label="キット選択">
      <div className="integration-kit-heading">
        <div>
          <h3>活動で使うキット</h3>
          <p>キットを設定すると、取り込める部品がキット一覧に表示されます。</p>
        </div>
      </div>
      {availableKitDefinitions.length === 0 ? (
        <p className="integration-kit-empty">
          選択できるキットがありません。ゴールマップからキットを作成してください。
        </p>
      ) : (
        <form
          className="integration-kit-select-form"
          onSubmit={handleAssignKit}
        >
          <label htmlFor="integration-kit-definition">
            キット
            <select
              id="integration-kit-definition"
              value={selectedKitDefinitionId}
              onChange={(event) =>
                setSelectedKitDefinitionId(event.target.value)
              }
              disabled={saving || disabled}
              required
            >
              {availableKitDefinitions.map((kit) => (
                <option key={kit.id} value={kit.id}>
                  {kit.name}（{kit.id}）
                </option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            disabled={saving || disabled || !selectedKitDefinitionId}
          >
            {saving ? "設定中…" : "キットを設定"}
          </button>
        </form>
      )}
      {feedback && (
        <p
          className={`integration-kit-feedback is-${feedback.type}`}
          role={feedback.type === "error" ? "alert" : "status"}
          aria-live="polite"
        >
          {feedback.message}
        </p>
      )}
    </section>
  );
}

function getNextPosition(concepts: Concept[]) {
  const maxSlots = concepts.length * 3 + 3;

  for (let slot = 0; slot < maxSlots; slot += 1) {
    const positionX = 80 + (slot % 3) * 300;
    const positionY = 100 + Math.floor(slot / 3) * 140;
    const isOccupied = concepts.some(
      (concept) =>
        Math.abs(concept.positionX - positionX) < 200 &&
        Math.abs(concept.positionY - positionY) < 110,
    );

    if (!isOccupied) return { positionX, positionY };
  }

  return { positionX: 80, positionY: 100 + concepts.length * 140 };
}

function getInitialConceptPosition(concepts: Concept[]): ConceptPosition {
  const candidates: ConceptPosition[] = [
    { positionX: 380, positionY: 220 },
    { positionX: 80, positionY: 100 },
    { positionX: 680, positionY: 100 },
    { positionX: 80, positionY: 380 },
    { positionX: 680, positionY: 380 },
    { positionX: 380, positionY: 60 },
    { positionX: 380, positionY: 390 },
  ];
  const openPosition = candidates.find(
    (candidate) =>
      !concepts.some(
        (concept) =>
          Math.abs(concept.positionX - candidate.positionX) < 200 &&
          Math.abs(concept.positionY - candidate.positionY) < 110,
      ),
  );

  return openPosition ?? getNextPosition(concepts);
}
