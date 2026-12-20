import assert from "node:assert/strict";
import { usesKbOriginColor, usesMergedConceptColor } from "../src/integration-node-color";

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

for (const type of ["INTEGRATION", "PRIOR", "KB", "GOAL", undefined]) {
  for (const mode of ["by_origin", "uniform", null, undefined] as const) {
    for (const merged of [true, false, undefined]) {
      assert.equal(usesMergedConceptColor(type, mode, merged),
        type === "INTEGRATION" && mode === "by_origin" && merged === true);
    }
  }
}
console.log("Current merge result color policy: 60 additional conditions PASS");
