// Synthetic-only storage and binding checks, no browser or server.
import assert from "node:assert/strict";
import {
  bindExperimentClient,
  registerExperimentClientOwner,
  releaseExperimentClientOwner,
} from "../src/auth-client";
import {
  capturePracticeSkipScope,
  isPracticeSkipScopeCurrent,
  practiceSkipStorageProblem,
} from "../src/practice-skip";
import {
  createInitialSbPracticeProgress,
  writePracticeRecord,
} from "../src/practice-progress";
import { requestDigest } from "../src/client-identity";
const data = new Map<string, string>();
let failRead = false,
  failWrite = false,
  online = true;
const storage = {
  getItem(key: string) {
    if (failRead) throw Error("synthetic read failure");
    return data.get(key) ?? null;
  },
  setItem(key: string, value: string) {
    if (failWrite) throw Error("synthetic write failure");
    data.set(key, value);
  },
  removeItem(key: string) {
    data.delete(key);
  },
};
Object.defineProperty(globalThis, "sessionStorage", {
  configurable: true,
  value: storage,
});
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    get onLine() {
      return online;
    },
  },
});
const token = "TEST_ONLY_29B_STATE_TOKEN_0123456789";
const session = "00000000-0000-4000-8000-000000000101";
storage.setItem("stage1-access-token", token);
assert.equal(capturePracticeSkipScope(session), null);
const owner = registerExperimentClientOwner(session);
bindExperimentClient(
  { secret: "synthetic", generation: 1, clientId: "test-client" },
  owner,
);
const scope = capturePracticeSkipScope(session);
assert.ok(scope);
assert.equal(isPracticeSkipScopeCurrent(scope, session), true);
assert.equal(isPracticeSkipScopeCurrent(scope, "other-session"), false);
const sb = createInitialSbPracticeProgress();
assert.ok(writePracticeRecord(session, "PRIOR", sb));
const snapshot = () => [...data.entries()].sort();
const before = snapshot();
assert.equal(practiceSkipStorageProblem(session), null);
assert.deepEqual(snapshot(), before, "probe must preserve all existing keys");
const complete =
  "sbkb-practice-complete-v1:" + session + ":" + requestDigest(token);
storage.setItem(complete, "invalid");
assert.match(practiceSkipStorageProblem(session) ?? "", /完了情報/);
storage.removeItem(complete);
const key =
  "sbkb-practice-progress-v1:" +
  session +
  ":" +
  requestDigest(token) +
  ":PRIOR";
const good = storage.getItem(key)!;
storage.setItem(key, "{invalid");
assert.match(practiceSkipStorageProblem(session) ?? "", /練習内容/);
assert.equal(storage.getItem(key), "{invalid");
storage.setItem(key, good);
failRead = true;
assert.ok(practiceSkipStorageProblem(session));
assert.equal(capturePracticeSkipScope(session), null);
failRead = false;
failWrite = true;
assert.ok(practiceSkipStorageProblem(session));
failWrite = false;
assert.deepEqual(snapshot(), before);
online = false;
assert.equal(isPracticeSkipScopeCurrent(scope, session), false);
online = true;
storage.setItem("stage1-access-token", "TEST_ONLY_OTHER_TOKEN_012345678901234");
assert.equal(isPracticeSkipScopeCurrent(scope, session), false);
storage.setItem("stage1-access-token", token);
bindExperimentClient(
  { secret: "new", generation: 2, clientId: "test-client-new" },
  owner,
);
assert.equal(isPracticeSkipScopeCurrent(scope, session), false);
const next = capturePracticeSkipScope(session);
assert.ok(next);
releaseExperimentClientOwner(owner);
assert.equal(isPracticeSkipScopeCurrent(next, session), false);
console.log("Practice skip scope/storage synthetic checks PASS");
