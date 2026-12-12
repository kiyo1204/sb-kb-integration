// Synthetic API only. Run from frontend with an explicit evidence directory.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { chromium, type Route } from "playwright";
import { createServer } from "vite";

const output = process.env.SUBMISSION_VERIFICATION_OUTPUT;
assert.ok(
  output && isAbsolute(output),
  "Set SUBMISSION_VERIFICATION_OUTPUT to a new absolute directory.",
);
await mkdir(output, { recursive: false });
process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const id = (n: number) =>
  "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const sessionId = id(1);
const mapId = id(2);
const otherMapId = id(11);
const otherMapLabel = "移動先マップの概念";
const stageId = id(3);
const nextId = id(4);
const kitId = id(5);
const conceptId = id(6);
const secondConceptId = id(9);
const linkId = id(10);
const linkLabel = "人工の保存済みリンク";
const serverLabel = "人工データの保存済み概念";
const types = ["PRIOR", "KB", "INTEGRATION"] as const;
const scenarios = [
  "success",
  "already-submitted",
  "key-conflict",
  "unknown-409",
  "receipt-unknown",
  "lost-committed",
  "lost-draft",
  "reload-failed",
  "non-json-409",
  "server-500",
  "receipt-unavailable",
  "disconnect",
] as const;
const additionalScenarios = [
  "contradictory-receipt",
  "receipt-without-refresh",
  "late-success",
] as const;
const confirmedScenarios = [
  "success",
  "already-submitted",
  "lost-committed",
  "receipt-without-refresh",
];
const draftRecheckedScenarios = [
  "key-conflict",
  "unknown-409",
  "non-json-409",
  "receipt-unknown",
  "lost-draft",
  "disconnect",
];
const vite = await createServer({
  cacheDir: join(output, "vite-cache"),
  server: { host: "127.0.0.1", port: 0 },
});
const results: Record<string, unknown>[] = [];
const failures: string[] = [];
let executed = 0;
let passed = 0;
try {
  await vite.listen();
  const origin = vite.resolvedUrls?.local[0];
  assert.ok(origin);
  const browser = await chromium.launch({ headless: true });
  try {
    console.log("Chromium", browser.version());
    for (const type of types) {
      if (
        process.env.SUBMISSION_VERIFICATION_TYPE &&
        process.env.SUBMISSION_VERIFICATION_TYPE !== type
      )
        continue;
      for (const scenario of [...scenarios, ...additionalScenarios]) {
        if (
          process.env.SUBMISSION_VERIFICATION_CASE &&
          process.env.SUBMISSION_VERIFICATION_CASE !== type + "-" + scenario
        )
          continue;
        const context = await browser.newContext({
          viewport: { width: 1366, height: 850 },
        });
        await context.addInitScript(() =>
          sessionStorage.setItem(
            "stage1-access-token",
            "TEST_ONLY_SYNTHETIC_TOKEN",
          ),
        );
        const page = await context.newPage();
        page.setDefaultTimeout(12000);
        await page.route("**/*", (route) =>
          new URL(route.request().url()).origin === new URL(origin).origin
            ? route.continue()
            : route.abort(),
        );
        await page.addInitScript("globalThis.__name = (fn) => fn;");
        page.on("pageerror", (error) =>
          console.error("Page error:", error.message),
        );
        const scenarioKey = type + "-" + scenario;
        executed++;
        try {
          let submitted = false;
          let label = serverLabel;
          let successfulRechecks = 0;
          let flowReads = 0;
          let recheckFailed = false;
          let submitAttempts = 0;
          let commits = 0;
          let edits = 0;
          const keys = new Set<string>();
          const now = new Date().toISOString();
          const lateResponse = Promise.withResolvers<void>();
          const lateRequest = Promise.withResolvers<void>();
          const link = {
            id: linkId,
            mapId,
            label: linkLabel,
            sourceConceptId: conceptId,
            targetConceptId: secondConceptId,
            createdAt: now,
            updatedAt: now,
          };
          const secondLabel = "人工の接続先";
          const currentName = {
            PRIOR: "PRIOR_MAP",
            KB: "KB_MAP",
            INTEGRATION: "INTEGRATION_MAP",
          }[type];
          const nextName = {
            PRIOR: "KB_MAP",
            KB: "INTEGRATION_MAP",
            INTEGRATION: "SURVEY",
          }[type];
          const commit = () => {
            if (!submitted) commits++;
            submitted = true;
          };
          const map = () => ({
            id: mapId,
            type,
            status: submitted ? "SUBMITTED" : "DRAFT",
            title: null,
            createdAt: now,
            submittedAt: submitted ? now : null,
            basedOnMapId: null,
            kitDefinitionId: type === "PRIOR" ? null : kitId,
            sessionId,
            sessionStageId: stageId,
            sessionStageStatus: submitted ? "COMPLETED" : "IN_PROGRESS",
            sessionProtocolKey: "SBKB_INTEGRATION_V1",
            concepts: [
              {
                id: conceptId,
                label,
                positionX: 170,
                positionY: 150,
                createdAt: now,
                updatedAt: now,
              },
              {
                id: secondConceptId,
                label: secondLabel,
                positionX: 520,
                positionY: 290,
                createdAt: now,
                updatedAt: now,
              },
            ],
            links: [link],
            kitLinks: [],
            kitConcepts: [],
            availableKitDefinitions: [],
          });
          const signature = () =>
            JSON.stringify([
              mapId,
              kitId,
              [
                [conceptId, label],
                [secondConceptId, secondLabel],
              ],
              [[linkId, linkLabel, conceptId, secondConceptId]],
            ]);
          const json = (route: Route, value: unknown, status = 200) =>
            route.fulfill({ status, json: value });
          await page.route("**/api/**", async (route) => {
            const request = route.request();
            const path = new URL(request.url()).pathname;
            if (path === "/api/me")
              return json(route, {
                role: "learner",
                sessionId,
                protocolKey: "SBKB_INTEGRATION_V1",
                flowAvailable: true,
                runState: "RUNNING",
              });
            if (path === "/api/experiment-client/claim")
              return json(route, {
                clientId: id(7),
                ownership: "OWNED",
                deviceGeneration: 1,
              });
            if (path === "/api/experiment-material")
              return json(route, {
                sbInstructions: "人工の課題説明",
                kbInstructions: "人工の課題説明",
                integrationInstructions: "人工の課題説明",
              });
            if (path === "/api/sessions/" + sessionId + "/flow") {
              flowReads++;
              const stage = {
                id: stageId,
                sessionId,
                stageType: currentName,
                status: submitted ? "COMPLETED" : "IN_PROGRESS",
                orderIndex: 0,
                mapId,
                startedAt: now,
              };
              const next = {
                id: nextId,
                sessionId,
                stageType: nextName,
                status: "PENDING",
                orderIndex: 1,
                startedAt: null,
                mapId: null,
              };
              return json(route, {
                session: {
                  id: sessionId,
                  status: "IN_PROGRESS",
                  startedAt: now,
                  protocolKey: "SBKB_INTEGRATION_V1",
                  integrationDeadlineMode: "manual_only",
                },
                stages: [stage, next],
                currentStage: submitted ? next : stage,
                nextStage: submitted ? null : next,
                currentMapSubmitted: submitted,
                currentMapAutoSubmittedAt: null,
                serverNow: now,
              });
            }
            if (path === "/api/maps/" + mapId + "/submit") {
              assert.equal(request.method(), "POST");
              submitAttempts++;
              keys.add(request.headers()["idempotency-key"] ?? "");
              switch (scenario) {
                case "success":
                  commit();
                  return json(route, map());
                case "already-submitted":
                  submitted = true; // Another authoritative request already submitted it.
                  return json(
                    route,
                    {
                      error: "map_already_submitted",
                      message: "このマップは既に提出済みです。",
                      type,
                      submittedAt: now,
                    },
                    409,
                  );
                case "key-conflict":
                case "reload-failed":
                  return json(
                    route,
                    {
                      error: "idempotency_conflict",
                      operationCommitted: false,
                    },
                    409,
                  );
                case "unknown-409":
                  return json(
                    route,
                    { error: "synthetic_unknown_conflict" },
                    409,
                  );
                case "receipt-unknown":
                  return json(
                    route,
                    {
                      error: "operation_already_committed",
                      operationCommitted: null,
                      operationOutcome: "UNKNOWN",
                      logSaved: null,
                      message:
                        "この要求の処理記録があります。セッション画面を再読み込みして結果を確認してください。",
                    },
                    409,
                  );
                case "late-success":
                  lateRequest.resolve();
                  await lateResponse.promise;
                  return json(route, {
                    ...map(),
                    status: "SUBMITTED",
                    submittedAt: now,
                  });
                case "receipt-without-refresh":
                  commit();
                  // The existing receipt can prove submission even if the map read fails.
                  return json(
                    route,
                    {
                      error: "operation_already_committed",
                      operationCommitted: true,
                      operationOutcome: "SUCCESS",
                    },
                    409,
                  );
                case "contradictory-receipt":
                  return json(
                    route,
                    {
                      error: "operation_already_committed",
                      operationCommitted: true,
                      operationOutcome: "SUCCESS",
                    },
                    409,
                  );
                case "lost-committed":
                  commit();
                  return route.abort("connectionreset");
                case "lost-draft":
                  return route.abort("connectionreset");
                case "non-json-409":
                  return route.fulfill({
                    status: 409,
                    contentType: "text/html",
                    body: "<p>Synthetic proxy error</p>",
                  });
                case "server-500":
                  return json(
                    route,
                    {
                      error: "map_submit_failed",
                      message: "Mapを提出できませんでした。",
                    },
                    500,
                  );
                case "receipt-unavailable":
                  return json(
                    route,
                    { error: "operation_receipt_unavailable" },
                    503,
                  );
                case "disconnect":
                  return route.abort("internetdisconnected");
              }
            }
            if (
              scenario === "late-success" &&
              path === "/api/maps/" + otherMapId
            ) {
              const otherMap = map();
              return json(route, {
                ...otherMap,
                id: otherMapId,
                concepts: [{ ...otherMap.concepts[0], label: otherMapLabel }],
                links: [],
              });
            }
            if (path === "/api/maps/" + mapId) {
              if (
                submitAttempts &&
                (scenario === "reload-failed" ||
                  scenario === "receipt-without-refresh") &&
                !recheckFailed
              ) {
                recheckFailed = true;
                return json(
                  route,
                  { error: "synthetic_map_read_failure" },
                  503,
                );
              }
              if (submitAttempts) successfulRechecks++;
              return json(route, map());
            }
            if (path === "/api/concepts/" + conceptId + "/label") {
              assert.equal(submitted, false);
              label = request.postDataJSON().label;
              edits++;
              return json(route, { ...map().concepts[0], mapId });
            }
            if (path.endsWith("/kit-graph-signature"))
              return json(route, { mapSignature: signature() });
            if (path.endsWith("/kit-feedback"))
              return json(route, {
                configurationComplete: true,
                matched: true,
                message: "人工の一致結果",
                concepts: { matched: 2, total: 2 },
                relations: { matched: 1, total: 1 },
                linkResults: [{ linkId, matched: true }],
                mapSignature: signature(),
                logSaved: null,
              });
            if (path.endsWith("/undo-redo"))
              return json(route, {
                mapId,
                status: "AVAILABLE",
                sequenceNumber: 0,
                canUndo: false,
                canRedo: false,
                undoOperation: null,
                redoOperation: null,
                reason: null,
              });
            if (path.endsWith("/access"))
              return json(route, { access: "ALLOWED" });
            if (path.endsWith("/events"))
              return json(route, {
                logSaved: true,
                eventId: id(8),
                sequenceNumber: "1",
              });
            return json(route, {});
          });

          await page.goto(new URL("/maps/" + mapId, origin).href, {
            waitUntil: "domcontentloaded",
            timeout: 45000,
          });
          const submit = page.getByRole("button", {
            name: "最終提出",
            exact: true,
          });
          await submit.waitFor({ timeout: 40000 });
          const node = page.locator(`[data-concept-id="${conceptId}"]`);
          if (scenario === "lost-draft" && type !== "KB") {
            await node.press("Enter");
            await page
              .getByLabel("概念名", { exact: true })
              .fill("人工の保存済み変更");
            await page
              .locator(".map-editor-drawer")
              .getByRole("button", { name: "保存", exact: true })
              .click();
            await node
              .getByText("人工の保存済み変更", { exact: true })
              .waitFor();
            assert.equal(edits, 1);
          }
          const beforeSubmitLabel = label;
          if (type === "KB")
            await page
              .getByRole("button", { name: "一時提出", exact: true })
              .click();
          page.on("dialog", (dialog) => dialog.accept());
          await submit.click();
          const feedback = page.locator(".map-editor-submit-feedback");
          if (scenario === "late-success") {
            try {
              await lateRequest.promise;
              await page.evaluate((path) => {
                history.pushState(null, "", path);
                window.dispatchEvent(new PopStateEvent("popstate"));
              }, "/maps/" + otherMapId);
              await node.getByText(otherMapLabel, { exact: true }).waitFor();
              const reads = flowReads;
              const response = page.waitForResponse((item) =>
                item.url().endsWith("/submit"),
              );
              lateResponse.resolve();
              assert.equal((await response).status(), 200);
              await page.evaluate(
                () =>
                  new Promise<void>((resolve) => {
                    requestAnimationFrame(() =>
                      requestAnimationFrame(() => resolve()),
                    );
                  }),
              );
              assert.equal(await feedback.count(), 0);
              assert.equal(new URL(page.url()).pathname, "/maps/" + otherMapId);
              assert.ok(
                await node
                  .getByText(otherMapLabel, { exact: true })
                  .isVisible(),
              );
              assert.equal(
                flowReads,
                reads,
                "An obsolete response must not reopen the session",
              );
              assert.equal(submitted, false);
              assert.equal(submitAttempts, 1);
              assert.equal(keys.size, 1);
              results.push({
                type,
                scenario,
                submitted,
                ignoredLateResponse: true,
              });
              passed++;
              console.log(scenarioKey, "late response ignored");
              continue;
            } finally {
              lateResponse.resolve();
            }
          }
          if (scenario === "success")
            await page.waitForURL("**/sessions/" + sessionId, {
              waitUntil: "domcontentloaded",
            });
          else await feedback.filter({ hasNotText: "提出中" }).waitFor();
          const message = (await feedback.allTextContents()).join(" ");
          assert.doesNotMatch(
            message,
            /Failed to fetch|Synthetic proxy|Mapを提出/,
          );
          if (draftRecheckedScenarios.includes(scenario))
            assert.match(
              message,
              /未提出です。内容を確認して再度提出してください。/,
            );
          if (
            scenario === "reload-failed" ||
            scenario === "receipt-without-refresh"
          ) {
            assert.match(message, /最新の状態を取得できませんでした。/);
            assert.equal(await feedback.getAttribute("role"), "alert");
          }
          if (scenario === "contradictory-receipt") {
            assert.match(message, /提出結果を確認できませんでした。/);
            assert.doesNotMatch(message, /再度提出|提出済み|未提出です/);
          }
          const buttonEnabled = await submit
            .isEnabled({ timeout: 200 })
            .catch(() => false);
          const concept = node.getByText(beforeSubmitLabel, { exact: true });
          const sameMap = new URL(page.url()).pathname === "/maps/" + mapId;
          const finished =
            (await page
              .getByRole("heading", { name: "活動が完了しました", exact: true })
              .count()) > 0;
          if (!submitted && /既に提出|すでに提出/.test(message)) {
            await page.screenshot({ path: join(output, scenarioKey + ".png") });
          }
          let editable: boolean | null = null;
          if (sameMap && (await concept.count())) {
            await page
              .getByRole("button", {
                name: new RegExp(
                  beforeSubmitLabel + " → " + linkLabel + " → " + secondLabel,
                ),
              })
              .first()
              .waitFor({ state: "attached" });
            await node.press("Enter");
            editable = (await page.locator(".map-editor-drawer").count()) > 0;
          }
          const rechecksBeforeReload = successfulRechecks;
          const flowReadsBeforeReload = flowReads;
          const commitsBeforeReload = commits;
          const savedLabelAfterSubmit = label;
          if (sameMap && !submitted) {
            await page.reload({ waitUntil: "domcontentloaded" });
            await concept.waitFor();
            await page
              .getByRole("button", {
                name: new RegExp(
                  beforeSubmitLabel + " → " + linkLabel + " → " + secondLabel,
                ),
              })
              .first()
              .waitFor({ state: "attached" });
          }
          if (sameMap) {
            await page.goto(new URL("/sessions/" + sessionId, origin).href, {
              waitUntil: "domcontentloaded",
            });
          }
          const stageLabel = submitted
            ? {
                PRIOR: "Kit-Build",
                KB: "統合マップ",
                INTEGRATION: "アンケート",
              }[type]
            : {
                PRIOR: "Scratch-Build",
                KB: "Kit-Build",
                INTEGRATION: "統合マップ",
              }[type];
          await page
            .getByRole("heading", { name: stageLabel, exact: true })
            .waitFor();
          assert.equal(
            await page
              .getByRole("heading", { name: "活動が完了しました", exact: true })
              .count(),
            0,
          );
          const draftSurvived = !submitted && label === beforeSubmitLabel;
          const incorrect = [
            ...(!submitted && /既に提出|すでに提出/.test(message)
              ? ["draft-reported-submitted"]
              : []),
            ...(!rechecksBeforeReload &&
            /再取得しました|再取得できました/.test(message)
              ? ["unchecked-refresh-reported-complete"]
              : []),
            ...(scenario === "lost-committed" &&
            !/提出済み|提出しました/.test(message)
              ? ["confirmed-submit-not-reflected-in-notice"]
              : []),
          ];
          results.push({
            type,
            scenario,
            message,
            buttonEnabled,
            editable,
            sameMap,
            finished,
            submitted,
            stageLabel,
            confirmedMapReadsAfterSubmit: rechecksBeforeReload,
            flowReadsBeforeReload,
            submitAttempts,
            keyCount: keys.size,
            commits: commitsBeforeReload,
            edits,
            savedLabelAfterSubmit,
            draftSurvived,
            incorrect,
          });
          assert.ok(!keys.has("") && keys.size === 1);
          assert.equal(
            submitAttempts,
            ["lost-committed", "lost-draft", "disconnect"].includes(scenario)
              ? 2
              : 1,
          );
          assert.equal(
            commitsBeforeReload,
            ["success", "lost-committed", "receipt-without-refresh"].includes(
              scenario,
            )
              ? 1
              : 0,
          );
          assert.equal(finished, false);
          assert.equal(submitted, confirmedScenarios.includes(scenario));
          assert.equal(buttonEnabled, !submitted);
          assert.ok(
            !sameMap || editable === !submitted,
            "Editor availability differs from authoritative state",
          );
          assert.ok(submitted || draftSurvived);
          if (incorrect.length)
            failures.push(scenarioKey + ": " + incorrect.join(", "));
          else passed++;
          console.log(
            scenarioKey,
            message,
            "editable=" + editable,
            "issues=" + incorrect.join(","),
          );
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          failures.push(scenarioKey + ": " + detail);
          console.error(scenarioKey, detail);
          results.push({ type, scenario, harnessError: detail });
          await page
            .screenshot({ path: join(output, scenarioKey + ".png") })
            .catch(() => undefined);
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  await vite.close();
  await writeFile(
    join(output, "results.json"),
    JSON.stringify({ results, failures }, null, 2),
  );
}
console.log(
  `Submission regression summary: executed=${executed}, passed=${passed}, failed=${executed - passed}`,
);
assert.ok(executed > 0, "No submission regression cases selected.");
if (
  !process.env.SUBMISSION_VERIFICATION_TYPE &&
  !process.env.SUBMISSION_VERIFICATION_CASE
) {
  assert.equal(
    executed,
    45,
    "The full submission regression must run all 45 cases.",
  );
}
for (const failure of failures) console.error(failure);
assert.equal(
  failures.length,
  0,
  "Submission regression failures; see results.json.",
);
