import { commonColumns, csvRows, type ExportEvent } from "./event-export-contract.js";

const missingName = "名称記録なし";
const activityNames: Record<string, string> = {
  PRIOR_MAP: "事前マップ", KB_MAP: "KBマップ", INTEGRATION_MAP: "統合マップ",
};
const operationNames = new Map(Object.entries({
  ADD_CONCEPT: "概念を追加", EDIT_CONCEPT: "概念を編集", MOVE_CONCEPT: "概念を移動",
  DELETE_CONCEPT: "概念を削除", MERGE_CONCEPT: "概念を統合", IMPORT_KIT_CONCEPT: "概念を取り込む",
  ADD_LINK: "リンクを追加", EDIT_LINK: "リンクを編集", MOVE_LINK: "リンクを移動",
  DELETE_LINK: "リンクを削除", RECONNECT_LINK: "リンクをつなぎ直す", IMPORT_KIT_LINK: "リンクを取り込む",
  UNDO: "元に戻す", REDO: "やり直す", MAP_SAVE: "マップを保存",
  MAP_SUBMIT: "マップを提出", MAP_KIT_ASSIGN: "キットを設定",
}));

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function item(value: unknown, mapId: string | null, kind: string, id: string | null) {
  if (!id || !mapId) return undefined;
  const state = record(value);
  if (state?.snapshotVersion !== 1 || state.mapId !== mapId) return undefined;
  const list = kind === "LINK" ? state.links : state.concepts;
  return Array.isArray(list) ? list.map(record).find((entry) => entry?.id === id) : undefined;
}

function nameOf(value: Record<string, unknown> | undefined) {
  return typeof value?.label === "string" && value.label.trim() ? value.label : undefined;
}

function savedName(event: ExportEvent) {
  if (event.target_type === "MAP") return "マップ";
  if (!["LINK", "CONCEPT"].includes(event.target_type)) return missingName;
  for (const state of [event.after, event.before]) {
    const fromSnapshot = nameOf(item(state, event.map_id, event.target_type, event.target_id));
    if (fromSnapshot) return fromSnapshot;
    const legacy = record(state);
    if (event.source_format === "LEGACY" && event.target_id && legacy?.id === event.target_id) {
      const label = nameOf(legacy);
      if (label) return label;
    }
  }
  return missingName;
}

function endpoints(state: unknown, event: ExportEvent, linkId: string | null) {
  const link = item(state, event.map_id, "LINK", linkId);
  if (!link) return {};
  const endpoint = (key: string) => {
    const id = link[key];
    if (id === null) return { name: "未接続" };
    if (typeof id !== "string") return {};
    return { id, name: nameOf(item(state, event.map_id, "CONCEPT", id)) ?? missingName };
  };
  const source = endpoint("sourceConceptId");
  const target = endpoint("targetConceptId");
  return {
    text: source.name && target.name ? source.name + " → " + target.name : undefined,
    sourceId: source.id, targetId: target.id,
  };
}

function jst(utc: string) {
  const epoch = Date.parse(utc);
  return Number.isFinite(epoch)
    ? new Date(epoch + 9 * 60 * 60 * 1000).toISOString().replace("T", " ").replace("Z", "")
    : null;
}

export function readableOperationSheets(events: readonly ExportEvent[], labels: ReadonlyMap<string, string | null>) {
  const eventById = new Map(events.map((event, index) => [event.event_id, { event, index }]));
  const maps = new Map<string, number>();
  const operations: Record<string, unknown>[] = [];
  const all: Record<string, unknown>[] = [];
  const details: Record<string, unknown>[] = [];
  for (const [index, event] of events.entries()) {
    const detail = index + 1;
    const related = event.related_event_id
      ? eventById.get(event.related_event_id)
      : undefined;
    const original = (event.event_type === "UNDO" || event.event_type === "REDO") &&
      related && related.index < index && event.map_id &&
      related.event.map_id === event.map_id && related.event.session_id === event.session_id
      ? related.event : undefined;
    const focus = original ?? event;
    const name = savedName(focus);
    const linkId = focus.target_type === "LINK" ? focus.target_id : null;
    const before = endpoints(event.before, event, linkId);
    const after = endpoints(event.after, event, linkId);
    const activity = activityNames[event.activity ?? ""] ?? event.activity;
    if (event.map_id && !maps.has(event.map_id)) maps.set(event.map_id, maps.size + 1);
    const label = event.session_id ? labels.get(event.session_id) ?? event.learner_id : null;
    const row = {
      "記録時刻（JST）": jst(event.server_timestamp),
      "活動": activity,
      "操作": operationNames.get(event.event_type) ?? event.event_type,
      "対象名": name,
      "記録上の結果": event.outcome,
      "仮名ラベル": label,
      "マップ": event.map_id ? "マップ " + maps.get(event.map_id) : null,
      "変更前の接続": before.text,
      "変更後の接続": after.text,
      "同名の接続端": before.text && before.text === after.text &&
        (before.sourceId !== after.sourceId || before.targetId !== after.targetId) ? "詳細の接続端IDを確認" : null,
      "詳細番号": detail,
    };
    if (event.actor_type === "LEARNER" && event.map_id && ["MAP", "LINK", "CONCEPT"].includes(event.target_type))
      operations.push(row);
    all.push({ "詳細番号": detail, ...csvRows(event)["events.csv"] });
    details.push({
      "詳細番号": detail,
      "仮名ラベル": label,
      "マップ": row["マップ"],
      "直接対象名": savedName(event),
      "元操作": original?.event_type,
      "元操作の詳細番号": original ? related!.index + 1 : null,
      "元操作の対象種別": original?.target_type,
      "元操作の対象ID": original?.target_id,
      "元操作の対象名": original ? name : null,
      "変更前の始点ID": before.sourceId,
      "変更前の終点ID": before.targetId,
      "変更後の始点ID": after.sourceId,
      "変更後の終点ID": after.targetId,
      ...csvRows(event)["events.csv"],
    });
  }
  return [
    { name: "操作ログ一覧", columns: ["記録時刻（JST）", "活動", "操作", "対象名", "記録上の結果", "仮名ラベル", "マップ", "変更前の接続", "変更後の接続", "同名の接続端", "詳細番号"],
      widths: [27, 17, 25, 38, 19, 28, 15, 58, 58, 28, 14], rows: operations },
    { name: "全イベント", columns: ["詳細番号", ...commonColumns], rows: all },
    { name: "操作ログ詳細", columns: ["詳細番号", "仮名ラベル", "マップ", "直接対象名", "元操作", "元操作の詳細番号", "元操作の対象種別", "元操作の対象ID", "元操作の対象名", "変更前の始点ID", "変更前の終点ID", "変更後の始点ID", "変更後の終点ID", ...commonColumns], rows: details },
  ];
}
