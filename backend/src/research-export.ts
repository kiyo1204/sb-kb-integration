import { researchSessionEligible } from "./research-session-scope.js";
import { integrationResearchStates } from "./experiment-research-states.js";
import { surveySnapshot } from "./surveys.js";
import {redactResearchOutput} from "./research-output-safety.js";
import {deliverySnapshot} from "./delivery-reports.js";
import type { PoolClient } from "pg";
import { assessmentSnapshot } from "./assessments.js";
import { readStoredIntegrationDisplaySettings } from "./integration-display-settings.js";

const EXPECTED_STAGE_TYPES = [
  "LESSON",
  "PRIOR_MAP",
  "KB_MAP",
  "INTEGRATION_MAP",
] as const;

const MAP_TYPE_BY_STAGE = {
  PRIOR_MAP: "PRIOR",
  KB_MAP: "KB",
  INTEGRATION_MAP: "INTEGRATION",
} as const;

export type SessionRawExportWarning = {
  code: string;
  message: string;
  stageId?: string;
};

export type SessionRawExport = {
  exportVersion: 1 | 2 | 3 | 4;
  outputContract?: "sbkb-integration-research-v1";
  experiment?: Record<string, unknown>;
  integrationStates?: Awaited<ReturnType<typeof integrationResearchStates>>;
  exportedAt: string;
  warnings: SessionRawExportWarning[];
  session: {
    id: string;
    status: string;
    createdAt: string;
    startedAt: string | null;
    completedAt: string | null;
    protocolKey: string;
    participantCode: string | null;
    lessonVideoUrl: string | null;
    researchKitDefinitionId: string | null;
    studyGroup?: string | null;
    groupActivitySeconds?: number | null;
  };
  stages: Array<Record<string, unknown>>;
  maps: Array<Record<string, unknown>>;
  goalMaps: Array<Record<string, unknown>>;
  kitDefinitions: Array<Record<string, unknown>>;
  seedConcepts?: Array<Record<string,unknown>>;
  survey?: Awaited<ReturnType<typeof surveySnapshot>>;
  assessment?: Awaited<ReturnType<typeof assessmentSnapshot>>;
  delivery?: Awaited<ReturnType<typeof deliverySnapshot>>;
};

export type SessionRawExportResult =
  | { kind: "not_found" }
  | { kind: "not_completed"; status: string }
  | { kind: "inconsistent"; detail: string }
  | { kind: "exported"; value: SessionRawExport };

type SessionRow = {
  id: string;
  status: string;
  createdAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
  protocolKey: string;
  participantCode: string | null;
  lessonVideoUrl: string | null;
  researchKitDefinitionId: string | null;
  studyGroup: string | null;
  groupActivitySeconds: number | null;
};

type StageRow = {
  id: string;
  sessionId: string;
  stageType: string;
  orderIndex: number;
  status: string;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
};

type MapRow = {
  id: string;
  type: string;
  status: string;
  basedOnMapId: string | null;
  sessionStageId: string | null;
  kitDefinitionId: string | null;
  createdAt: Date;
  submittedAt: Date | null;
  autoSubmittedAt: Date | null;
};

