import { ResearchNavigation } from "./ResearchNavigation";
import { RunResearchSelection } from "./RunResearchSelection";
import { RunDeletionRecoveryLink } from "./RunDeletionActions";
import { integrationDeadlineLabel } from "./integration-deadline-label";
import {
  defaultIntegrationDisplaySettings,
  integrationKitDisplayLabels,
  integrationNodeColorLabels,
} from "./integration-display-settings";
import { newClientId } from "./client-identity";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiFetch, uiText } from "./auth-client";
import { loadingMessage } from "./common-ui-copy";
import {
  defaultRunList,
  readRunListLocation,
  runDetailsHref,
  runListHref,
  runListLabels,
  type RunKind,
  type RunListLocation,
} from "./experiment-run-list-location";
import "./materials.css";
import "./experiment-runs.css";
type Completed = {
  id: string;
  version: number;
  title: string;
  materialVersionId: string;
  integrationSeconds: number | null;
  hasLessonVideo?: boolean;
};
type Run = {
  runKind: RunKind;
  integrationDeadlineMode?: "timed" | "manual_only";
  id: string;
  name: string;
  catalogVersionId: string;
  materialVersionId: string;
  materialTitle: string;
  materialVersion: number;
  integrationSeconds: number | null;
  plannedParticipants: number;
  registeredSessions: number;
  state: string;
  createdAt: string;
  hiddenAt: string | null;
  visibilityRevision: number;
  canHide: boolean;
};
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await apiFetch("/api/research/experiment-runs" + path, init).catch(
    () => {
      throw new Error(
        "通信のため保存状態を確認できません。同じ内容で再試行するか、実施一覧を確認してください。",
      );
    },
  );
  const data = await r.json().catch(() => null);
  if (!r.ok)
    throw new Error(
      uiText(
        data?.message ??
          "実施の処理を完了できませんでした。接続を確認してください。",
      ),
    );
  return data as T;
}
function Header({ create }: { create: boolean }) {
  return (
    <header className="materials-header">
      <h1>実施管理 / {create ? "実施を作成" : "実施一覧"}</h1>
    </header>
  );
}
const date = (value: string) =>
  new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
