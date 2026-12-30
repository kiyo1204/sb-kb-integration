import { ResearchNavigation } from "./ResearchNavigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiFetch, getAuthenticationRevision } from "./auth-client";
import "./researcher-management.css";

const root = "/api/research/researchers";
type Researcher = {
  id: string;
  role: "OWNER" | "RESEARCHER";
  displayName: string;
  status: "ACTIVE" | "SUSPENDED";
  createdAt: string;
  lastUsedAt: string | null;
  credentialGeneration: number;
  hasCredential: boolean;
  pendingInvitation: { invitationId: string; expiresAt: string } | null;
};
type Invitation = { invitationCode: string; expiresAt: string };
type Action =
  | { kind: "add" }
  | {
      kind: "suspend" | "resume" | "cancel" | "invite" | "reissue";
      target: Researcher;
    };
const historyLabels = {
  CREATE: "研究者を追加",
  INVITE: "初回登録コードを発行",
  CANCEL: "招待を取り消し",
  SUSPEND: "利用を停止",
  RESUME: "利用を再開",
  REISSUE: "コードを再発行",
  ENROLL: "登録完了",
};
type Audit = {
  entries: {
    cursor: string;
    actorId: string;
    targetId: string;
    at: string;
    action: keyof typeof historyLabels;
  }[];
  nextBefore: string | null;
};
const date = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Asia/Tokyo",
  hourCycle: "h23",
});
function timestamp(value: string) {
  return <time dateTime={value}>{date.format(new Date(value))}</time>;
}

class ManagementError extends Error {}
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const revision = getAuthenticationRevision();
  const response = await apiFetch(root + path, {
    ...init,
    signal: AbortSignal.timeout(20000),
    redirect: "error",
  });
  const result = response.status === 204 ? null : await response.json();
  if (revision !== getAuthenticationRevision())
    throw new Error("authentication_changed");
  if (!response.ok) throw new ManagementError(result?.error);
  return result;
}

function change<T>(
  method: string,
  path: string,
  target?: Researcher,
  data?: object,
) {
  return request<T>(path, {
    method,
    headers: {
      ...(data && { "Content-Type": "application/json" }),
      ...(target && {
        "X-Researcher-State":
          target.credentialGeneration +
          ":" +
          (target.pendingInvitation?.invitationId ?? "-"),
      }),
    },
    body: JSON.stringify(data),
  });
}

