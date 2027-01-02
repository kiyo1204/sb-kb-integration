// This drives the real API from a Chromium page in an isolated synthetic environment.
/* global navigator, PublicKeyCredential */
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { URL } from "node:url";
const { fetch, AbortSignal } = globalThis;
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { runner } from "node-pg-migrate";
import { chromium } from "../../../frontend/node_modules/playwright/index.mjs";
import { build } from "../../../frontend/node_modules/vite/dist/node/index.js";
import { verifyMockTestUrl } from "./mock-db.ts";
import {
  prepareRunDeletionFixtures,
  publishRunDeletionMaterials,
  snapshotRunDeletionData,
} from "./run-deletion-fixtures.ts";
import { requireDisposableRunDeletionState } from "./run-deletion-mock-contract.ts";
import { recoverIssuer } from "./run-deletion-recover-issuer.ts";
import { runDeletionPasskeySettings } from "../run-deletion-passkey-settings.ts";

const mock = process.env.DATABASE_URL;
const output = process.env.RUN_DELETION_OUTPUT;
assert.ok(mock && output);
assert.equal(process.env.NODE_ENV, "development");
assert.equal(process.env.STAGE1_MOCK_DATA, "ONLY_SYNTHETIC");
assert.match(new URL(mock).pathname, /^\/stage1_mock_run_delete_[a-f0-9]{8}$/);
await verifyMockTestUrl(mock);
const pool = new Pool({
  connectionString: mock,
  connectionTimeoutMillis: 5000,
});
const secret = () => randomBytes(32).toString("hex");
const hash = (input) => createHash("sha256").update(input).digest("hex");
const researcher = "mock-only-" + secret();
const reports = [];
const prefix = "/api/research/run-deletion-auth/";
const path = "/api/research/experiment-runs";
let generation = randomUUID();
let processHandle;
let origin;
let port;
let browser;
let apiError = "";
const log = (message) => {
  reports.push(message);
  console.log(message);
};
async function start(enabled = false, authorizationOrigin) {
  if (!port) {
    const listener = createServer();
    listener.listen(0, "127.0.0.1");
    await once(listener, "listening");
    port = listener.address().port;
    await new Promise((done, fail) =>
      listener.close((error) => (error ? fail(error) : done())),
    );
    origin = "http://localhost:" + port;
  }
  processHandle = spawn(process.execPath, ["dist/index.js"], {
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...process.env,
      NODE_ENV: "development",
      PORT: String(port),
      API_BIND_ADDRESS: "127.0.0.1",
      RESEARCHER_API_TOKEN: researcher,
      STAGE1_EXPERIMENT_LEARNER_PREVIEW: "1",
      STAGE1_EXPERIMENT_LEARNER_ENABLED: "0",
      STAGE1_NULL_INTEGRATION_SECONDS_WRITES: "1",
      STAGE1_EXPORT_CACHE_ROOT: join(output, "exports"),
      RUN_DELETION_PASSKEYS: enabled ? "1" : "",
      RUN_DELETION_PASSKEY_MODE: "synthetic",
      RUN_DELETION_PASSKEY_ORIGIN: authorizationOrigin ?? origin,
      RUN_DELETION_PASSKEY_RP_ID: "localhost",
      RUN_DELETION_GENERATION: generation,
      RUN_DELETION_PASSKEY_DATABASE_URL: mock,
    },
  });
  apiError = "";
  processHandle.stderr.on("data", (data) => {
    apiError = (apiError + String(data)).slice(-4000);
  });
  const readyUntil = Date.now() + 15000;
  while (Date.now() < readyUntil && processHandle.exitCode === null) {
    const ready = await fetch(origin + "/api/health", {
      signal: AbortSignal.timeout(500),
    }).then(
      (r) => r.ok,
      () => false,
    );
    if (ready) return;
    await delay(50);
  }
  // Never copy the subprocess environment/URL to a test log.
  const diagnostic = apiError.match(
    /unexpected_run_deletion_[a-z_]+|SyntaxError|ERR_MODULE_NOT_FOUND/,
  )?.[0];
  throw new Error(
    "Artificial API readiness failed" +
      (diagnostic ? " (" + diagnostic + ")" : ""),
  );
}

async function stop() {
  if (
    processHandle &&
    processHandle.exitCode === null &&
    processHandle.signalCode === null
  ) {
    const closed = once(processHandle, "close");
    processHandle.kill();
    await closed;
  }
}

async function http(
  endpoint,
  data,
  expected,
  { token = researcher, requestOrigin = origin } = {},
) {
  const response = await fetch(origin + endpoint, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      Origin: requestOrigin,
      "Content-Type": "application/json",
      ...(endpoint.startsWith(prefix)
        ? {}
        : { "Idempotency-Key": randomUUID() }),
    },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(15000),
  });
  const value = await response.json().catch(() => ({}));
  assert.equal(response.status, expected, endpoint + " " + (value.error ?? ""));
  return value;
}

async function admin(sql, args) {
  const conn = await pool.connect();
  try {
    await conn.query("BEGIN; SET LOCAL ROLE sbkb_run_deletion_auth_admin");
    await conn.query(sql, args);
    await conn.query("COMMIT");
  } finally {
    await conn.query("ROLLBACK").catch(() => undefined);
    conn.release();
  }
}