type ConceptRow = {
  id: string;
  mapId: string;
  label: string;
  positionX: number;
  positionY: number;
  mergedIntoConceptId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type LinkRow = {
  labelPositionX?:number|null;
  labelPositionY?:number|null;
  id: string;
  mapId: string;
  sourceConceptId: string;
  targetConceptId: string;
  label: string;
  createdAt: Date;
  updatedAt: Date;
};

function unique(values: Array<string | null>): string[] {
  return [
    ...new Set(values.filter((value): value is string => value !== null)),
  ];
}

function iso(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

function assertSameSet(values: string[], expected: readonly string[]) {
  return (
    values.length === expected.length &&
    values.every((value, index) => value === expected[index])
  );
}

type SessionExportScope = { expectedRunId?: string; includeDisplaySettings?: boolean };

export async function buildSessionRawExport(
  client: PoolClient,
  sessionId: string,
  scope: SessionExportScope = {},
): Promise<SessionRawExportResult> {
  const result = await readSessionExportSource(client, sessionId, scope);
  if (result.kind !== "exported") return result;
  return { kind: "exported", value: await redactResearchOutput(result.value, client) };
}

/** The unredacted object stays private to this module. */
async function readSessionExportSource(
  client: PoolClient,
  sessionId: string,
  { expectedRunId, includeDisplaySettings = false }: SessionExportScope,
): Promise<SessionRawExportResult> {
  const sessionResult = await client.query<SessionRow>(
    `SELECT id, status, created_at AS "createdAt",
            started_at AS "startedAt", completed_at AS "completedAt",
            protocol_key AS "protocolKey",
            participant_code AS "participantCode",
            lesson_video_url AS "lessonVideoUrl",
            research_kit_definition_id AS "researchKitDefinitionId",
            study_group AS "studyGroup", group_activity_seconds AS "groupActivitySeconds"
     FROM sessions WHERE id = $1::uuid
       AND ($2::uuid IS NULL OR EXISTS (
         SELECT 1 FROM experiment_run_sessions member
         WHERE member.session_id = sessions.id AND member.run_id = $2::uuid
       ))
       AND ${researchSessionEligible("sessions.id", true)}`,
    [sessionId, expectedRunId ?? null],
  );
  const session = sessionResult.rows[0];
  if (!session) return { kind: "not_found" };
  if (!["STAGE1_4", "STAGE1_6", "STAGE1_5", "SBKB_INTEGRATION_V1"].includes(session.protocolKey)) return { kind: "not_found" };
  const isExperiment = session.protocolKey === "SBKB_INTEGRATION_V1";
  const experiment = isExperiment ? (await client.query(`SELECT r.id AS "runId",r.state AS "runState",r.created_at AS "runCreatedAt",r.material_version_id AS "materialVersionId",v.title AS "materialTitle",v.integration_seconds AS "integrationSeconds",x.integration_deadline_mode AS "integrationDeadlineMode",x.catalog_version_id AS "catalogVersionId",cv.version_number AS "materialVersion",r.planned_participants AS "plannedParticipants",p.registered_at AS "registeredAt",
           x.run_kind AS "runKind", COALESCE((to_jsonb(x)->>'lesson_video_enabled')::boolean,true) AS "lessonVideoEnabled", skip.stage_id IS NOT NULL AS "kbSkipped",
           skip.draft_map_id AS "skippedKbDraftId"
           ${includeDisplaySettings ? `, x.integration_kit_display_mode AS "integrationKitDisplayMode",
             x.integration_node_color_mode AS "integrationNodeColorMode"` : ""}
    FROM experiment_run_sessions p JOIN experiment_runs r ON r.id=p.run_id JOIN experiment_material_versions v ON v.id=r.material_version_id JOIN experiment_run_catalog x ON x.run_id=r.id JOIN material_catalog_versions cv ON cv.id=x.catalog_version_id AND cv.foundation_version_id=v.id
    JOIN sessions s ON s.id=p.session_id
    LEFT JOIN session_stages kb ON kb.session_id = p.session_id AND kb.stage_type='KB_MAP'
    LEFT JOIN experiment_rehearsal_kb_skips skip ON skip.stage_id = kb.id
    WHERE p.session_id=$1 AND s.research_kit_definition_id=v.kit_id AND s.lesson_video_url=v.video_ref AND s.group_activity_seconds IS NOT DISTINCT FROM v.integration_seconds AND (v.integration_seconds IS NOT NULL OR (s.protocol_key='SBKB_INTEGRATION_V1' AND x.integration_deadline_mode='manual_only')) AND s.study_group IS NULL`, [sessionId])).rows[0] : undefined;
  if (isExperiment && !experiment) return {kind:"inconsistent",detail:"Experiment membership or pinned material is inconsistent."};
  if (includeDisplaySettings && experiment &&
      !readStoredIntegrationDisplaySettings(experiment.integrationKitDisplayMode, experiment.integrationNodeColorMode))
    return { kind: "inconsistent", detail: "Experiment display settings are inconsistent." };
  if (!isExperiment && session.status !== "COMPLETED") {
    return { kind: "not_completed", status: session.status };
  }

  const stageResult = await client.query<StageRow>(
    `SELECT id, session_id AS "sessionId", stage_type AS "stageType",
            order_index AS "orderIndex", status,
            started_at AS "startedAt", completed_at AS "completedAt",
            created_at AS "createdAt"
     FROM session_stages
     WHERE session_id = $1::uuid
     ORDER BY order_index ASC, id ASC`,
    [sessionId],
  );
  const stages = stageResult.rows;
  if (
    !assertSameSet(
      stages.map((stage) => stage.stageType),
      (session.protocolKey === "STAGE1_4" || isExperiment) ?
        (experiment?.lessonVideoEnabled === false ? EXPECTED_STAGE_TYPES.filter((type) => type !== "LESSON") : EXPECTED_STAGE_TYPES) : session.protocolKey === "STAGE1_5" ? ["LESSON","PRIOR_MAP","KB_MAP","INTEGRATION_MAP","SURVEY"] :
        ["LESSON", "PRIOR_MAP", "KB_MAP", "PRE_ASSESSMENT", session.studyGroup === "EXPERIMENTAL" ? "INTEGRATION_MAP" : "SELF_STUDY", "POST_ASSESSMENT"],
    ) ||
    stages.some(
      (stage, index) =>
        stage.orderIndex !== index ||
        (isExperiment ? (stage.status === "COMPLETED" && (!stage.startedAt || !stage.completedAt)) || (stage.status === "IN_PROGRESS" && !stage.startedAt) || (session.status === "COMPLETED" && stage.status !== "COMPLETED") : stage.status !== "COMPLETED" || !stage.startedAt || !stage.completedAt),
    )
  ) {
    return {
      kind: "inconsistent",
      detail: "COMPLETED Session does not have the expected ordered completed stages.",
    };
  }

  const stageIds = stages.map((stage) => stage.id);
  const assignedMapResult = await client.query<MapRow>(
    `SELECT id, type, status, based_on_map_id AS "basedOnMapId",
            session_stage_id AS "sessionStageId",
            kit_definition_id AS "kitDefinitionId",
            created_at AS "createdAt", submitted_at AS "submittedAt", auto_submitted_at AS "autoSubmittedAt"
     FROM maps
     WHERE session_stage_id = ANY($1::uuid[])
     ORDER BY session_stage_id ASC, created_at ASC, id ASC`,
    [stageIds],
  );
  const sessionMaps = assignedMapResult.rows;
  const stageOrderById = new Map(
    stages.map((stage) => [stage.id, stage.orderIndex]),
  );
  sessionMaps.sort(
    (left, right) =>
      (stageOrderById.get(left.sessionStageId ?? "") ??
        Number.MAX_SAFE_INTEGER) -
      (stageOrderById.get(right.sessionStageId ?? "") ??
        Number.MAX_SAFE_INTEGER),
  );
  const mapByStageId = new Map(
    sessionMaps.map((map) => [map.sessionStageId, map]),
  );
  const warnings: SessionRawExportWarning[] = [];

  for (const stage of stages) {
    const expectedMapType =
      MAP_TYPE_BY_STAGE[stage.stageType as keyof typeof MAP_TYPE_BY_STAGE];
    const map = mapByStageId.get(stage.id);
    if (!expectedMapType) {
      if (map) {
        return {
          kind: "inconsistent",
          detail: `Non-map stage ${stage.id} unexpectedly has a Map.`,
        };
      }
      continue;
    }
    // A skipped KB stage is complete, but its retained draft is not a submission.
    if (stage.stageType === "KB_MAP" && experiment?.kbSkipped) {
      if (experiment.runKind !== "rehearsal" || stage.status !== "COMPLETED" ||
          !map || map.id !== experiment.skippedKbDraftId || map.type !== "KB" ||
          map.status !== "DRAFT" || map.submittedAt || map.autoSubmittedAt) {
        return { kind: "inconsistent", detail: "Rehearsal skip and retained KB draft disagree." };
      }
      continue;
    }
    if (!map) {
      if (isExperiment && stage.status !== "COMPLETED") continue;
      warnings.push({
        code: "MISSING_MAP_FOR_STAGE",
        message: `No Map is associated with completed ${stage.stageType} stage.`,
        stageId: stage.id,
      });
      continue;
    }
    if (map.type !== expectedMapType) {
      return {
        kind: "inconsistent",
        detail: `Map ${map.id} has type ${map.type}; expected ${expectedMapType}.`,
      };
    }
    if ((!isExperiment || stage.status === "COMPLETED") && (map.status !== "SUBMITTED" || !map.submittedAt)) {
      return {
        kind: "inconsistent",
        detail: `Map ${map.id} is not submitted although its Session is completed.`,
      };
    }
  }

  const kitIds = unique([...sessionMaps.map((map) => map.kitDefinitionId), ...(isExperiment ? [session.researchKitDefinitionId] : [])]);
  const kitResult = kitIds.length
    ? await client.query<{
        id: string;
        goalMapId: string;
        name: string;
        createdAt: Date;
      }>(
        `SELECT id, goal_map_id AS "goalMapId", name,
                created_at AS "createdAt"
         FROM kit_definitions
         WHERE id = ANY($1::uuid[])
         ORDER BY id ASC`,
        [kitIds],
      )
    : { rows: [] };
  if (kitResult.rows.length !== kitIds.length) {
    return {
      kind: "inconsistent",
      detail: "A Session Map references a missing KitDefinition.",
    };
  }

  const goalMapIds = unique(kitResult.rows.map((kit) => kit.goalMapId));
  const goalMapResult = goalMapIds.length
    ? await client.query<MapRow>(
        `SELECT id, type, status, based_on_map_id AS "basedOnMapId",
                session_stage_id AS "sessionStageId",
                kit_definition_id AS "kitDefinitionId",
                created_at AS "createdAt", submitted_at AS "submittedAt", auto_submitted_at AS "autoSubmittedAt"
         FROM maps WHERE id = ANY($1::uuid[])
         ORDER BY id ASC`,
        [goalMapIds],
      )
    : { rows: [] };
  if (goalMapResult.rows.length !== goalMapIds.length) {
    return {
      kind: "inconsistent",
      detail: "A KitDefinition references a missing Goal Map.",
    };
  }
  if (goalMapResult.rows.some((map) => map.type !== "GOAL")) {
    return {
      kind: "inconsistent",
      detail: "A KitDefinition source Map is not a GOAL Map.",
    };
  }

  const allMaps = [...sessionMaps, ...goalMapResult.rows].filter(
    (map, index, values) =>
      values.findIndex((item) => item.id === map.id) === index,
  );
  const allMapIds = allMaps.map((map) => map.id);
  const conceptsResult = allMapIds.length
    ? await client.query<ConceptRow>(
        `SELECT id, map_id AS "mapId", label, position_x AS "positionX",
                position_y AS "positionY",
                merged_into_concept_id AS "mergedIntoConceptId",
                created_at AS "createdAt", updated_at AS "updatedAt"
         FROM concepts
         WHERE map_id = ANY($1::uuid[])
         ORDER BY map_id ASC, created_at ASC, id ASC`,
        [allMapIds],
      )
    : { rows: [] };
  const concepts = conceptsResult.rows;
  const conceptIds = concepts.map((concept) => concept.id);

  const linksResult = allMapIds.length
    ? await client.query<LinkRow>(
        `SELECT id, map_id AS "mapId",
                source_concept_id AS "sourceConceptId",
                target_concept_id AS "targetConceptId", label,label_position_x AS "labelPositionX",label_position_y AS "labelPositionY",
                created_at AS "createdAt", updated_at AS "updatedAt"
         FROM links
         WHERE map_id = ANY($1::uuid[])
         ORDER BY map_id ASC, created_at ASC, id ASC`,
        [allMapIds],
      )
    : { rows: [] };
  const links = linksResult.rows;
  const linkIds = links.map((link) => link.id);

  const conceptProvenanceResult = conceptIds.length
    ? await client.query<{
        id: string;
        targetConceptId: string;
        sourceConceptId: string;
        relationType: string;
        createdAt: Date;
      }>(
        `SELECT id, target_concept_id AS "targetConceptId",
                source_concept_id AS "sourceConceptId",
                relation_type AS "relationType", created_at AS "createdAt"
         FROM concept_provenance
         WHERE target_concept_id = ANY($1::uuid[])
         ORDER BY created_at ASC, id ASC`,
        [conceptIds],
      )
    : { rows: [] };
  const linkProvenanceResult = linkIds.length
    ? await client.query<{
        id: string;
        targetLinkId: string;
        sourceLinkId: string;
        relationType: string;
        createdAt: Date;
      }>(
        `SELECT id, target_link_id AS "targetLinkId",
                source_link_id AS "sourceLinkId",
                relation_type AS "relationType", created_at AS "createdAt"
         FROM link_provenance
         WHERE target_link_id = ANY($1::uuid[])
         ORDER BY created_at ASC, id ASC`,
        [linkIds],
      )
    : { rows: [] };
  const operationLogResult = allMapIds.length
    ? await client.query<{
        id: string;
        mapId: string;
        operationType: string;
        targetType: string;
        targetId: string;
        before: unknown;
        after: unknown;
        sequenceNumber: string;
        relatedOperationLogId: string | null;
        clientTimestamp: Date | null;
        serverTimestamp: Date;
      }>(
        `SELECT id, map_id AS "mapId", operation_type AS "operationType",
                target_type AS "targetType", target_id AS "targetId",
                before, after, sequence_number AS "sequenceNumber",
                related_operation_log_id AS "relatedOperationLogId",
                client_timestamp AS "clientTimestamp",
                server_timestamp AS "serverTimestamp"
         FROM map_operation_logs
         WHERE map_id = ANY($1::uuid[])
         ORDER BY map_id ASC, sequence_number ASC, id ASC`,
        [allMapIds],
      )
    : { rows: [] };
  const eventTable = (await client.query<{ exists: string | null }>("SELECT to_regclass('research_events')::text AS exists")).rows[0]?.exists;
  const eventResult = allMapIds.length && eventTable
    ? await client.query<{
        eventId: string; mapId: string; schemaVersion: number; eventType: string;
        actorType: string; outcome: string; targetType: string; targetId: string | null;
        sequenceNumber: string; relatedEventId: string | null; relatedLegacyOperationLogId: string | null;
        before: unknown; after: unknown; clientTimestamp: Date | null; serverTimestamp: Date;
      }>(`SELECT event_id AS "eventId", map_id AS "mapId", schema_version AS "schemaVersion",
        event_type AS "eventType", actor_type AS "actorType", outcome,
        target_type AS "targetType", target_id AS "targetId", sequence_number AS "sequenceNumber",
        related_event_id AS "relatedEventId", related_legacy_operation_log_id AS "relatedLegacyOperationLogId",
        before_state AS before, after_state AS after,
        client_timestamp AS "clientTimestamp", server_timestamp AS "serverTimestamp"
        FROM research_events WHERE session_id=$1::uuid AND map_id=ANY($2::uuid[]) AND schema_version IN (2,5)
        ORDER BY map_id,sequence_number`, [sessionId, allMapIds])
    : { rows: [] };
  if (eventResult.rows.length) {
    const boundaryResult=await client.query<{mapId:string;legacyCount:string;legacyLastId:string|null}>(
      `SELECT map_id AS "mapId",legacy_count AS "legacyCount",legacy_last_id AS "legacyLastId"
       FROM map_history_boundaries WHERE map_id=ANY($1::uuid[])`,[allMapIds]);
    const boundaries=new Map(boundaryResult.rows.map(row=>[row.mapId,row]));
    const legacyByMap=new Map<string,typeof operationLogResult.rows>();
    for(const log of operationLogResult.rows) legacyByMap.set(log.mapId,[...(legacyByMap.get(log.mapId)??[]),log]);
    for(const mapId of new Set(eventResult.rows.map(event=>event.mapId))) {
      const old=legacyByMap.get(mapId)??[];
      const boundary=boundaries.get(mapId);
      if(!boundary||Number(boundary.legacyCount)!==old.length||
        boundary.legacyLastId!==(old.at(-1)?.id??null)||
        old.some((log,index)=>Number(log.sequenceNumber)!==index+1))
        return {kind:"inconsistent",detail:`Map ${mapId} has an invalid legacy/event boundary.`};
    }
  }

  const conceptProvenanceByTarget = new Map<
    string,
    Array<Record<string, unknown>>
  >();
  for (const item of conceptProvenanceResult.rows) {
    const entries = conceptProvenanceByTarget.get(item.targetConceptId) ?? [];
    entries.push({
      id: item.id,
      targetConceptId: item.targetConceptId,
      sourceConceptId: item.sourceConceptId,
      relationType: item.relationType,
      createdAt: iso(item.createdAt),
    });
    conceptProvenanceByTarget.set(item.targetConceptId, entries);
  }
  const linkProvenanceByTarget = new Map<
    string,
    Array<Record<string, unknown>>
  >();
  for (const item of linkProvenanceResult.rows) {
    const entries = linkProvenanceByTarget.get(item.targetLinkId) ?? [];
    entries.push({
      id: item.id,
      targetLinkId: item.targetLinkId,
      sourceLinkId: item.sourceLinkId,
      relationType: item.relationType,
      createdAt: iso(item.createdAt),
    });
    linkProvenanceByTarget.set(item.targetLinkId, entries);
  }
  const logsByMap = new Map<string, Array<Record<string, unknown>>>();
  for (const log of operationLogResult.rows) {
    const entries = logsByMap.get(log.mapId) ?? [];
    entries.push({
      id: log.id,
      historySource: "LEGACY",
      mapId: log.mapId,
      operationType: log.operationType,
      targetType: log.targetType,
      targetId: log.targetId,
      before: log.before,
      after: log.after,
      sequenceNumber: log.sequenceNumber,
      relatedOperationLogId: log.relatedOperationLogId,
      clientTimestamp: iso(log.clientTimestamp),
      serverTimestamp: iso(log.serverTimestamp),
    });
    logsByMap.set(log.mapId, entries);
  }
  for (const event of eventResult.rows) {
    const entries = logsByMap.get(event.mapId) ?? [];
    entries.push({
      id: event.eventId, eventId: event.eventId, historySource: "EVENT",
      schemaVersion: event.schemaVersion, eventType: event.eventType,
      actorType: event.actorType, outcome: event.outcome,
      mapId: event.mapId, operationType: event.eventType,
      targetType: event.targetType, targetId: event.targetId,
      before: event.before, after: event.after,
      sequenceNumber: String(entries.length + 1),
      eventSequenceNumber: event.sequenceNumber,
      relatedOperationLogId: event.relatedEventId ?? event.relatedLegacyOperationLogId,
      relatedEventId: event.relatedEventId,
      relatedLegacyOperationLogId: event.relatedLegacyOperationLogId,
      clientTimestamp: iso(event.clientTimestamp), serverTimestamp: iso(event.serverTimestamp),
    });
    logsByMap.set(event.mapId, entries);
  }

  const conceptsByMap = new Map<string, Array<Record<string, unknown>>>();
  for (const concept of concepts) {
    const entries = conceptsByMap.get(concept.mapId) ?? [];
    entries.push({
      id: concept.id,
      mapId: concept.mapId,
      label: concept.label,
      positionX: concept.positionX,
      positionY: concept.positionY,
      mergedIntoConceptId: concept.mergedIntoConceptId,
      createdAt: iso(concept.createdAt),
      updatedAt: iso(concept.updatedAt),
      provenance: conceptProvenanceByTarget.get(concept.id) ?? [],
    });
    conceptsByMap.set(concept.mapId, entries);
  }
  const linksByMap = new Map<string, Array<Record<string, unknown>>>();
  for (const link of links) {
    const entries = linksByMap.get(link.mapId) ?? [];
    entries.push({
      id: link.id,
      mapId: link.mapId,
      sourceConceptId: link.sourceConceptId,
      targetConceptId: link.targetConceptId,
      label: link.label,
      ...(link.labelPositionX == null || link.labelPositionY == null ? {} : {labelPositionX:link.labelPositionX,labelPositionY:link.labelPositionY}),
      createdAt: iso(link.createdAt),
      updatedAt: iso(link.updatedAt),
      provenance: linkProvenanceByTarget.get(link.id) ?? [],
    });
    linksByMap.set(link.mapId, entries);
  }

  const initialSnapshotResult = allMapIds.length
    ? await client.query<{
        mapId: string;
        snapshotVersion: number;
        snapshot: unknown;
        capturedAt: Date;
      }>(
        `SELECT map_id AS "mapId", snapshot_version AS "snapshotVersion",
                snapshot, captured_at AS "capturedAt"
         FROM map_initial_snapshots WHERE map_id = ANY($1::uuid[])
         ORDER BY map_id`,
        [allMapIds],
      )
    : { rows: [] };
  const initialSnapshotsByMap = new Map(
    initialSnapshotResult.rows.map((item) => [item.mapId, item]),
  );

  const rawMaps = allMaps.map((map) => {
    const history = initialSnapshotsByMap.get(map.id);
    return {
    id: map.id,
    type: map.type,
    status: map.status,
    basedOnMapId: map.basedOnMapId,
    sessionStageId: map.sessionStageId,
    kitDefinitionId: map.kitDefinitionId,
    createdAt: iso(map.createdAt),
    submittedAt: iso(map.submittedAt),
    ...(["STAGE1_6","STAGE1_5","SBKB_INTEGRATION_V1"].includes(session.protocolKey) && map.type === "INTEGRATION" ? { autoSubmittedAt: iso(map.autoSubmittedAt) } : {}),
    concepts: conceptsByMap.get(map.id) ?? [],
    links: linksByMap.get(map.id) ?? [],
    operationLogs: logsByMap.get(map.id) ?? [],
    historySnapshotVersion: history?.snapshotVersion ?? null,
    initialSnapshot: history?.snapshot ?? null,
    initialSnapshotCapturedAt: history ? iso(history.capturedAt) : null,
  };
  });
  const conceptItemsResult = kitIds.length
    ? await client.query<{
        id: string;
        kitDefinitionId: string;
        sourceConceptId: string;
        createdAt: Date;
      }>(
        `SELECT id, kit_definition_id AS "kitDefinitionId",
                source_concept_id AS "sourceConceptId", created_at AS "createdAt"
         FROM kit_concept_items
         WHERE kit_definition_id = ANY($1::uuid[])
         ORDER BY kit_definition_id ASC, created_at ASC, id ASC`,
        [kitIds],
      )
    : { rows: [] };
  const linkItemsResult = kitIds.length
    ? await client.query<{
        id: string;
        kitDefinitionId: string;
        sourceLinkId: string;
        createdAt: Date;
      }>(
        `SELECT id, kit_definition_id AS "kitDefinitionId",
                source_link_id AS "sourceLinkId", created_at AS "createdAt"
         FROM kit_link_items
         WHERE kit_definition_id = ANY($1::uuid[])
         ORDER BY kit_definition_id ASC, created_at ASC, id ASC`,
        [kitIds],
      )
    : { rows: [] };

  const kits = kitResult.rows.map((kit) => ({
    id: kit.id,
    goalMapId: kit.goalMapId,
    name: kit.name,
    createdAt: iso(kit.createdAt),
    conceptItems: conceptItemsResult.rows
      .filter((item) => item.kitDefinitionId === kit.id)
      .map((item) => ({
        id: item.id,
        kitDefinitionId: item.kitDefinitionId,
        sourceConceptId: item.sourceConceptId,
        createdAt: iso(item.createdAt),
      })),
    linkItems: linkItemsResult.rows
      .filter((item) => item.kitDefinitionId === kit.id)
      .map((item) => ({
        id: item.id,
        kitDefinitionId: item.kitDefinitionId,
        sourceLinkId: item.sourceLinkId,
        createdAt: iso(item.createdAt),
      })),
  }));

  const exportedAtResult = await client.query<{ exportedAt: Date }>(
    `SELECT transaction_timestamp() AS "exportedAt"`,
  );
  const exportedAt = exportedAtResult.rows[0]?.exportedAt;
  if (!exportedAt) {
    return { kind: "inconsistent", detail: "Could not read export timestamp." };
  }

  const mapsWithProvenance = rawMaps.map((map) => ({
    ...map,
    conceptProvenance: conceptProvenanceResult.rows
      .filter((item) =>
        concepts.some(
          (concept) =>
            concept.id === item.targetConceptId && concept.mapId === map.id,
        ),
      )
      .map((item) => ({
        id: item.id,
        targetConceptId: item.targetConceptId,
        sourceConceptId: item.sourceConceptId,
        relationType: item.relationType,
        createdAt: iso(item.createdAt),
      })),
    linkProvenance: linkProvenanceResult.rows
      .filter((item) =>
        links.some(
          (link) => link.id === item.targetLinkId && link.mapId === map.id,
        ),
      )
      .map((item) => ({
        id: item.id,
        targetLinkId: item.targetLinkId,
        sourceLinkId: item.sourceLinkId,
        relationType: item.relationType,
        createdAt: iso(item.createdAt),
      })),
  }));

  const assessment = session.protocolKey === "STAGE1_6" ? await assessmentSnapshot(client, sessionId) : undefined;
  const { lessonVideoEnabled, ...experimentFields } = experiment ?? {};
  return {
    kind: "exported",
    value: {
      exportVersion: isExperiment ? 4 : session.protocolKey === "STAGE1_5" ? 3 : session.protocolKey === "STAGE1_6" ? 2 : 1,
      exportedAt: exportedAt.toISOString(),
      ...(isExperiment ? {outputContract: "sbkb-integration-research-v1" as const,
        experiment: lessonVideoEnabled === false ? { ...experimentFields, lessonVideoEnabled } : experimentFields,
        integrationStates: await integrationResearchStates(client, sessionId, mapsWithProvenance.filter(m=>m.sessionStageId!==null))} : {}),
      warnings,
      session: {
        id: session.id,
        status: session.status,
        createdAt: session.createdAt.toISOString(),
        startedAt: iso(session.startedAt),
        completedAt: iso(session.completedAt),
        protocolKey: session.protocolKey,
        participantCode: (await client.query("SELECT pseudonym FROM research_session_ids WHERE session_id=$1",[sessionId])).rows[0]?.pseudonym ?? null,
        lessonVideoUrl: session.lessonVideoUrl,
        researchKitDefinitionId: session.researchKitDefinitionId,
        ...(["STAGE1_6","STAGE1_5"].includes(session.protocolKey) ? { studyGroup: session.studyGroup, groupActivitySeconds: session.groupActivitySeconds } : {}),
      },
      stages: stages.map((stage) => ({
        id: stage.id,
        sessionId: stage.sessionId,
        stageType: stage.stageType,
        orderIndex: stage.orderIndex,
        status: stage.status,
        startedAt: iso(stage.startedAt),
        completedAt: iso(stage.completedAt),
        createdAt: iso(stage.createdAt),
        mapId: mapByStageId.get(stage.id)?.id ?? null,
      })),
      maps: mapsWithProvenance
        .filter((map) => map.sessionStageId !== null)
        .map((map) => ({
          ...map,
          researchRole: map.type === "PRIOR" ? "learner_map"
            : map.type === "KB" ? "kitbuild_map"
            : map.type === "INTEGRATION" ? "integration_map" : null,
        })),
      goalMaps: mapsWithProvenance.filter((map) => map.type === "GOAL"),
      kitDefinitions: kits,
      ...(assessment ? { assessment } : {}),
      ...(session.protocolKey==="STAGE1_5" ? {survey:await surveySnapshot(client,sessionId),seedConcepts:(await client.query('SELECT seed.kit_concept_item_id AS "kitConceptItemId",item.source_concept_id AS "sourceConceptId",placed.concept_id AS "conceptId" FROM session_seed_concepts seed JOIN kit_concept_items item ON item.id=seed.kit_concept_item_id LEFT JOIN seeded_map_concepts placed ON placed.session_id=seed.session_id AND placed.kit_concept_item_id=seed.kit_concept_item_id WHERE seed.session_id=$1 ORDER BY seed.kit_concept_item_id',[sessionId])).rows} : {}),
      ...(isExperiment ? {seedConcepts:(await client.query('SELECT seed.kit_concept_item_id AS "kitConceptItemId",item.source_concept_id AS "sourceConceptId",placed.concept_id AS "conceptId" FROM session_seed_concepts seed JOIN kit_concept_items item ON item.id=seed.kit_concept_item_id LEFT JOIN seeded_map_concepts placed ON placed.session_id=seed.session_id AND placed.kit_concept_item_id=seed.kit_concept_item_id WHERE seed.session_id=$1 ORDER BY seed.kit_concept_item_id',[sessionId])).rows} : {}),
      delivery: await deliverySnapshot(client,sessionId),
    },
  };
}


/**
 * Use the same source model as the ordinary export. This partition is a
 * disjoint union of the saved model and every operationLogs array.
 */
export async function readSessionResearchComponent(
  client: PoolClient, sessionId: string, runId: string, runKind: unknown,
  section: "state" | "history", offset: number, limit: number,
) {
  const source = await readSessionExportSource(client, sessionId, { expectedRunId: runId });
  if (source.kind !== "exported" || source.value.session.protocolKey !== "SBKB_INTEGRATION_V1" ||
      source.value.session.id !== sessionId || source.value.experiment?.runId !== runId ||
      source.value.experiment.runKind !== runKind) return null;
  const raw = source.value;
  function logs(map: Record<string, unknown>): unknown[] {
    if (!Array.isArray(map.operationLogs)) throw new Error("Missing operation history");
    return map.operationLogs;
  }
  const histories = [...raw.maps, ...raw.goalMaps].map(logs);
  const counts = histories.map(({ length }) => length);
  // Maintain both checkpoints used by the ordinary run export.
  async function safe<T>(value: T) {
    return redactResearchOutput(await redactResearchOutput(value, client), client);
  }
  if (section === "state") {
    const withoutHistory = (map: Record<string, unknown>) => ({ ...map, operationLogs: [] });
    return { state: await safe({
      ...raw, maps: raw.maps.map(withoutHistory), goalMaps: raw.goalMaps.map(withoutHistory),
    }), counts };
  }
  const total = counts.reduce((a, b) => a + b, 0);
  if (offset > total) return null;
  let start = 0;
  const page: unknown[] = [];
  for (const history of histories) {
    const end = start + history.length;
    if (end > offset && start < offset + limit) {
      page.push(...history.slice(Math.max(0, offset - start), offset + limit - start));
    }
    start = end;
  }
  return { page: await safe(page), total, next: offset + page.length < total ? offset + page.length : null };
}
