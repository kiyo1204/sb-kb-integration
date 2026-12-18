import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { clampMaterialsSize, materialsMaxSize, materialsMinWidth, materialsWidthPercent, materialsWidthStep } from "./integration-materials-size";

type ResizeDrag = {
  handle: HTMLElement;
  pointerId: number;
  initialSize: number;
  startX: number;
  panelWidth: number;
  containerWidth: number;
  latestX: number;
  frame: number | null;
};

function finishDrag(drag: ResizeDrag) {
  if (drag.frame !== null) cancelAnimationFrame(drag.frame);
  if (drag.handle.hasPointerCapture(drag.pointerId)) {
    drag.handle.releasePointerCapture(drag.pointerId);
  }
}

function sizeForPointer(drag: ResizeDrag) {
  if (drag.latestX === drag.startX) return drag.initialSize;
  const width = drag.panelWidth + drag.latestX - drag.startX;
  return clampMaterialsSize((width / drag.containerWidth * 100 - materialsMinWidth) / materialsWidthStep);
}

export default function IntegrationMaterialsResizeHandle({
  size,
  onChange,
  controls,
}: {
  size: number;
  onChange: (size: number) => void;
  controls: string;
}) {
  const active = useRef<ResizeDrag | null>(null);
  const [dragging, setDragging] = useState(false);

  const stop = useCallback((restore = false) => {
    const drag = active.current;
    if (!drag) return;
    active.current = null;
    finishDrag(drag);
    if (restore) onChange(drag.initialSize);
    setDragging(false);
  }, [onChange]);

  useEffect(() => {
    const end = () => stop();
    const visibility = () => {
      if (document.hidden) end();
    };
    window.addEventListener("blur", end);
    window.addEventListener("resize", end);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("blur", end);
      window.removeEventListener("resize", end);
      document.removeEventListener("visibilitychange", visibility);
      const drag = active.current;
      active.current = null;
      if (drag) finishDrag(drag);
    };
  }, [stop]);

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || active.current) return;
    const handle = event.currentTarget;
    const panel = handle.parentElement;
    const container = panel?.parentElement;
    if (!panel || !container) return;
    const style = getComputedStyle(container);
    const containerWidth = container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (containerWidth <= 0) return;

    event.preventDefault();
    event.stopPropagation();
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    active.current = {
      handle,
      pointerId: event.pointerId,
      initialSize: size,
      startX: event.clientX,
      panelWidth: panel.getBoundingClientRect().width,
      containerWidth,
      latestX: event.clientX,
      frame: null,
    };
    setDragging(true);
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const drag = active.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    event.stopPropagation();
    drag.latestX = event.clientX;
    if (drag.frame !== null) return;
    drag.frame = requestAnimationFrame(() => {
      drag.frame = null;
      if (active.current === drag) onChange(sizeForPointer(drag));
    });
  }

  function end(event: PointerEvent<HTMLDivElement>) {
    const drag = active.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    event.stopPropagation();
    if (event.type === "pointerup") {
      drag.latestX = event.clientX;
      onChange(sizeForPointer(drag));
    }
    stop();
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label="統合マップの資料幅を調整"
      aria-orientation="vertical"
      aria-controls={controls}
      aria-valuemin={materialsMinWidth}
      aria-valuemax={materialsWidthPercent(materialsMaxSize)}
      aria-valuenow={Math.round(materialsWidthPercent(size) * 100) / 100}
      className={`integration-materials-resize-handle${dragging ? " is-resizing" : ""}`}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onBlur={() => stop()}
      onKeyDown={(event) => {
        if (event.key === "Escape" && active.current) {
          event.preventDefault();
          event.stopPropagation();
          stop(true);
        } else if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          event.stopPropagation();
          if (active.current) return;
          const next = event.key === "Home" ? 0 : event.key === "End" ? materialsMaxSize :
            size + (event.key === "ArrowLeft" ? -1 : 1) / materialsWidthStep;
          onChange(clampMaterialsSize(next));
        }
      }}
    />
  );
}
