import { useLayoutEffect, useRef } from "react";

const editor = ".map-editor-drawer";
const editorActions = `${editor}, .concept-node, .link-connector, .concept-edge-hit-target, [data-opens=merge], [data-switch-editor]`;

function hasOpenDialog() {
  return document.querySelector('dialog[open], [role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden])') !== null;
}

// Creation, reconnection and modal operations own their own cancellation.
export function useDismissMapEditor(selectionKey: string | undefined, dismiss: () => boolean) {
  const latest = useRef(dismiss);
  useLayoutEffect(() => { latest.current = dismiss; }, [dismiss]);

  useLayoutEffect(() => {
    if (!selectionKey) return;
    let focusOrigin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let start: { id: number; x: number; y: number } | undefined;
    let released = false;
    function reset() {
      start = undefined;
      released = false;
    }
    function outside(target: EventTarget | null) {
      return target instanceof Element && !target.closest(editorActions);
    }
    function down(event: PointerEvent) {
      reset();
      if (event.isPrimary && event.button === 0 && outside(event.target) && !hasOpenDialog())
        start = { id: event.pointerId, x: event.clientX, y: event.clientY };
    }
    function move(event: PointerEvent) {
      if (start && start.id === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 5) reset();
    }
    function up(event: PointerEvent) {
      move(event);
      released = start?.id === event.pointerId && outside(event.target);
    }
    function close() {
      const active = document.activeElement;
      if (!latest.current()) return false;
      if (active?.closest(editor) && focusOrigin?.isConnected && !focusOrigin.closest(editor))
        focusOrigin.focus({ preventScroll: true });
      return true;
    }
    function rememberFocus(event: FocusEvent) {
      if (event.target instanceof HTMLElement && !event.target.closest(editor)) focusOrigin = event.target;
    }
    function click(event: MouseEvent) {
      const matches = released && event.detail > 0 && outside(event.target) && !hasOpenDialog();
      reset();
      if (matches && !close()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229 || hasOpenDialog()) return;
      event.preventDefault();
      close();
    }
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", reset, true);
    document.addEventListener("wheel", reset, { capture: true, passive: true });
    document.addEventListener("click", click, true);
    document.addEventListener("focusin", rememberFocus);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", reset, true);
      document.removeEventListener("wheel", reset, true);
      document.removeEventListener("click", click, true);
      document.removeEventListener("focusin", rememberFocus);
      document.removeEventListener("keydown", escape);
    };
  }, [selectionKey]);
}

export function confirmDiscardPartName(saved: string | undefined, draft: string) {
  return saved === undefined || saved === draft || window.confirm("未保存の名前を破棄してもよろしいですか？");
}
