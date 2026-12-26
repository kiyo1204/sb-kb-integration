import React from "react";
import { createRoot } from "react-dom/client";
import TutorialPage from "../../src/TutorialPage";
import { requestDigest } from "../../src/client-identity";
import {
  createInitialSbPracticeProgress,
  isValidSbPracticeProgress,
  isValidKitPracticeProgress,
  createInitialKitPracticeProgress,
  photosynthesisKitConcepts,
  photosynthesisKitLinks,
} from "../../src/practice-progress";
import "../../src/style.css";
import "../../src/design-system.css";
import "../../src/rehearsal-ui.css";
import "../../src/researcher-ui.css";
import "../../src/r05-analysis-ui.css";
import "../../src/learner-non-map.css";
import "../../src/typography-readability.css";
import "../../src/learner-commands.css";
import "../../src/map-board.css";
const sid = "item30-synthetic-practice";
const token = "TEST_ONLY_ITEM30_BROWSER";
sessionStorage.setItem("stage1-access-token", token);
const sb = createInitialSbPracticeProgress();
sb.completedTasks = [
  "concept.add",
  "concept.rename",
  "concept.move",
  "link.add",
  "link.reconnect",
  "element.delete",
];
const kb = createInitialKitPracticeProgress();
const kind = new URLSearchParams(location.search).get("state") || "mixed";
const complete = kind !== "empty";
if (complete)
  kb.placedConcepts = photosynthesisKitConcepts.map((p, i) => ({
    kitConceptItemId: p.kitConceptItemId,
    concept: {
      id: "practice-c" + i,
      label: p.label,
      positionX: 70 + 250 * i,
      positionY: 75 + (i === 1 ? 120 : 0),
      createdAt: "",
      updatedAt: "",
    },
  }));
const pairs =
  kind === "correct"
    ? [
        [0, 1],
        [1, 2],
      ]
    : kind === "wrong"
      ? [
          [1, 0],
          [2, 1],
        ]
      : kind === "partial"
        ? [[0, 1]]
        : kind === "mixed"
          ? [
              [0, 1],
              [2, 1],
            ]
          : (kind === "source" || kind === "ambiguous") ? [[0, 2]] : kind === "target" ? [[2, 1]] : kind === "unrelated" ? [[2, 0]] : [];
kb.placedLinks = pairs.map(([a, b], i) => ({
  kitLinkItemId: photosynthesisKitLinks[i].kitLinkItemId,
  link: {
    id: "practice-l" + i,
    mapId: "tutorial-photosynthesis-kb",
    label: photosynthesisKitLinks[i].label,
    sourceConceptId: "practice-c" + a,
    targetConceptId: "practice-c" + b,
    labelPositionX: 230 + i * 250,
    labelPositionY: 135,
  },
}));
if (kb.placedConcepts.length === 3 && kb.placedLinks.length === 2) {
  kb.completedTasks = ["kit.place"];
}
// Reject invalid fixtures before mounting the full-screen practice.
if (!isValidSbPracticeProgress(sb) || !isValidKitPracticeProgress(kb)) {
  throw new Error("Invalid synthetic KB practice progress");
}
const save = (step: string, value: unknown) =>
  sessionStorage.setItem(
    "sbkb-practice-progress-v1:" +
      sid +
      ":" +
      requestDigest(token) +
      ":" +
      step,
    JSON.stringify({ version: 1, sessionId: sid, step, value }),
  );
save("PRIOR", sb);
save("KB", kb);
save("navigation", { mode: "KB" });
createRoot(document.getElementById("root")!).render(
  <TutorialPage returnHref="/" practiceSessionId={sid} />,
);
