import { admitResearcherOutput } from "./researcher-identity.js";
import type { Express } from "express";
import type { Pool } from "pg";
import { join } from "node:path";
import { principalOf } from "./access-control.js";
import { isUuid } from "./delivery-reliability.js";
import { recordAudit } from "./server-audit.js";
import {
  EventExportService,
  ExportLimitError,
} from "./event-export-service.js";
import { parseFilters, exportFiles } from "./event-export-contract.js";
export function registerEventExportRoutes(
  app: Express,
  pool: Pool,
  service = new EventExportService(pool),
) {
  app.post("/api/research/event-exports", async (req, res) => {
    if (principalOf(res).role !== "researcher")
      return res.status(403).json({ error: "forbidden" });
    const body = req.body,
      filters =
        body &&
        typeof body === "object" &&
        !Array.isArray(body) &&
        Object.keys(body).length === 1
          ? parseFilters(body.filters)
          : null;
    if (!filters) {
      const saved = await recordAudit(
        pool,
        { eventType: "RESEARCH_EXPORT" },
        "RESEARCHER",
        "REJECTED",
        "VALIDATION",
      ).catch(() => false);
      if (!saved) console.error("event_export_audit_unconfirmed");
      return res
        .status(400)
        .set("X-Research-Event-Saved", String(saved))
        .json({
          error: "invalid_export_filters",
          message:
            "出力条件を確認してください。日時はタイムゾーン付き、終了は開始より後にしてください。",
        });
    }
    try {
      const result = await service.create(filters);
      let admitted = false;
      try {
        admitted = await admitResearcherOutput(pool, res);
      } finally {
        if (!admitted) await service.delete(result.exportId).catch(() => undefined);
      }
      if (!admitted) return;
      // A nonexistent session selector is a valid empty export. Only that
      // case uses a system audit. A real session with zero matching events
      // still gets its session audit, using the generation snapshot.
      const selected = filters.sessionIds.length === 1 ? filters.sessionIds[0] : undefined;
      const emptyUnknown = selected && result.eventCount === 0 &&
        service.get(result.exportId)?.sessionIds.has(selected.toLowerCase()) === false;
      result.auditSaved = await recordAudit(
        pool,
        {
          eventType: "RESEARCH_EXPORT",
          ...(selected && !emptyUnknown
            ? { sessionId: selected }
            : {}),
        },
        "RESEARCHER",
        "SUCCESS",
        undefined,
        "event-export:" + result.exportId,
      ).catch(() => false);
      if (!result.auditSaved) {
        console.error("event_export_audit_unconfirmed");
        try { await service.delete(result.exportId); }
        catch { console.error("event_export_cleanup_failed"); }
        return res.status(503).set("X-Research-Event-Saved", "false")
          .json({ error: "event_export_unavailable", logSaved: false });
      }
      return res
        .status(201)
        .set("X-Research-Event-Saved", String(result.auditSaved))
        .json(result);
    } catch (error) {
      const limited =
        error instanceof ExportLimitError ||
        !!(
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "57014"
        );
      const saved = await recordAudit(
        pool,
        { eventType: "RESEARCH_EXPORT" },
        "RESEARCHER",
        "FAILURE",
        "SERVER",
      ).catch(() => false);
      if (!saved) console.error("event_export_audit_unconfirmed");
      return res
        .status(limited ? 413 : 503)
        .set("X-Research-Event-Saved", String(saved))
        .json({
          error: limited ? "export_limit" : "event_export_unavailable",
          message: limited
            ? "一時出力の容量・時間・件数上限に達しました。条件を絞るか、前の一時出力を削除して再度お試しください。"
            : "出力を作成できませんでした。接続とシステムの状態を確認してください。",
          logSaved: saved,
        });
    }
  });
  app.get("/api/research/event-exports/:exportId/:file", async (req, res) => {
    if (principalOf(res).role !== "researcher")
      return res.status(403).json({ error: "forbidden" });
    if (!isUuid(req.params.exportId) || !exportFiles.includes(req.params.file))
      return res.status(404).json({ error: "not_found" });
    const job = service.get(req.params.exportId);
    if (!job || job.metadata.auditSaved !== true)
      return res
        .status(404)
        .json({
          error: "export_expired_or_missing",
          message:
            "一時出力がありません。有効期限を確認して作り直してください。",
        });
    // Admit a new transfer only against the current committed export scope.
    try {
      if (!(await service.scopeAvailable(job, pool))) {
        // Mark as unavailable synchronously. A filesystem failure is retried by the sweeper.
        void service.delete(req.params.exportId).catch(() => undefined);
        return res.status(404).json({ error: "export_expired_or_missing" });
      }
      if (!(await admitResearcherOutput(pool, res))) return;
    } catch {
      return res.status(503).json({ error: "event_export_unavailable" });
    }
    if (service.get(req.params.exportId) !== job)
      return res.status(404).json({ error: "export_expired_or_missing" });
    job.readers++;
    return res
      .set("Cache-Control", "no-store")
      .set("X-Research-Event-Saved", String(job.metadata.auditSaved))
      .download(
        join(job.directory, req.params.file),
        req.params.file,
        {dotfiles:"allow"},
        (error) => {
          void service.release(req.params.exportId).catch(() => undefined);
          if (error && !res.headersSent)
            res.status(404).json({ error: "export_download_failed" });
        },
      );
  });
  app.delete("/api/research/event-exports/:exportId", async (req, res) => {
    if (principalOf(res).role !== "researcher")
      return res.status(403).json({ error: "forbidden" });
    if (!isUuid(req.params.exportId) || !service.get(req.params.exportId))
      return res.status(404).json({ error: "not_found" });
    try {
      await service.delete(req.params.exportId);
      return res.json({ temporaryExportDeleted: true });
    } catch {
      return res.status(503).json({ error: "export_cleanup_failed" });
    }
  });
  return service;
}
