import { Router, type Express, type Request, type Response } from "express";
import type { Pool } from "pg";
import { principalOf } from "./access-control.js";
import { isMaterialId } from "./material-catalog.js";
import { ResearchSafetyError } from "./research-output-safety.js";
import {
  createManagedRun,
  getManagedRun,
  listManagedRuns,
  listRunMaterials,
  runManagementFailure,
  setManagedRunVisibility,
  writeRunAudit,
  type RunAction,
} from "./experiment-run-management.js";
const messages: Record<string, string> = {
  not_found: "実施が見つかりません。",
  run_invalid_request:
    "実施名、完成教材版、予定人数、実施区分と統合マップの設定を確認してください。予定人数は非負の整数で、保存形式は32bit整数です。登録人数の上限には使いません。",
  run_material_unavailable: "完成登録された教材版を選び直してください。システム内で動画を視聴する場合は動画参照が必要です。",
  run_visibility_ineligible: "参加者の登録履歴や開始・終了記録があるか、準備中ではありません。一覧を更新してください。",
  run_visibility_conflict: "別の画面で表示状態が変わりました。一覧を更新してください。",
  run_sensitive_text:
    "実施名に認証情報を含めることはできません。入力を確認してください。",
  run_request_conflict:
    "同じ要求キーで異なる内容が送信されたか、処理が競合しました。一覧で保存状態を確認してください。",
  run_creation_key_retired:
    "この作成要求の実施は削除済みです。新しい実施が必要なら作成画面からやり直してください。",
  run_integration_display_settings_unavailable:
    "統合マップの設定を現在保存できません。設定を保持したまま、管理者に利用状況を確認してください。",
  run_storage_unavailable:
    "実施の保存状態を確認できません。入力を保持して再試行するか、一覧を確認してください。",
  safety_budget_exceeded:
    "安全確認の処理量上限を超えました。入力を短くするか対象を絞ってください。改善しない場合は管理者に連絡してください。",
  safety_lookup_unavailable:
    "安全確認を行えませんでした。時間をおいて再試行してください。",
};
export function registerExperimentRunRoutes(app: Express, pool: Pool) {
  const router = Router();
  router.use((_q, r, n) =>
    principalOf(r).role === "researcher"
      ? n()
      : r.status(404).json({ error: "not_found" }),
  );
  function handle(
    action: RunAction | ((q: Request) => RunAction),
    work: (q: Request, r: Response) => Promise<unknown>,
    status = 200,
    atomic = false,
  ) {
    return async (q: Request, r: Response) => {
      const target = isMaterialId(q.params.id) ? q.params.id : null;
      const auditAction = typeof action === "function" ? action(q) : action;
      try {
        const out = await work(q, r);
        if (!atomic) await writeRunAudit(pool, auditAction, target, status, "ok");
        return r.status(status).set("X-Run-Audit-Saved", "true").json(out);
      } catch (error) {
        const safe = runManagementFailure(error),
          status =
            safe instanceof ResearchSafetyError
              ? safe.code === "safety_budget_exceeded"
                ? 422
                : 503
              : safe.status;
        let saved = false;
        try {
          await writeRunAudit(pool, auditAction, target, status, safe.code);
          saved = true;
        } catch {
          /* No free text, credential or exception logging. */
        }
        return r
          .status(status)
          .set("X-Run-Audit-Saved", String(saved))
          .json({
            error: safe.code,
            message: messages[safe.code] ?? messages.run_storage_unavailable,
          });
      }
    };
  }
  router.get(
    "/",
    handle("LIST", (q, r) => listManagedRuns(pool, principalOf(r), q.query.visibility)),
  );
  router.get(
    "/material-versions",
    handle("MATERIALS", (_q, r) => listRunMaterials(pool, principalOf(r))),
  );
  router.get(
    "/:id",
    handle("READ", (q, r) => getManagedRun(pool, principalOf(r), q.params.id)),
  );
  router.put(
    "/:id/visibility",
    handle(
      (q) => q.body?.hidden === false ? "RESTORE" : "HIDE",
      (q, r) => setManagedRunVisibility(pool, principalOf(r), q.params.id, q.body),
      200,
      true,
    ),
  );
  router.post(
    "/",
    handle(
      "CREATE",
      (q, r) =>
        createManagedRun(
          pool,
          principalOf(r),
          q.header("Idempotency-Key"),
          q.body,
        ),
      201,
      true,
    ),
  );
  app.use("/api/research/experiment-runs", router);
}
