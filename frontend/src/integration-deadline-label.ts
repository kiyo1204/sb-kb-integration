export function integrationDeadlineLabel(
  mode: "timed" | "manual_only" | undefined,
  seconds: number | null,
) {
  if (mode === "manual_only") return "手動提出";
  return seconds === null ? "時間設定を確認できません" : seconds + "秒（期限付き）";
}
