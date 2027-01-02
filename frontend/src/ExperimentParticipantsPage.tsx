import { ResearchNavigation } from "./ResearchNavigation";
import { integrationDeadlineLabel } from "./integration-deadline-label";
import {
  integrationDisplayInvalidMessage,
  integrationKitDisplayLabels,
  integrationNodeColorLabels,
  type IntegrationDisplaySettingsFields,
} from "./integration-display-settings";
import { newClientId } from "./client-identity";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { apiFetch, uiText, downloadApiFile } from "./auth-client";
import { ResearchSplitExports } from "./ResearchSplitExports";
import { SubmittedMapExports } from "./SubmittedMapExports";
import RunDeletionActions from "./RunDeletionActions";
import { loadingMessage } from "./common-ui-copy";
import { runListLabels, runListReturnHref, type RunKind } from "./experiment-run-list-location";
import "./materials.css";
import "./experiment-participants.css";
import "./experiment-run-detail.css";
type Participant = {
  id: string;
  label: string;
  status: string;
  registeredAt: string;
  credentialGeneration: number;
  deviceGeneration: number;
  activeClientId: string | null;
  completedStages: number;
  activeStageCount: number;
  currentStageType: string | null;
  waitingStageType?: string;
  clients: Array<{ id: string; createdAt: string }>;
};
type Withdrawal = {
  id: string;
  label: string;
  withdrawnAt: string;
};
type View = {
  run: IntegrationDisplaySettingsFields & {
    id: string;
    name: string;
    materialTitle: string;
    createdAt: string;
    materialVersion: number;
    catalogVersionId: string;
    runKind: "normal" | "rehearsal";
    lessonVideoEnabled?: boolean;
    integrationDeadlineMode?: "timed" | "manual_only";
    plannedParticipants: number;
    registeredSessions: number;
    state: string;
    integrationSeconds: number | null;
    endedAt?: string | null;
    hidden?: boolean;
    visibilityRevision?: number;
  };
  startAvailable?: boolean;
  integrationDisplayStartBlocked?: boolean;
  flowMode?: "disabled" | "preview" | "enabled";
  participants: Participant[];
  withdrawals: Withdrawal[];
};
// Match the order used when registering a participant. Legacy runs had a lesson.
const mapStages = [
  { type: "PRIOR_MAP", label: "Scratch-Build" },
  { type: "KB_MAP", label: "Kit-Build" },
  { type: "INTEGRATION_MAP", label: "統合マップ" },
];
const lessonStages = [{ type: "LESSON", label: "授業" }, ...mapStages];
function activityStages(lessonVideoEnabled = true) {
  if (lessonVideoEnabled === true) return lessonStages;
  if (lessonVideoEnabled === false) return mapStages;
  return null;
}
function currentActivity(
  p: Participant,
  runState: string,
  stages: ReturnType<typeof activityStages>,
): string {
  if (!stages || !Number.isInteger(p.completedStages))
    return "活動情報を確認できません";
  const ended = runState === "ENDED";
  if (p.waitingStageType !== undefined) {
    const next = stages[p.completedStages];
    if (runState !== "RUNNING" || p.status !== "IN_PROGRESS" ||
        p.activeStageCount !== 0 || p.currentStageType !== null ||
        !next || next.type !== p.waitingStageType)
      return "活動情報を確認できません";
    return `${next.label}の開始待ち`;
  }
  if (
    p.status === "NOT_STARTED" &&
    p.completedStages === 0 &&
    p.activeStageCount === 0 &&
    p.currentStageType === null
  )
    return ended ? "実施終了時点で未開始" : "未開始";
  if (
    p.status === "COMPLETED" &&
    p.completedStages === stages.length &&
    p.activeStageCount === 0 &&
    p.currentStageType === null
  )
    return "すべての活動が完了";
  if (p.status !== "IN_PROGRESS") return "活動情報を確認できません";
  const stage = stages[p.completedStages];
  if (
    p.activeStageCount !== 1 ||
    !stage ||
    p.currentStageType !== stage.type
  )
    return "活動情報を確認できません";
  return ended ? `終了時：${stage.label}` : stage.label;
}
function participantState(p: Participant, ended: boolean): string {
  if (p.status === "COMPLETED") return "本人完了";
  if (ended && p.status === "IN_PROGRESS") return "実施終了時に進行中";
  if (ended && p.status === "NOT_STARTED") return "実施終了時に未開始";
  if (p.status === "NOT_STARTED") return "未開始";
  if (p.status === "IN_PROGRESS") return "進行中";
  return "状態を確認できません";
}
async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await apiFetch("/api/research/experiment-runs" + path, init).catch(
    () => {
      throw new Error(
        "保存状態を確認できません。同じ内容で再試行し、参加者行で発行状態を確認してください。",
      );
    },
  );
  const d = await r.json().catch(() => null);
  if (!r.ok)
    throw new Error(
      uiText(
        d?.message ??
          "参加者の状態を確認できませんでした。再度更新してください。",
      ),
    );
  return d;
}
function IssuedCode({ code, onClose, enabled }: {
  code: string; onClose: () => void; enabled: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="participant-code-dialog"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      aria-labelledby="issued-code-title"
    >
      <h2 id="issued-code-title">コードは今回だけ表示します</h2>
      <p>
        {enabled ? "対象の参加者本人だけに共有してください。" : "模擬検証用または未公開のコードです。実参加者へ配布しないでください。"}
      </p>
      <code className="issued-participant-code">{code}</code>
      <p>
        閉じると再表示できません。
        再発行すると、以前のコードと利用画面の登録が無効になります。
      </p>
      <button autoFocus onClick={onClose}>
        コード表示を閉じる
      </button>
    </dialog>
  );
}
export default function ExperimentParticipantsPage({
  runId,
}: {
  runId: string;
}) {
  const [view, setView] = useState<View | null>(null),
    [label, setLabel] = useState(""),
    [withdrawSessionId, setWithdrawSessionId] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [notice, setNotice] = useState<string | null>(null),
    [issued, setIssued] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  const keys = useRef(new Map<string, string>());
  const participantLabel = useRef<HTMLInputElement>(null);
  const codeTrigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (busy || issued || !codeTrigger.current) return;
    const trigger = codeTrigger.current;
    codeTrigger.current = null;
    if (trigger.isConnected) trigger.focus({ preventScroll: true });
  }, [busy, issued]);
  const load = useCallback(async () => {
    const d = await api<View>(`/${runId}/participants`);
    setView(d);
  }, [runId]);
  useEffect(() => {
    let active = true;
    void api<View>(`/${runId}/participants`)
      .then((data) => {
        if (active) setView(data);
      })
      .catch(() => {
        if (active)
          setError("参加者一覧を取得できませんでした。再度更新してください。");
      });
    return () => {
      active = false;
    };
  }, [runId]);
  async function restoreRun(revision: number, runKind: RunKind) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api(`/${runId}/visibility`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hidden: false, expectedRevision: revision }),
      });
      await load();
      setNotice("「" + runListLabels[runKind] + "」へ実施を復元しました。");
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "実施の表示状態を更新して確認してください。");
    } finally {
      setBusy(false);
    }
  }

  async function perform(path: string, body: unknown, register = false) {
    if (busy) return;
    const trigger = document.activeElement;
    setBusy(true);
    setError(null);
    setNotice(null);
    const signature = JSON.stringify([path, body]);
    try {
      let key = keys.current.get(signature);
      if (!key) {
        key = newClientId();
        keys.current.set(signature, key);
      }
      const r = await api<{ issuedCode?: string | null; codeDelivery?: string; withdrawn?: boolean }>(
        path,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": key,
          },
          body: JSON.stringify(body),
        },
      );
      // A resolved form submission is a new intent if entered again. Preserve
      // the key only across uncertain/lost responses, not forever by label.
      keys.current.delete(signature);
      if (register) setLabel("");
      if (r.withdrawn) setWithdrawSessionId("");
      if (r.issuedCode) {
        codeTrigger.current = register ? participantLabel.current : trigger instanceof HTMLElement ? trigger : null;
        setIssued(r.issuedCode);
      }
      setNotice(
        r.withdrawn
          ? "参加者セッションの登録を取り消しました。アクセスコードは無効化され、学習・監査履歴は保持されます。"
          : r.codeDelivery === "NOT_REPLAYED"
            ? "受付済みの操作です。発行済みコードは再表示できません。必要なら参加者行から再発行してください。"
            : "管理操作を保存しました。",
      );
      await load();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "保存状態を確認できませんでした。",
      );
    } finally {
      setBusy(false);
    }
  }
  function register(e: FormEvent) {
    e.preventDefault();
    if (label.trim())
      void perform(
        `/${runId}/participants`,
        { participantLabel: label.trim() },
        true,
      );
  }
  async function refresh() {
    setError(null);
    try {
      await load();
    } catch {
      setError("一覧を更新できません。表示は前回取得時の内容です。");
    }
  }
  const r = deleted ? undefined : view?.run,
    stages = activityStages(r?.lessonVideoEnabled),
    participants = view?.participants ?? [],
    withdrawals = view?.withdrawals ?? [],
    withdrawParticipant = participants.find((p) => p.id === withdrawSessionId),
    withdrawEligible =
      !!withdrawParticipant &&
      r?.state === "PREPARING" &&
      withdrawParticipant.status === "NOT_STARTED" &&
      withdrawParticipant.completedStages === 0 &&
      withdrawParticipant.activeStageCount === 0 &&
      withdrawParticipant.activeClientId === null &&
      withdrawParticipant.clients.length === 0 &&
      withdrawParticipant.credentialGeneration > 0;
  const previousRun = view?.run;
  const returnHref = runListReturnHref(window.location.search, window.location.hash,
    previousRun?.hidden ? "hidden" : previousRun?.runKind ?? "normal");
  const deletionCandidate = !!r && r.id === runId.toLowerCase() &&
    (r.runKind === "normal" || r.runKind === "rehearsal") &&
    r.state === "PREPARING" && !r.endedAt && r.hidden === false &&
    r.visibilityRevision === 0 && r.registeredSessions === 0 &&
    participants.length === 0 && withdrawals.length === 0;
  return (
    <main className="materials-page experiment-run-detail">
      <ResearchNavigation current="実施一覧" />
      <header className="materials-header">
        <h1>実施管理 / 実施詳細</h1>
      </header>
      <div className="materials-content">
        {error && (
          <p role="alert" className="session-error">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="participant-notice">
            {notice}
          </p>
        )}
        {!r && !error && !deleted && <p role="status">{loadingMessage("実施と参加者")}</p>}
        {deleted && <p role="status">この実施の完全削除が成立しました。</p>}
        {r && (
          <>
            <section className="material-summary" data-state={r.state}>
              <div>
                <h2>{r.name}</h2>
                <p className="run-detail-id">実施ID <code>{runId}</code></p>
                <p>
                  使用教材：
                  <a href={`/research/materials/${r.catalogVersionId}`}>
                    {r.materialTitle}（教材版 {r.materialVersion}）
                  </a>{" "}
                  / 実施区分：{runListLabels[r.runKind]} / 状態：
                  {r.state === "ENDED"
                    ? "終了"
                    : r.state === "RUNNING"
                      ? "実施中"
                      : r.state === "PREPARING" ? "準備中" : "未対応の状態"}{" "}
                  / 統合マップ：{integrationDeadlineLabel(r.integrationDeadlineMode, r.integrationSeconds)}
                </p>
              </div>
              <div className="material-actions">
                <button disabled={busy} onClick={() => void refresh()}>
                  状態を更新
                </button>
                <button
                  className="researcher-danger-button"
                  disabled={busy || r.state !== "RUNNING"}
                  onClick={() => {
                    if (
                      window.confirm(
                        "実施を終了します。活動中の参加者は停止し、未提出マップは未提出のまま保持します。終了後の変更・提出・操作記録は拒否し、参加者は保存済みマップも閲覧できません。研究者の閲覧・出力は残ります。終了しますか？",
                      )
                    )
                      void perform(`/${runId}/end`, { confirmed: true });
                  }}
                >
                  実施を終了
                </button>
                <button
                  className="session-primary-button"
                  disabled={
                    !view?.startAvailable ||
                    view.integrationDisplayStartBlocked === true ||
                    r.hidden ||
                    busy ||
                    participants.length === 0 ||
                    r.state !== "PREPARING"
                  }
                  aria-describedby="experiment-start-gate"
                  onClick={() => void perform(`/${runId}/start`, {})}
                >
                  {view?.integrationDisplayStartBlocked
                    ? "実施開始（設定を確認）"
                    : view?.startAvailable
                      ? view.flowMode === "enabled" ? "実施開始" : "実施開始（模擬検証専用）"
                      : "実施開始（未公開）"}
                </button>
              </div>
            </section>
            {r.hidden && (
              <section className="material-panel" aria-label="非表示の実施">
                <p>{r.state === "ENDED"
                  ? "この実施は非表示です。復元しても終了済みの状態と研究データは保持されます。"
                  : "この実施は非表示です。参加者を登録・実施を開始するには、先に元の実施区分へ復元してください。"}</p>
                <button type="button" className="session-secondary-button"
                  disabled={busy || r.visibilityRevision === undefined}
                  onClick={() => void restoreRun(r.visibilityRevision ?? 0, r.runKind)}>元の実施区分へ復元</button>
              </section>
            )}
            {r.endedAt && (
              <p>
                終了日時：{new Date(r.endedAt).toLocaleString("ja-JP")}
                。参加者の完了・離脱・撤回記録は変更していません。
              </p>
            )}
            <section className="material-panel" aria-labelledby="run-display-settings-heading">
              <h3 id="run-display-settings-heading">統合マップの設定</h3>
              {r.integrationKitDisplayMode && r.integrationNodeColorMode ? (
                <dl className="run-detail-display-settings">
                  <dt>キットの表示方式</dt>
                  <dd>{integrationKitDisplayLabels[r.integrationKitDisplayMode]}</dd>
                  <dt>ノードの色分け</dt>
                  <dd>{integrationNodeColorLabels[r.integrationNodeColorMode]}</dd>
                </dl>
              ) : (
                <p>従来の表示（実施作成時の設定なし）</p>
              )}
            </section>
            <p id="experiment-start-gate" className="participant-flow-gate">
              {view?.integrationDisplayStartBlocked ? integrationDisplayInvalidMessage : view?.flowMode === "enabled"
                ? "学習者フローは有効です。登録した参加者が1人以上いる状態で、研究者が実施を開始してください。"
                : view?.startAvailable
                  ? "模擬検証専用です。合成データだけを使用してください。開始には参加者セッションが1人以上必要です。"
                  : "学習者向け機能は現在利用できません。管理者に利用設定の確認を依頼してください。"}
            </p>
            <nav className="daily-jumps" aria-label="実施詳細内の移動">
              <a href="#daily-participants">参加者と進行</a>
              <a href="#participant-label" onClick={(event) => {
                const input = participantLabel.current;
                if (!input || input.disabled || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                input.scrollIntoView({ block: "center" });
                input.focus({ preventScroll: true });
              }}>参加者を登録</a>
              <a href="#research-export-title">研究用出力</a>
            </nav>
            <dl className="participant-summary-grid" aria-label="参加者の状況">
              {[
                ["参加予定", r.plannedParticipants],
                ["登録セッション", participants.length],
                [
                  r.state === "ENDED" ? "終了時に未開始" : "未開始",
                  participants.filter((p) => p.status === "NOT_STARTED").length,
                ],
                [
                  r.state === "ENDED" ? "終了時に進行中" : "進行中",
                  participants.filter((p) => p.status === "IN_PROGRESS").length,
                ],
                [
                  "本人完了",
                  participants.filter((p) => p.status === "COMPLETED").length,
                ],
              ].map(([name, value]) => (
                <div className="participant-stat" key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            <section className="material-panel material-series">
              <h2 id="daily-participants">参加者セッション一覧</h2>
              <form className="participant-register" onSubmit={register}>
                <label htmlFor="participant-label">
                  参加者ラベル（仮名）
                  <input
                    id="participant-label"
                    ref={participantLabel}
                    maxLength={64}
                    required
                    disabled={busy}
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                  />
                </label>
                <button
                  className="session-primary-button"
                  disabled={busy || r.hidden || r.state === "ENDED" || !label.trim()}
                >
                  {view?.flowMode === "enabled" ? "＋ 参加者セッション・利用コードを追加" : "＋ 参加者セッション・検証用コードを追加"}
                </button>
              </form>
              <p className="material-muted">
                予定人数は登録上限ではありません。コード平文は一覧に保存・再表示しません。学習者の操作中のマップは表示しません。
              </p>
              {participants.length === 0 ? (
                <p className="daily-empty">参加者セッションはまだありません。</p>
              ) : (
                <div className="material-table-scroll" role="region" aria-label="参加者一覧の表" tabIndex={0}>
                  <table className="participants-table" role="table">
                    <thead role="rowgroup">
                      <tr role="row">
                        <th role="columnheader" scope="col">参加者</th>
                        <th role="columnheader" scope="col">活動（現在／終了時）</th>
                        <th role="columnheader" scope="col">完了活動数</th>
                        <th role="columnheader" scope="col">参加者状態</th>
                        <th role="columnheader" scope="col">操作</th>
                      </tr>
                    </thead>
                    <tbody role="rowgroup">
                      {participants.map((p) => (
                        <ParticipantRow
                          key={p.id}
                          p={p}
                          stages={stages}
                          runId={runId}
                          busy={busy}
                          enabled={view?.flowMode === "enabled"}
                          runState={r.state}
                          perform={perform}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="participant-data-scope">
                この一覧は取得時点の参加者セッションの状態、特定できた活動（進行中・開始待ち）、完了活動数、端末登録候補を表示します。作業時間と最終操作時刻はこの一覧では取得していません。保存済みマップ・履歴は各参加者のリンクから確認してください。
                {r.runKind === "rehearsal" && "Kit-Buildをスキップした場合も完了活動数に含みます。提出や正解を意味しません。"}
              </p>
            </section>
            <section className="material-panel material-series researcher-non-map research-export-panel" aria-labelledby="research-export-title">
              <h2 id="research-export-title">研究用出力</h2>
              <p>表示中の{runListLabels[r.runKind]}だけを出力します。登録を取り消した参加者は含みません。</p>
              <ResearchSplitExports key={runId} runId={runId} />
              <h3>一括取得</h3>
              <p className="research-export-actions" role="group" aria-label="研究用出力">
                <button
                  className="session-secondary-button"
                  type="button"
                  onClick={() =>
                    void downloadApiFile(
                      `/api/research/experiment-runs/${runId}/research.json`,
                    ).catch((e) =>
                      setError(
                        e instanceof Error
                          ? e.message
                          : "研究用JSONを取得できませんでした。対象を確認して再試行してください。",
                      ),
                    )
                  }
                >
                  実施の研究用JSON
                </button>
                <button
                  className="session-secondary-button"
                  type="button"
                  onClick={() =>
                    void downloadApiFile(
                      `/api/research/experiment-runs/${runId}/research.csv`,
                    ).catch((e) =>
                      setError(
                        e instanceof Error
                          ? e.message
                          : "研究用CSVを取得できませんでした。対象を確認して再試行してください。",
                      ),
                    )
                  }
                >
                  実施のマップ状態CSV
                </button>
                <button
                  className="session-secondary-button"
                  type="button"
                  onClick={() =>
                    void downloadApiFile(
                      `/api/research/experiment-runs/${runId}/research.xlsx`,
                    ).catch((e) =>
                      setError(
                        e instanceof Error
                          ? e.message
                          : "研究用Excelを取得できませんでした。出力上限と対象データを確認してください。",
                      ),
                    )
                  }
                >
                  実施の研究用Excel（11シート）
                </button>
                <button
                  className="session-secondary-button"
                  type="button"
                  onClick={() =>
                    void downloadApiFile(
                      `/api/research/experiment-runs/${runId}/operation-log.xlsx`,
                      r.runKind === "rehearsal" ? `run-${runId}-リハーサル-operation-log.xlsx` : undefined,
                    ).catch((e) =>
                      setError(e instanceof Error ? e.message : "ファイルを取得できませんでした。"),
                    )
                  }
                >
                  操作ログ（閲覧用）
                </button>
              </p>
            </section>
            <SubmittedMapExports key={[runId, r.state, participants.length, withdrawals.length].join(":")} runId={runId} runKind={r.runKind} />
            <section className="material-panel material-series" aria-labelledby="experiment-session-delete-heading">
              <h2 id="experiment-session-delete-heading">セッションの削除</h2>
              <p className="material-muted">
                ここでは準備中の実施に限り、未開始・未接続・学習記録なしの参加者セッションの<strong>登録を取り消せます</strong>。
                物理削除ではありません。登録と利用コードを無効化し、参加者一覧と通常の研究用出力から除外します。
                既存のセッション・登録履歴・監査記録は保持します。
              </p>
              <div className="participant-withdrawal">
                <label htmlFor="withdraw-participant-session">登録を取り消す参加者セッション</label>
                <select
                  id="withdraw-participant-session"
                  value={withdrawSessionId}
                  onChange={(event) => setWithdrawSessionId(event.target.value)}
                  disabled={busy || r.state !== "PREPARING"}
                >
                  <option value="">選択してください</option>
                  {participants.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}（{p.id}）
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="researcher-danger-button"
                  disabled={busy || !withdrawEligible}
                  onClick={() => {
                    if (!withdrawParticipant) return;
                    if (window.confirm(
                      `「${withdrawParticipant.label}」の登録を取り消します。利用コードは失効し、再利用できません。セッションの記録・監査履歴は保存され、復元できません。続行しますか？`,
                    ))
                      void perform(
                        `/${runId}/participants/${withdrawParticipant.id}/withdraw`,
                        {
                          confirmed: true,
                          expectedCredentialGeneration: withdrawParticipant.credentialGeneration,
                        },
                      );
                  }}
                >
                  登録を取り消す
                </button>
              </div>
              <p className="material-muted">
                端末登録・学習操作の記録がある場合、または実施開始後は取り消せません。
                一覧の表示だけでは判断できない記録もサーバー側で検査します。
              </p>
              <details className="participant-withdrawal-history">
                <summary>登録取消履歴（{withdrawals.length}件）</summary>
                {withdrawals.length === 0 ? (
                  <p className="material-muted">この実施に登録取消の記録はありません。</p>
                ) : (
                  <ul>
                    {withdrawals.map((item) => (
                      <li key={item.id}>
                        <strong>{item.label}</strong>
                        <span>取消日時：{new Date(item.withdrawnAt).toLocaleString("ja-JP")}</span>
                        <code>セッションID：{item.id}</code>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="material-muted">
                  取消済みセッションは参加者一覧と通常の研究用出力には含まれません。
                  登録履歴と監査記録は保持され、ここから復元・再発行はできません。
                </p>
              </details>
            </section>
          </>
        )}
        <RunDeletionActions key={runId} runId={runId} run={r}
          hasRegistrationHistory={participants.length > 0 || withdrawals.length > 0}
          eligible={deletionCandidate} returnHref={returnHref}
          onConfirmed={() => { setDeleted(true); setError(null); setNotice(null); setIssued(null); }} />
        <p className="material-footer">
          <a href={returnHref}>実施一覧へ戻る</a>
        </p>
      </div>
      {issued && <IssuedCode enabled={view?.flowMode === "enabled"} code={issued} onClose={() => setIssued(null)} />}
    </main>
  );
}
function ParticipantRow({
  p,
  stages,
  runId,
  busy,
  runState,
  enabled,
  perform,
}: {
  p: Participant;
  stages: ReturnType<typeof activityStages>;
  runId: string;
  busy: boolean;
  runState: string;
  enabled: boolean;
  perform: (path: string, body: unknown) => Promise<void>;
}) {
  const [target, setTarget] = useState("");
  const ended = runState === "ENDED";
  const candidates = p.clients.filter((c) => c.id !== p.activeClientId);
  return (
    <tr role="row">
      <td role="cell">
        <span className="record-label" aria-hidden="true">参加者</span>
        <div>
          {p.label}
          <br />
          <a href={`/research/stage1/${p.id}/analysis`}>保存マップ・履歴・研究用出力</a>
        </div>
      </td>
      <td role="cell">
        <span className="record-label" aria-hidden="true">活動（現在／終了時）</span>
        <div>{currentActivity(p, runState, stages)}</div>
      </td>
      <td role="cell">
        <span className="record-label" aria-hidden="true">完了活動数</span>
        <div>
          {stages && Number.isInteger(p.completedStages) &&
          p.completedStages >= 0 && p.completedStages <= stages.length
            ? `${p.completedStages} / ${stages.length}`
            : "確認できません"}
        </div>
      </td>
      <td role="cell">
        <span className="record-label" aria-hidden="true">参加者状態</span>
        <div>
          <span
            className={`participant-state participant-state-${typeof p.status === "string" ? p.status.toLowerCase() : "unknown"}`}
          >
            {participantState(p, ended)}
          </span>
          {ended && p.status !== "COMPLETED" && (
            <small className="participant-ended-note">
              実施終了による停止です。参加者セッションの状態は変更していません。
            </small>
          )}
        </div>
      </td>
      <td role="cell">
        <span className="record-label" aria-hidden="true">操作</span>
        <details>
          <summary>コード・画面管理</summary>
          <p>
            {p.credentialGeneration
              ? `コード発行済み（世代 ${p.credentialGeneration}）`
              : "コード未発行"}
          </p>
          {!ended && <button
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  p.credentialGeneration
                    ? "「" + p.label + "」のコードを再発行します。旧コードと利用画面の登録は無効になります。保存済みマップ・進捗・履歴は残ります。続行しますか？"
                    : enabled ? "参加者本人の利用コードを発行します。続行しますか？" : "研究者の模擬検証用コードを発行します。実参加者へ配布できません。続行しますか？",
                )
              )
                void perform(
                  `/${runId}/participants/${p.id}/code${p.credentialGeneration ? "/reissue" : ""}`,
                  { expectedCredentialGeneration: p.credentialGeneration },
                );
            }}
          >
            {p.credentialGeneration ? "コード再発行" : "コード発行"}
          </button>}
          <p>利用画面：{p.activeClientId ?? "未登録"}</p>
          <label>
            切替先の画面識別子
            <select
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              disabled={busy || ended || !candidates.length}
            >
              <option value="">選択してください</option>
              {candidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.id}
                </option>
              ))}
            </select>
          </label>
          <button
            disabled={busy || ended || !candidates.some((c) => c.id === target)}
            onClick={() => {
              if (
                window.confirm(
                  "選択した画面へ切り替えます。旧画面の更新・提出・再送を受け付けません。未同期のマップ変更は移送・適用しません。続行しますか？",
                )
              )
                void perform(`/${runId}/participants/${p.id}/client-switch`, {
                  clientId: target,
                  expectedDeviceGeneration: p.deviceGeneration,
                });
            }}
          >
            利用画面を切替
          </button>
          <p className="material-muted">
            別画面は候補として登録され、研究者が明示的に切り替えます。画面世代：
            {p.deviceGeneration}
          </p>
        </details>
      </td>
    </tr>
  );
}
