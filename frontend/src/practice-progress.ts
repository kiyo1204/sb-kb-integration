import { useCallback, useRef, useState } from "react";
import { getAccessToken } from "./auth-client";
import { requestDigest } from "./client-identity";

export type PracticeStep = "PRIOR" | "KB" | "INTEGRATION";
export type PracticeRecordStep = PracticeStep | "navigation";

export type PracticeConcept = {
  id: string;
  label: string;
  positionX: number;
  positionY: number;
  createdAt: string;
  updatedAt: string;
};

export type PracticeLink = {
  kitLinkItemId?: string;
  id: string;
  mapId: string;
  sourceConceptId: string;
  targetConceptId: string;
  label: string;
  labelPositionX?: number;
  labelPositionY?: number;
};

export type SbPracticeProgress = {
  taskSetVersion?: 2 | 3;
  concepts: PracticeConcept[];
  links: PracticeLink[];
  completedTasks: Array<"concept.add" | "concept.move" | "concept.rename" | "link.add" | "link.reconnect" | "element.delete">;
  linkCreation: { id: string; label: string } | null;
};

export type KitConceptPlacement = {
  kitConceptItemId: string;
  concept: PracticeConcept;
};

export type KitLinkPlacement = {
  kitLinkItemId: string;
  link: PracticeLink;
};

export type KitPracticeResult = {
  matched: boolean;
  concepts: { matched: number; total: number };
  relations: { matched: number; total: number };
};

export type KitPracticeProgress = {
  placedConcepts: KitConceptPlacement[];
  placedLinks: KitLinkPlacement[];
  completedTasks: Array<"kit.place" | "kit.judge" | "kit.correct" | "kit.rejudge" | "kit.submit">;
  hasFullPlacementMismatch: boolean;
  correctedAfterMismatch: boolean;
  successfulRejudge: boolean;
  lastResult: { result: KitPracticeResult; mapSignature: string } | null;
};

export type IntegrationPracticeConcept = PracticeConcept & {
  isMergeResult?: boolean;
  practiceOrigin: "SB" | "KB" | "MERGED" | "SB_COPY" | "KIT" | "ADDED";
  mergedSourceIds?: [string, string];
  kitConceptItemId?: string;
  mergedKitConceptItemIds?: string[];
};

export function integrationConceptKitItemIds(concept: IntegrationPracticeConcept): readonly string[] {
  return concept.kitConceptItemId ? [concept.kitConceptItemId] : concept.mergedKitConceptItemIds ?? [];
}

export type PracticeMergeRecord = {
  targetId: string;
  sources: [IntegrationPracticeConcept, IntegrationPracticeConcept];
  originalLinks: PracticeLink[];
  originalLinkIds: string[];
};

export type IntegrationPracticeProgress = {
  mergeHistory?: PracticeMergeRecord[];
  taskSetVersion?: 3 | 4;
  linkCreation?: SbPracticeProgress["linkCreation"];
  concepts: IntegrationPracticeConcept[];
  links?: PracticeLink[];
  completed: Array<"identify" | "merge" | "submit" | "kit.import">;
  submitted: boolean;
};

export type PracticeNavigation = { mode: PracticeStep };

export const photosynthesisKitConcepts = [
  { kitConceptItemId: "77777777-7777-4777-8777-777777777781", label: "植物" },
  { kitConceptItemId: "77777777-7777-4777-8777-777777777782", label: "光合成" },
  { kitConceptItemId: "77777777-7777-4777-8777-777777777783", label: "二酸化炭素" },
] as const;

export const photosynthesisKitLinks = [
  { kitLinkItemId: "88888888-8888-4888-8888-888888888882", label: "行う" },
  { kitLinkItemId: "88888888-8888-4888-8888-888888888883", label: "必要とする" },
] as const;

export const practiceIntegrationMapId = "practice-integration";
export const practiceSbPhotosynthesisId = "practice-sb-photosynthesis";
const practiceKbPhotosynthesisId = "practice-kb-photosynthesis";

const storagePrefix = "sbkb-practice-progress-v1:";
const maxSerializedLength = 1_000_000;
// The integration copy can grow by up to 200 concept and 500 link records'
// worth of ID/metadata overhead, plus the exercise and kit concepts.
const maxIntegrationSerializedLength = maxSerializedLength + 100_000;

