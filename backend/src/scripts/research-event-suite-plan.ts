import { resolve } from "node:path";
import assert from "node:assert/strict";

type SuiteGroup = "all" | "group-a" | "group-b";
type UnitGroup = Exclude<SuiteGroup, "all">;
type ApiMode = "none" | "shared" | "preview";
type SuiteTest = Readonly<{
  name: string;
  frontend?: true;
  browser?: true;
  separateSynthetic?: true;
}>;
type Phase = Readonly<{
  group: UnitGroup;
  api: ApiMode;
  tests: readonly SuiteTest[];
}>;

const backend = (name: string): SuiteTest => ({ name });
const browser = (name: string, separateSynthetic?: true): SuiteTest => ({
  name,
  frontend: true,
  browser: true,
  separateSynthetic,
});

// A phase is an existing ordered API lifetime. Explicit group assignment is
// required when adding a phase. Update the CI count assertion deliberately
// when registering a new test. The two separate synthetic checks are local
// suite options and continue to run in their existing required CI job.
const phases: readonly Phase[] = [
  {
    group: "group-a", api: "shared",
    tests: [backend("test:tutorial-kit-practice-api")],
  },
  {
    group: "group-a", api: "none",
    tests: [
      backend("test:experiment-flow-config"),
      backend("test:test-target-guards"),
      backend("test:legacy-creation-disabled"),
      backend("test:event-catalog"),
      backend("test:research-event-schema"),
      backend("test:undo-redo:unit"),
      backend("test:merge-release"),
      backend("test:five-flow-features"),
      backend("test:map-mixed-history"),
      backend("test:research-events"),
      backend("test:event-export-samples"),
      backend("test:event-export"),
      backend("test:data-management"),
      backend("test:research-note-safety"),
    ],
  },
  {
    group: "group-a", api: "shared",
    tests: [
      backend("test:stage1:integration"),
      backend("test:session-flow-survey"),
      backend("test:session-cleanup"),
      backend("test:five-flow-composite"),
      backend("test:five-flow-feature-maps"),
      backend("test:goal-map-transfer"),
      backend("test:map-api-v2"),
      backend("test:map-failure-retry"),
      backend("test:parent-followup"),
      backend("test:map-auto-submit-v2"),
      backend("test:learning-activity-events"),
      backend("test:assessment-events"),
      backend("test:server-audit"),
      backend("test:audit-routing"),
      backend("test:integrated-streams"),
      backend("test:integration-invariants"),
      backend("test:safe-server-error"),
    ],
  },
  // Recovery tests own and restart their server.
  { group: "group-a", api: "none", tests: [backend("test:server-recovery")] },
  { group: "group-a", api: "shared", tests: [backend("test:autosubmit-deadlock")] },
  {
    group: "group-a", api: "none",
    tests: [
      backend("test:delivery-reliability"),
      backend("test:observation-origin"),
      backend("test:observation-receipt-lookup"),
      backend("test:event-scale"),
    ],
  },
  {
    group: "group-a", api: "shared",
    tests: [
      browser("test:stage1-analysis-layout-browser"),
      browser("test:link-position-browser"),
      browser("test:goal-map-editor-browser"),
      browser("test:link-line-alignment-browser"),
      browser("test:session-flow-survey-browser"),
      browser("test:five-flow-feedback-browser"),
      browser("test:five-flow-features-browser"),
      browser("test:undo-role-browser"),
      browser("test:delivery-browser"),
      browser("test:observation-context-browser"),
    ],
  },
  {
    group: "group-a", api: "shared",
    tests: [
      backend("test:experiment-foundation"),
      backend("test:material-catalog"),
      browser("test:material-catalog-browser"),
      backend("test:run-management"),
    ],
  },
  // The browser scenario needs the synthetic start/end API to prepare ended runs.
  { group: "group-a", api: "preview", tests: [browser("test:run-management-browser")] },
  {
    group: "group-a", api: "shared",
    tests: [
      backend("test:r05-execution"),
      backend("test:participant-access"),
      backend("test:experiment-withdrawal-acceptance"),
      browser("test:participant-access-browser"),
      browser("test:r08-progress-display-browser"),
      browser("test:rehearsal-ui-browser", true),
      browser("test:learner-layout-browser", true),
      browser("test:researcher-ui-layout-browser"),
      browser("test:r05-analysis-ui-browser"),
    ],
  },
  { group: "group-a", api: "preview", tests: [backend("test:run-visibility")] },
  // Both the preview learner test and the enabled/research variants create
  // their own API and fixtures. Independent execution remains a 32C-2 gate.
  { group: "group-a", api: "none", tests: [backend("test:experiment-learner")] },
  {
    group: "group-b", api: "none",
    tests: [
      backend("test:experiment-enablement"),
      backend("test:link-expected-connection"),
      browser("test:link-reconnection-browser"),
      { name: "test:link-direction-api", browser: true },
      backend("test:experiment-research"),
      backend("test:research-workbook"),
      backend("test:readable-operation-workbook"),
      backend("test:r05-storage"),
    ],
  },
];

