import { useEffect, useRef, useState } from "react";
import { getAccessToken } from "./auth-client";
import {
  readRunListLocation,
  runListHref,
  runListLabels,
  type RunKind,
} from "./experiment-run-list-location";
import {
  authorizeRunDeletion,
  runDeletionAvailability,
  RunDeletionRequestError,
  type RunDeletionIntent,
} from "./run-deletion-passkey-client";
import { discardRunDeletionTab } from "./run-deletion-tab";
import {
  clearDeletionHold,
  deletionHold,
  deletionHoldKey,
  matchesDeletionHold,
  readReceipt,
  runDeletionUuid,
  sameReceipt,
  saveDeletionHold,
  type Receipt,
} from "./run-deletion-ui-evidence";
import { runDeletionEnrollmentPath } from "./RunDeletionEnrollmentPage";
import { useResearcherOwner } from "./researcher-role";
import "./run-deletion.css";
import "./research-operations.css";

type Run = {
  id: string;
  name: string;
  runKind: RunKind;
  materialTitle: string;
  materialVersion: number;
  createdAt: string;
  catalogVersionId: string;
  state: string;
  registeredSessions: number;
  endedAt?: string | null;
  hidden?: boolean;
  visibilityRevision?: number;
};
type PreviewTarget = Pick<Run, "id" | "name" | "runKind" | "createdAt" |
  "materialTitle" | "materialVersion" | "catalogVersionId" | "hidden" | "visibilityRevision"> & {
  state?: "PREPARING" | "ENDED";
  counts?: Record<string, number>;
};
type Reason = Extract<RunDeletionIntent, { scope: "DELETE" }>["reason"];
type Capability = Awaited<ReturnType<typeof authorizeRunDeletion>>;
type View = "delete" | "recovery";
type Prepared = {
  grant: Capability;
  confirmation: string;
  operationId: string;
  target: PreviewTarget;
};
type HistoryRecord = {
  id: string;
  run_id: string;
  purpose: "DELETE" | "LOOKUP" | "TERMINATE";
  approved_at: string;
};

const reasons: Record<Reason, string> = {
  created_by_mistake: "誤って作成した",
  no_longer_needed: "使用予定がなくなった",
};
const purposeLabels = { DELETE: "完全削除", LOOKUP: "照会", TERMINATE: "保留終端" };
const otherReceipt = "現在の操作IDと一致しない受付です。現在の削除結果は未確認です。新たな削除を行わず、復旧担当へ引き継いでください。";
const unreadableHold = "このブラウザーの保留情報を読み取れないため、現在の操作を照合できません。復旧担当へ引き継いでください。";
const listPath = "/research/experiment-runs";
const recoveryPath = listPath + "/deletion-results";

function recoveryHref(returnHref: string, target?: string) {
  return recoveryPath + (target ? "/" + encodeURIComponent(target) : "")
    + returnHref.slice(listPath.length);
}

function visibilityLabel(run: Run) {
  if (!run.visibilityRevision) return null;
  return <><dt>一覧での表示</dt><dd>{run.hidden ? "非表示中" : "復元済み"}</dd></>;
}

function matchesPreview(proof: PreviewTarget, run: Run, usedRuns: boolean) {
  const matchesTarget = proof.id === run.id && proof.name === run.name && proof.runKind === run.runKind &&
    Date.parse(proof.createdAt) === Date.parse(run.createdAt) &&
    proof.catalogVersionId === run.catalogVersionId && proof.materialTitle === run.materialTitle &&
    proof.materialVersion === run.materialVersion;
  if (!matchesTarget) return false;
  if (!usedRuns) return run.state === "PREPARING" && run.registeredSessions === 0;
  if (run.visibilityRevision !== (proof.visibilityRevision ?? 0) ||
      run.hidden !== (proof.hidden ?? false)) return false;
  if (run.visibilityRevision && (typeof proof.hidden !== "boolean" ||
      proof.counts?.experiment_run_visibility !== 1)) return false;
  return proof.state === run.state && (run.state === "PREPARING" || run.state === "ENDED") &&
    !!proof.counts && Number.isSafeInteger(proof.counts.sessions) &&
    Object.values(proof.counts).every((count) => Number.isSafeInteger(count) && count >= 0);
}

