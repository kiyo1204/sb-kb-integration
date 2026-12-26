import assert from "node:assert/strict";
import { isLearnerCommandShortcut } from "../src/learner-command-shortcut.ts";

const base = {
  key: "k", code: "KeyK", ctrlKey: true, altKey: true, shiftKey: false, metaKey: false,
  repeat: false, isComposing: false, keyCode: 75,
  getModifierState: (_key: string) => false,
};
type ShortcutEvent = Parameters<typeof isLearnerCommandShortcut>[0];

assert.equal(isLearnerCommandShortcut(base), true);
assert.equal(isLearnerCommandShortcut({ ...base, key: "K" }), true, "Caps Lock");
assert.equal(isLearnerCommandShortcut({ ...base, key: "Unidentified" }), true, "physical K fallback");
assert.equal(isLearnerCommandShortcut({ ...base, key: "κ" }), true, "localized physical K");
const rejected: Array<[string, Partial<ShortcutEvent>]> = [
  ["Ctrl+K", { altKey: false }],
  ["Alt+K", { ctrlKey: false }],
  ["Shift+K", { ctrlKey: false, altKey: false, shiftKey: true }],
  ["Alt+Shift+K", { ctrlKey: false, shiftKey: true }],
  ["Ctrl+Shift+K", { altKey: false, shiftKey: true }],
  ["Ctrl+Alt+Shift+K", { shiftKey: true }],
  ["K", { ctrlKey: false, altKey: false }],
  ["Meta", { metaKey: true }],
  ["repeat", { repeat: true }],
  ["IME", { isComposing: true }],
  ["IME keyCode 229", { keyCode: 229 }],
  ["AltGraph", { getModifierState: key => key === "AltGraph" }],
  ["other key", { key: "j" }],
  ["IME process key", { key: "Process" }],
];
for (const [name, overrides] of rejected) {
  assert.equal(isLearnerCommandShortcut({ ...base, ...overrides }), false, name);
}
console.log("Learner command shortcut: 4 accepted / " + rejected.length + " rejected PASS");