export default function ResearcherManagementPage() {
  const [members, setMembers] = useState<Researcher[]>([]);
  const [audit, setAudit] = useState<Audit | null>(null);
  const [busy, setBusy] = useState(true);
  const [failure, setFailure] = useState("");
  const [message, setMessage] = useState("");
  const [action, setAction] = useState<Action>();
  const [now, setNow] = useState(Date.now);
  const pending = useRef(false);
  const refresh = useRef<HTMLButtonElement>(null);

  async function load(history = false, before?: string) {
    const { researchers } = await request<{ researchers: Researcher[] }>("");
    const data = history
      ? await request<Audit>(
          "/audit" + (before ? "?before=" + encodeURIComponent(before) : ""),
        )
      : null;
    setMembers(researchers);
    setFailure("");
    setAudit((previous) =>
      before && previous && data
        ? { ...data, entries: [...previous.entries, ...data.entries] }
        : data,
    );
    setNow(Date.now());
  }
  function failed() {
    setFailure(
      "最新の情報を確認できません。通信状態とアクセス権を確認して、もう一度更新してください。",
    );
  }

  useEffect(() => {
    // Keep the initial request or an explicit refresh exclusive.
    if (!pending.current) {
      pending.current = true;
      void load()
        .catch(failed)
        .finally(() => {
          setBusy(false);
          pending.current = false;
        });
    }
    const timer = window.setInterval(() => setNow(Date.now()), 10000);
    // Do not restore a cached code dialog on shared devices.
    function restore(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload();
    }
    window.addEventListener("pageshow", restore);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pageshow", restore);
    };
  }, []);

  async function reload(history = false, before?: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await load(history, before);
    } catch {
      failed();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const names = new Map(members.map((r) => [r.id, r.displayName]));
  const disabled = busy || !!failure;
  function open(next: Action) {
    setMessage("");
    setAction(next);
  }
  function finish(notice?: string) {
    setAction(undefined);
    if (notice) {
      setMessage(notice);
      void reload().then(() =>
        requestAnimationFrame(() => refresh.current?.focus()),
      );
    }
  }
  return (
    <div className="researcher-nav-frame">
      <ResearchNavigation current="研究者管理" />
    <main className="team-page">
      <nav aria-label="現在の場所" className="team-breadcrumb"><a href="/">研究者トップ</a><span aria-current="page">研究者管理</span></nav>
      <header className="team-bar">
        <div>
          <h1>研究者管理</h1>
        </div>
        <button
          className="team-primary"
          disabled={disabled}
          onClick={() => open({ kind: "add" })}
        >
          研究者を追加
        </button>
      </header>
      <div className="team-bar team-nav">
        <div className="team-actions">
          <button
            aria-pressed={!audit}
            disabled={busy}
            onClick={() => {
              setAudit(null);
              setMessage("");
            }}
          >
            研究者一覧（{members.length}）
          </button>
          <button
            aria-pressed={!!audit}
            disabled={busy}
            onClick={() => {
              setMessage("");
              void reload(true);
            }}
          >
            管理操作履歴
          </button>
        </div>
        <button
          ref={refresh}
          disabled={busy}
          onClick={() => {
            setMessage("");
            void reload(!!audit);
          }}
        >
          更新
        </button>
      </div>
      {busy ? (
        <p role="status">読み込み中…</p>
      ) : (
        message && <p role="status">{message}</p>
      )}
      {failure && <p role="alert">{failure}</p>}
      {audit ? (
        <section aria-label="管理操作履歴">
          <p className="team-note">新しい操作から表示します（日本時間）。</p>
          {!audit.entries.length && <p>管理操作の履歴はありません。</p>}
          <div aria-hidden="true" className="team-column-head team-audit-columns">
            <span>日時</span><span>操作</span><span>対象</span><span>操作した人</span>
          </div>
          <ol className="team-list">
            {audit.entries.map((item) => (
              <li className="team-event" key={item.cursor}>
                {timestamp(item.at)}
                <strong>{historyLabels[item.action]}</strong>
                <span>
                  対象{" "}
                  <bdi>
                    {names.get(item.targetId) ?? "一覧を更新してください"}
                  </bdi>
                </span>
                <span>
                  操作した人{" "}
                  <bdi>
                    {names.get(item.actorId) ?? "一覧を更新してください"}
                  </bdi>
                </span>
              </li>
            ))}
          </ol>
          {audit.nextBefore && (
            <button
              disabled={busy}
              onClick={() => void reload(true, audit.nextBefore!)}
            >
              さらに表示
            </button>
          )}
        </section>
      ) : (
        <section aria-label="研究者一覧">
          <p className="team-note">
            日時は日本時間です。登録日時は一覧への追加時刻、最終利用は約1分ごとの記録です。
          </p>
          <div aria-hidden="true" className="team-column-head team-member-columns">
            <span>表示名</span><span>権限</span><span>利用状況</span><span>最終利用</span><span>操作</span>
          </div>
          <ul className="team-list">
            {members.map((person) => {
              const owner = person.role === "OWNER";
              const stopped = person.status === "SUSPENDED";
              const pendingInvite = person.pendingInvitation;
              const expired =
                pendingInvite && Date.parse(pendingInvite.expiresAt) <= now;
              const state = stopped
                ? "利用停止中"
                : person.hasCredential
                  ? "登録済み"
                  : pendingInvite
                    ? expired
                      ? "期限切れ"
                      : "招待中"
                    : "未登録";
              return (
                <li key={person.id}>
                  <article
                    className="team-member"
                    aria-label={person.displayName}
                  >
                    <div>
                      <h2>
                        <bdi>{person.displayName}</bdi>
                      </h2>
                      <p className="team-registered">登録日時 {timestamp(person.createdAt)}</p>
                    </div>
                    <p className="team-role">{owner ? "主管理者（自分）" : "共同研究者"}</p>
                    <div className="team-status">
                      <span className="team-state" data-state={state}>
                        {state}
                      </span>
                      {pendingInvite && (
                        <p>
                          有効期限
                          <br />
                          {timestamp(pendingInvite.expiresAt)}
                        </p>
                      )}
                    </div>
                    <dl>
                      <div>
                        <dt>最終利用</dt>
                        <dd>
                          {person.lastUsedAt
                            ? timestamp(person.lastUsedAt)
                            : "未利用"}
                        </dd>
                      </div>
                    </dl>
                    {owner ? <span className="team-no-action" aria-label="操作なし">—</span> : (
                      <div className="team-actions team-member-actions">
                        {stopped ? (
                          <button
                            disabled={disabled}
                            onClick={() =>
                              open({ kind: "resume", target: person })
                            }
                          >
                            利用を再開
                          </button>
                        ) : (
                          <>
                            {pendingInvite && !expired && (
                              <button
                                disabled={disabled}
                                onClick={() =>
                                  open({ kind: "cancel", target: person })
                                }
                              >
                                招待を取り消す
                              </button>
                            )}
                            <button
                              disabled={disabled}
                              onClick={() =>
                                open({
                                  kind: person.hasCredential
                                    ? "reissue"
                                    : "invite",
                                  target: person,
                                })
                              }
                            >
                              {person.hasCredential || pendingInvite
                                ? "コードを再発行"
                                : "初回登録コードを発行"}
                            </button>
                            <button
                              disabled={disabled}
                              className="researcher-danger-button"
                              onClick={() =>
                                open({ kind: "suspend", target: person })
                              }
                            >
                              利用を停止
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </article>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <details className="team-policy">
        <summary>共同研究者の権限</summary>
        <dl>
          <div><dt>共同研究者が使える機能</dt><dd>教材・実施・研究データ</dd></div>
          <div><dt>主管理者専用の操作</dt><dd>研究者管理・実施の完全削除・管理用パスキー</dd></div>
        </dl>
      </details>
      {action && <ManagementDialog action={action} now={now} finish={finish} />}
    </main>
    </div>
  );
}

const prompts = {
  add: [
    "研究者を追加",
    "追加してコードを発行",
    "共同研究者は教材・実施・参加者を管理し、研究データを閲覧・出力できます。完全削除、研究者管理、管理用パスキーの操作はできません。",
  ],
  suspend: [
    "利用を停止しますか？",
    "利用を停止する",
    "アクセスコードと招待はすぐに無効になります。教材や研究データは削除されません。再開後は新しいコードで登録が必要です。",
  ],
  resume: [
    "利用を再開しますか？",
    "利用を再開する",
    "以前のアクセスコードは使えません。再開後、一覧から初回登録コードを発行してください。",
  ],
  cancel: [
    "招待を取り消しますか？",
    "招待を取り消す",
    "渡した初回登録コードは使えなくなります。研究者は一覧に残り、後から再度招待できます。",
  ],
  invite: [
    "初回登録コードを発行しますか？",
    "コードを発行する",
    "以前の招待があれば無効になります。本人を確認して、新しい初回登録コードを渡してください。",
  ],
  reissue: [
    "コードを再発行しますか？",
    "コードを再発行する",
    "今のアクセスコードはすぐに使えなくなります。本人を確認し、新しい初回登録コードで再登録してもらってください。",
  ],
};

function ManagementDialog({
  action,
  now,
  finish,
}: {
  action: Action;
  now: number;
  finish: (notice?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [invitation, setInvitation] = useState<Invitation>();
  const [revealed, setRevealed] = useState(false);
  const [copy, setCopy] = useState("");
  const target = action.kind === "add" ? undefined : action.target;
  const displayName = target?.displayName ?? name.normalize("NFKC").trim();
  const [title, confirm, explanation] = prompts[action.kind];
  const expired = invitation && Date.parse(invitation.expiresAt) <= now;
  const invalid = !displayName || Array.from(displayName).length > 80;
  const dangerous = ["suspend", "cancel", "reissue"].includes(action.kind);

  useEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement;
    element.showModal();
    (element.querySelector("input") ?? element.querySelector("h2"))?.focus();
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    if (notice || error) {
      dialog.current
        ?.querySelector<HTMLElement>(error ? '[role="alert"]' : "h2")
        ?.focus();
    }
  }, [notice, error]);

  function close() {
    if (!pending.current) finish(notice || undefined);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current || notice || invalid) return;
    pending.current = true;
    setError("");
    setBusy(true);
    let created = false;
    try {
      const person =
        target ??
        (
          await change<{ researcher: Researcher }>("POST", "", undefined, {
            displayName,
          })
        ).researcher;
      created = !target;
      const path = "/" + person.id;
      if (action.kind === "suspend" || action.kind === "resume") {
        await change("PATCH", path + "/status", person, {
          status: action.kind === "suspend" ? "SUSPENDED" : "ACTIVE",
        });
        setNotice(
          action.kind === "suspend"
            ? "利用を停止しました。"
            : "利用を再開しました。初回登録コードを発行してください。",
        );
      } else if (action.kind === "cancel") {
        await change(
          "DELETE",
          path + "/invitations/" + person.pendingInvitation!.invitationId,
          person,
        );
        setNotice("招待を取り消しました。");
      } else {
        const issued = await change<Invitation>(
          "POST",
          path + "/invitations",
          person,
          { replaceCredential: action.kind === "reissue" },
        );
        if (!issued.invitationCode || !issued.expiresAt)
          throw new Error("invalid_response");
        setInvitation(issued);
        setNotice(
          "初回登録コードを発行しました。登録後に一覧を更新してください。",
        );
      }
    } catch (cause) {
      const code = cause instanceof ManagementError ? cause.message : "";
      if (
        !target &&
        !created &&
        ["display_name_conflict", "invalid_request"].includes(code)
      ) {
        setError(
          code === "display_name_conflict"
            ? "その名前は使用中です。所属などを加えて区別してください。"
            : "表示名を確認してください。コードや制御文字は使えません。",
        );
      } else {
        setError(
          created
            ? "研究者は追加されました。コードの発行を確認できません。未登録の場合は一覧から発行し、届かなかった招待は再発行してください。"
            : ["researcher_state_conflict", "not_found"].includes(code)
              ? "登録状況が変わりました。一覧で最新の状態を確認してください。"
              : "操作結果を確認できません。再操作の前に一覧と管理操作履歴を確認してください。コードを受け取れなかった場合は、本人を確認して再発行してください。",
        );
        setNotice("操作結果を一覧と管理操作履歴で確認してください。");
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <dialog
      className="team-dialog"
      data-risk={dangerous && !notice ? "danger" : undefined}
      ref={dialog}
      aria-labelledby="team-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <h2 id="team-dialog-title" tabIndex={-1}>
        {invitation
          ? "初回登録コード"
          : notice
            ? error
              ? "登録状況を確認してください"
              : "操作が完了しました。"
            : title}
      </h2>
      {target && (
        <div className="team-person">
          <strong>
            <bdi>{displayName}</bdi>
          </strong>
          （共同研究者）
          <p>登録日時（日本時間） {timestamp(target.createdAt)}</p>
        </div>
      )}
      {error && (
        <p role="alert" tabIndex={-1}>
          {error}
        </p>
      )}
      {notice ? (
        <>
          {!error && !invitation && <p role="status">{notice}</p>}
          {invitation && (
            <>
              <p>
                <bdi>{displayName}</bdi>{" "}
                さんにだけ、個別にお渡しください。閉じると再表示できません。
              </p>
              {expired ? (
                <p role="alert">
                  期限が切れました。一覧を更新して再発行してください。
                </p>
              ) : (
                <>
                  <p>
                    有効期限（日本時間） {timestamp(invitation.expiresAt)}
                    <br />
                    30分以内に1回だけ使用できます。
                  </p>
                  {revealed && <code>{invitation.invitationCode}</code>}
                  <div className="team-actions">
                    <button
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(
                            invitation.invitationCode,
                          );
                          setCopy(
                            "コピーしました。渡した後はクリップボードの内容を消してください。",
                          );
                        } catch {
                          setCopy(
                            "コピーできません。周囲を確認し、コードを表示して手動でコピーしてください。",
                          );
                        }
                      }}
                    >
                      コードをコピー
                    </button>
                    <button
                      aria-expanded={revealed}
                      onClick={() => setRevealed(!revealed)}
                    >
                      {revealed ? "コードを隠す" : "コードを表示"}
                    </button>
                  </div>
                  <p role="status">{copy}</p>
                  <p>
                    相手には、Windows用の登録アプリにこのコードを入力し、自分のアクセスコードでログインするようお伝えください。
                  </p>
                </>
              )}
            </>
          )}
          <button className="team-primary" onClick={close}>
            閉じる
          </button>
        </>
      ) : (
        <form onSubmit={submit} aria-busy={busy}>
          {!target && (
            <label>
              研究者の表示名
              <input
                aria-label="研究者の表示名"
                value={name}
                autoComplete="off"
                spellCheck={false}
                required
                disabled={busy}
                aria-describedby="team-name-help"
                onChange={(event) => {
                  setName(event.target.value);
                  setError("");
                }}
              />
              <span id="team-name-help">
                他の人と区別できる名前を80文字以内で入力してください。
              </span>
            </label>
          )}
          <p>{explanation}</p>
          {busy && <p role="status">操作を確認しています…</p>}
          {!target && (
            <p className="team-dialog-role"><span>権限</span><strong>共同研究者</strong></p>
          )}
          <div className="team-actions">
            <button type="button" disabled={busy} onClick={close}>
              キャンセル
            </button>
            <button
              type="submit"
              disabled={busy || invalid}
              className={
                dangerous ? "researcher-danger-button" : "team-primary"
              }
            >
              {confirm}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
