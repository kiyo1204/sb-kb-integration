// Runs only inside the guarded synthetic deletion UI suite.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { Buffer } from "node:buffer";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { URL } from "node:url";
import { expect } from "../../../frontend/node_modules/playwright/test.mjs";

const listPath = "/research/experiment-runs";
const authPath = "/api/research/run-deletion-auth/";

export async function verifyEnrollmentUi({
  context, uiOrigin, pool, admin, invite, login, before, report, evidence,
}) {
  const issuer = randomUUID();
  await admin("SELECT run_deletion_auth.provision($1,$2)", [issuer, ["HISTORY"]]);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const frameWrites = [];
  let frames = 0;
  let capturing = false;
  const frameDir = evidence && join(evidence, "frames");
  async function startCapture() {
    if (!frameDir) return;
    await mkdir(frameDir);
    capturing = true;
    cdp.on("Page.screencastFrame", ({ data, sessionId, metadata }) => {
      if (capturing) {
        const name = String(++frames).padStart(5, "0") + "-" + metadata.timestamp + ".jpg";
        frameWrites.push(writeFile(join(frameDir, name), Buffer.from(data, "base64")));
      }
      void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
    });
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 75, maxWidth: 1200 });
  }
  async function stopCapture() {
    if (!capturing) return;
    capturing = false;
    await cdp.send("Page.stopScreencast").catch(() => {});
    await Promise.all(frameWrites);
  }
  const save = (name) => evidence ? page.screenshot({
    path: join(evidence, name + ".png"),
    mask: [page.getByRole("textbox", { name: /^発行者ID/ }), page.getByLabel("登録許可")],
  }) : Promise.resolve();
  async function addAuthenticator(transport) {
    const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
      protocol: "ctap2", transport, hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true,
    } });
    return authenticatorId;
  }
  async function maskIssuer() {
    if (evidence) await page.addStyleTag({
      content: 'input { -webkit-text-security: disc; }',
    });
  }
  async function openForm() {
    await page.goto(uiOrigin + listPath);
    await page.getByRole("link", { name: "管理用パスキー登録" }).click();
    await expect(page.getByRole("heading", { name: "管理用パスキー登録" })).toBeVisible();
    await maskIssuer();
  }
  async function submit(code) {
    await page.getByRole("textbox", { name: "発行者ID", exact: true }).fill(issuer);
    await page.getByLabel("登録許可", { exact: true }).fill(code);
    await page.getByRole("button", { name: "パスキー登録を開始" }).click();
    await expect(page.getByLabel("登録許可", { exact: true })).toHaveValue("");
  }
  async function history() {
    await page.getByRole("link", { name: "実施一覧へ戻る" }).click();
    await page.getByRole("link", { name: "削除結果・発行履歴の照会" }).click();
    await page.getByRole("button", { name: "削除結果・発行履歴の照会" }).click();
    await maskIssuer();
    await page.getByRole("textbox", { name: /^発行者ID/ }).fill(issuer);
    const [result] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === authPath + "history"),
      page.getByRole("button", { name: "パスキーで発行履歴を照会" }).click(),
    ]);
    assert.equal(result.status(), 200);
    await expect(page.getByRole("list", { name: "発行履歴" })
      .or(page.getByText("発行履歴はありません。"))).toBeVisible();
    await save("identity-confirmed");
  }
  async function rejectAtChallenge(code) {
    const [result] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === authPath + "challenge"),
      submit(code),
    ]);
    assert.equal(result.status(), 403);
    await expect(page.getByRole("alert")).toContainText("登録が許可されませんでした");
  }
  async function expectSlots(slots) {
    const result = await pool.query(
      "SELECT slot FROM run_deletion_auth.keys WHERE issuer_id=$1 AND revoked_at IS NULL ORDER BY slot",
      [issuer],
    );
    assert.deepEqual(result.rows.map(({ slot }) => slot), slots);
  }

  try {
    await page.bringToFront();
    await login(page);
    await cdp.send("WebAuthn.enable");
    const primary = await addAuthenticator("internal");
    await page.goto(uiOrigin + listPath);
    await expect(page.getByRole("link", { name: "管理用パスキー登録" })).toBeVisible();
    await save("list");
    await openForm();
    for (const width of [320, 390, 1366]) {
      await page.setViewportSize({ width, height: 850 });
      assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth -
        globalThis.document.documentElement.clientWidth), 0);
      await save("enrollment-" + width);
    }
    await startCapture();
    if (evidence) await delay(1100);
    await expectSlots([]);
    const code = await invite(issuer, "PRIMARY");
    await submit(code);
    await expect(page.getByRole("status")).toContainText("パスキーを登録しました");
    await save("enrolled");
    if (evidence) await delay(1300);
    await expectSlots(["PRIMARY"]);
    await rejectAtChallenge(code);
    await history();
    if (evidence) await delay(1500);
    await stopCapture();
    await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: primary });
    const backup = await addAuthenticator("usb");

    await openForm();
    const expired = await invite(issuer, "BACKUP");
    await pool.query("UPDATE run_deletion_auth.invites SET expires_at=clock_timestamp()-interval '1 second' WHERE digest=$1",
      [createHash("sha256").update(expired).digest("hex")]);
    await rejectAtChallenge(expired);

    const backupCode = await invite(issuer, "BACKUP");
    await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: backup, enabled: false });
    // Inject the browser cancellation signal, while using the real create ceremony.
    await page.evaluate(() => {
      const credentials = globalThis.navigator.credentials;
      const create = credentials.create.bind(credentials);
      credentials.create = (options) => create({
        ...options, signal: globalThis.AbortSignal.timeout(500),
      });
    });
    await submit(backupCode);
    await expect(page.getByRole("alert")).toContainText("取り消されたか、時間切れ");
    await expectSlots(["PRIMARY"]);
    await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: backup, enabled: true });
    await openForm();
    await submit(backupCode);
    await expect(page.getByRole("status")).toContainText("パスキーを登録しました");
    await expectSlots(["BACKUP", "PRIMARY"]);
    await history();

    const oldKey = await pool.query("SELECT id FROM run_deletion_auth.keys WHERE issuer_id=$1 AND slot='PRIMARY'", [issuer]);
    await admin("SELECT run_deletion_auth.disable($1,$2)", [issuer, oldKey.rows[0].id]);
    await expectSlots(["BACKUP"]);
    await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: backup });
    await addAuthenticator("internal");
    await openForm();
    await submit(await invite(issuer, "PRIMARY"));
    await expect(page.getByRole("status")).toContainText("パスキーを登録しました");
    await expectSlots(["BACKUP", "PRIMARY"]);
    await history();

    await page.goto(uiOrigin + "/api/health");
    await page.evaluate((token) => globalThis.sessionStorage.setItem("stage1-access-token", token), before.learner);
    await page.goto(uiOrigin + listPath + "/passkey-registration");
    await expect(page.getByRole("button", { name: "パスキー登録を開始" })).toHaveCount(0);
    report("Product enrollment page, both slots, authentication, expired and reused permits, cancellation and replacement");
  } finally {
    await stopCapture();
    await page.close();
  }
}