function practiceRecordLengthLimit(step: PracticeRecordStep) {
  return step === "INTEGRATION" ? maxIntegrationSerializedLength : maxSerializedLength;
}
const legacySbTaskKeys = ["concept.add", "concept.move", "link.add"] as const;
const sbTaskKeys = new Set([...legacySbTaskKeys, "concept.rename", "link.reconnect", "element.delete"]);
const kitTaskKeys = new Set(["kit.place", "kit.judge", "kit.correct", "kit.rejudge", "kit.submit"]);
// Old integration records may still contain the retired identify task.
const integrationTaskKeys = new Set(["identify", "merge", "submit"]);
const currentIntegrationTaskKeys = new Set([...integrationTaskKeys, "kit.import"]);
const stepKeys = new Set<PracticeStep>(["PRIOR", "KB", "INTEGRATION"]);
const conceptItems = new Map<string, string>(photosynthesisKitConcepts.map((item) => [item.kitConceptItemId, item.label]));
const linkItems = new Map<string, string>(photosynthesisKitLinks.map((item) => [item.kitLinkItemId, item.label]));

export const practiceSbSeedId = "practice-sb-seed-photosynthesis";

export function createInitialSbPracticeProgress(): SbPracticeProgress {
  return {
    taskSetVersion: 3,
    concepts: [{
      id: practiceSbSeedId,
      label: "光合成",
      positionX: 80,
      positionY: 210,
      createdAt: "",
      updatedAt: "",
    }],
    links: [],
    completedTasks: [],
    linkCreation: null,
  };
}

export function createInitialKitPracticeProgress(): KitPracticeProgress {
  return {
    placedConcepts: [],
    placedLinks: [],
    completedTasks: [],
    hasFullPlacementMismatch: false,
    correctedAfterMismatch: false,
    successfulRejudge: false,
    lastResult: null,
  };
}

export function createIntegrationExerciseConcept(
  concepts: PracticeConcept[],
  id = practiceSbPhotosynthesisId,
): IntegrationPracticeConcept {
  const exerciseY = Math.min(999_800, Math.max(100, ...concepts.map(({ positionY }) => positionY + 130)));
  return {
    id,
    label: "光合成",
    positionX: 100,
    positionY: exerciseY,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    practiceOrigin: "SB",
  };
}