export function suiteGroup(value: string | undefined): SuiteGroup {
  if (value === undefined) return "all";
  assert.ok(value === "all" || value === "group-a" || value === "group-b",
    "Unknown RESEARCH_SUITE_GROUP");
  return value;
}

function validateDefinition() {
  const names = new Set<string>();
  const counts = { "group-a": 0, "group-b": 0 };
  let secondaryStarted = false;
  for (const phase of phases) {
    assert.ok(phase.group === "group-a" || phase.group === "group-b", "Unassigned suite phase");
    assert.ok(phase.tests.length > 0, "Empty suite phase");
    assert.ok(!secondaryStarted || phase.group === "group-b", "Suite groups must preserve order");
    if (phase.group === "group-b") secondaryStarted = true;
    for (const test of phase.tests) {
      assert.ok(test.name.startsWith("test:") && !names.has(test.name), "Duplicate or invalid suite test");
      assert.ok(!test.frontend || test.browser, "Frontend test must be browser-gated");
      assert.ok(!test.separateSynthetic || test.browser, "Synthetic test must be browser-gated");
      names.add(test.name);
      if (!test.separateSynthetic) counts[phase.group]++;
    }
  }
  assert.deepEqual(counts, { "group-a": 62, "group-b": 8 }, "Review CI group allocation/counts");
}

export function planResearchSuite(env: NodeJS.ProcessEnv) {
  validateDefinition();
  const group = suiteGroup(env.RESEARCH_SUITE_GROUP);
  const selected = (env.RESEARCH_SUITE_ONLY ?? "").split(",").filter(Boolean);
  assert.equal(new Set(selected).size, selected.length, "Duplicate selected verification");
  const browserChecks = env.RESEARCH_BROWSER_CHECKS === "1";
  const skipSynthetic = env.RESEARCH_SUITE_SKIP_SYNTHETIC_BROWSER === "1";
  if (group !== "all") {
    assert.ok(browserChecks && skipSynthetic, "CI groups require full real-browser checks and separate synthetic job");
    assert.equal(selected.length, 0, "Groups cannot be combined with RESEARCH_SUITE_ONLY");
  }
  if (env.GITHUB_ACTIONS) {
    assert.equal(selected.length, 0, "CI must not filter research suite tests");
  }
  const enabled = phases
    .filter(phase => group === "all" || phase.group === group)
    .map(phase => ({
      ...phase,
      tests: phase.tests.filter(test =>
        (!test.browser || browserChecks) &&
        (!test.separateSynthetic || !skipSynthetic)),
    }));
  const enabledNames = enabled.flatMap(phase => phase.tests.map(test => test.name));
  assert.ok(selected.every(name => enabledNames.includes(name)), "Unknown or disabled selected verification");
  const plan = enabled
    .map(phase => ({
      ...phase,
      tests: phase.tests.filter(test => !selected.length || selected.includes(test.name)),
    }))
    .filter(phase => phase.tests.length > 0);
  const expected = plan.flatMap(phase => phase.tests.map(test => test.name));
  assert.ok(expected.length > 0, "Empty research suite selection");
  if (group !== "all") assert.equal(expected.length, group === "group-a" ? 62 : 8);
  return { group, phases: plan, expected };
}

export type SuiteExecutionTest = SuiteTest;
export function suiteCommand(test: SuiteTest, backendDirectory: string, node: string, npm: string) {
  return { file: node, args: [npm, "run", test.name],
    cwd: test.frontend ? resolve(backendDirectory, "../frontend") : backendDirectory };
}

export async function executeResearchSuite(
  plan: ReturnType<typeof planResearchSuite>,
  actions: {
    start(mode: "shared" | "preview"): Promise<void>;
    stop(): Promise<void>;
    run(test: SuiteTest): Promise<void>;
  },
) {
  for (const phase of plan.phases) {
    try {
      if (phase.api !== "none") await actions.start(phase.api);
      for (const test of phase.tests) await actions.run(test);
    } finally {
      if (phase.api !== "none") await actions.stop();
    }
  }
}