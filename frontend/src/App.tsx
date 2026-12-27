import LearnerCommands from "./LearnerCommands";
import ExperimentEndBoundary from "./ExperimentEndBoundary";
import R05Page from "./R05Page";
import ExperimentLearnerPage from "./ExperimentLearnerPage";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  apiFetch,
  clearAccessToken,
  getAccessToken,
  getAuthenticationRevision,
  setAccessToken,
} from "./auth-client";
import HomePage from "./HomePage";
import MapPage from "./MapPage";
import SessionFlowPage from "./SessionFlowPage";
import Stage1AnalysisPage from "./Stage1AnalysisPage";
import Stage1GoalMapsPage from "./Stage1GoalMapsPage";
import TutorialPage from "./TutorialPage";
import MaterialsPage from "./MaterialsPage";
import ExperimentRunsPage from "./ExperimentRunsPage";
import ExperimentParticipantsPage from "./ExperimentParticipantsPage";
import { RunDeletionRecoveryPage } from "./RunDeletionActions";
import RunDeletionEnrollmentPage, { runDeletionEnrollmentPath } from "./RunDeletionEnrollmentPage";
import ExperimentLearnerGate from "./ExperimentLearnerGate";
type UIPrincipal = {runState?:string;role?:string;sessionId?:string;protocolKey?:string;flowMode?:string;flowAvailable?:boolean};