export function createInitialIntegrationPracticeProgress(sb?: SbPracticeProgress): IntegrationPracticeProgress {
  const copiedIds = new Map(sb?.concepts.map(({ id }, index) => [id, `practice-integration-sb-${index}`]));
  const copiedConcepts = sb?.concepts.map((concept): IntegrationPracticeConcept => ({
    ...concept,
    id: copiedIds.get(concept.id)!,
    practiceOrigin: "SB_COPY",
  })) ?? [];
  return {
    taskSetVersion: 4,
    linkCreation: null,
    links: sb?.links.map((link, index) => ({
      ...link,
      id: `practice-integration-link-${index}`,
      mapId: practiceIntegrationMapId,
      sourceConceptId: copiedIds.get(link.sourceConceptId)!,
      targetConceptId: copiedIds.get(link.targetConceptId)!,
    })) ?? [],
    concepts: copiedConcepts.some(({ label }) => label === "光合成")
      ? copiedConcepts
      : [...copiedConcepts, createIntegrationExerciseConcept(copiedConcepts)],
    completed: [],
    submitted: false,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function hasKeys(value: Record<string, unknown>, keys: string[]) {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isUniqueStringArray(value: unknown, allowed: Pick<Set<string>, "has" | "size">): value is string[] {
  return Array.isArray(value) && value.length <= allowed.size &&
    value.every((item) => typeof item === "string" && allowed.has(item)) &&
    new Set(value).size === value.length;
}

function isPracticeId(value: unknown) {
  return typeof value === "string" && /^practice-[A-Za-z0-9-]{1,100}$/.test(value);
}

function isFinitePosition(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1_000_000;
}

function isPracticeConcept(value: unknown): value is PracticeConcept {
  if (!isRecord(value) || !hasKeys(value, ["id", "label", "positionX", "positionY", "createdAt", "updatedAt"])) return false;
  return isPracticeId(value.id) && typeof value.label === "string" && value.label.length <= 2_000 &&
    isFinitePosition(value.positionX) && isFinitePosition(value.positionY) &&
    typeof value.createdAt === "string" && value.createdAt.length <= 100 &&
    typeof value.updatedAt === "string" && value.updatedAt.length <= 100;
}

function isPracticeLink(value: unknown, mapId: string): value is PracticeLink {
  if (!isRecord(value)) return false;
  const keys = ["id", "mapId", "sourceConceptId", "targetConceptId", "label"];
  if (!hasKeys(value, keys) && !(
    hasKeys(value, [...keys, "labelPositionX", "labelPositionY"]) &&
    isFinitePosition(value.labelPositionX) && isFinitePosition(value.labelPositionY))) return false;
  return isPracticeId(value.id) && value.mapId === mapId && isPracticeId(value.sourceConceptId) &&
    isPracticeId(value.targetConceptId) && typeof value.label === "string" && value.label.length <= 2_000;
}

export function isValidSbPracticeProgress(value: unknown): value is SbPracticeProgress {
  const legacyKeys = ["concepts", "links", "completedTasks", "linkCreation"];
  if (!isRecord(value) || !(hasKeys(value, legacyKeys) || hasKeys(value, [...legacyKeys, "taskSetVersion"]))) return false;
  if (Object.hasOwn(value, "taskSetVersion") && value.taskSetVersion !== 2 && value.taskSetVersion !== 3) return false;
  if (!Array.isArray(value.concepts) || value.concepts.length > 200 || !value.concepts.every(isPracticeConcept)) return false;
  if (!Array.isArray(value.links) || value.links.length > 500 || !value.links.every((link) => isPracticeLink(link, "practice"))) return false;
  const conceptIds = new Set(value.concepts.map((concept) => (concept as PracticeConcept).id));
  if (conceptIds.size !== value.concepts.length) return false;
  const linkIds = new Set(value.links.map((link) => (link as PracticeLink).id));
  if (linkIds.size !== value.links.length || value.links.some((link) => {
    const item = link as PracticeLink;
    return !conceptIds.has(item.sourceConceptId) || !conceptIds.has(item.targetConceptId);
  })) return false;
  if (!isUniqueStringArray(value.completedTasks, sbTaskKeys)) return false;
  if (value.linkCreation !== null) {
    if (!isRecord(value.linkCreation) || !hasKeys(value.linkCreation, ["id", "label"])) return false;
    const draftId = value.linkCreation.id;
    if (typeof draftId !== "string" || !isPracticeId(draftId) || typeof value.linkCreation.label !== "string" ||
      value.linkCreation.label.length > 2_000 || linkIds.has(draftId)) return false;
  }
  return true;
}

function isKitResult(value: unknown): value is KitPracticeResult {
  if (!isRecord(value) || !hasKeys(value, ["matched", "concepts", "relations"]) || typeof value.matched !== "boolean") return false;
  const validCount = (count: unknown, total: number) => isRecord(count) && hasKeys(count, ["matched", "total"]) &&
    count.total === total && Number.isInteger(count.matched) && (count.matched as number) >= 0 && (count.matched as number) <= total;
  if (!validCount(value.concepts, 3) || !validCount(value.relations, 2)) return false;
  const concepts = value.concepts as { matched: number; total: number };
  const relations = value.relations as { matched: number; total: number };
  return !value.matched || (concepts.matched === 3 && relations.matched === 2);
}

export function kitPracticeMapSignature(progress: Pick<KitPracticeProgress, "placedConcepts" | "placedLinks">) {
  return JSON.stringify({
    concepts: progress.placedConcepts.map(({ kitConceptItemId, concept }) => ({ kitConceptItemId, concept }))
      .sort((a, b) => a.kitConceptItemId.localeCompare(b.kitConceptItemId)),
    // Label coordinates do not change any input to the KB judgment.
    links: progress.placedLinks.map(({ kitLinkItemId, link }) => ({
      kitLinkItemId,
      link: { ...link, labelPositionX: undefined, labelPositionY: undefined },
    }))
      .sort((a, b) => a.kitLinkItemId.localeCompare(b.kitLinkItemId)),
  });
}

export function canSubmitKitPractice(progress: KitPracticeProgress) {
  return !progress.completedTasks.includes("kit.submit") && hasCurrentKitMatch(progress);
}

function hasCurrentKitMatch(progress: KitPracticeProgress) {
  return progress.placedConcepts.length === 3 && progress.placedLinks.length === 2 &&
    progress.completedTasks.includes("kit.place") && progress.completedTasks.includes("kit.judge") &&
    progress.lastResult?.result.matched === true &&
    progress.lastResult.mapSignature === kitPracticeMapSignature(progress);
}

export function isValidKitPracticeProgress(value: unknown): value is KitPracticeProgress {
  if (!isRecord(value) || !hasKeys(value, [
    "placedConcepts", "placedLinks", "completedTasks", "hasFullPlacementMismatch",
    "correctedAfterMismatch", "successfulRejudge", "lastResult",
  ])) return false;
  if (!Array.isArray(value.placedConcepts) || value.placedConcepts.length > 3 ||
    !Array.isArray(value.placedLinks) || value.placedLinks.length > 2) return false;
  const concepts = value.placedConcepts as unknown[];
  const links = value.placedLinks as unknown[];
  const conceptIds = new Set<string>();
  const conceptParts = new Set<string>();
  for (const item of concepts) {
    if (!isRecord(item) || !hasKeys(item, ["kitConceptItemId", "concept"]) ||
      typeof item.kitConceptItemId !== "string" || !conceptItems.has(item.kitConceptItemId) ||
      !isPracticeConcept(item.concept)) return false;
    const concept = item.concept;
    if (concept.label !== conceptItems.get(item.kitConceptItemId) || conceptIds.has(concept.id) || conceptParts.has(item.kitConceptItemId)) return false;
    conceptIds.add(concept.id);
    conceptParts.add(item.kitConceptItemId);
  }
  const linkIds = new Set<string>();
  const linkParts = new Set<string>();
  for (const item of links) {
    if (!isRecord(item) || !hasKeys(item, ["kitLinkItemId", "link"]) ||
      typeof item.kitLinkItemId !== "string" || !linkItems.has(item.kitLinkItemId) ||
      !isPracticeLink(item.link, "tutorial-photosynthesis-kb")) return false;
    const link = item.link;
    if (link.label !== linkItems.get(item.kitLinkItemId) || linkIds.has(link.id) || linkParts.has(item.kitLinkItemId) ||
      !conceptIds.has(link.sourceConceptId) || !conceptIds.has(link.targetConceptId)) return false;
    linkIds.add(link.id);
    linkParts.add(item.kitLinkItemId);
  }
  if (!isUniqueStringArray(value.completedTasks, kitTaskKeys) ||
    typeof value.hasFullPlacementMismatch !== "boolean" || typeof value.correctedAfterMismatch !== "boolean" ||
    typeof value.successfulRejudge !== "boolean") return false;
  const completed = new Set(value.completedTasks as string[]);
  if ((value.hasFullPlacementMismatch && !completed.has("kit.judge")) ||
    completed.has("kit.correct") !== value.correctedAfterMismatch ||
    completed.has("kit.rejudge") !== value.successfulRejudge ||
    (value.correctedAfterMismatch && !value.hasFullPlacementMismatch) ||
    (value.successfulRejudge && !value.correctedAfterMismatch)) return false;
  if (value.lastResult !== null) {
    if (!isRecord(value.lastResult) || !hasKeys(value.lastResult, ["result", "mapSignature"]) ||
      !isKitResult(value.lastResult.result) || typeof value.lastResult.mapSignature !== "string" ||
      value.lastResult.mapSignature.length > 100_000) return false;
  }
  return !completed.has("kit.submit") || hasCurrentKitMatch(value as unknown as KitPracticeProgress);
}

function isEditableIntegrationProgress(value: Record<string, unknown>): boolean {
  const keys = ["taskSetVersion", "concepts", "links", "completed", "submitted", "linkCreation"];
  if (Object.hasOwn(value, "mergeHistory")) keys.push("mergeHistory");
  if (!hasKeys(value, keys) ||
    !Array.isArray(value.concepts) || value.concepts.length > 205 ||
    !Array.isArray(value.links) || value.links.length > 500 ||
    !isUniqueStringArray(value.completed, currentIntegrationTaskKeys) ||
    typeof value.submitted !== "boolean") return false;
  const ids = new Set<string>();
  const kitItems = new Set<string>();
  for (const item of value.concepts) {
    if (!isRecord(item)) return false;
    const { practiceOrigin, kitConceptItemId, isMergeResult, mergedSourceIds, mergedKitConceptItemIds, ...concept } = item;
    if (!isPracticeConcept(concept) || ids.has(concept.id)) return false;
    ids.add(concept.id);
    if (practiceOrigin === "KIT") {
      if (typeof kitConceptItemId !== "string" || !conceptItems.has(kitConceptItemId)) return false;
    } else if (Object.hasOwn(item, "kitConceptItemId")) return false;
    if (practiceOrigin === "MERGED") {
      if (isMergeResult !== true || !Array.isArray(mergedSourceIds) || mergedSourceIds.length !== 2 ||
        !mergedSourceIds.every(isPracticeId) || mergedSourceIds[0] === mergedSourceIds[1]) return false;
    } else if (!["SB", "KB", "SB_COPY", "KIT", "ADDED"].includes(String(practiceOrigin)) ||
      Object.hasOwn(item, "isMergeResult") || Object.hasOwn(item, "mergedSourceIds")) return false;
    if (Object.hasOwn(item, "mergedKitConceptItemIds") &&
      (practiceOrigin !== "MERGED" || !Array.isArray(mergedKitConceptItemIds) || !mergedKitConceptItemIds.length ||
        !isUniqueStringArray(mergedKitConceptItemIds, conceptItems))) return false;
    for (const kitItemId of integrationConceptKitItemIds(item as IntegrationPracticeConcept)) {
      if (kitItems.has(kitItemId)) return false;
      kitItems.add(kitItemId);
    }
  }
  const linkIds = new Set<string>();
  const importedLinkItems = new Set<string>();
  for (const link of value.links) {
    if (!isRecord(link)) return false;
    const { kitLinkItemId, ...base } = link;
    if (!isPracticeLink(base, practiceIntegrationMapId) || linkIds.has(base.id) ||
        !ids.has(base.sourceConceptId) || !ids.has(base.targetConceptId)) return false;
    if (Object.hasOwn(link, "kitLinkItemId")) {
      if (typeof kitLinkItemId !== "string" || linkItems.get(kitLinkItemId) !== base.label ||
          importedLinkItems.has(kitLinkItemId)) return false;
      importedLinkItems.add(kitLinkItemId);
    }
    linkIds.add(base.id);
  }
  const draft = value.linkCreation;
  if (draft !== null && (!isRecord(draft) || !hasKeys(draft, ["id", "label"]) ||
    typeof draft.id !== "string" || !isPracticeId(draft.id) || linkIds.has(draft.id) || typeof draft.label !== "string" ||
    !draft.label.trim() || draft.label.length > 2_000)) return false;
  if (Object.hasOwn(value, "mergeHistory")) {
    if (!Array.isArray(value.mergeHistory) || value.mergeHistory.length > 512) return false;
    const records = new Set<string>();
    for (const record of value.mergeHistory) {
      if (!isRecord(record) || !hasKeys(record, ["targetId", "sources", "originalLinks", "originalLinkIds"]) ||
        typeof record.targetId !== "string" || !isPracticeId(record.targetId) || records.has(record.targetId) ||
        !Array.isArray(record.sources) || record.sources.length !== 2 ||
        !Array.isArray(record.originalLinks) || record.originalLinks.length > 500 ||
        !Array.isArray(record.originalLinkIds) || record.originalLinkIds.length > 500 ||
        !record.originalLinkIds.every(isPracticeId) || new Set(record.originalLinkIds).size !== record.originalLinkIds.length ||
        !isEditableIntegrationProgress({ taskSetVersion: 4, concepts: record.sources, links: [],
          completed: ["kit.import"], submitted: false, linkCreation: null })) return false;
      records.add(record.targetId);
      const sources = new Set((record.sources as IntegrationPracticeConcept[]).map(({ id }) => id));
      if (sources.has(record.targetId)) return false;
      const incident = new Set<string>();
      for (const link of record.originalLinks) {
        if (!isRecord(link)) return false;
        const { kitLinkItemId, ...base } = link;
        if (!isPracticeLink(base, practiceIntegrationMapId) || incident.has(base.id) ||
          !record.originalLinkIds.includes(base.id) || (!sources.has(base.sourceConceptId) && !sources.has(base.targetConceptId)) ||
          (Object.hasOwn(link, "kitLinkItemId") &&
            (typeof kitLinkItemId !== "string" || linkItems.get(kitLinkItemId) !== base.label))) return false;
        incident.add(base.id);
      }
    }
  }
  const completed = new Set(value.completed);
  return (!kitItems.size || completed.has("kit.import")) &&
    completed.has("submit") === value.submitted && (!value.submitted || completed.has("merge"));
}

export function isValidIntegrationPracticeProgress(value: unknown): value is IntegrationPracticeProgress {
  if (!isRecord(value)) return false;
  if (value.taskSetVersion === 4) return isEditableIntegrationProgress(value);
  const current = value.taskSetVersion === 3;
  const keys = ["concepts", "completed", "submitted"];
  if (!hasKeys(value, current ? [...keys, "taskSetVersion", "links"] : keys) ||
    !Array.isArray(value.concepts) || value.concepts.length < 1 ||
    value.concepts.length > (current ? 205 : 3) ||
    !isUniqueStringArray(value.completed, current ? currentIntegrationTaskKeys : integrationTaskKeys) ||
    typeof value.submitted !== "boolean") return false;
  const concepts = value.concepts as unknown[];
  const ids = new Set<string>();
  const sources = new Set<string>();
  const copiedIds = new Set<string>();
  const kitItems = new Set<string>();
  let merged: IntegrationPracticeConcept | null = null;
  for (const item of concepts) {
    if (!isRecord(item)) return false;
    if (current && (item.practiceOrigin === "SB_COPY" || item.practiceOrigin === "KIT")) {
      const { practiceOrigin, ...fields } = item;
      const { kitConceptItemId, ...base } = fields;
      if (!isPracticeConcept(base) || ids.has(base.id)) return false;
      if (practiceOrigin === "KIT") {
        if (typeof kitConceptItemId !== "string" || kitItems.has(kitConceptItemId) ||
          conceptItems.get(kitConceptItemId) !== base.label) return false;
        kitItems.add(kitConceptItemId);
      } else {
        if (Object.hasOwn(fields, "kitConceptItemId") || copiedIds.size >= 200) return false;
        copiedIds.add(base.id);
      }
      ids.add(base.id);
      continue;
    }
    const mergedShape = Object.hasOwn(item, "isMergeResult") || Object.hasOwn(item, "mergedSourceIds");
    if (!hasKeys(item, mergedShape
      ? ["id", "label", "positionX", "positionY", "createdAt", "updatedAt", "practiceOrigin", "isMergeResult", "mergedSourceIds"]
      : ["id", "label", "positionX", "positionY", "createdAt", "updatedAt", "practiceOrigin"])) return false;
    if (!isPracticeId(item.id) || typeof item.label !== "string" || item.label.length > 2_000 ||
      !isFinitePosition(item.positionX) || !isFinitePosition(item.positionY) ||
      typeof item.createdAt !== "string" || typeof item.updatedAt !== "string" ||
      !["SB", "KB", "MERGED"].includes(String(item.practiceOrigin)) || ids.has(String(item.id))) return false;
    ids.add(String(item.id));
    const concept = item as IntegrationPracticeConcept;
    if (concept.practiceOrigin === "MERGED") {
      if (merged || concept.id === practiceSbPhotosynthesisId || concept.id === practiceKbPhotosynthesisId ||
        concept.isMergeResult !== true || !Array.isArray(concept.mergedSourceIds) ||
        concept.mergedSourceIds.length !== 2 || !concept.mergedSourceIds.includes(practiceSbPhotosynthesisId) ||
        !concept.mergedSourceIds.includes(practiceKbPhotosynthesisId)) return false;
      merged = concept;
    } else {
      const expectedId = concept.practiceOrigin === "SB" ? practiceSbPhotosynthesisId : practiceKbPhotosynthesisId;
      if (concept.id !== expectedId || concept.label !== "光合成" || sources.has(concept.practiceOrigin)) return false;
      sources.add(concept.practiceOrigin);
    }
  }
  if (current) {
    if (!Array.isArray(value.links) || value.links.length > 500) return false;
    const linkIds = new Set<string>();
    for (const link of value.links as unknown[]) {
      if (!isPracticeLink(link, practiceIntegrationMapId) || linkIds.has(link.id) ||
        !copiedIds.has(link.sourceConceptId) || !copiedIds.has(link.targetConceptId)) return false;
      linkIds.add(link.id);
    }
  }
  const completed = new Set(value.completed as string[]);
  if (completed.has("merge") !== (merged !== null) || (merged && sources.size !== 0) ||
    completed.has("kit.import") !== (kitItems.size > 0) ||
    completed.has("submit") !== value.submitted ||
    (value.submitted && (!merged || !completed.has("merge"))) ||
    (!merged && sources.size !== 2)) return false;
  return true;
}

export function isValidPracticeNavigation(value: unknown): value is PracticeNavigation {
  return isRecord(value) && hasKeys(value, ["mode"]) &&
    typeof value.mode === "string" && stepKeys.has(value.mode as PracticeStep);
}

export function isPracticeStepComplete(step: PracticeStep, value: unknown) {
  if (step === "PRIOR") {
    if (!isValidSbPracticeProgress(value)) return false;
    const requiredTasks = value.taskSetVersion === undefined
      ? legacySbTaskKeys
      : value.taskSetVersion === 2 ? [...legacySbTaskKeys, "concept.rename"] : [...sbTaskKeys];
    return requiredTasks.every((key) => value.completedTasks.includes(key as SbPracticeProgress["completedTasks"][number]));
  }
  if (step === "KB") {
    if (!isValidKitPracticeProgress(value)) return false;
    // Existing completed records remain eligible without inventing a submission.
    return value.completedTasks.includes("kit.submit") ||
      (value.successfulRejudge && value.completedTasks.includes("kit.place") && value.completedTasks.includes("kit.judge"));
  }
  return isValidIntegrationPracticeProgress(value) && value.submitted &&
    (value.taskSetVersion !== 3 || value.completed.includes("kit.import"));
}

export type PracticeStorageStatus = "ready" | "disabled" | "corrupt" | "unavailable" | "write-error";
export type PracticeRecordRead<T> = { value: T; status: PracticeStorageStatus; stored: boolean; retainedTasks?: string[] };

function isValidRetainedTasks(step: PracticeRecordStep, value: unknown) {
  if (step === "navigation") return false;
  const keys = step === "PRIOR" ? sbTaskKeys : step === "KB" ? kitTaskKeys : currentIntegrationTaskKeys;
  return isUniqueStringArray(value, keys);
}

export function getPracticeOwnerDigest() {
  try {
    const token = getAccessToken();
    return token ? requestDigest(token) : null;
  } catch {
    return null;
  }
}

function storageKey(sessionId: string, step: PracticeRecordStep, ownerDigest: string | null) {
  return ownerDigest ? `${storagePrefix}${sessionId}:${ownerDigest}:${step}` : null;
}

export function readPracticeRecord<T>(
  sessionId: string | undefined,
  step: PracticeRecordStep,
  initial: () => T,
  validate: (value: unknown) => value is T,
  ownerDigest = getPracticeOwnerDigest(),
): PracticeRecordRead<T> {
  if (!sessionId) return { value: initial(), status: "disabled", stored: false };
  const key = storageKey(sessionId, step, ownerDigest);
  if (!key) return { value: initial(), status: "unavailable", stored: false };
  let serialized: string | null;
  try {
    serialized = sessionStorage.getItem(key);
  } catch {
    return { value: initial(), status: "unavailable", stored: false };
  }
  if (serialized === null) return { value: initial(), status: "ready", stored: false };
  if (serialized.length > practiceRecordLengthLimit(step)) return { value: initial(), status: "corrupt", stored: true };
  let envelope: unknown;
  try {
    envelope = JSON.parse(serialized);
  } catch {
    return { value: initial(), status: "corrupt", stored: true };
  }
  if (!isRecord(envelope)) return { value: initial(), status: "corrupt", stored: true };
  const keys = ["version", "sessionId", "step", "value"];
  const hasHistory = Object.hasOwn(envelope, "retainedTasks");
  if (!hasKeys(envelope, hasHistory ? [...keys, "retainedTasks"] : keys) ||
    envelope.version !== 1 || envelope.sessionId !== sessionId || envelope.step !== step ||
    !validate(envelope.value) || (hasHistory && !isValidRetainedTasks(step, envelope.retainedTasks))) {
    return { value: initial(), status: "corrupt", stored: true };
  }
  return { value: envelope.value, status: "ready", stored: true, retainedTasks: envelope.retainedTasks as string[] | undefined };
}

export function writePracticeRecord<T>(
  sessionId: string | undefined,
  step: PracticeRecordStep,
  value: T,
  ownerDigest = getPracticeOwnerDigest(),
  retainedTasks?: string[],
) {
  if (!sessionId) return true;
  try {
    const key = storageKey(sessionId, step, ownerDigest);
    if (!key) return false;
    const serialized = JSON.stringify({ version: 1, sessionId, step, value,
      ...(retainedTasks?.length ? { retainedTasks } : {}),
    });
    if (serialized.length > practiceRecordLengthLimit(step)) return false;
    sessionStorage.setItem(key, serialized);
    return true;
  } catch {
    return false;
  }
}

export function removePracticeRecord(
  sessionId: string | undefined,
  step: PracticeRecordStep,
  ownerDigest = getPracticeOwnerDigest(),
) {
  if (!sessionId) return true;
  try {
    const key = storageKey(sessionId, step, ownerDigest);
    if (!key) return false;
    sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function usePracticeProgress<T>(
  sessionId: string | undefined,
  step: PracticeRecordStep,
  initial: () => T,
  validate: (value: unknown) => value is T,
) {
  const [ownerDigest] = useState(getPracticeOwnerDigest);
  const [loaded] = useState(() => readPracticeRecord(sessionId, step, initial, validate, ownerDigest));
  const [value, setValue] = useState(loaded.value);
  const valueRef = useRef(loaded.value);
  const retainedTasks = useRef(loaded.retainedTasks);
  const [status, setStatus] = useState<PracticeStorageStatus>(loaded.status);
  const [hasSavedProgress, setHasSavedProgress] = useState(loaded.stored);

  const update = useCallback((change: T | ((current: T) => T)) => {
    const next = typeof change === "function"
      ? (change as (current: T) => T)(valueRef.current)
      : change;
    if (sessionId) {
      if (status === "corrupt" || status === "unavailable") return false;
      if (getPracticeOwnerDigest() !== ownerDigest || !validate(next) || !writePracticeRecord(sessionId, step, next, ownerDigest, retainedTasks.current)) {
        setStatus("write-error");
        return false;
      }
    }
    valueRef.current = next;
    setValue(next);
    if (sessionId) {
      setStatus("ready");
      setHasSavedProgress(true);
    }
    return true;
  }, [sessionId, step, status, validate, ownerDigest]);

  const retry = useCallback(() => {
    if (getPracticeOwnerDigest() !== ownerDigest) {
      setStatus("unavailable");
      return false;
    }
    const latest = readPracticeRecord(sessionId, step, initial, validate, ownerDigest);
    retainedTasks.current = latest.retainedTasks;
    valueRef.current = latest.value;
    setValue(latest.value);
    setStatus(latest.status);
    setHasSavedProgress(latest.stored);
    return latest.status === "ready" || latest.status === "disabled";
  }, [sessionId, step, initial, validate, ownerDigest]);

  const storageBlocked = status === "corrupt" || status === "unavailable";
  const saved = status === "ready" && hasSavedProgress;
  return { value, valueRef, update, status, storageBlocked, retry, initiallyStored: loaded.stored, saved };
}
