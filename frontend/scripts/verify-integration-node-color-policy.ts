import assert from "node:assert/strict";
import { usesKbOriginColor } from "../src/integration-node-color";

for (const type of ["INTEGRATION", "PRIOR", "KB", "GOAL", undefined]) {
  for (const mode of ["by_origin", "uniform", null, undefined] as const) {
    for (const origin of [true, false, undefined]) {
      assert.equal(
        usesKbOriginColor(type, mode, origin),
        type === "INTEGRATION" && mode === "by_origin" && origin === true,
      );
    }
  }
}
console.log("Node color policy: 60 conditions PASS");
