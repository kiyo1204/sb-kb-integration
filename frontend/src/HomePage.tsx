import { RecentRuns } from "./RecentRuns";
import { ResearchNavigation } from "./ResearchNavigation";
import { useEffect, useState, type FormEvent } from "react";
import { apiFetch } from "./auth-client";
import { AccessCodeEntry, type AccessIssue } from "./AccessScreen";

type ApiConnectivity = "checking" | "connected" | "unreachable" | "error";
type DatabaseConnectivity = "checking" | "connected" | "error" | "unknown";

type HealthState = {
  api: ApiConnectivity;
  database: DatabaseConnectivity;
  checkedAt: string | null;
};

type HomePageProps = {
  accessCode: string;
  researcherRole?: "OWNER" | "RESEARCHER";
  displayName?: string;
  accessIssue: AccessIssue | null;
  accessCodeSwitched: boolean;
  revocationMessage: string;
  accessMode: "signed-out" | "checking" | "researcher" | "learner";
  learnerSessionHref?: string;
  onAccessCodeChange: (value: string) => void;
  onAccessCodeSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
};

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

export default function HomePage({
  accessCode,
  researcherRole,
  displayName,
  accessIssue,
  accessCodeSwitched,
  revocationMessage,
  accessMode,
  learnerSessionHref,
  onAccessCodeChange,
  onAccessCodeSubmit,
}: HomePageProps) {
  const [health, setHealth] = useState<HealthState>({
    api: "checking",
    database: "checking",
    checkedAt: null,
  });
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    apiFetch("/api/health", { signal: controller.signal })
      .then(async (response) => {
        const payload: unknown = await response.json().catch(() => null);
        const hasDatabaseStatus =
          typeof payload === "object" &&
          payload !== null &&
          "database" in payload &&
          typeof payload.database === "boolean";
        const database: DatabaseConnectivity = hasDatabaseStatus
          ? payload.database
            ? "connected"
            : "error"
          : "unknown";
        if (!controller.signal.aborted) {
          setHealth({
            api: hasDatabaseStatus
              ? "connected"
              : response.ok
                ? "error"
                : "unreachable",
            database,
            checkedAt: new Date().toISOString(),
          });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setHealth({
            api: "unreachable",
            database: "unknown",
            checkedAt: new Date().toISOString(),
          });
        }
      });
    return () => controller.abort();
  }, [refreshKey]);

  if (accessMode === "signed-out") {
    return (
      <AccessCodeEntry
        code={accessCode}
        issue={accessIssue}
        switched={accessCodeSwitched}
        revocationMessage={revocationMessage}
        onChange={onAccessCodeChange}
        onSubmit={onAccessCodeSubmit}
      />
    );
  }

  return (
    <div className={accessMode === "researcher" ? "home-page is-researcher" : "home-page"}>
      <header className="home-header">
        <div className="home-header-inner">
          <div className="home-brand-lockup">
            <p className="home-brand">研究用学習システム</p>
          </div>
        </div>
      </header>

      <main className="home-main">
        {accessMode === "researcher" ? (
          <>
          <ResearchNavigation current="ホーム" />
          <section className="home-page-heading home-researcher-page-heading">
            <div className="home-team-heading">
              <h1>研究者トップ</h1>
            </div>
            {researcherRole === "RESEARCHER" && (
              <p className="home-collaborator"><bdi>{displayName}</bdi>（共同研究者）</p>
            )}
          </section>
          <RecentRuns />
          </>
        ) : (
        <div className="home-top-grid is-single">
          <section
            className="home-card home-entry-card"
            aria-labelledby="home-entry-heading"
          >
            {accessMode === "learner" ? (
              <>
                <p className="home-card-kicker">学習者</p>
                <h2 id="home-entry-heading">学習を再開</h2>
                <p className="home-card-description">
                  割り当てられたセッションを続けます。
                </p>
                {learnerSessionHref && (
                  <a className="home-primary-button" href={learnerSessionHref}>
                    セッションを開く <span aria-hidden="true">→</span>
                  </a>
                )}
                <p><a className="home-secondary-link" href="/tutorial">操作の練習</a></p>
              </>
            ) : (
              <>
                <p className="home-card-kicker">アクセス確認</p>
                <h2 id="home-entry-heading">ログイン状態を確認しています</h2>
                <p className="home-card-description" role="status">
                  しばらくお待ちください。
                </p>
              </>
            )}
          </section>
        </div>
        )}

        {accessMode === "researcher" && (
          <section
            className="home-system-card daily-system-status"
            aria-labelledby="system-status-heading"
          >
            <div className="home-card-heading-row">
              <h2 id="system-status-heading">システム状態</h2>
              <button
                className="home-refresh-button"
                type="button"
                disabled={health.api === "checking"}
                onClick={() => {
                  setHealth({
                    api: "checking",
                    database: "checking",
                    checkedAt: null,
                  });
                  setRefreshKey((current) => current + 1);
                }}
              >
                再確認
              </button>
            </div>
            <div className="home-system-rows" aria-live="polite">
              <StatusRow
                label="API"
                detail="APIの接続確認"
                state={health.api}
              />
              <StatusRow
                label="DB"
                detail="PostgreSQLの接続確認"
                state={health.database}
              />
            </div>
            <div className="home-last-check">
              <span>最終確認</span>
              <time dateTime={health.checkedAt ?? undefined}>
                {health.checkedAt ? formatDate(health.checkedAt) : "確認中"}
              </time>
            </div>
          </section>
        )}

        {accessMode === "researcher" && (
          <footer className="home-development-note">
            学習者には参加者セッション専用コードを渡してください。研究者コードは共有しないでください。
          </footer>
        )}
      </main>
    </div>
  );
}

function StatusRow({
  label,
  detail,
  state,
}: {
  label: string;
  detail: string;
  state: ApiConnectivity | DatabaseConnectivity;
}) {
  return (
    <div className="home-status-row">
      <div>
        <strong>{label}</strong>
        <span>{detail}</span>
      </div>
      <span
        className={`home-status-value${state === "connected" ? " is-connected" : ""}`}
      >
        <span className="home-status-dot" aria-hidden="true" />
        {healthStatusText(state)}
      </span>
    </div>
  );
}

function healthStatusText(state: ApiConnectivity | DatabaseConnectivity) {
  switch (state) {
    case "checking":
      return "確認中";
    case "connected":
      return "接続済み";
    case "unreachable":
      return "未接続";
    case "error":
      return "エラー";
    case "unknown":
      return "確認できません";
  }
}