export default function App() {
  const [token, updateToken] = useState(getAccessToken);
  const pendingSignIn = useRef<AbortController | null>(null);
  const validatedToken = useRef<string | null>(null);
  const [entry, setEntry] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [deletionRevocationMessage, setDeletionRevocationMessage] = useState("");
  const [principal, setPrincipal] = useState<
    UIPrincipal | null | undefined
  >(token ? undefined : null);

  useEffect(() => {
    if (!token || validatedToken.current === token) return;
    let active = true;
    apiFetch("/api/me")
      .then(async (response) => {
        if (!response.ok) throw new Error("Access code is no longer valid");
        return (await response.json()) as UIPrincipal;
      })
      .then((currentPrincipal) => {
        if (!active) return;
        setPrincipal(currentPrincipal);
        if (
          currentPrincipal.role === "learner" &&
          currentPrincipal.sessionId &&
          currentPrincipal.flowAvailable !== false &&
          currentPrincipal.protocolKey !== "SBKB_INTEGRATION_V1" &&
          window.location.pathname === "/"
        ) {
          window.location.assign(`/sessions/${currentPrincipal.sessionId}`);
        }
      })
      .catch(() => {
        if (active) setPrincipal(null);
      });
    return () => {
      active = false;
    };
  }, [token]);

  function renderHomePage() {
    const accessMode = !token
      ? "signed-out"
      : principal === undefined
        ? "checking"
        : principal?.role === "researcher"
          ? "researcher"
          : principal?.role === "learner"
            ? "learner"
            : "signed-out";
    return (
      <HomePage
        accessCode={entry}
        accessError={authError}
        accessMode={accessMode}
        learnerSessionHref={
          principal?.role === "learner" && principal.sessionId
            ? `/sessions/${principal.sessionId}`
            : undefined
        }
        onAccessCodeChange={(value) => {
          pendingSignIn.current?.abort();
          setEntry(value);
        }}
        onAccessCodeSubmit={signIn}
      />
    );
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (entry.trim().length < 32) return;
    const candidate = entry.trim();
    pendingSignIn.current?.abort();
    const controller = new AbortController();
    pendingSignIn.current = controller;
    const nextPrincipal = await fetch("/api/me", {
      headers: { Authorization: `Bearer ${candidate}` },
      signal: controller.signal,
    })
      .then(async response => response.ok ? (await response.json() as UIPrincipal) : null)
      .catch(() => null);
    if (pendingSignIn.current !== controller) return;
    pendingSignIn.current = null;
    if (controller.signal.aborted) return;
    if (nextPrincipal?.role !== "learner" && nextPrincipal?.role !== "researcher") {
      setAuthError("コードを確認できませんでした。再入力してください。");
      return;
    }
    // The entered code is already validated. The effect checks only restored codes.
    validatedToken.current = candidate;
    setPrincipal(nextPrincipal);
    setAccessToken(candidate);
    updateToken(candidate);
    setEntry("");
    setAuthError(null);
    setDeletionRevocationMessage("");
    if (nextPrincipal.role === "learner" && nextPrincipal.sessionId && nextPrincipal.flowAvailable !== false && nextPrincipal.protocolKey !== "SBKB_INTEGRATION_V1") {
      window.location.assign(`/sessions/${nextPrincipal.sessionId}`);
    }
  }

  // A restored experiment learner must enter through the existing session/client
  // gate; showing standalone practice while /api/me is pending would ignore the
  // session's configured integration materials.
  if (window.location.pathname === "/tutorial" &&
      (!token || (principal && principal.protocolKey !== "SBKB_INTEGRATION_V1"))) {
    return <TutorialPage returnHref={principal?.role === "learner" && principal.sessionId ? `/sessions/${principal.sessionId}` : "/"} />;
  }
  if (!token) {
    return <>
      {renderHomePage()}
      {deletionRevocationMessage && <p role="status" className="run-deletion-logout-status">{deletionRevocationMessage}</p>}
    </>;
  }
  if (principal === undefined) {
    return (
      <main className="page">
        <p role="status">アクセスを確認しています…</p>
      </main>
    );
  }
  function switchAccessCode() {
    pendingSignIn.current?.abort();
    validatedToken.current = null;
    setAuthError(null);
    setDeletionRevocationMessage("");
    const revocation = clearAccessToken();
    const revision = getAuthenticationRevision();
    setPrincipal(null);
    updateToken(null);
    void revocation.then((result) => {
      if (revision !== getAuthenticationRevision()) return;
      if (result === "confirmed") setDeletionRevocationMessage("削除操作の資格失効をサーバーで確認しました。");
      if (result === "unconfirmed") setDeletionRevocationMessage("タブ内の削除資格を破棄しました。サーバーでの資格失効は未確認です。");
    });
  }

  if (principal?.protocolKey === "SBKB_INTEGRATION_V1") {
    return (
      <LearnerCommands key={token} onSwitch={() => {
        // A new participant must not reopen the previous participant's map URL.
        window.history.replaceState(null, "", "/");
        switchAccessCode();
      }}>
        <ExperimentEndBoundary initialEnded={principal.runState === "ENDED"}>
          {principal.flowAvailable && principal.sessionId
            ? <ExperimentLearnerPage flowMode={principal.flowMode} sessionId={principal.sessionId} />
            : <ExperimentLearnerGate />}
        </ExperimentEndBoundary>
      </LearnerCommands>
    );
  }
  return (
    <>
      <div
        className={`auth-toolbar${principal?.role === "learner" ? " is-learner" : principal?.role === "researcher" ? " is-researcher" : ""}`}
      >
        <button
          type="button"
          onClick={switchAccessCode}
        >
          アクセスコードを切り替える
        </button>
      </div>
      <AuthenticatedApp
        homePage={renderHomePage()}
        principalRole={principal?.role}
        learnerSessionId={principal?.role === "learner" ? principal.sessionId : undefined}
      />
    </>
  );
}

