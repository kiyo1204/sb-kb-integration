import { ResearcherExportScope } from "./researcher-role";
import { useContext, useEffect, useRef, useState } from "react";
import { apiFetch, getAuthenticationRevision } from "./auth-client";
import "./research-operations.css";

const formats = {
  "research.json": "研究用JSON",
  "research.csv": "マップ状態CSV",
  "research.xlsx": "研究用Excel",
  "operation-log.xlsx": "操作ログ（閲覧用）",
} as const;
type Format = keyof typeof formats;
type Plan = { runId: string; revision: string; sessionIds: string[] };
type Receipt = { first: number; last: number; filename: string; bytes: number; sha256: string };
type Progress = { format: Format; revision: string; total: number; receipts: Receipt[] };
const sha256Pattern = /^[a-f0-9]{64}$/;

function restore(key: string): Progress | null {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null") as Progress | null;
    if (!saved || !Object.hasOwn(formats, saved.format) || !sha256Pattern.test(saved.revision) ||
        !Number.isSafeInteger(saved.total) || saved.total < 0 || !Array.isArray(saved.receipts))
      return null;
    let last = 0;
    for (const receipt of saved.receipts) {
      if (receipt.first !== last + 1 || !Number.isSafeInteger(receipt.last) ||
          receipt.last < receipt.first || receipt.last > saved.total ||
          !sha256Pattern.test(receipt.sha256) || !Number.isSafeInteger(receipt.bytes) || receipt.bytes < 1 ||
          typeof receipt.filename !== "string") return null;
      last = receipt.last;
    }
    return saved;
  } catch {
    return null;
  }
}

function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

class SplitResponseError extends Error {
  constructor(readonly status: number, readonly code: string | undefined) {
    super("split_request_failed");
  }
}

export function ResearchSplitExports({ runId }: { runId: string }) {
  const scope = useContext(ResearcherExportScope);
  const key = scope ? `research-parts-v3:${scope}:${runId}` : `research-parts-v2:${runId}`;
  return <SplitExportPanel key={key} runId={runId} storageKey={key} />;
}

