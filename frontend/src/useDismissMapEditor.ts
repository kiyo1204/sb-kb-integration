import { useLayoutEffect, useRef } from "react";

const editor = ".map-editor-drawer, .concept-label-edit-form, .link-label-edit-panel";
const editorActions = `${editor}, .concept-node, .link-connector, .concept-edge-hit-target, [data-opens=merge], [data-switch-editor]`;

function hasOpenDialog() {
  return document.querySelector('dialog[open], [role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden])') !== null;
}

// Creation, reconnection and modal operations own their own cancellation.
export function useDismissMapEditor(selectionKey: string | undefined, dismiss: (explicit: boolean) => boolean) {
  const latest = useRef(dismiss);
  useLayoutEffect(() => { latest.current = dismiss; }, [dismiss]);

  useLayoutEffect(() => {
    if (!selectionKey) return;
    let focusOrigin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let start: { id: number; x: number; y: number; target: Element; canDrag: boolean } | undefined;
    let released = false;
    let blockedPointer: number | undefined;
    let suppressClick = false;
    function reset() {
      start = undefined;
      released = false;
    }
    function outside(target: EventTarget | null) {
      return target instanceof Element && !target.closest(editorActions);
    }
    function stop(event: Event) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    function down(event: PointerEvent) {
      if (!event.isPrimary || event.button !== 0) return;
      reset();
      blockedPointer = undefined;
      suppressClick = false;
      const target = event.target;
      if (!(target instanceof Element) || target.closest(editor) || hasOpenDialog()) return;
      start = { id: event.pointerId, x: event.clientX, y: event.clientY, target,
        canDrag: !!target.closest(".concept-canvas-viewport") };
    }
    function move(event: PointerEvent) {
      if (event.pointerId === blockedPointer) { stop(event); return; }
      if (!start || start.id !== event.pointerId ||
        Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
      const gesture = start;
      reset();
      if (!gesture.canDrag) return;
      if (!hasOpenDialog() && close(false)) return;

      // The canvas already owns the pointer from pointerdown. Let its regular
      // cancellation paths restore positions and remove capture/listeners.
      const target = event.target instanceof Element ? event.target : gesture.target;
      target.dispatchEvent(new PointerEvent("pointercancel", {
        bubbles: true, pointerId: event.pointerId, pointerType: event.pointerType,
        isPrimary: event.isPrimary, clientX: event.clientX, clientY: event.clientY,
      }));
      if (target.hasPointerCapture?.(event.pointerId)) target.releasePointerCapture(event.pointerId);
      blockedPointer = event.pointerId;
      suppressClick = true;
      stop(event);
    }
    function up(event: PointerEvent) {
      move(event);
      if (event.pointerId === blockedPointer) { stop(event); return; }
      released = start?.id === event.pointerId && outside(event.target);
    }
    function close(explicit: boolean) {
      const active = document.activeElement;
      if (!latest.current(explicit)) return false;
      if (active?.closest(editor) && focusOrigin?.isConnected && !focusOrigin.closest(editor))
        focusOrigin.focus({ preventScroll: true });
      return true;
    }
    function dragStart(event: DragEvent) {
      // Keep the editor guard in place for a programmatically delivered drag payload.
      if (!event.isTrusted || !(event.target instanceof Element) || event.target.closest(editor) ||
          !event.target.closest(".concept-canvas-shell, .kit-panel, [draggable=true]") || hasOpenDialog()) return;
      reset();
      if (!close(false)) stop(event);
    }
    function rememberFocus(event: FocusEvent) {
      if (event.target instanceof HTMLElement && !event.target.closest(editor)) focusOrigin = event.target;
    }
    function click(event: MouseEvent) {
      const matches = released && event.detail > 0 && outside(event.target) && !hasOpenDialog();
      reset();
      if (suppressClick && event.detail > 0) { suppressClick = false; stop(event); return; }
      if (matches && !close(false)) stop(event);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229 || hasOpenDialog()) return;
      event.preventDefault();
      close(true);
    }
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", reset, true);
    document.addEventListener("wheel", reset, { capture: true, passive: true });
    document.addEventListener("click", click, true);
    document.addEventListener("dragstart", dragStart, true);
    document.addEventListener("focusin", rememberFocus);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", reset, true);
      document.removeEventListener("wheel", reset, true);
      document.removeEventListener("click", click, true);
      document.removeEventListener("dragstart", dragStart, true);
      document.removeEventListener("focusin", rememberFocus);
      document.removeEventListener("keydown", escape);
    };
  }, [selectionKey]);
}

export function confirmDiscardPartName(saved: string | undefined, draft: string) {
  return saved === undefined || saved === draft || window.confirm("未保存の名前を破棄してもよろしいですか？");
}