function AuthenticatedApp({
  homePage,
  principalRole,
  learnerSessionId,
}: {
  homePage: ReactNode;
  principalRole?: string;
  learnerSessionId?: string;
}) {
  const r05Route=window.location.pathname.match(/^\/research\/materials\/([a-f0-9-]{36})\/test\/?$/i);
  if(r05Route)return <ResearcherOnly><R05Page versionId={r05Route[1]}/></ResearcherOnly>;
  const materialRoute = window.location.pathname.match(/^\/research\/materials(?:\/([a-f0-9-]{36}))?\/?$/i);
  if (materialRoute) return <ResearcherOnly><MaterialsPage versionId={materialRoute[1]} /></ResearcherOnly>;
  const runDetail = window.location.pathname.match(/^\/research\/experiment-runs\/([a-f0-9-]{36})\/?$/i);
  const deletionResults = /^\/research\/experiment-runs\/deletion-results(?:\/([0-9a-f-]+))?\/?$/i.exec(window.location.pathname);
  if (deletionResults) return <ResearcherOnly><RunDeletionRecoveryPage runId={deletionResults[1]} /></ResearcherOnly>;
  if (window.location.pathname.replace(/\/$/, "") === runDeletionEnrollmentPath) {
    return <ResearcherOnly><RunDeletionEnrollmentPage /></ResearcherOnly>;
  }
  if (runDetail) return <ResearcherOnly><ExperimentParticipantsPage runId={runDetail[1]}/></ResearcherOnly>;
  if (/^\/research\/experiment-runs(?:\/new)?\/?$/.test(window.location.pathname)) return <ResearcherOnly><ExperimentRunsPage create={/\/new\/?$/.test(window.location.pathname)} /></ResearcherOnly>;
  const mapId = window.location.pathname.match(/^\/maps\/([^/]+)\/?$/)?.[1];
  const sessionPath = window.location.pathname.match(
    /^\/sessions\/([^/]+)(?:\/([^/]+))?\/?$/,
  );

  if (mapId) {
    return <MapPage mapId={mapId} isLearner={principalRole === "learner"} learnerSessionId={learnerSessionId} />;
  }
  const analysisSessionId = window.location.pathname.match(
    /^\/research\/stage1\/([a-f0-9-]+)\/analysis\/?$/i,
  )?.[1];
  if (analysisSessionId)
    return (
      <ResearcherOnly>
        <Stage1AnalysisPage sessionId={analysisSessionId} />
      </ResearcherOnly>
    );
  if (window.location.pathname === "/research/goal-maps")
    return (
      <ResearcherOnly>
        <Stage1GoalMapsPage />
      </ResearcherOnly>
    );
  if (sessionPath && sessionPath[1] !== "new") {
    return (
      <SessionFlowPage
        sessionId={sessionPath[1]}
        requestedStageSlug={sessionPath[2]}
        isLearner={principalRole === "learner"}
      />
    );
  }
  if (window.location.pathname !== "/") return <RouteNotFound />;

  return <>{homePage}</>;
}

function ResearcherOnly({ children }: { children: ReactNode }) {
  const [authorized, setAuthorized] = useState<boolean | null>(null);

  useEffect(() => {
    let mounted = true;
    apiFetch("/api/me")
      .then(async (response) =>
        response.ok ? ((await response.json()) as { role?: string }) : null,
      )
      .then((principal) => {
        if (mounted) setAuthorized(principal?.role === "researcher");
      })
      .catch(() => {
        if (mounted) setAuthorized(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  if (authorized === null)
    return (
      <main className="page">
        <p role="status">アクセスを確認しています…</p>
      </main>
    );
  if (!authorized) return <RouteNotFound />;
  return <>{children}</>;
}

function RouteNotFound() {
  const tutorial = window.location.pathname === "/tutorial";
  return (
    <main className="page">
      <section className="status-card" aria-labelledby="route-error-title">
        <p className="eyebrow">研究用システム</p>
        <h1 id="route-error-title">{tutorial ? "練習へのアクセスを確認できませんでした" : "ページが見つかりません"}</h1>
        <p className="description">
          {tutorial ? "通信状態を確認して、トップ画面でアクセスコードを再入力してください。" : "URLを確認してください。"}
        </p>
        <a className="demo-map-link" href="/">
          {tutorial ? "トップへ戻って再入力する" : "トップへ戻る"}
        </a>
      </section>
    </main>
  );
}
