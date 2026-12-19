import assert from "node:assert/strict";
import { researchCodeLabel, researchCodeLabels, researchDateTime } from "../src/research-display-labels";

assert.equal(researchCodeLabel("EVENT", researchCodeLabels.history), "新イベント（EVENT）");
assert.equal(researchCodeLabel("LEGACY", researchCodeLabels.history), "旧操作ログ（LEGACY）");
assert.equal(researchCodeLabel("UNKNOWN", researchCodeLabels.outcome), "不明（UNKNOWN）");
assert.equal(researchCodeLabel("UNRECORDED", researchCodeLabels.outcome), "未記録（UNRECORDED）");
assert.equal(researchCodeLabel("FUTURE_VALUE", researchCodeLabels.outcome), "未対応の値（FUTURE_VALUE）");
assert.equal(researchCodeLabel("__proto__", researchCodeLabels.outcome), "未対応の値（__proto__）");
assert.equal(researchDateTime(null), "記録なし");
assert.equal(researchDateTime("invalid"), "日時を確認できません");
assert.equal(researchDateTime("2026-01-01T00:00:00Z"), "2026/01/01 09:00:00");
console.log("Research display labels: 9 checks PASS");
