import type { RunKind } from "./experiment-run-list-location";
import type { HistoricalMapSnapshot as Graph } from "./MapPage";

export const mapNames = { PRIOR: "SB", KB: "KB", INTEGRATION: "統合" } as const;
type Kind = keyof typeof mapNames;
const kinds = Object.keys(mapNames) as Kind[];

const protocol = "SBKB_INTEGRATION_V1";
const contract = "sbkb-integration-research-v1";
type SavedMap = Pick<Graph, "concepts" | "links"> & {
  type: Kind;
  id: string;
  sessionStageId: string;
  status: string;
  submittedAt: string | null;
  autoSubmittedAt?: string | null;
};
type ResearchSession = {
  outputContract: string;
  experiment: {
    runId: string;
    runKind: string;
    kbSkipped: boolean;
    skippedKbDraftId: string | null;
  };
  stages: {
    id: string;
    sessionId: string;
    stageType: string;
    mapId: string | null;
    status: string;
  }[];
  session: { protocolKey: string; id: string; participantCode: string | null };
  maps: SavedMap[];
  integrationStates?: {
    mapId: string | null;
    submission: {
      status: string;
      reason: string | null;
      state: Graph | null;
      submittedAt: string | null;
      eventType: string | null;
      eventId: string | null;
    };
  };
};
type ResearchRun = {
  protocolKey: string;
  outputContract: string;
  run: { id: string; runKind: string };
  sessions: ResearchSession[];
};
export type MapResult = {
  kind: Kind;
  status: "提出済み" | "未提出" | "スキップ" | "取得不能";
  reason?: string;
  submittedAt?: string;
  method?: "自動" | "手動";
  graph?: Graph;
};

function validGraph(graph: Graph) {
  if (!Array.isArray(graph.concepts) || !Array.isArray(graph.links))
    return false;
  const nodes = new Set<string>();
  for (const node of graph.concepts) {
    if (
      !node?.id ||
      node.mapId !== graph.mapId ||
      nodes.has(node.id) ||
      typeof node.label !== "string" ||
      !Number.isFinite(node.positionX) ||
      !Number.isFinite(node.positionY)
    )
      return false;
    nodes.add(node.id);
  }
  for (const node of graph.concepts)
    if (node.mergedIntoConceptId != null) nodes.delete(node.id);
  const links = new Set<string>();
  for (const link of graph.links) {
    if (
      !link?.id ||
      link.mapId !== graph.mapId ||
      links.has(link.id) ||
      typeof link.label !== "string" ||
      !nodes.has(link.sourceConceptId) ||
      !nodes.has(link.targetConceptId) ||
      ((link.labelPositionX != null || link.labelPositionY != null) &&
        (!Number.isFinite(link.labelPositionX) ||
          !Number.isFinite(link.labelPositionY)))
    )
      return false;
    links.add(link.id);
  }
  return true;
}