export default function ExperimentRunsPage({
  create = false,
}: {
  create?: boolean;
}) {
  return create ? <CreateRun /> : <RunList />;
}
function CreateRun() {
  const [materials, setMaterials] = useState<Completed[] | null>(null),
    [name, setName] = useState(""),
    [versionId, setVersionId] = useState(""),
    [planned, setPlanned] = useState("");
  const [canOmitLessonVideo, setCanOmitLessonVideo] = useState(false);
  const [lessonVideoEnabled, setLessonVideoEnabled] = useState(true);
  const [runKind, setRunKind] = useState<RunKind>("normal");
  const [displaySettingsAvailable, setDisplaySettingsAvailable] = useState(false);
  const [displaySettings, setDisplaySettings] = useState(defaultIntegrationDisplaySettings);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const keys = useRef(new Map<string, string>()),
    submitted = useRef(false),
    submitting = useRef(false);
  useEffect(() => {
    let mounted = true;
    request<{ versions: Completed[]; integrationDisplaySettingsAvailable?: boolean; canOmitLessonVideo?: boolean }>("/material-versions")
      .then((d) => {
        if (mounted) {
          setMaterials(d.versions);
          setCanOmitLessonVideo(d.canOmitLessonVideo === true);
          setDisplaySettingsAvailable(d.integrationDisplaySettingsAvailable === true);
        }
      })
      .catch(() => {
        if (mounted)
          setError(
            "完成教材版を取得できませんでした。再読み込みしてください。",
          );
      });
    return () => {
      mounted = false;
    };
  }, []);
  const displaySettingsChanged = displaySettingsAvailable && (
    displaySettings.integrationKitDisplayMode !== defaultIntegrationDisplaySettings.integrationKitDisplayMode ||
    displaySettings.integrationNodeColorMode !== defaultIntegrationDisplaySettings.integrationNodeColorMode
  );
  useEffect(() => {
    if (!name && !versionId && !planned && !displaySettingsChanged && lessonVideoEnabled) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (!submitted.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [name, versionId, planned, displaySettingsChanged, lessonVideoEnabled]);
  const count = Number(planned),
    validCount =
      planned !== "" &&
      Number.isInteger(count) &&
      count >= 0 &&
      count <= 2147483647;
  const selected = materials?.find((m) => m.id === versionId);
  const missingLessonVideo = lessonVideoEnabled && selected?.hasLessonVideo === false;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting.current || !selected || !name.trim() || !validCount || missingLessonVideo) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    const body = {
        name: name.trim(),
        catalogVersionId: versionId,
        plannedParticipants: count,
        runKind,
        ...(lessonVideoEnabled ? {} : { lessonVideoEnabled }),
        ...(displaySettingsAvailable ? displaySettings : {}),
      },
      signature = JSON.stringify(body);
    try {
      let key = keys.current.get(signature);
      if (!key) {
        key = newClientId();
        keys.current.set(signature, key);
      }
      const run = await request<Run>("", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body: signature,
      });
      submitted.current = true;
      window.location.assign(runListHref(defaultRunList(run.runKind), run.id));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "実施を作成できませんでした。",
      );
      submitting.current = false;
      setBusy(false);
    }
  }
  return (
    <main className="materials-page researcher-non-map">
      <ResearchNavigation current="実施一覧" />
      <Header create />
      <div className="materials-content">
        <div className="material-summary">
          <div>
            <h2>実施を作成</h2>
            <p>完成教材版を固定し、準備中の実施を保存します。</p>
          </div>
          <a href="/research/experiment-runs">実施一覧へ</a>
        </div>
        {error && (
          <p role="alert" className="session-error">
            {error}
          </p>
        )}
        <div className="run-create-grid">
          <section className="material-panel material-main">
            <h2>実施の設定</h2>
            {materials === null && !error && (
              <p role="status">{loadingMessage("完成教材版")}</p>
            )}
            {materials?.length === 0 && (
              <p role="status">
                完成教材版がありません。
                <a href="/research/materials">教材管理で完成登録</a>
                してから実施を作成してください。
              </p>
            )}
            <form onSubmit={(e) => void submit(e)}>
              <label htmlFor="run-name">
                実施名 *
                <input
                  id="run-name"
                  maxLength={120}
                  required
                  value={name}
                  disabled={busy}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label htmlFor="run-material">
                完成教材版 *
                <select
                  id="run-material"
                  required
                  value={versionId}
                  disabled={busy || !materials?.length}
                  onChange={(e) => setVersionId(e.target.value)}
                >
                  <option value="">選択してください</option>
                  {materials?.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.title} / バージョン {m.version}
                    </option>
                  ))}
                </select>
              </label>
              <label htmlFor="run-planned">
                予定人数 *
                <input
                  id="run-planned"
                  type="number"
                  min="0"
                  step="1"
                  required
                  value={planned}
                  disabled={busy}
                  onChange={(e) => setPlanned(e.target.value)}
                  aria-describedby="run-planned-help"
                />
              </label>
              <p id="run-planned-help" className="material-muted">
                計画値として記録します。0も保存でき、登録人数の上限には使いません。登録済み参加者数とは別に扱います。
              </p>
              {planned !== "" && !validCount && (
                <p role="alert" className="session-error">
                  非負の整数を入力してください。保存形式は32ビット整数（0〜2,147,483,647）です。参加者登録の上限ではありません。
                </p>
              )}
              <div className="run-creation-options">
                <label htmlFor="run-kind">
                  <span id="run-kind-label">実施区分（作成時に固定）</span>
                  <select
                    id="run-kind"
                    aria-labelledby="run-kind-label"
                    value={runKind}
                    disabled={busy}
                    onChange={(e) => setRunKind(e.target.value === "rehearsal" ? "rehearsal" : "normal")}
                  >
                    <option value="normal">通常実施</option>
                    <option value="rehearsal">リハーサル実施</option>
                  </select>
                </label>
                {canOmitLessonVideo && (
                  <label htmlFor="run-lesson-video">
                    動画視聴（作成時に固定）
                    <select id="run-lesson-video" value={lessonVideoEnabled ? "on" : "off"}
                      disabled={busy}
                      onChange={(e) => setLessonVideoEnabled(e.target.value === "on")}
                      aria-describedby={!lessonVideoEnabled ? "run-lesson-video-help" : undefined}>
                      <option value="on">オン（参加者が画面で視聴）</option>
                      <option value="off">オフ（教室での一斉上映など）</option>
                    </select>
                  </label>
                )}
              </div>
              {!lessonVideoEnabled && (
                <p id="run-lesson-video-help" className="material-muted">
                  視聴確認を省き、参加者はScratch-Buildの開始を待ちます。
                </p>
              )}
              {missingLessonVideo && <p role="alert">この教材には動画参照がありません。オフを選ぶか、別の教材を選んでください。</p>}
              {displaySettingsAvailable && (
                <section className="run-integration-display-settings" aria-labelledby="run-integration-display-title">
                  <h3 id="run-integration-display-title">統合マップの設定</h3>
                  <p>作成時に固定し、この実施の参加者全員に適用します。</p>
                  <fieldset disabled={busy}>
                    <legend>キットの表示方式</legend>
                    {(["kb_and_kit", "kit_only"] as const).map((mode) => (
                      <label key={mode}>
                        <input
                          type="radio"
                          name="integration-kit-display"
                          value={mode}
                          checked={displaySettings.integrationKitDisplayMode === mode}
                          onChange={() => setDisplaySettings((settings) => ({ ...settings, integrationKitDisplayMode: mode }))}
                        />
                        {integrationKitDisplayLabels[mode]}
                      </label>
                    ))}
                  </fieldset>
                  <fieldset disabled={busy} aria-describedby="run-integration-color-help">
                    <legend>ノードの色分け</legend>
                    {(["uniform", "by_origin"] as const).map((mode) => (
                      <label key={mode}>
                        <input
                          type="radio"
                          name="integration-node-color"
                          value={mode}
                          checked={displaySettings.integrationNodeColorMode === mode}
                          onChange={() => setDisplaySettings((settings) => ({ ...settings, integrationNodeColorMode: mode }))}
                        />
                        {integrationNodeColorLabels[mode]}
                      </label>
                    ))}
                    <p id="run-integration-color-help">色分けありの場合は、KB由来を含むマージ後のノードも色分けします。</p>
                  </fieldset>
                </section>
              )}
              <button
                className="session-primary-button run-submit"
                disabled={busy || !selected || !name.trim() || !validCount || missingLessonVideo}
                type="submit"
              >
                {busy ? "保存中…" : "準備中の実施を作成"}
              </button>
            </form>
          </section>
          <aside
            className="material-panel material-main run-fixed-summary"
            aria-label="固定する教材版"
          >
            <h2>固定する教材版</h2>
            {selected ? (
              <>
                <dl>
                  <dt>教材</dt>
                  <dd>{selected.title}</dd>
                  <dt>版</dt>
                  <dd>バージョン {selected.version}</dd>
                  <dt>統合マップの提出方法</dt>
                  <dd>手動提出</dd>
                </dl>
                <a
                  href={`/research/materials/${selected.id}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  完成教材版を確認（別タブ）
                </a>
              </>
            ) : (
              <p>完成教材版を選択してください。</p>
            )}
            <div className="material-note">
              <strong>作成時点で固定します</strong>
              <p>
                後から教材に新しい版を作っても、この実施で使う教材版は変わりません。
              </p>
            </div>
            <p className="material-muted">
              この作成画面では参加者セッションを作りません。作成後の実施詳細から参加者登録・アクセスコード管理ができます。実施詳細でフローの利用可否を確認し、開始・終了を行ってください。
            </p>
          </aside>
        </div>
        <p className="material-footer">
          <a href="/research/experiment-runs">実施一覧へ戻る</a> ·{" "}
          <a href="/research/materials">教材管理へ</a>
        </p>
      </div>
    </main>
  );
}
const runsPerPage = 20;
const normalizeRunSearch = (text: string) => text.normalize("NFKC").toLowerCase();

function matchingRuns(runs: Run[], location: RunListLocation) {
  const query = normalizeRunSearch(location.query.trim());
  return runs.filter((run) => {
    if (location.view !== "hidden" && run.runKind !== location.view) return false;
    if (location.state === "active") {
      if (run.state !== "PREPARING" && run.state !== "RUNNING") return false;
    } else if (location.state !== "all" && run.state.toLowerCase() !== location.state) {
      return false;
    }
    return !query || [run.name, run.materialTitle, run.id].some((value) => normalizeRunSearch(value).includes(query));
  });
}

function writeListLocation(location: RunListLocation, mode: "push" | "replace") {
  const created = new URLSearchParams(window.location.search).get("created") ?? undefined;
  const url = runListHref(location, created);
  if (url === window.location.pathname + window.location.search + window.location.hash) return;
  if (mode === "replace") window.history.replaceState(null, "", url);
  else window.history.pushState(null, "", url);
}

function listLocationAfterLoad(runs: Run[], current: RunListLocation): RunListLocation {
  const lastPage = Math.max(1, Math.ceil(matchingRuns(runs, current).length / runsPerPage));
  return current.page > lastPage ? { ...current, page: lastPage } : current;
}

function RunList() {
  const [location, setLocation] = useState(() => readRunListLocation(window.location.search, window.location.hash));
  const showHidden = location.view === "hidden";
  const [runs, setRuns] = useState<Run[] | null>(null),
    [error, setError] = useState<string | null>(null),
    [reload, setReload] = useState(0),
    [loading, setLoading] = useState(true);
  const [changing, setChanging] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    const back = () => {
      const current = readRunListLocation(window.location.search, window.location.hash);
      // Only clamp against a loaded list for the same API visibility bucket.
      const next = runs && (current.view === "hidden") === showHidden ? listLocationAfterLoad(runs, current) : current;
      if (next.page !== current.page) writeListLocation(next, "replace");
      setLocation(next);
    };
    const refreshRestoredPage = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setError(null);
        setLoading(true);
        setReload((previous) => previous + 1);
      }
    };
    window.addEventListener("popstate", back);
    window.addEventListener("hashchange", back);
    window.addEventListener("pageshow", refreshRestoredPage);
    return () => {
      window.removeEventListener("popstate", back);
      window.removeEventListener("hashchange", back);
      window.removeEventListener("pageshow", refreshRestoredPage);
    };
  }, [runs, showHidden]);

  useEffect(() => {
    let mounted = true;
    request<{ runs: Run[] }>(showHidden ? "?visibility=hidden" : "")
      .then((d) => {
        if (mounted) {
          setRuns(d.runs);
          const current = readRunListLocation(window.location.search, window.location.hash);
          const next = listLocationAfterLoad(d.runs, current);
          if (next.page !== current.page) writeListLocation(next, "replace");
          setLocation(next);
          setLoading(false);
        }
      })
      .catch(() => {
        if (mounted) {
          setError(
            "実施一覧を更新できませんでした。表示がある場合は前回取得時の内容です。再度更新してください。",
          );
          setLoading(false);
        }
      });
    return () => {
      mounted = false;
    };
  }, [reload, showHidden]);

  function moveList(next: RunListLocation, mode: "push" | "replace" = "push") {
    writeListLocation(next, mode);
    setLocation(next);
  }

  async function changeVisibility(run: Run) {
    if (changing || loading) return;
    if (!showHidden && !window.confirm(
      `「${run.name}」（${run.id}）を非表示にします。他の研究者の同じ実施区分の一覧からも外れます。\n参加者情報、提出済みマップ、研究データは保持されます。\n「非表示の実施」から元の区分へ復元できます。`,
    )) return;
    setChanging(true);
    setError(null);
    setNotice(null);
    try {
      await request<Run>(`/${run.id}/visibility`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hidden: !showHidden, expectedRevision: run.visibilityRevision }),
      });
      const remaining = runs?.filter(({ id }) => id !== run.id) ?? [];
      setRuns(remaining);
      moveList(listLocationAfterLoad(remaining, readRunListLocation(window.location.search, window.location.hash)), "replace");
      setNotice(showHidden ? "「" + runListLabels[run.runKind] + "」へ実施を復元しました。" : "実施を非表示にしました。");
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "実施一覧を更新して表示状態を確認してください。");
    } finally {
      setChanging(false);
    }
  }

  const created = new URLSearchParams(window.location.search).get("created");
  const saved = runs?.find((run) => run.id === created && (showHidden || run.runKind === location.view));
  const filtered = matchingRuns(runs ?? [], location);
  const lastPage = Math.max(1, Math.ceil(filtered.length / runsPerPage));
  const page = Math.min(location.page, lastPage);
  const first = (page - 1) * runsPerPage;
  const rows = filtered.slice(first, first + runsPerPage);
  const canClear = location.query !== "" || location.state !== "all";
  return (
    <main className="materials-page researcher-non-map">
      <ResearchNavigation current="実施一覧" />
      <Header create={false} />
      <div className="materials-content">
        <div className="material-summary">
          <div>
            <p>教材版を固定した実施を確認できます。</p>
          </div>
          <div className="material-actions">
            <button
              disabled={loading || changing}
              onClick={() => {
                setLoading(true);
                setError(null);
                setNotice(null);
                setReload((n) => n + 1);
              }}
            >
              一覧を更新
            </button>
            <a
              className="session-primary-button"
              href="/research/experiment-runs/new"
            >
              実施を作成
            </a>
            <RunDeletionRecoveryLink returnHref={runListHref(location)} />
          </div>
        </div>
        <nav className="material-actions run-list-tabs" aria-label="実施一覧の表示">
          {(["normal", "rehearsal", "hidden"] as const).map((view) => (
            <a key={view} className="session-secondary-button" href={runListHref(defaultRunList(view))}
              aria-current={location.view === view ? "page" : undefined}>{runListLabels[view]}</a>
          ))}
        </nav>
        {notice && <p role="status">{notice}</p>}
        {saved && (
          <p role="status" className="run-created-note">
            「{saved.name}」は準備中で保存されています。登録済み参加者は
            {saved.registeredSessions}件です。
          </p>
        )}
        {error && (
          <p className="session-error" role="alert">
            {error}
          </p>
        )}
        {loading && <p role="status">{loadingMessage("実施一覧")}</p>}
        <section className="material-panel material-series">
          <h2>{runListLabels[location.view]}</h2>
          <p className="material-muted">
            {showHidden
              ? "復元すると、すべての研究者の元の実施区分に表示されます。実施区分と状態は変わりません。"
              : "登録済み数は現在有効な参加者セッションの数です。参加者登録や実施開始は実施詳細から行います。"}
          </p>
          {location.state === "active" && (
            <p className="material-muted">終了済みの実施は、実施状態を「終了済み」に切り替えると確認できます。</p>
          )}
          <div className="run-list-controls" aria-label="検索・絞り込み" role="group">
            <div className="run-list-search">
              <label htmlFor="run-search">実施名・教材名・実施IDを検索</label>
              <input id="run-search" type="search" maxLength={120} autoComplete="off"
                value={location.query}
                onChange={(event) => moveList({ ...location, query: event.currentTarget.value, page: 1 }, "replace")} />
            </div>
            <div>
              <label htmlFor="run-state-filter">実施状態</label>
              <select id="run-state-filter" value={location.state}
                onChange={(event) => {
                  const state = event.currentTarget.value;
                  if (state === "all" || state === "active" || state === "preparing" || state === "running" || state === "ended") {
                    moveList({ ...location, state, page: 1 });
                  }
                }}>
                <option value="all">すべて</option>
                <option value="active">準備中・実施中</option>
                <option value="preparing">準備中</option>
                <option value="running">実施中</option>
                <option value="ended">終了済み</option>
              </select>
            </div>
            <button type="button" className="session-secondary-button" disabled={!canClear}
              onClick={() => moveList({ ...location, query: "", state: "all", page: 1 })}>検索・絞り込みを解除</button>
            {runs && <p role="status" className="run-result-count">{filtered.length}件</p>}
          </div>
          {runs && filtered.length === 0 && !loading ? (
            <p>{canClear
              ? "条件に一致する実施はありません。検索・絞り込みを解除できます。"
              : showHidden ? "非表示の実施はありません。" : "この区分に表示できる実施はありません。"}</p>
          ) : (
            runs && (
              <div
                className="material-table-scroll run-list-scroll"
                tabIndex={0}
                aria-label="実施一覧の表"
              >
                <table className="runs-table" role="table">
                  <thead role="rowgroup">
                    <tr role="row">
                      <th scope="col" role="columnheader">実施名</th>
                      <th scope="col" role="columnheader">使用教材版</th>
                      <th scope="col" role="columnheader">予定人数</th>
                      <th scope="col" role="columnheader" aria-label="登録済み参加者セッション数" title="登録済み参加者セッション数">
                        登録数
                      </th>
                      <th scope="col" role="columnheader">状態</th>
                      <th scope="col" role="columnheader">{showHidden ? "非表示日時（日本時間）" : "作成日時（日本時間）"}</th>
                      <th scope="col" role="columnheader">操作</th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {rows.map((r) => (
                      <tr
                        role="row"
                        data-run-id={r.id}
                        key={r.id}
                        data-state={r.state}
                        className={r.id === created ? "is-new-run" : ""}
                      >
                        <td role="cell"><span className="run-mobile-label" aria-hidden="true">実施名</span><div>{r.name}<br /><span className="material-muted">{runListLabels[r.runKind]}</span>{showHidden && <><br /><code>{r.id}</code></>}</div></td>
                        <td role="cell"><span className="run-mobile-label" aria-hidden="true">使用教材版</span><div>
                          <a href={`/research/materials/${r.catalogVersionId}`}>
                            {r.materialTitle} / バージョン {r.materialVersion}
                          </a>
                          <small className="run-duration">
                            統合マップ：{integrationDeadlineLabel(r.integrationDeadlineMode, r.integrationSeconds)}
                          </small>
                        </div></td>
                        <td role="cell"><span className="run-mobile-label" aria-hidden="true">予定人数</span><div>{r.plannedParticipants}</div></td>
                        <td role="cell"><span className="run-mobile-label" aria-hidden="true">登録済み参加者数</span><div>{r.registeredSessions}</div></td>
                        <td role="cell"><span className="run-mobile-label" aria-hidden="true">状態</span><div>
                          <span
                            className={`material-badge run-state-badge run-state-${r.state.toLowerCase()}`}
                          >
                            {r.state === "PREPARING"
                              ? "準備中"
                              : r.state === "RUNNING" ? "実施中" : r.state === "ENDED" ? "終了済み" : "未対応の状態"}
                          </span>
                        </div></td>
                        <td role="cell"><span className="run-mobile-label" aria-hidden="true">{showHidden ? "非表示日時（日本時間）" : "作成日時（日本時間）"}</span><div>{date(r.hiddenAt ?? r.createdAt)}</div></td>
                        <td role="cell">
                          <span className="run-mobile-label" aria-hidden="true">操作</span>
                          <div className="run-action-buttons">
                            <a className="session-secondary-button" href={runDetailsHref(r.id, { ...location, page })}>実施詳細</a>
                            {(showHidden || r.canHide) && (
                              <button type="button" className="session-secondary-button" disabled={loading || changing}
                                onClick={() => void changeVisibility(r)}>{showHidden ? "元の実施区分へ復元" : "非表示にする"}</button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}
          {lastPage > 1 && (
            <nav className="material-actions run-list-pages" aria-label="実施一覧のページ">
              <p>{first + 1}–{first + rows.length}件を表示</p>
              <button type="button" className="session-secondary-button" disabled={page <= 1}
                onClick={() => moveList({ ...location, page: page - 1 })}>前のページ</button>
              <button type="button" className="session-secondary-button" disabled={page >= lastPage}
                onClick={() => moveList({ ...location, page: page + 1 })}>次のページ</button>
            </nav>
          )}
        </section>
        {!showHidden && !loading && !changing && !error && !!runs?.length && (
          <RunResearchSelection runs={runs} />
        )}
        <p className="material-footer">
          <a href="/">研究者トップへ</a> ·{" "}
          <a href="/research/materials">教材管理へ</a>
        </p>
        <p className="material-muted">
          開発・模擬データ用です。実研究データの運用には別途確認が必要です。
        </p>
      </div>
    </main>
  );
}