async function invite(issuer, slot) {
  const enrollmentCode = secret();
  await admin("SELECT run_deletion_auth.invite($1,$2,$3,$4)", [
    issuer,
    slot,
    hash(enrollmentCode),
    generation,
  ]);
  return enrollmentCode;
}

async function pageSession() {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(origin + "/api/health");
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return page;
}

const post = (action, data, status = 200) =>
  http(prefix + action, data, status);
const tab1 = secret(),
  tab2 = secret();
function optionsFor(page, options, register = false) {
  return page.evaluate(
    async ({ options, register }) => {
      const credential = register
        ? await navigator.credentials.create({
            publicKey:
              PublicKeyCredential.parseCreationOptionsFromJSON(options),
          })
        : await navigator.credentials.get({
            publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
          });
      if (!(credential instanceof PublicKeyCredential))
        throw new Error("Virtual authenticator did not return a credential");
      return credential.toJSON();
    },
    { options, register },
  );
}
async function enrollment(page, issuerId, slot, tabProof) {
  const enrollmentCode = await invite(issuerId, slot);
  const data = { issuerId, tabProof, scope: "ENROLL", enrollmentCode };
  const start = await post("challenge", data);
  const response = await optionsFor(page, start.options, true);
  const registration = { tabProof, challengeId: start.challengeId, response };
  await post("verify", { ...registration, tabProof: secret() }, 403);
  assert.deepEqual(await post("verify", registration), { registered: true });
  await post("verify", registration, 403);
  await post("challenge", data, 403);
}

async function assertion(page, issuerId, intent, tabProof) {
  const challenge = await post("challenge", { ...intent, issuerId, tabProof });
  return {
    challengeId: challenge.challengeId,
    tabProof,
    response: await optionsFor(page, challenge.options),
  };
}
async function grant(page, issuerId, intent, tabProof) {
  const { exchangeId } = await post(
    "verify",
    await assertion(page, issuerId, intent, tabProof),
  );
  const { credential } = await post("exchange", { exchangeId, tabProof });
  return { ...intent, tabProof, credential };
}
const deleteIntent = (run) => ({
  scope: "DELETE",
  target: run.id,
  operationId: randomUUID(),
  name: run.name,
  reason: "created_by_mistake",
});