function submittedMap(raw: ResearchSession, kind: Kind): MapResult {
  const unavailable = (reason: string): MapResult => ({
    kind,
    status: "取得不能",
    reason,
  });
  const map = raw.maps.find((m) => m.type === kind);
  const stage = raw.stages.find((s) => s.stageType === kind + "_MAP");
  if (kind === "KB" && raw.experiment.kbSkipped) {
    if (
      stage?.status !== "COMPLETED" ||
      map?.status !== "DRAFT" ||
      map.submittedAt ||
      map.id !== raw.experiment.skippedKbDraftId
    )
      return unavailable("提出記録とスキップ記録が一致しません。");
    return { kind, status: "スキップ", reason: "KB活動をスキップしました。" };
  }
  if (stage?.status === "COMPLETED" && (!map || map.status !== "SUBMITTED"))
    return unavailable("活動は完了していますが、提出記録がありません。");
  if (!map || (map.status === "DRAFT" && !map.submittedAt))
    return { kind, status: "未提出", reason: "正式提出が記録されていません。" };
  if (
    !map.id ||
    map.status !== "SUBMITTED" ||
    typeof map.submittedAt !== "string" ||
    !Number.isFinite(Date.parse(map.submittedAt)) ||
    (map.autoSubmittedAt != null &&
      (!Number.isFinite(Date.parse(map.autoSubmittedAt)) ||
        Date.parse(map.autoSubmittedAt) !== Date.parse(map.submittedAt)))
  ) {
    return unavailable("提出状態・時刻を確認できません。");
  }
  let graph: Graph;
  let method: MapResult["method"] = "手動";
  if (kind === "INTEGRATION") {
    // Never substitute an initial or read-time graph for the accepted submission.
    const states = raw.integrationStates;
    const submission = states?.submission;
    if (!submission || submission.status !== "AVAILABLE" || !submission.state) {
      // Keep known submission metadata independent of snapshot availability.
      return {
        ...unavailable("提出時点の記録を取得できません。"),
        submittedAt: map.submittedAt,
        method: map.autoSubmittedAt ? "自動" : "手動",
      };
    }
    graph = submission.state;
    if (
      !submission.eventId ||
      (submission.eventType === "MAP_AUTO_SUBMIT") !== !!map.autoSubmittedAt ||
      states.mapId !== map.id ||
      graph.mapId !== map.id ||
      graph.mapType !== kind ||
      submission.submittedAt !== map.submittedAt ||
      !["MAP_SUBMIT", "MAP_AUTO_SUBMIT"].includes(submission.eventType ?? "")
    ) {
      return unavailable("提出記録がマップと一致しません。");
    }
    if (submission.eventType === "MAP_AUTO_SUBMIT") method = "自動";
  } else {
    graph = {
      mapId: map.id,
      mapType: kind,
      concepts: map.concepts,
      links: map.links,
    };
  }
  if (!validGraph(graph))
    return unavailable("マップの要素または接続先を確認できません。");
  return {
    kind,
    status: "提出済み",
    submittedAt: map.submittedAt,
    method,
    graph,
  };
}

export function parseSubmittedMaps(
  raw: ResearchRun,
  runId: string,
  runKind: RunKind,
) {
  if (
    raw?.run?.id !== runId ||
    raw.protocolKey !== protocol ||
    raw.outputContract !== contract ||
    raw.run.runKind !== runKind ||
    !Array.isArray(raw.sessions)
  )
    throw new Error("実施情報が一致しません。");
  const seen = new Set<string>();
  const mapIds = new Set<string>();
  const stageIds = new Set<string>();
  return raw.sessions.map((item, index) => {
    const { id, participantCode } = item.session;
    if (
      item.outputContract !== contract ||
      item.session.protocolKey !== protocol ||
      item.experiment.runId !== runId ||
      item.experiment.runKind !== raw.run.runKind ||
      typeof item.experiment.kbSkipped !== "boolean" ||
      (item.experiment.kbSkipped && raw.run.runKind !== "rehearsal") ||
      (participantCode != null && typeof participantCode !== "string") ||
      typeof id !== "string" ||
      !id ||
      seen.has(id) ||
      !Array.isArray(item.stages) ||
      !Array.isArray(item.maps)
    ) {
      throw new Error("参加者情報が一致しません。");
    }
    // The run export contains all sessions. Never attach another session's
    // graph to this participant's comparison or ZIP directory.
    for (const kind of kinds) {
      const stages = item.stages.filter(
        (stage) => stage.stageType === kind + "_MAP",
      );
      const stage = stages[0];
      const maps = item.maps.filter((m) => m.type === kind);
      const map = maps[0];
      if (
        stages.length !== 1 ||
        !stage.id ||
        stageIds.has(stage.id) ||
        stage.sessionId !== id ||
        maps.length > 1 ||
        stage.mapId !== (map?.id ?? null) ||
        (map &&
          (!map.id || map.sessionStageId !== stage.id || mapIds.has(map.id)))
      ) {
        throw new Error("参加者情報が一致しません。");
      }
      stageIds.add(stage.id);
      if (map) mapIds.add(map.id);
    }
    seen.add(id);
    return {
      number: "参加者" + String(index + 1).padStart(3, "0"),
      id,
      participantCode: participantCode ?? "",
      runKind: raw.run.runKind,
      maps: kinds.map((kind) => submittedMap(item, kind)),
    };
  });
}
export type Participant = ReturnType<typeof parseSubmittedMaps>[number];