function SplitExportPanel({ runId, storageKey: key }: { runId: string; storageKey: string }) {
  const [progress, setProgress] = useState(() => restore(key));
  const [format, setFormat] = useState<Format>(progress?.format ?? "research.json");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [largeHistoryOrdinal, setLargeHistoryOrdinal] = useState<number>();
  const [changed, setChanged] = useState(false);
  const current = useRef<AbortController | null>(null);
  const received = progress?.receipts.at(-1)?.last ?? 0;
  const [retryFirst, setRetryFirst] = useState<number>();
  const root = `/api/research/experiment-runs/${runId}`;
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.storageArea === localStorage && (event.key === key || event.key === null)) {
        const saved = restore(key);
        setProgress(saved);
        if (saved) setFormat(saved.format);
        setChanged(false);
      }
    };
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("storage", sync);
      current.current?.abort();
    };
  }, [key]);

  function remember(next: Progress | null) {
    try {
      if (next) localStorage.setItem(key, JSON.stringify(next));
      else localStorage.removeItem(key);
    } catch {
      throw new Error("progress_storage_unavailable");
    }
    setProgress(next);
  }

  async function execute(action: "start" | "next" | "manifest" | "repeat" | "reset") {
    if (current.current) return;
    const controller = new AbortController();
    const auth = getAuthenticationRevision();
    current.current = controller;
    setBusy(true);
    setMessage("");
    setLargeHistoryOrdinal(undefined);
    function checkAuthentication() {
      if (auth !== getAuthenticationRevision()) throw new SplitResponseError(401, undefined);
      controller.signal.throwIfAborted();
    }
    async function request(path: string, init?: RequestInit) {
      checkAuthentication();
      const response = await apiFetch(root + path, {
        ...init, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]),
      });
      checkAuthentication();
      if (!response.ok)
        throw new SplitResponseError(response.status, (await response.json().catch(() => null))?.error);
      return response;
    }
    try {
      if (!navigator.locks || !globalThis.crypto?.subtle) {
        setMessage("分割出力には、HTTPSでファイル照合とタブ間の排他制御ができるブラウザーが必要です。");
        return;
      }
      await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
        checkAuthentication();
        if (!lock) {
          setMessage("別のタブで分割出力を処理中です。終了後に範囲を確認してください。");
          return;
        }
        let active = restore(key);
        if (JSON.stringify(active) !== JSON.stringify(progress)) {
          setProgress(active);
          if (active) setFormat(active.format);
          setMessage("別のタブの受信記録を反映しました。対象範囲を確認してください。");
          return;
        }
        if (action === "reset") {
          remember(null);
          setChanged(false);
          setRetryFirst(undefined);
          return;
        }
        const acquired = active?.receipts.at(-1)?.last ?? 0;
        if (action === "start" || action === "manifest") {
          const plan = await (await request("/research-parts")).json() as Plan;
          checkAuthentication();
          if (plan.runId !== runId || !sha256Pattern.test(plan.revision) ||
              !Array.isArray(plan.sessionIds) || new Set(plan.sessionIds).size !== plan.sessionIds.length)
            throw new Error("invalid_plan");
          if (action === "manifest" && active) {
            if (plan.revision !== active.revision || plan.sessionIds.length !== active.total)
              throw new SplitResponseError(409, "research_part_changed");
            saveFile(new Blob([JSON.stringify({
              version: 1, ...plan, format: active.format, total: active.total, acquired, localSaveVerified: false,
              files: active.receipts,
            }, null, 2)], { type: "application/json" }), `run-${runId}-${active.revision.slice(0, 12)}-${active.format}-manifest.json`);
            setMessage("対象範囲を再確認し、照合用記録のダウンロードを開始しました。端末で保存されたファイルを確認してください。");
            return;
          }
          active = { format, revision: plan.revision, total: plan.sessionIds.length, receipts: [] };
          remember(active);
          if (!active.total) return;
        }
        if (!active) return;
        const previousFile = action === "repeat"
          ? active.receipts.find(({ first }) => first === retryFirst)
          : undefined;
        if (action === "repeat" && !previousFile) return;
        if (!previousFile && acquired >= active.total) return;

        const first = previousFile?.first ?? acquired + 1;
        const previous = active.receipts.at(-1);
        const preferredSize = previous ? previous.last - previous.first + 1 : 10;
        let size = previousFile ? previousFile.last - first + 1 : Math.min(preferredSize, active.total - acquired);
        for (;;) {
          const last = first + size - 1;
          try {
            const response = await request(`/${active.format}/part`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ revision: active.revision, first, last }),
            });
            const bytes = await response.arrayBuffer();
            const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
              (byte) => byte.toString(16).padStart(2, "0")).join("");
            checkAuthentication();
            if (response.headers.get("X-Research-Revision") !== active.revision ||
                response.headers.get("X-Research-Range") !== `${first}-${last}` ||
                response.headers.get("X-Research-Sha256") !== digest || !bytes.byteLength)
              throw new Error("file_verification_failed");
            const filename = `run-${runId}-${active.revision.slice(0, 12)}-${first}-${last}-${active.format}`;
            const receipt = { first, last, filename, bytes: bytes.byteLength, sha256: digest };
            const receipts = previousFile
              ? active.receipts.map((item) => item.first === first ? receipt : item)
              : [...active.receipts, receipt];
            remember({ ...active, receipts });
            saveFile(new Blob([bytes], { type: response.headers.get("Content-Type") ?? "" }), filename);
            setMessage(previousFile
              ? "再取得したファイルのダウンロードを開始しました。端末で旧ファイルを置き換え、照合用記録も保存し直してください。"
              : "受信したファイルを照合し、ダウンロードを開始しました。端末への保存は未確認です。");
            return;
          } catch (error) {
            if (!(error instanceof SplitResponseError) ||
                !["safety_budget_exceeded", "research_workbook_limit"].includes(error.code ?? "") ||
                size === 1 || previousFile) throw error;
            size = Math.floor(size / 2);
          }
        }
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof SplitResponseError) {
        if (error.code === "research_part_changed") {
          setChanged(true);
          setMessage("実施データが更新されました。取得済みのファイルと混ぜず、新しい取得計画を作成してください。");
        } else if (error.status === 404) {
          setChanged(true);
          setMessage("対象の実施が見つかりません。この取得計画からは再開できません。受信済みのファイルは端末で確認してください。");
        } else if (error.status === 401 || error.status === 403) {
          setMessage("研究者として再認証し、未受信の範囲から再試行してください。");
        } else if (error.code === "safety_budget_exceeded" || error.code === "research_workbook_limit") {
          const limit = error.status === 422 ? "安全確認" : "Excel";
          if (action !== "repeat" && error.status === 422) setLargeHistoryOrdinal(received + 1);
          setMessage(action === "repeat"
            ? `選択した範囲が${limit}の上限に達しました。以前の受信記録は保持しています。`
            : `${received + 1}番の参加者1人分が${limit}の上限に達しました。この形式の取得を完了できません。管理者に連絡してください。`);
        } else {
          setMessage("ファイルを取得できませんでした。同じ範囲から再試行してください。");
        }
      } else if (error instanceof Error && error.message === "progress_storage_unavailable") {
        setMessage("このブラウザーに受信記録を保存できません。ブラウザーの保存設定を確認してください。");
      } else {
        setMessage("通信またはファイルの照合に失敗しました。同じ範囲から再試行してください。");
      }
    } finally {
      if (current.current === controller) {
        current.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }
  return (
    <details className="research-split-exports">
      <summary>分割出力</summary>
      <p className="research-split-note">参加者の登録順に分けて取得します。一括取得が上限に達した場合や、途中から再開する場合に使います。</p>
      {!progress ? (
        <div className="research-export-actions research-split-controls">
          <label>出力形式
            <select value={format} disabled={busy} onChange={(event) => setFormat(event.target.value as Format)}>
              {Object.entries(formats).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <button className="session-secondary-button" type="button" disabled={busy} onClick={() => void execute("start")}>
            分割取得を開始
          </button>
        </div>
      ) : (
        <>
          <dl className="research-split-progress" aria-label="取得の進捗">
            <div><dt>形式</dt><dd>{formats[progress.format]}</dd></div>
            <div><dt>対象</dt><dd>{progress.total}人</dd></div>
            <div><dt>受信・照合済み</dt><dd>{received}人</dd></div>
            <div><dt>未受信</dt><dd>{progress.total - received}人</dd></div>
          </dl>
          {received > 0 && (
            <div className="research-split-receipts">
              <p>受信・照合済みの範囲 {progress.receipts.map(({ first, last }) => first === last ? first : `${first}–${last}`).join("、")}</p>
              <p><strong>端末への保存は未確認</strong>。保存先でファイルを確認してください。</p>
            </div>
          )}
          <div className="research-export-actions research-split-controls">
            {received < progress.total && <button className="session-secondary-button" type="button" disabled={busy || changed} onClick={() => void execute("next")}>
              {received + 1}番から取得・再試行
            </button>}
            {received === progress.total && progress.total > 0 && <button className="session-secondary-button" type="button" disabled={busy || changed} onClick={() => void execute("manifest")}>
              全範囲を再確認して照合用記録を出力
            </button>}
            <button className="session-secondary-button" type="button" disabled={busy} onClick={() => void execute("reset")}>取得計画を作り直す</button>
          </div>
          {received > 0 && <div className="research-export-actions research-split-controls research-split-repeat">
            <label>保存できなかった範囲{" "}
              <select value={retryFirst ?? ""} disabled={busy || changed} onChange={(event) => setRetryFirst(Number(event.target.value) || undefined)}>
                <option value="">選択してください</option>
                {progress.receipts.map(({ first, last }) => <option key={first} value={first}>{first}–{last}番</option>)}
              </select>
            </label>
            <button className="session-secondary-button" type="button" disabled={busy || changed || !retryFirst} onClick={() => void execute("repeat")}>選択した範囲を再取得</button>
          </div>}
        </>
      )}
      <p className="research-split-message" role="status">{busy ? "対象とファイルを確認中…" : message}</p>
      {largeHistoryOrdinal !== undefined && <details className="research-split-large-history">
        <summary>端末用ツールで大量履歴を取得する</summary>
        <p>端末用ツールは状態・履歴・イベントを分けて取得します。中断した場合は、同じ保存先から未取得分を再開できます。SHA-256で全範囲を照合した後、端末で4形式を組み立てます。手順は操作マニュアルを確認してください。</p>
        <p>実施ID <code>{runId}</code> · 対象 {largeHistoryOrdinal}番</p>
      </details>}
    </details>
  );
}
