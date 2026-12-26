import { useRef, type MouseEvent, type PointerEvent } from "react";

type Gesture = {
  id: number;
  x: number;
  y: number;
  moved: boolean;
  left: number;
  top: number;
};

export function useBoardBackgroundPan(enabled: boolean) {
  const gesture = useRef<Gesture | null>(null);
  const suppressClick = useRef(false);
  if (!enabled) return undefined;

  function finish(event: PointerEvent<HTMLDivElement>) {
    if (gesture.current?.id !== event.pointerId) return;
    gesture.current = null;
    delete event.currentTarget.dataset.backgroundDragging;
  }

  return {
    "data-background-pan": true,
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (!event.isPrimary || event.button !== 0 || gesture.current) return;
      suppressClick.current = false;
      const target = event.target;
      if (!(target instanceof Element) ||
          (target !== event.currentTarget && !target.matches(".concept-canvas, .concept-edges"))) return;
      gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false,
        left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop };
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const drag = gesture.current;
      if (!drag || drag.id !== event.pointerId) return;
      if (event.pointerType !== "touch" && (event.buttons & 1) === 0) {
        finish(event);
        return;
      }
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < 5) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.moved = true;
        suppressClick.current = true;
        event.currentTarget.dataset.backgroundDragging = "true";
      }
      event.preventDefault();
      event.currentTarget.scrollTo({ left: drag.left - dx, top: drag.top - dy, behavior: "instant" });
    },
    onPointerUp: finish,
    onPointerCancel: finish,
    onPointerLeave(event: PointerEvent<HTMLDivElement>) {
      if (!gesture.current?.moved) finish(event);
    },
    onLostPointerCapture(event: PointerEvent<HTMLDivElement>) {
      if (event.target === event.currentTarget) finish(event);
    },
    onClickCapture(event: MouseEvent<HTMLDivElement>) {
      if (!suppressClick.current || event.detail === 0) return;
      suppressClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