function useDeletionAvailability(enabled: boolean) {
  const owner = useResearcherOwner();
  const [availability, setAvailability] = useState<{ deletion: boolean; usedRuns?: boolean } | null>(null);
  useEffect(() => {
    if (!enabled || !owner) return;
    const controller = new AbortController();
    void runDeletionAvailability(controller.signal)
      .then((value) => { if (!controller.signal.aborted) setAvailability(value); })
      .catch(() => { /* The server must confirm availability. */ });
    return () => controller.abort();
  }, [enabled, owner]);
  return owner ? availability : null;
}

export function RunDeletionRecoveryLink({ returnHref }: { returnHref: string }) {
  const availability = useDeletionAvailability(true);
  return availability && (
    <>
      <a className="session-secondary-button" href={recoveryHref(returnHref)}>削除結果・発行履歴の照会</a>
      <a className="session-secondary-button" href={runDeletionEnrollmentPath}>管理用パスキー登録</a>
    </>
  );
}

export function RunDeletionRecoveryPage({ runId }: { runId?: string }) {
  const returnHref = runListHref(readRunListLocation(window.location.search, window.location.hash));
  return (
    <main className="materials-page run-deletion-recovery">
      <div className="materials-content">
        <h1>実施の削除結果・発行履歴の照会</h1>
        <RunDeletionActions key={runId} runId={runId ?? ""} eligible={false}
          returnHref={returnHref} recoveryOnly />
        <p className="material-footer"><a href={returnHref}>実施一覧へ戻る</a></p>
      </div>
    </main>
  );
}

const unknownResult = "削除結果を確認できません。削除を再操作せず、独立した資格で受付を照会してください。";
const protectedReasons: Record<string, string> = {
  run_delete_started: "開始・終了の履歴がある実施は保護されています。",
  run_delete_has_registration: "参加者の登録・取消履歴がある実施は保護されています。",
  run_delete_stale: "実施の情報が変わったか、確認の有効期限が切れました。実施詳細を開き直してください。",
  run_delete_has_visibility: "非表示・復元の履歴がある実施は保護されています。",
  run_delete_records_protected: "関連する記録がある実施は保護されています。",
};
function protectionMessage(error: unknown) {
  return error instanceof RunDeletionRequestError && error.status === 409 &&
    Object.hasOwn(protectedReasons, error.code) ? protectedReasons[error.code] : null;
}
function date(value: string) {
  return Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })
    : "—";
}