async function verifyBrowserAuthentication(target, expectedReceiptId) {
  const issuer = randomUUID();
  await admin("SELECT run_deletion_auth.provision($1,$2)", [
    issuer,
    ["LOOKUP"],
  ]);
  const bundle = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      lib: {
        entry: resolve(
          "../frontend/scripts/run-deletion-auth-client-fixture.ts",
        ),
        name: "RunDeletionAuthFixture",
        formats: ["iife"],
      },
    },
  });
  const chunks = (Array.isArray(bundle) ? bundle : [bundle]).flatMap(
    (result) => result.output ?? [],
  );
  const script = chunks.find((chunk) => chunk.type === "chunk")?.code;
  assert.ok(script, "Could not build the browser authentication fixture");
  const page = await pageSession();
  const intent = { scope: "LOOKUP", target };
  const exchangeUrl = origin + prefix + "exchange";
  const verifyUrl = origin + prefix + "verify";
  const logoutUrl = origin + prefix + "logout";

  async function loadClient() {
    await page.addScriptTag({ content: script });
    await page.evaluate(
      (value) => globalThis.RunDeletionAuthFixture.setAccessToken(value),
      researcher,
    );
  }

  async function authorize() {
    const response = page.waitForResponse(exchangeUrl);
    await page.evaluate(
      async ({ issuer, intent }) => {
        globalThis.lookupGrant =
          await globalThis.RunDeletionAuthFixture.authorizeRunDeletion(
            issuer,
            intent,
          );
      },
      { issuer, intent },
    );
    const exchange = await response;
    const { credential } = await exchange.json();
    const { tabProof } = exchange.request().postDataJSON();
    assert.equal(
      await page.evaluate(
        async () => (await globalThis.lookupGrant.perform("lookup")).receiptId,
      ),
      expectedReceiptId,
    );
    return { ...intent, credential, tabProof };
  }

  const clear = () =>
    page.evaluate(() => globalThis.RunDeletionAuthFixture.clearAccessToken());
  async function assertClosed() {
    assert.equal(
      await page.evaluate(() =>
        globalThis.RunDeletionAuthFixture.getAccessToken(),
      ),
      null,
    );
    assert.equal(
      await page.evaluate(() =>
        globalThis.lookupGrant.perform("lookup").then(
          () => "unexpected-grant",
          (error) => error.code,
        ),
      ),
      "run_delete_auth_denied",
    );
  }

  try {
    await loadClient();
    const enrollmentCode = await invite(issuer, "PRIMARY");
    assert.deepEqual(
      await page.evaluate(
        ({ issuer, enrollmentCode }) =>
          globalThis.RunDeletionAuthFixture.registerRunDeletionPasskey(
            issuer,
            enrollmentCode,
          ),
        { issuer, enrollmentCode },
      ),
      { registered: true },
    );

    const normal = await authorize();
    assert.equal(await clear(), "confirmed");
    await assertClosed();
    await post("lookup", normal, 403);

    for (const scenario of [
      "disconnect",
      "http-failure",
      "invalid-success",
      "response-lost",
    ]) {
      await loadClientAfterLogout();
      const previous = await authorize();
      await page.route(logoutUrl, async (route) => {
        if (scenario === "http-failure") {
          await route.fulfill({ status: 503 });
        } else if (scenario === "invalid-success") {
          await route.fulfill({ status: 200, json: { revoked: false } });
        } else {
          if (scenario === "response-lost") {
            const persisted = await route.fetch();
            assert.deepEqual(await persisted.json(), { revoked: true });
          }
          await route.abort("internetdisconnected");
        }
      });
      assert.equal(await clear(), "unconfirmed", scenario);
      await assertClosed();
      await page.unroute(logoutUrl);
      if (scenario === "response-lost") {
        await post("lookup", previous, 403);
      } else {
        assert.equal(
          (await post("lookup", previous)).receiptId,
          expectedReceiptId,
        );
        // Advance only this synthetic grant's expiry without changing browser clocks.
        assert.equal(
          (
            await pool.query(
              "UPDATE run_deletion_auth.bindings SET grant_expires_at=clock_timestamp() WHERE grant_digest=$1",
              [hash(previous.credential)],
            )
          ).rowCount,
          1,
        );
        await post("lookup", previous, 403);
      }
    }

    await loadClientAfterLogout();
    const serverVerified = Promise.withResolvers();
    const releaseResponse = Promise.withResolvers();
    await page.route(verifyUrl, async (route) => {
      try {
        const response = await route.fetch();
        serverVerified.resolve(await response.json());
        await releaseResponse.promise;
        await route.fulfill({ response }).catch(() => undefined);
      } catch (error) {
        serverVerified.reject(error);
      }
    });
    const verifyRequest = page.waitForRequest(verifyUrl);
    const pending = page.evaluate(
      ({ issuer, intent }) =>
        globalThis.RunDeletionAuthFixture.authorizeRunDeletion(
          issuer,
          intent,
        ).then(
          () => "unexpected-grant",
          () => "cancelled",
        ),
      { issuer, intent },
    );
    try {
      const { exchangeId } = await serverVerified.promise;
      const { tabProof } = (await verifyRequest).postDataJSON();
      assert.ok(exchangeId);
      const previousRevision = await page.evaluate(() =>
        globalThis.RunDeletionAuthFixture.getAuthenticationRevision(),
      );
      assert.equal(
        await page.evaluate(async () => {
          const api = globalThis.RunDeletionAuthFixture;
          const revoked = api.setAccessToken("synthetic-other-login");
          await api.setAccessToken(globalThis.originalMockToken);
          return revoked;
        }),
        "confirmed",
      );
      assert.equal(await pending, "cancelled");
      assert.equal(
        await page.evaluate(() =>
          globalThis.RunDeletionAuthFixture.getAuthenticationRevision(),
        ),
        previousRevision + 2,
      );
      await post("exchange", { exchangeId, tabProof }, 403);
    } finally {
      releaseResponse.resolve();
      await page.unroute(verifyUrl);
    }

    const beforeReload = await authorize();
    await page.reload();
    await page.addScriptTag({ content: script });
    assert.equal(
      await page.evaluate(() => typeof globalThis.lookupGrant),
      "undefined",
    );
    const afterReload = await authorize();
    assert.equal(beforeReload.tabProof === afterReload.tabProof, false);
    await post(
      "lookup",
      { ...beforeReload, tabProof: afterReload.tabProof },
      403,
    );
    assert.equal(await clear(), "confirmed");
    if (process.env.RUN_DELETION_CAPTURE === "1") {
      await page.screenshot({
        path: join(output, "passkey-client-logout.png"),
      });
    }
    log(
      "Browser logout: acknowledged revocation, disconnected/503/malformed/lost response, stale authorization, immediate relogin and reload passed",
    );
  } finally {
    await page.context().close();
  }

  async function loadClientAfterLogout() {
    await page.evaluate((value) => {
      globalThis.originalMockToken = value;
      return globalThis.RunDeletionAuthFixture.setAccessToken(value);
    }, researcher);
  }
}

