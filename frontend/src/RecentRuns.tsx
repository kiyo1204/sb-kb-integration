import { useEffect, useState } from "react";
import { apiFetch, getAuthenticationRevision } from "./auth-client";
import { runListLabels, type RunKind } from "./experiment-run-list-location";

type Summary = {
  id: string;
  name: string;
  runKind: RunKind;
  state: string;
  createdAt: string;
  materialTitle: string;
  materialVersion: number;
  registeredSessions: number;
  plannedParticipants: number;
};

export function RecentRuns() {
  const [runs, setRuns] = useState<Summary[]>();
  const [failure, setFailure] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const revision = getAuthenticationRevision();
    const current = () => !controller.signal.aborted && revision === getAuthenticationRevision();
    async function load() {
      try {
        const response = await apiFetch("/api/research/experiment-runs", { signal: controller.signal });
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!Array.isArray(result.runs)) throw new Error();
        if (current()) setRuns(result.runs.filter((run: Summary & { hidden?: boolean }) => !run.hidden));
      } catch {
        if (current()) setFailure(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt]);

  if (failure) return <p role="alert">実施一覧を取得できませんでした。 <button onClick={() => {
    setFailure(false);
    setAttempt(value => value + 1);
  }}>再試行</button></p>;
  if (!runs) return <p role="status">実施一覧を読み込んでいます。</p>;
  if (!runs.length) return <p className="daily-empty">実施はまだありません。完成登録した教材から実施を作成できます。</p>;
  const recent = [...runs].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const active = recent.filter(run => run.state === "RUNNING");
  return (
    <section className="daily-recent" aria-label="実施状況">
      {active.slice(0, 1).map(run => (
        <div key={run.id} className="daily-active">
          <div>
            <strong>実施中 · {runListLabels[run.runKind]}</strong>
            <h2>{run.name}</h2>
            <p>{run.materialTitle} ／ 第{run.materialVersion}版</p>
            <a href={`/research/experiment-runs/${run.id}`}>参加者の進行を見る →</a>
          </div>
          <strong>登録 {run.registeredSessions}人 ／ 予定 {run.plannedParticipants}人</strong>
        </div>
      ))}
      <h2>最近の実施</h2>
      <ul>
        <li className="daily-columns" aria-hidden="true">
          <span>実施名・教材版</span><span>区分</span><span>状態</span><span>参加者</span><span>操作</span>
        </li>
        {recent.slice(0, 5).map(run => (
          <li key={run.id}>
            <b>{run.name}<small>{run.materialTitle} ／ 第{run.materialVersion}版</small></b>
            <span>{runListLabels[run.runKind]}</span>
            <span>{run.state === "RUNNING" ? "実施中" : run.state === "PREPARING" ? "準備中" : run.state === "ENDED" ? "終了済み" : "状態不明"}</span>
            <span>登録 {run.registeredSessions} ／ 予定 {run.plannedParticipants}</span>
            <a href={`/research/experiment-runs/${run.id}`} aria-label={run.name + " の実施詳細"}>実施詳細 ›</a>
          </li>
        ))}
      </ul>
    </section>
  );
}
