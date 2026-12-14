import type { Page } from "playwright";

const apiPath = "/api/research/experiment-runs";
const versionId = "10000000-0000-4000-8000-000000000001";

function makeRun(
  index: number,
  runKind: "normal" | "rehearsal",
  state: "PREPARING" | "RUNNING" | "ENDED",
  hidden = false,
) {
  return {
    id: "20000000-0000-4000-8000-" + String(index).padStart(12, "0"),
    runKind,
    name: (runKind === "normal" ? "通常実施 " : "リハーサル実施 ") + index,
    catalogVersionId: versionId,
    materialVersionId: versionId,
    materialTitle: "人工教材・基本版",
    materialVersion: 2,
    integrationDeadlineMode: runKind === "normal" ? "timed" : "manual_only",
    integrationSeconds: runKind === "normal" ? 601 : null,
    plannedParticipants: 12,
    registeredSessions: state === "PREPARING" ? 0 : 4,
    state,
    createdAt: "2026-01-03T02:00:00Z",
    endedAt: state === "ENDED" ? "2026-01-03T03:00:00Z" : null,
    hidden,
    hiddenAt: hidden ? "2026-01-04T02:00:00Z" : null,
    visibilityRevision: hidden ? 1 : 0,
    canHide: state === "PREPARING" && !hidden,
  };
}

export function listFixture() {
  const normal = Array.from({ length: 24 }, (_, index) =>
    makeRun(index + 1, "normal", ["PREPARING", "RUNNING", "ENDED"][index % 3] as "PREPARING" | "RUNNING" | "ENDED"));
  normal[1]!.integrationDeadlineMode = "manual_only";
  normal[1]!.integrationSeconds = null;
  normal[0]!.name = "通常実施 長い実施名" + "日本語の表示と横はみ出しを確認する".repeat(4);
  normal[0]!.materialTitle = "固定教材版" + "概念マップと学習活動の振り返り用日本語教材".repeat(4);
  normal[23]!.name = "通常実施 最終ページ Alpha";
  normal[23]!.materialTitle = "最終ページ教材";
  const rehearsal = [
    ...Array.from({ length: 4 }, (_, index) =>
      makeRun(index + 25, "rehearsal", index % 2 === 0 ? "PREPARING" : "RUNNING")),
    ...Array.from({ length: 23 }, (_, index) => makeRun(index + 29, "rehearsal", "ENDED")),
  ];
  const hidden = [makeRun(52, "normal", "PREPARING", true), makeRun(53, "rehearsal", "PREPARING", true)];
  return { runs: [...normal, ...rehearsal, ...hidden], normal, rehearsal, hidden, visibleLimit: Infinity };
}

export async function installRunListFixture(page: Page, origin: string, fixture: ReturnType<typeof listFixture>) {
  await page.addInitScript((uiOrigin) => {
    if (location.origin === uiOrigin) sessionStorage.setItem("stage1-access-token", "SYNTHETIC_RESEARCHER_RUN_LIST");
  }, origin);
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/api/me") return route.fulfill({ json: { role: "researcher" } });
    if (url.pathname === apiPath) {
      const hidden = url.searchParams.get("visibility") === "hidden";
      const eligible = fixture.runs.filter((run) => run.hidden === hidden);
      return route.fulfill({ json: { runs: hidden ? eligible : eligible.slice(0, fixture.visibleLimit) } });
    }
    const run = fixture.runs.find((item) => apiPath + "/" + item.id + "/participants" === url.pathname);
    if (run) return route.fulfill({ json: { run, participants: [], withdrawals: [], startAvailable: true, flowMode: "preview" } });
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 404, json: { error: "not_found" } });
    return route.continue();
  });
}