try {
  const before = await prepareRunDeletionFixtures(mock, pool, async () => {
    await start();
    try {
      const materials = await publishRunDeletionMaterials(
        origin,
        researcher,
        pool,
      );
      async function create(name, runKind = "normal") {
        const input = {
          name,
          runKind,
          catalogVersionId: materials.material,
          plannedParticipants: 3,
        };
        const rec = await http(path, input, 201);
        return { id: rec.id, name, input, key: "unused-by-passkey-fixture" };
      }
      const manual = await create("TEST ONLY passkey pair");
      const rehearsal = await create("TEST ONLY rehearsal", "rehearsal");
      const peer = await create(manual.name);
      const active = await create("TEST ONLY passkey participant");
      const participant = await http(
        path + "/" + active.id + "/participants",
        { participantLabel: "TEST ONLY" },
        201,
      );
      assert.ok(participant.issuedCode);
      return {
        ...materials,
        manual,
        rehearsal,
        peer,
        active,
        learner: participant.issuedCode,
      };
    } finally {
      await stop();
    }
  });
  const stateBefore = await snapshotRunDeletionData(pool);
  const migratePasskeys = () =>
    runner({
      databaseUrl: mock,
      direction: "up",
      dir: resolve("migrations"),
      migrationsTable: "pgmigrations",
      singleTransaction: true,
      timestamp: true,
      count: 1791360000000,
      log: () => undefined,
    });
  await pool.query("CREATE SCHEMA run_deletion_auth");
  try {
    await assert.rejects(
      migratePasskeys(),
      /schema "run_deletion_auth" already exists/,
    );
    const {
      rows: [rollback],
    } = await pool.query(`
      SELECT NOT EXISTS (SELECT 1 FROM pg_roles
        WHERE rolname IN ('sbkb_run_deletion_auth_admin','sbkb_run_deletion_auth_api')) AS roles_rolled_back,
        NOT EXISTS (SELECT 1 FROM public.pgmigrations
        WHERE name='1791360000000_run_deletion_passkeys') AS migration_rolled_back
    `);
    assert.deepEqual(rollback, {
      roles_rolled_back: true,
      migration_rolled_back: true,
    });
    assert.deepEqual(await snapshotRunDeletionData(pool), stateBefore);
  } finally {
    await pool.query("DROP SCHEMA run_deletion_auth");
  }
  const migrations = await migratePasskeys();
  assert.deepEqual(
    migrations.map(({ name }) => name),
    ["1791360000000_run_deletion_passkeys"],
  );
  await verifyMockTestUrl(mock);
  assert.deepEqual(await snapshotRunDeletionData(pool), stateBefore);
  assert.equal(
    (await pool.query("SELECT enabled FROM run_deletion.control")).rows[0]
      .enabled,
    false,
  );
  await start();
  await post("challenge", {}, 404);
  await stop();
  assert.equal(
    runDeletionPasskeySettings({
      RUN_DELETION_PASSKEYS: "1",
      NODE_ENV: "production",
    }),
    null,
  );
  const phantom = "run_deletion_auth_wrong";
  await pool.query("CREATE SCHEMA " + phantom);
  try {
    await assert.rejects(verifyMockTestUrl(mock), {
      message: "unexpected_database_schema",
    });
  } finally {
    await pool.query("DROP SCHEMA " + phantom);
  }
  await pool.query(
    "GRANT UPDATE(scopes) ON run_deletion_auth.issuers TO sbkb_run_deletion_auth_api",
  );
  try {
    await assert.rejects(verifyMockTestUrl(mock), {
      message: "unexpected_run_deletion_auth_mock_contract",
    });
  } finally {
    await pool.query(
      "REVOKE UPDATE(scopes) ON run_deletion_auth.issuers FROM sbkb_run_deletion_auth_api",
    );
  }
  await verifyMockTestUrl(mock);
  const privileges = await pool.connect();
  try {
    await privileges.query("BEGIN; SET LOCAL ROLE sbkb_run_deletion_auth_api");
    await assert.rejects(
      privileges.query("DELETE FROM public.experiment_runs WHERE false"),
      { code: "42501" },
    );
    await privileges.query(
      "ROLLBACK; BEGIN; SET LOCAL ROLE sbkb_run_deletion_auth_api",
    );
    await assert.rejects(
      privileges.query("SELECT run_deletion_auth.provision(NULL,NULL)"),
      { code: "42501" },
    );
  } finally {
    await privileges.query("ROLLBACK");
    privileges.release();
  }
  log(
    "Populated migration, disabled product path, private ACL and ordinary-role denial passed",
  );

  await pool.query(
    "UPDATE run_deletion.control SET enabled=true,generation=$1",
    [generation],
  );
  const primary = randomUUID(),
    alternate = randomUUID();
  await admin("SELECT run_deletion_auth.provision($1,$2)", [
    primary,
    ["DELETE"],
  ]);
  await admin("SELECT run_deletion_auth.provision($1,$2)", [
    alternate,
    ["LOOKUP", "TERMINATE", "HISTORY"],
  ]);
  await start(true);
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || "chromium",
  });
  const page1 = await pageSession();
  const page2 = await pageSession();
  const backupPage = await pageSession();
  const unauthenticated = await fetch(origin + prefix + "challenge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(unauthenticated.status, 401);
  const malformed = await fetch(origin + prefix + "verify", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + researcher,
      Origin: origin,
      "Content-Type": "application/json",
    },
    body: '{"tabProof":"' + tab1 + '",',
  });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: "run_delete_invalid" });
  assert.ok(
    !apiError.includes(tab1),
    "Malformed input exposed the tab proof in API logs",
  );
  await http(prefix + "challenge", {}, 403, { token: before.learner });
  await http(prefix + "challenge", {}, 403, {
    requestOrigin: "http://127.0.0.1:" + port,
  });
  await post(
    "challenge",
    {
      issuerId: primary,
      tabProof: tab1,
      scope: "ENROLL",
      enrollmentCode: secret(),
    },
    403,
  );
  await enrollment(page1, primary, "PRIMARY", tab1);
  await enrollment(backupPage, primary, "BACKUP", tab1);
  await enrollment(page2, alternate, "PRIMARY", tab2);
  log(
    "Chromium UV enrollment, one-time independent enrollment and two authenticators passed",
  );

  const registered = await grant(
    page1,
    primary,
    deleteIntent(before.active),
    tab1,
  );
  assert.equal(
    (await post("preview", registered, 409)).error,
    "run_delete_has_registration",
  );
  const intent = deleteIntent(before.manual);
  await post(
    "challenge",
    { ...intent, issuerId: alternate, tabProof: tab2 },
    403,
  );
  const expired = await assertion(page1, primary, intent, tab1);
  await pool.query(
    "UPDATE run_deletion_auth.challenges SET expires_at=clock_timestamp() WHERE id=$1",
    [expired.challengeId],
  );
  await post("verify", expired, 403);
  const proof = await assertion(page1, primary, intent, tab1);
  await post("verify", { ...proof, tabProof: tab2 }, 403);
  const verified = await Promise.allSettled([
    post("verify", proof),
    post("verify", proof),
  ]);
  assert.equal(verified.filter((x) => x.status === "fulfilled").length, 1);
  assert.match(
    verified.find((x) => x.status === "rejected").reason.message,
    /403/,
  );
  const { exchangeId } = verified.find((x) => x.status === "fulfilled").value;
  await post("exchange", { exchangeId, tabProof: tab2 }, 403);
  const exchanged = await post("exchange", { exchangeId, tabProof: tab1 });
  await post("exchange", { exchangeId, tabProof: tab1 }, 403);
  const qualified = {
    ...intent,
    tabProof: tab1,
    credential: exchanged.credential,
  };
  await post("preview", { ...qualified, target: before.peer.id }, 403);
  await post("preview", { ...qualified, reason: "no_longer_needed" }, 403);
  await post("lookup", qualified, 403);
  const preview = await post("preview", qualified);
  const confirmable = { ...qualified, confirmation: preview.confirmation };
  const receipt = await post("reserve", confirmable);
  assert.equal(receipt.state, "PENDING");
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM experiment_runs WHERE id=$1",
        [before.manual.id],
      )
    ).rows[0].count,
    1,
  );
  const input = {
    ...confirmable,
    receiptId: receipt.receiptId,
    receiptGeneration: receipt.generation,
  };
  const repeated = await Promise.allSettled([
    post("confirm", input),
    post("confirm", input),
  ]);
  assert.equal(
    repeated.filter((result) => result.status === "fulfilled").length,
    1,
  );
  assert.equal(
    repeated.find((result) => result.status === "fulfilled").value.receiptId,
    receipt.receiptId,
  );
  assert.match(
    repeated.find((result) => result.status === "rejected").reason.message,
    /run_delete_pending/,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM experiment_run_audit WHERE action='DELETE' AND target_id=$1",
        [before.manual.id],
      )
    ).rows[0].count,
    1,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM experiment_runs WHERE id=$1",
        [before.peer.id],
      )
    ).rows[0].count,
    1,
  );
  log(
    "Expired/wrong tab, foreign target/purpose, atomic exchange, independent confirm and duplicate confirm passed",
  );

  const pendingIntent = deleteIntent(before.rehearsal);
  const pending = await grant(page1, primary, pendingIntent, tab1);
  const pendingPreview = await post("preview", pending);
  const pendingReceipt = await post("reserve", {
    ...pending,
    confirmation: pendingPreview.confirmation,
  });
  await stop();
  await start(true);
  await post(
    "confirm",
    {
      ...pending,
      confirmation: pendingPreview.confirmation,
      receiptId: pendingReceipt.receiptId,
      receiptGeneration: pendingReceipt.generation,
    },
    409,
  );
  const observation = await grant(
    page2,
    alternate,
    { scope: "LOOKUP", target: before.manual.id },
    tab2,
  );
  assert.equal(
    (await post("lookup", observation)).receiptId,
    receipt.receiptId,
  );
  const termination = {
    scope: "TERMINATE",
    target: before.rehearsal.id,
    operationId: pendingReceipt.operationId,
    receiptId: pendingReceipt.receiptId,
    receiptGeneration: pendingReceipt.generation,
  };
  await post("terminate", { ...observation, ...termination }, 403);
  const terminator = await grant(page2, alternate, termination, tab2);
  assert.equal((await post("terminate", terminator)).state, "TERMINATED");
  const history = await grant(page2, alternate, { scope: "HISTORY" }, tab2);
  assert.ok(
    (await post("history", history)).some(
      (row) => row.run_id === before.manual.id,
    ),
  );
  log(
    "Restart, recovered response, separate LOOKUP/TERMINATE/HISTORY and pending receipt passed",
  );

  const last = deleteIntent(before.peer);
  const primaryRef = (
    await pool.query(
      "SELECT id FROM run_deletion_auth.keys WHERE issuer_id=$1 AND slot='PRIMARY'",
      [primary],
    )
  ).rows[0].id;
  const oldCredentials = await grant(page1, primary, last, tab1);
  // Disable whichever device signed this specific grant, then prove the other can still authenticate.
  const ref = (
    await pool.query(
      "SELECT key_id FROM run_deletion_auth.bindings WHERE grant_digest=$1",
      [hash(oldCredentials.credential)],
    )
  ).rows[0].key_id;
  assert.ok(primaryRef && ref);
  await admin("SELECT run_deletion_auth.disable($1,$2)", [primary, ref]);
  await post("preview", oldCredentials, 403);
  const secondKey = await grant(backupPage, primary, last, tab1);
  await post("preview", secondKey);
  await pool.query(
    "UPDATE run_deletion_auth.bindings SET grant_expires_at=clock_timestamp() WHERE grant_digest=$1",
    [hash(secondKey.credential)],
  );
  await post("preview", secondKey, 403);
  const beforeLogout = await grant(backupPage, primary, last, tab1);
  assert.deepEqual(await post("logout", { tabProof: tab1 }), { revoked: true });
  await post("preview", beforeLogout, 403);
  await post("challenge", { ...last, issuerId: primary, tabProof: tab1 }, 403);
  const freshTab = secret();
  const beforeStop = await grant(backupPage, primary, last, freshTab);
  const stoppingPreview = await post("preview", beforeStop);
  const stoppingDecision = {
    ...beforeStop,
    confirmation: stoppingPreview.confirmation,
  };
  const stoppingReceipt = await post("reserve", stoppingDecision);
  // Observe the real blocker and the committed revocation on a separate
  // connection. Never give a failed HTTP assertion precedence over setup.
  const evidence = async (reader) => (await reader.query(
    `SELECT i.stopped_at IS NOT NULL AS stopped,
       a.revoked_at IS NOT NULL AS revoked, t.state AS attempt,
       EXISTS(SELECT FROM experiment_runs WHERE id=t.run_id) AS present,
       (SELECT count(*)::int FROM run_deletion_auth.audit
         WHERE issuer_id=i.id AND action='STOP' AND outcome='SUCCESS') AS stops,
       (SELECT count(*)::int FROM run_deletion.receipts
         WHERE attempt_id=t.id OR run_id=t.run_id) AS receipts,
       (SELECT count(*)::int FROM experiment_run_audit
         WHERE target_id=t.run_id AND action='DELETE' AND outcome='SUCCESS') AS deletions
     FROM run_deletion.attempts t
     JOIN run_deletion.grants g ON g.id=t.grant_id
     JOIN run_deletion.approvals a ON a.id=g.approval_id
     JOIN run_deletion_auth.issuers i ON i.id=a.issuer_id
     WHERE t.id=$1 AND t.run_id=$2 AND i.id=$3`,
    [stoppingReceipt.receiptId, before.peer.id, primary],
  )).rows[0];
  const initialState = {
    stopped: false, revoked: false, attempt: "PENDING", present: true,
    stops: 0, receipts: 0, deletions: 0,
  };
  const stopped = { ...initialState, stopped: true, revoked: true, stops: 1 };
  const baseline = await snapshotRunDeletionData(pool);
  assert.deepEqual(await evidence(pool), initialState);
  const failures = [];
  const started = performance.now();
  const record = (phase, details = {}) =>
    log("Issuer stop " + JSON.stringify({
      phase, ms: Math.round(performance.now() - started), ...details,
    }));
  const lock = await pool.connect();
  let observer;
  let confirmation;
  try {
    observer = await pool.connect();
    await lock.query("BEGIN");
    const held = await lock.query(
      "SELECT pg_backend_pid() AS pid FROM experiment_runs WHERE id=$1 FOR UPDATE",
      [before.peer.id],
    );
    assert.equal(held.rowCount, 1);
    record("locked");
    confirmation = post(
      "confirm",
      {
        ...stoppingDecision,
        receiptId: stoppingReceipt.receiptId,
        receiptGeneration: stoppingReceipt.generation,
      },
      403,
    ).then(
      (value) => ({ value, ms: Math.round(performance.now() - started) }),
      (error) => ({ error, ms: Math.round(performance.now() - started) }),
    );
    let polls = 0;
    let waiting = false;
    try {
      const until = performance.now() + 2000;
      while (performance.now() < until) {
        polls++;
        const state = await observer.query(
          `SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
            AND query LIKE 'SELECT run_deletion.confirm(%' AND wait_event_type='Lock'
            AND state='active' AND $1::int=ANY(pg_blocking_pids(pid))`,
          [held.rows[0].pid],
        );
        if (state.rowCount) {
          waiting = true;
          break;
        }
        await delay(25);
      }
    } catch (error) {
      failures.push(error);
    }
    record("observe", { polls, waiting });
    // A missed observation must fail the test. Still revoke the synthetic
    // grant before releasing the row, even when this prerequisite failed.
    if (!waiting) failures.push(new Error(
      "Deletion must reach the row lock before the issuer is stopped",
    ));
    await admin("SELECT run_deletion_auth.disable($1,NULL)", [primary]);
    const committed = await evidence(observer);
    record("committed", committed);
    assert.deepEqual(committed, stopped);
  } catch (error) {
    failures.push(error);
  } finally {
    let discard = true;
    try {
      await lock.query("ROLLBACK");
      discard = false;
    } catch (error) {
      failures.push(error);
    }
    for (const client of [lock, observer]) {
      try {
        client?.release(discard);
      } catch (error) {
        failures.push(error);
      }
    }
    record("unlocked", { rollback: !discard });
  }
  if (confirmation) {
    const result = await confirmation;
    record("response", {
      settledMs: result.ms,
      status: result.error ? result.error.actual ?? null : 403,
      code: result.value?.error,
    });
    try {
      if (result.error) throw result.error;
      assert.equal(result.value?.error, "run_delete_permission_required");
    } catch (error) {
      failures.push(error);
    }
  }
  try {
    const after = await evidence(pool);
    record("after", after);
    assert.deepEqual(after, stopped);
  } catch (error) {
    failures.push(error);
  }
  try {
    const observed = await snapshotRunDeletionData(pool);
    record("snapshot", {
      tables: Object.keys(observed.data).length,
      before: hash(JSON.stringify(baseline)),
      after: hash(JSON.stringify(observed)),
    });
    assert.deepEqual(observed, baseline);
  } catch (error) {
    failures.push(error);
  }
  if (failures.length) throw new AggregateError(failures, "Issuer stop race failed");
  await post("preview", beforeStop, 403);
  await post(
    "challenge",
    { ...last, issuerId: primary, tabProof: freshTab },
    403,
  );
  generation = randomUUID();
  await pool.query(
    "UPDATE run_deletion.control SET enabled=false,generation=$1",
    [generation],
  );
  await post("lookup", observation, 503);
  await stop();
  await start(true);
  await post("lookup", observation, 403);
  const recovered = await grant(
    page2,
    alternate,
    { scope: "LOOKUP", target: before.manual.id },
    secret(),
  );
  assert.equal((await post("lookup", recovered)).receiptId, receipt.receiptId);
  await verifyBrowserAuthentication(before.manual.id, receipt.receiptId);
  const audit = JSON.stringify(
    (await pool.query("SELECT * FROM run_deletion_auth.audit")).rows,
  );
  for (const privateData of [
    researcher,
    tab1,
    tab2,
    recovered.credential,
    oldCredentials.credential,
  ])
    assert.ok(
      !audit.includes(privateData),
      "Audit contained authorization material",
    );
  const guard = await pool.connect();
  try {
    await assert.rejects(requireDisposableRunDeletionState(guard), {
      message: "mock_reset_run_deletion_evidence",
    });
  } finally {
    guard.release();
  }
  log(
    "Backup key, revocation, expiration, logout, account stop, recovery generation and audit passed",
  );

  const productionSettings = {
    NODE_ENV: "production",
    RUN_DELETION_PASSKEYS: "1",
    RUN_DELETION_PASSKEY_MODE: "production",
    RUN_DELETION_PASSKEY_ORIGIN: "https://research.example.test",
    RUN_DELETION_PASSKEY_RP_ID: "research.example.test",
    RUN_DELETION_GENERATION: generation,
    DATABASE_URL: "postgres://app@db.example.test/synthetic",
    RUN_DELETION_PASSKEY_DATABASE_URL: "postgres://scoped@db.example.test/synthetic",
    RUN_DELETION_INITIAL_ISSUER_ID: alternate,
    RUN_DELETION_RECOVERY_OFFICER_ID: randomUUID(),
  };
  assert.equal(runDeletionPasskeySettings(productionSettings)?.initialIssuer, alternate);
  const same = { ...productionSettings, RUN_DELETION_RECOVERY_OFFICER_ID: alternate };
  assert.equal(runDeletionPasskeySettings(same), null);
  const solo = { ...same, RUN_DELETION_ADMINISTRATION: "single" };
  assert.equal(runDeletionPasskeySettings(solo), null);
  solo.RUN_DELETION_SINGLE_RECOVERY = "external-admin";
  assert.equal(runDeletionPasskeySettings(solo)?.initialIssuer, alternate);
  assert.equal(runDeletionPasskeySettings({
    ...solo, RUN_DELETION_RECOVERY_OFFICER_ID: randomUUID(),
  }), null);

  const issued = randomUUID();
  await admin("SELECT run_deletion_auth.provision($1,$2)", [issued, ["HISTORY"]]);
  const recoveryPrimary = await pageSession();
  const recoveryBackup = await pageSession();
  await enrollment(recoveryPrimary, issued, "PRIMARY", secret());
  await enrollment(recoveryBackup, issued, "BACKUP", secret());
  const keyRows = await pool.query("SELECT id,slot FROM run_deletion_auth.keys WHERE issuer_id=$1 AND revoked_at IS NULL", [issued]);
  const lostKey = keyRows.rows.find(({ slot }) => slot === "PRIMARY").id;
  const keepKey = keyRows.rows.find(({ slot }) => slot === "BACKUP").id;
  const beforeRecovery = await snapshotRunDeletionData(pool);
  const replacementCode = secret();
  const argumentsForReplacement = { issuer: issued, generation, lostKey, permitDigest: hash(replacementCode) };

  const recoveryLogin = "mock_recovery_" + randomBytes(4).toString("hex");
  const recoveryPassword = secret();
  const recoveryUrl = new URL(mock);
  recoveryUrl.username = recoveryLogin;
  recoveryUrl.password = recoveryPassword;
  await pool.query(`CREATE ROLE ${recoveryLogin} LOGIN PASSWORD '${recoveryPassword}'`);
  const operator = new Pool({ connectionString: recoveryUrl.toString() });
  const apiOnly = new Pool({ connectionString: mock, options: "-c role=sbkb_run_deletion_auth_api" });
  const recoveredCode = secret();
  let next;
  try {
    await assert.rejects(recoverIssuer(apiOnly, argumentsForReplacement), { code: "42501" });
    await pool.query(`GRANT sbkb_run_deletion_auth_admin TO ${recoveryLogin};
      GRANT USAGE ON SCHEMA run_deletion TO ${recoveryLogin};
      GRANT SELECT(singleton,generation), UPDATE(generation,enabled)
        ON run_deletion.control TO ${recoveryLogin}`);
    assert.equal((await recoverIssuer(operator, argumentsForReplacement)).slot, "PRIMARY");
    await post("history", await grant(recoveryBackup, issued, { scope: "HISTORY" }, secret()));
    await assert.rejects(recoverIssuer(operator, argumentsForReplacement), /replacement_requires_remaining_key/);
    await assert.rejects(recoverIssuer(operator, {
      ...argumentsForReplacement, lostKey: keepKey,
    }), /replacement_requires_remaining_key/);
    const enrolledReplacement = await pageSession();
    const tabProof = secret();
    const replacementChallenge = await post("challenge", {
      issuerId: issued, scope: "ENROLL", enrollmentCode: replacementCode, tabProof,
    });
    assert.deepEqual(await post("verify", {
      challengeId: replacementChallenge.challengeId,
      tabProof,
      response: await optionsFor(enrolledReplacement, replacementChallenge.options, true),
    }), { registered: true });

    const args = { issuer: issued, generation, permitDigest: hash(secret()) };
    // An already-used digest forces a failure after rotation/stop/provision.
    await assert.rejects(recoverIssuer(operator, { ...args, permitDigest: hash(replacementCode) }), { code: "23505" });
    assert.equal((await pool.query("SELECT generation FROM run_deletion.control")).rows[0].generation, generation);
    assert.equal((await pool.query("SELECT stopped_at FROM run_deletion_auth.issuers WHERE id=$1", [issued])).rows[0].stopped_at, null);

    const requests = await Promise.allSettled([
      recoverIssuer(operator, { ...args, permitDigest: hash(recoveredCode) }),
      recoverIssuer(operator, { ...args, permitDigest: hash(recoveredCode) }),
    ]);
    const successes = requests.filter((r) => r.status === "fulfilled");
    assert.equal(successes.length, 1);
    assert.match(requests.find((r) => r.status === "rejected").reason.message, /stale_recovery_request/);
    next = successes[0].value;
    assert.equal((await pool.query("SELECT enabled FROM run_deletion.control")).rows[0].enabled, false);
    await post("challenge", { issuerId: issued, scope: "HISTORY", tabProof: secret() }, 503);
    const actions = await pool.query(
      "SELECT action FROM run_deletion_auth.audit WHERE admin_role=$1 ORDER BY timestamp",
      [recoveryLogin],
    );
    assert.deepEqual(actions.rows.map(({ action }) => action), ["REVOKE_KEY", "INVITE", "STOP", "PROVISION", "INVITE"]);
    assert.deepEqual(await snapshotRunDeletionData(pool), beforeRecovery);
  } finally {
    await apiOnly.end();
    await operator.end();
    await pool.query(`DROP OWNED BY ${recoveryLogin}; DROP ROLE ${recoveryLogin}`);
  }
  generation = next.generation;
  await stop();
  await start(true);
  await post("challenge", { issuerId: issued, scope: "HISTORY", tabProof: secret() }, 403);
  const newPage = await pageSession();
  const newTab = secret();
  const challenge = await post("challenge", {
    issuerId: next.issuer, scope: "ENROLL", tabProof: newTab, enrollmentCode: recoveredCode,
  });
  await post("verify", {
    challengeId: challenge.challengeId, tabProof: newTab,
    response: await optionsFor(newPage, challenge.options, true),
  });
  await post("challenge", { issuerId: next.issuer, scope: "ENROLL", tabProof: newTab, enrollmentCode: recoveredCode }, 403);
  await post("history", await grant(newPage, next.issuer, { scope: "HISTORY" }, newTab));
  log("Solo mode opt-in, external least-privilege recovery, rollback, replay denial and research data preservation passed");

  if (process.argv.includes("--ui")) {
    await browser.close();
    browser = undefined;
    const { verifyRunDeletionUi } = await import("./run-deletion-ui-checks.mjs");
    await verifyRunDeletionUi({
      pool, output, researcher, before, origin, start, stop, http, admin, invite,
    });
  }

  await writeFile(
    join(output, "passkey-results.json"),
    JSON.stringify({ result: "PASS", reports }, null, 2) + "\n",
    { flag: "wx" },
  );
} finally {
  await browser?.close();
  await stop();
  await pool.end();
}
