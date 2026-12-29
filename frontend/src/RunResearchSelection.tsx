import { useEffect, useRef, useState } from "react";
import { apiFetch, getAuthenticationRevision } from "./auth-client";
import { runListLabels, type RunKind } from "./experiment-run-list-location";
import "./research-operations.css";

type Target = { id: string; name: string; runKind: RunKind };
type Entry = { id: string; runId: string; runKind: RunKind; status: string };
const exportRoot = "/api/research/event-exports";

export function RunResearchSelection({ runs }: { runs: Target[] }) {
  const [selection, setSelection] = useState<string[]>([]);
  const [counts, setCounts] = useState<Entry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  const chosen = runs.filter((run) => selection.includes(run.id));
  const rehearsals = chosen.filter((run) => run.runKind === "rehearsal").length;
  const mixed = rehearsals > 0 && rehearsals < chosen.length;

  function change(ids: string[]) {
    setSelection(ids);
    setCounts(null);
    setMessage("");
  }

  async function request(download: boolean) {
    if (current.current || !chosen.length || chosen.length !== selection.length)
      return;
    const ids = chosen.map((run) => run.id).sort();
    const revision = getAuthenticationRevision();
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    const expired = () =>
      signal.aborted || revision !== getAuthenticationRevision();
    let temporaryExportPath: string | null = null;
    setMessage("");
    setBusy(true);
    try {
      if (!download) {
        setCounts(null);
        const params = new URLSearchParams();
        ids.forEach((id) => params.append("runId", id));
        const response = await apiFetch(
          "/api/research/stage1/sessions?" + params.toString(),
          { signal },
        );
        if (!response.ok) throw new Error();
        const { sessions } = (await response.json()) as { sessions: Entry[] };
        if (
          !Array.isArray(sessions) ||
          sessions.some(
            (row) =>
              !row.id ||
              !chosen.some(
                (run) => run.id === row.runId && run.runKind === row.runKind,
              ),
          ) ||
          new Set(sessions.map((row) => row.id)).size !== sessions.length
        )
          throw new Error();
        if (!expired()) setCounts(sessions);
        return;
      }

      if (!counts?.length) return;
      const response = await apiFetch(exportRoot, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filters: { runIds: ids } }),
        signal,
      });
      if (!response.ok) {
        if (!expired())
          setMessage(
            response.status === 413
              ? "出力上限に達しました。対象を減らしてお試しください。"
              : "イベントを出力できませんでした。対象と通信状態を確認してください。",
          );
        return;
      }
      const job = await response.json();
      if (expired()) return;
      if (
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(
          job.exportId,
        ) ||
        JSON.stringify(job.filters?.runIds) !== JSON.stringify(ids)
      )
        throw new Error();
      temporaryExportPath = exportRoot + "/" + job.exportId;
      const file = await apiFetch(temporaryExportPath + "/bundle.zip", {
        signal,
      });
      if (!file.ok) throw new Error();
      const blob = await file.blob();
      if (expired()) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "research-events-" + job.exportId + ".zip";
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      setMessage(
        "イベント " +
          job.eventCount +
          "件のZIPを作成しました。" +
          (job.auditSaved === false
            ? "出力の監査記録を確認できませんでした。"
            : ""),
      );
    } catch {
      if (!expired())
        setMessage(
          "選択した実施のデータを確認できませんでした。一覧を更新してください。",
        );
    } finally {
      // The browser owns its copy after reading the blob. Release only this export.
      if (temporaryExportPath && !expired()) {
        const cleaned = await apiFetch(temporaryExportPath, {
          method: "DELETE",
          signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        }).then(
          (response) => response.ok || response.status === 404,
          () => false,
        );
        if (!cleaned && !expired())
          setMessage(
            (previous) =>
              previous + " 一時出力の片付けを確認できませんでした。",
          );
      }
      current.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <details className="material-panel material-series run-research-selection">
      <summary>実施を選んで研究集計・イベント出力</summary>
      <p>
        一覧の検索条件に関係なく、チェックした実施だけを集計します。登録取消済みの参加者は含みません。
      </p>
      <div
        className="run-research-choices"
        role="group"
        aria-label="集計対象の実施"
      >
        {runs.map((run) => {
          const checked = selection.includes(run.id);
          return (
            <label key={run.id}>
              <input
                type="checkbox"
                checked={checked}
                value={run.id}
                disabled={busy || (!checked && selection.length >= 100)}
                onChange={() =>
                  change(
                    checked
                      ? selection.filter((id) => id !== run.id)
                      : [...selection, run.id],
                  )
                }
              />
              <span>
                {runListLabels[run.runKind]}{"\u3000"}{run.name}
                <br />
                <code>{run.id}</code>
              </span>
            </label>
          );
        })}
      </div>
      <p>
        通常 {chosen.length - rehearsals}件 ／ リハーサル {rehearsals}
        件（最大100件）
      </p>
      {mixed && (
        <p role="alert">
          通常実施とリハーサル実施の両方が集計と出力に含まれます。
        </p>
      )}
      <div className="material-actions">
        <button
          type="button"
          className="session-primary-button"
          disabled={busy || !chosen.length}
          onClick={() => void request(false)}
        >
          選択した実施を集計
        </button>
        <button
          type="button"
          className="session-secondary-button"
          disabled={busy || !chosen.length}
          onClick={() => change([])}
        >
          選択を解除
        </button>
      </div>
      {counts && (
        <>
          <p role="status">
            対象 {counts.length}件の参加者セッション ／ 活動完了{" "}
            {counts.filter((s) => s.status === "COMPLETED").length}件
          </p>
          <ul>
            {chosen.map((run) => (
              <li key={run.id}>
                {runListLabels[run.runKind]}{"\u3000"}{run.name}（{run.id}）{"\u3000"}
                {counts.filter((s) => s.runId === run.id).length}件
              </li>
            ))}
          </ul>
          <div className="research-event-zip">
            <div>
              <h3>研究イベントZIP</h3>
              <p className="material-muted">
                ZIPには出力時点のイベントが入ります。マップ画像は各実施の詳細から保存できます。
              </p>
            </div>
            <button
              type="button"
              className="session-secondary-button"
              disabled={busy || !counts.length}
              onClick={() => void request(true)}
            >
              選択した実施の研究イベントをZIPで保存
            </button>
          </div>
        </>
      )}
      {busy && <p role="status">選択した実施のデータを取得中です。</p>}
      {message && <p role="status">{message}</p>}
    </details>
  );
}