export default function RunDeletionActions({
  runId, run, eligible, returnHref, onConfirmed, hasRegistrationHistory = false, recoveryOnly = false,
}: {
  runId: string;
  run?: Run;
  eligible: boolean;
  hasRegistrationHistory?: boolean;
  returnHref: string;
  onConfirmed?: () => void;
  recoveryOnly?: boolean;
}) {
  const target = runId.toLowerCase();
  const availability = useDeletionAvailability(recoveryOnly || runDeletionUuid.test(target));
  const [dialog, setDialog] = useState<View | null>(null);
  const deleteEntry = useRef<HTMLButtonElement>(null);
  const recoveryEntry = useRef<HTMLButtonElement>(null);
  const [hold, setHold] = useState(() => deletionHold(target));
  const [serverPending, setServerPending] = useState(false);
  const reread = () => setHold(deletionHold(target));

  useEffect(() => {
    if (!runDeletionUuid.test(target)) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === deletionHoldKey(target)) {
        setHold(deletionHold(target));
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
    };
  }, [target]);

  if (!availability) return null;
  const usedEligible = availability.usedRuns === true && run !== undefined &&
    typeof run.hidden === "boolean" && Number.isSafeInteger(run.visibilityRevision) &&
    (run.visibilityRevision ?? -1) >= (run.hidden ? 1 : 0) &&
    (run.state === "PREPARING" || run.state === "ENDED");
  const canStart = !recoveryOnly && availability.deletion && (eligible || usedEligible) && run?.id === target &&
    hold === null && !serverPending;
  return (
    <section className="material-panel run-deletion run-deletion-panel" aria-labelledby="run-deletion-heading">
      <h2 id="run-deletion-heading">{recoveryOnly ? "照会する受付" : "実施の削除"}</h2>
      {recoveryOnly
        ? <p>対象の実施IDを指定するか、権限付きの発行履歴から実施を選んでください。</p>
        : <p>非表示にした実施は一覧に戻せます。完全削除すると、この画面からは元に戻せません。</p>}
      {recoveryOnly && <form className="run-deletion-fields" onSubmit={(event) => {
        event.preventDefault();
        const entered = new FormData(event.currentTarget).get("runId");
        if (typeof entered === "string" && runDeletionUuid.test(entered.trim())) {
          window.location.assign(recoveryHref(returnHref, entered.trim().toLowerCase()));
        }
      }}>
        <label>照会する実施ID<input name="runId" defaultValue={target} required maxLength={36}
          pattern={runDeletionUuid.source.replaceAll("a-f", "a-fA-F")} autoComplete="off" spellCheck={false} /></label>
        <div className="run-deletion-actions"><button type="submit">対象を指定</button></div>
      </form>}
      {(hold || serverPending) && <div className="run-deletion-uncertain" role="status">
        <strong>完全削除の結果を確認できません</strong>
        <p>{unknownResult}</p>
      </div>}
      {(eligible || usedEligible) && hold === undefined && <p>ブラウザーで受付を保持できないため、完全削除を開始できません。</p>}
      {run && (
        <details>
          <summary>削除対象と影響を確認</summary>
          <dl>
            <dt>対象の実施</dt><dd>{run.name}（{run.id}）</dd>
            <dt>状態</dt><dd>{run.endedAt || run.state === "ENDED"
              ? "終了済み" : run.state === "RUNNING" ? "開始済み" : run.state === "PREPARING" ? "準備中" : "確認が必要"}</dd>
            {visibilityLabel(run)}
            <dt>参加者登録</dt><dd>登録中 {run.registeredSessions} 件。{hasRegistrationHistory || run.registeredSessions > 0
              ? "登録・取消履歴あり" : "登録・取消履歴なし"}</dd>
            <dt>研究記録</dt><dd>{usedEligible
              ? "対象実施に固有の参加者データや研究記録を完全に削除します。本人確認後に対象件数を確認できます。"
              : availability.usedRuns && run.state === "RUNNING"
              ? "実施を終了して参加者の更新を停止した後、完全削除を確認できます。"
              : eligible
              ? "この操作の対象は、使用履歴のない実施です。サーバーで条件を再確認します。"
              : "現在の設定では、この実施は完全削除の対象外です。"}</dd>
            <dt>教材・他の実施</dt><dd>固定した教材版、キット、ゴールマップ、他の実施は削除対象外です。</dd>
          </dl>
        </details>
      )}
      {!availability.deletion && <p>完全削除は現在停止しています。</p>}
      {availability.deletion && run?.state === "RUNNING" &&
        <p>実施中は完全削除できません。</p>}
      {availability.deletion && usedEligible && !!run.visibilityRevision &&
        <p>この実施は{run.hidden ? "非表示中" : "復元済み"}です。完全削除すると非表示・復元の記録も消えます。</p>}
      <div className="run-deletion-actions">
        {canStart && <button ref={deleteEntry} type="button" className="run-deletion-entry" onClick={() => setDialog("delete")}>完全削除の確認</button>}
        <button ref={recoveryEntry} type="button" onClick={() => setDialog("recovery")}>削除結果・発行履歴の照会</button>
      </div>
      {dialog && (
        <DeletionDialog
          initialView={dialog} target={target} run={run} returnHref={returnHref}
          canStart={canStart} usedRuns={availability.usedRuns === true} hold={hold} onHoldChanged={reread} onPending={setServerPending}
          onConfirmed={onConfirmed} onClose={() => {
            if (dialog === "delete" && deleteEntry.current) deleteEntry.current.focus();
            else recoveryEntry.current?.focus();
            reread();
            setDialog(null);
          }}
        />
      )}
    </section>
  );
}

