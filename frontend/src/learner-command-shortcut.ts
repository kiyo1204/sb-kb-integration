// Keep AltGraph separate from Ctrl+Alt on layouts that expose it as both.
export function isLearnerCommandShortcut(event: Pick<KeyboardEvent,
  "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "repeat" |
  "isComposing" | "keyCode" | "getModifierState">): boolean {
  const keyMatches = event.key.toLowerCase() === "k" ||
    (event.code === "KeyK" && (event.key === "Unidentified" || (event.key.length === 1 && event.key.charCodeAt(0) > 127)));
  return keyMatches &&
    event.ctrlKey && event.altKey && !event.shiftKey && !event.metaKey &&
    !event.repeat && !event.isComposing && event.keyCode !== 229 &&
    !event.getModifierState("AltGraph");
}
