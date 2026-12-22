// Keep AltGraph separate from Ctrl+Alt on layouts that expose it as both.
export function isLearnerCommandShortcut(event: Pick<KeyboardEvent,
  "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "repeat" |
  "isComposing" | "keyCode" | "getModifierState">): boolean {
  return (event.key === "k" || event.key === "K") &&
    event.ctrlKey && event.altKey && !event.shiftKey && !event.metaKey &&
    !event.repeat && !event.isComposing && event.keyCode !== 229 &&
    !event.getModifierState("AltGraph");
}