function DeletionDialog({
  initialView, target, run, returnHref, canStart, usedRuns, hold, onHoldChanged,
  onPending, onConfirmed, onClose,
}: {
  initialView: View;
  target: string;
  run?: Run;
  returnHref: string;
  canStart: boolean;
  usedRuns: boolean;
  hold: ReturnType<typeof deletionHold>;
  onHoldChanged: () => void;
  onPending: (pending: boolean) => void;
  onConfirmed?: () => void;
  onClose: () => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const inFlight = useRef(false);
  const [view, setView] = useState(initialView);
  const [issuer, setIssuer] = useState("");
  const [name, setName] = useState("");
  const [reason, setReason] = useState<Reason | "">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revocation, setRevocation] = useState("");
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [knownReceipt, setReceipt] = useState<Receipt | null>(null);
  const receipt = knownReceipt && matchesDeletionHold(knownReceipt, hold) ? knownReceipt : null;
  const [terminator, setTerminator] = useState<Capability | null>(null);
  const mounted = useRef(false);
  const [history, setHistory] = useState<HistoryRecord[] | null>(null);
  const issuerReady = runDeletionUuid.test(issuer.trim());
  const recovery = view === "recovery";
  const confirmed = receipt?.state === "CONFIRMED";
  const pending = receipt?.state === "PENDING" ? receipt : null;
  const terminal = receipt?.state === "TERMINATED";
  const storageBlocked = deletionHold(target) !== null;
  const ready = canStart && !storageBlocked && issuerReady && !!reason && name === run?.name;

  useEffect(() => {
    const dialog = modal.current;
    mounted.current = true;
    dialog?.showModal();
    return () => {
      mounted.current = false;
      dialog?.close();
    };
  }, []);

  function close() {
    if (inFlight.current) return;
    modal.current?.close();
    onClose();
  }

  async function act(operation: () => Promise<void>, onError = (problem: unknown) => {
    setError(protectionMessage(problem) ?? "本人確認または要求を完了できませんでした。資格と接続を確認してください。");
  }) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (problem) {
      onError(problem);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function record(result: Receipt) {
    setReceipt(result);
    onPending(result.state === "PENDING");
    if (result.state !== "PENDING") {
      clearDeletionHold(target, result.operationId);
      onHoldChanged();
    }
    if (result.state === "CONFIRMED") onConfirmed?.();
  }

  function openRecovery() {
    setPrepared(null);
    setView("recovery");
  }

  function authorize() {
    if (!ready || !reason || !run) return;
    void act(async () => {
      const operationId = crypto.randomUUID();
      const grant = await authorizeRunDeletion(issuer.trim(), {
        scope: "DELETE", target, operationId, name, reason,
      });
      if (!mounted.current) return;
      const preview = await grant.perform<{ target: PreviewTarget; confirmation: string }>("preview");
      if (!preview.target || !matchesPreview(preview.target, run, usedRuns) ||
          typeof preview.confirmation !== "string") {
        setError("実施の情報が更新されました。詳細を確認し直してください。");
        return;
      }
      setPrepared({ grant, confirmation: preview.confirmation, operationId, target: preview.target });
    }, (problem) => {
      if (problem instanceof RunDeletionRequestError && problem.code === "run_delete_pending") {
        onPending(true);
        openRecovery();
        setError(unknownResult);
      } else {
        setError(protectionMessage(problem) ?? "パスキーによる本人確認を完了できませんでした。");
      }
    });
  }

  function confirm() {
    if (!ready || !prepared || !run || !matchesPreview(prepared.target, run, usedRuns)) return;
    const { grant, confirmation, operationId } = prepared;
    setPrepared(null);
    void act(async () => {
      if (!(Date.parse(grant.expiresAt) > Date.now())) {
        setError("削除資格の期限が切れました。パスキーで本人確認してください。");
        return;
      }
      if (!navigator.locks) {
        setError("このブラウザーでは削除操作を安全に調整できません。");
        return;
      }
      await navigator.locks.request(deletionHoldKey(target), { ifAvailable: true }, async (lock) => {
        if (!mounted.current) return;
        if (!lock || deletionHold(target) !== null) {
          setError(unknownResult);
          openRecovery();
          return;
        }
        try {
          saveDeletionHold(target, operationId);
        } catch {
          setError("受付確認用の情報を保持できないため、削除を開始できません。");
          return;
        }
        onHoldChanged();
        let reserved: Receipt | null = null;
        try {
          reserved = readReceipt(await grant.perform<unknown>("reserve", { confirmation }), target);
        } catch (problem) {
          // These explicit server denials roll the reservation back.
          const rejected = protectionMessage(problem);
          if (rejected) {
            clearDeletionHold(target, operationId);
            onHoldChanged();
            setError(rejected);
            return;
          }
        }
        if (!mounted.current) return;
        if (reserved?.state === "PENDING" && reserved.operationId === operationId &&
            deletionHold(target) === operationId) {
          const result = readReceipt(await grant.perform<unknown>("confirm", {
            confirmation, receiptId: reserved.receiptId, receiptGeneration: reserved.generation,
          }).catch(() => null), target);
          if (!mounted.current) return;
          if (result?.state === "CONFIRMED" && sameReceipt(result, reserved) &&
              deletionHold(target) === operationId) {
            record(result);
            return;
          }
        }
        openRecovery();
        setError(unknownResult);
      });
    });
  }

  function lookup() {
    if (!runDeletionUuid.test(target)) return;
    setReceipt(null);
    setTerminator(null);
    void act(async () => {
      const requestedHold = deletionHold(target);
      if (requestedHold === undefined) {
        setError(unreadableHold);
        return;
      }
      const grant = await authorizeRunDeletion(issuer.trim(), { scope: "LOOKUP", target });
      if (!mounted.current) return;
      const result = readReceipt(await grant.perform<unknown>("lookup"), target);
      if (!mounted.current) return;
      // The API may return an older, terminated attempt for this run.
      if (requestedHold !== deletionHold(target) || (result && !matchesDeletionHold(result, requestedHold))) {
        setError(otherReceipt);
      } else if (result) {
        record(result);
      } else {
        setError(unknownResult);
      }
    }, () => setError(unknownResult));
  }

  function readHistory() {
    setHistory(null);
    void act(async () => {
      const auth = await authorizeRunDeletion(issuer.trim(), { scope: "HISTORY" });
      const rows = await auth.perform<HistoryRecord[]>("history");
      setHistory(rows.filter((row) =>
        runDeletionUuid.test(row.run_id) && Object.hasOwn(purposeLabels, row.purpose)
      ));
    }, () => setError("発行履歴を確認できません。発行履歴の照会権限と接続を確認してください。"));
  }

  function approveTermination() {
    if (!pending) return;
    void act(async () => {
      const auth = await authorizeRunDeletion(issuer.trim(), {
        scope: "TERMINATE", target, operationId: pending.operationId,
        receiptId: pending.receiptId, receiptGeneration: pending.generation,
      });
      if (!mounted.current) return;
      if (matchesDeletionHold(pending, deletionHold(target))) setTerminator(auth);
      else setError(otherReceipt);
    });
  }

  function terminate() {
    if (!terminator || !pending) return;
    if (!matchesDeletionHold(pending, deletionHold(target))) {
      setTerminator(null);
      setError(otherReceipt);
      return;
    }
    setTerminator(null);
    setReceipt(null);
    void act(async () => {
      const result = readReceipt(await terminator.perform<unknown>("terminate"), target);
      if (!mounted.current) return;
      if (result?.state === "TERMINATED" && sameReceipt(result, pending) &&
          matchesDeletionHold(result, deletionHold(target))) record(result);
      else setError("保留の終端を確認できません。再操作の前に受付を照会してください。");
    }, () => setError("保留の終端を確認できません。再操作の前に受付を照会してください。"));
  }

  function revoke() {
    setPrepared(null);
    setTerminator(null);
    void act(async () => {
      const result = await discardRunDeletionTab(getAccessToken());
      setRevocation(result === "confirmed" ? "資格の失効をサーバーで確認しました。"
        : result === "unconfirmed" ? "タブ内資格を破棄しました。サーバーでの資格失効は未確認です。"
          : "このタブに破棄する資格はありません。");
    });
  }

  const inputIssuer = (
    <label>
      発行者ID
      <span>管理担当から受け取ったIDを入力します。パスキーによる本人確認は次のボタンで行います。</span>
      <input value={issuer} autoComplete="off" spellCheck={false} maxLength={36}
        disabled={busy} onChange={(event) => {
          setIssuer(event.target.value);
          setPrepared(null);
          setTerminator(null);
          setHistory(null);
        }} />
    </label>
  );

  return (
    <dialog ref={modal} className="run-deletion run-deletion-dialog" aria-labelledby="run-deletion-title"
      data-view={confirmed ? "result" : recovery ? "recovery" : "delete"}
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <h2 id="run-deletion-title">{confirmed ? "削除結果" : recovery ? "削除結果・発行履歴の照会" : "実施の完全削除を確認"}</h2>
      <dl className="run-deletion-facts">
        {run && <><dt>実施名</dt><dd>{run.name}</dd><dt>実施区分</dt><dd>{runListLabels[run.runKind]}</dd>
          {visibilityLabel(run)}
          <dt>固定教材版</dt><dd>{run.materialTitle}（教材版 {run.materialVersion}）</dd>
          <dt>作成日時（日本時間）</dt><dd>{date(run.createdAt)}</dd>
          <dt>実施状態</dt><dd>{run.state === "PREPARING" ? "準備中" : run.state === "RUNNING" ? "実施中" : run.state === "ENDED" ? "終了済み" : "未対応の状態"}</dd>
          <dt>登録人数</dt><dd>{run.registeredSessions}人</dd></>}
        {target && <><dt>実施ID</dt><dd><code>{target}</code></dd></>}
      </dl>
      {error && <p className="session-error" role="alert">{error}</p>}
      {knownReceipt && !receipt && <p role="alert">{otherReceipt}</p>}
      {busy && <p role="status">処理を確認しています…</p>}
      <div aria-label="削除結果">
        {confirmed && <p role="status">完全削除が成立しました。成立日時（日本時間） {date(receipt.deletedAt ?? "")}</p>}
        {pending && <p role="status">受付は保留中です。削除は未確定です。</p>}
        {terminal && <p role="status">この受付は終端済みです。新たな削除には別途承認が必要です。</p>}
        {receipt && <dl className="run-deletion-facts">
          <dt>受付ID</dt><dd><code>{receipt.receiptId}</code></dd>
          {(pending || terminal) && <><dt>操作ID</dt><dd><code>{receipt.operationId}</code></dd>
            <dt>受付世代</dt><dd><code>{receipt.generation}</code></dd></>}
        </dl>}
      </div>
      {revocation && <p role="status" aria-label="資格失効の結果">{revocation}</p>}
      {!confirmed && (recovery ? (
        <div className="run-deletion-fields">
          {inputIssuer}
          <div className="run-deletion-actions">
            <button type="button" disabled={busy || !issuerReady || !runDeletionUuid.test(target)} onClick={lookup}>パスキーで受付を照会</button>
            <button type="button" disabled={busy || !issuerReady} onClick={readHistory}>パスキーで発行履歴を照会</button>
          </div>
          {history && (history.length ? (
            <ul className="run-deletion-history" aria-label="発行履歴">
              {history.map((row) => <li key={row.id}>
                <a href={recoveryHref(returnHref, row.run_id)}>
                  実施 {row.run_id}
                </a>
                {" · "}{purposeLabels[row.purpose]} · {date(row.approved_at)} · 発行ID <code>{row.id}</code>
              </li>)}
            </ul>
          ) : <p role="status">発行履歴はありません。</p>)}
          {pending && <div className="run-deletion-actions">
            <button type="button" disabled={busy || !issuerReady} onClick={approveTermination}>保留終端の本人確認</button>
            {terminator && <button type="button" disabled={busy} className="researcher-danger-button" onClick={terminate}>この受付の保留を終端する</button>}
          </div>}
        </div>
      ) : (
        <div className="run-deletion-fields">
          <p className="run-deletion-warning">完全削除は取り消せません。理由を選び、表示された実施名を入力してください。</p>
          {usedRuns
            ? <p>対象実施に固有の研究データも完全削除されます。固定教材版、共有教材、他の実施のデータは保持されます。</p>
            : <p>固定教材版、共有教材、他の実施や研究データは保持されます。</p>}
          {prepared?.target.counts && <dl className="run-deletion-facts" aria-label="削除対象件数">
            <dt>参加者セッション</dt><dd>{prepared.target.counts.sessions ?? 0}件</dd>
            <dt>マップ・提出済みを含む</dt><dd>{prepared.target.counts.maps ?? 0}件</dd>
            <dt>概念・リンク</dt><dd>{(prepared.target.counts.concepts ?? 0) + (prepared.target.counts.links ?? 0)}件</dd>
            <dt>操作履歴・研究イベント</dt><dd>{(prepared.target.counts.map_operation_logs ?? 0) + (prepared.target.counts.research_events ?? 0)}件</dd>
            <dt>アンケート・評価回答</dt><dd>{(prepared.target.counts.survey_answers ?? 0) + (prepared.target.counts.assessment_answers ?? 0)}件</dd>
            {prepared.target.visibilityRevision !== undefined &&
              <><dt>非表示・復元の記録</dt><dd>{prepared.target.counts.experiment_run_visibility}件</dd></>}
            <dt>削除対象の合計行数</dt><dd>{Object.values(prepared.target.counts).reduce((total, count) => total + count, 0) + 2}件</dd>
          </dl>}
          <label>削除理由<select value={reason} disabled={busy} onChange={(event) => {
            setReason(event.target.value as Reason | "");
            setPrepared(null);
          }}><option value="">選択してください</option>
            {Object.entries(reasons).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          <label>実施名を再入力<input value={name} disabled={busy} maxLength={120}
            autoComplete="off" onChange={(event) => { setName(event.target.value); setPrepared(null); }} /></label>
          {inputIssuer}
          <div className="run-deletion-actions">
            <button type="button" disabled={!ready || busy} onClick={authorize}>パスキーで本人確認</button>
            <button type="button" disabled={!prepared || !run || !matchesPreview(prepared.target, run, usedRuns) || !ready || busy} className="researcher-danger-button" onClick={confirm}>
              完全に削除する
            </button>
          </div>
          {prepared && <p role="status">本人確認が完了しました。完全削除はまだ確定していません。</p>}
        </div>
      ))}
      <div className="run-deletion-actions run-deletion-footer">
        <button type="button" disabled={busy} onClick={close}>閉じる</button>
        {!recovery && !confirmed && <button type="button" disabled={busy} onClick={openRecovery}>削除結果の照会へ</button>}
        <button type="button" disabled={busy} onClick={revoke}>このタブの資格を失効</button>
        {(recovery || confirmed) && <a href={returnHref}>実施一覧へ戻る</a>}
      </div>
    </dialog>
  );
}
