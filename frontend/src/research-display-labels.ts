/** Display names for researcher diagnostics. Stored codes remain unchanged. */
export const researchCodeLabels = {
  protocol: {
    STAGE1_4: "旧4活動",
    STAGE1_5: "5活動（群なし）",
    STAGE1_6: "6活動（群別）",
    SBKB_INTEGRATION_V1: "SB・KB統合",
  },
  history: { EVENT: "新イベント", LEGACY: "旧操作ログ" },
  actor: {
    LEARNER: "学習者", RESEARCHER: "研究者", SYSTEM: "システム",
    UNKNOWN: "不明", UNRECORDED: "未記録",
  },
  outcome: {
    SUCCESS: "成功", FAILURE: "失敗", REJECTED: "拒否",
    CANCELLED: "取消", UNKNOWN: "不明", UNRECORDED: "未記録",
  },
  scope: { SAVED_AT_READ: "取得時点の保存記録" },
  reason: {
    NOT_SUBMITTED: "未提出",
    INTEGRATION_MAP_MISSING: "統合マップの記録なし",
    INITIAL_SNAPSHOT_MISSING_OR_INVALID: "初期状態の記録がないか不整合",
    SUBMISSION_STATE_UNAVAILABLE: "提出時の状態を特定できません",
    HISTORY_INCONSISTENT: "履歴に不整合があります",
    START_OR_COMPLETION_UNAVAILABLE: "開始時または完成時の状態を算出できません",
  },
} as const;

/** Keep the code visible alongside the label in research diagnostics. */
export function researchCodeLabel(value: string, labels: Readonly<Record<string, string>>) {
  const label = Object.hasOwn(labels, value) ? labels[value] : undefined;
  return label ? `${label}（${value}）` : `未対応の値（${value}）`;
}

export function researchDateTime(value: string | null | undefined) {
  if (!value) return "記録なし";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "日時を確認できません";
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).format(date);
}
