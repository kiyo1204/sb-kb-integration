import { BoardContext, useMapBoard, type Panel } from "./map-board-state";
import { useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from "react";

export function MapBoard({
  kind,
  practice = false,
  enabled = true,
  children,
}: {
  kind: string;
  practice?: boolean;
  enabled?: boolean;
  children: ReactNode;
}) {
  const [pan, setPan] = useState(false);
  const [panel, setPanel] = useState<Panel>(practice ? "tasks" : kind === "KB" ? "materials" : null);
  const board = useRef<HTMLDivElement>(null);
  if (!enabled) return <>{children}</>;
  const toggle = (key: Panel) => {
    setPan(false);
    setPanel((current) => (key === current ? null : key));
  };
  return (
    <BoardContext.Provider value={{ panel, toggle, pan, setPan, practice, kind }}>
      <div
        ref={board}
        className="learner-board"
        data-panel={panel ?? "none"}
        data-pan={pan}
        data-practice={practice}
        data-kind={kind}
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.nativeEvent.isComposing || event.key !== "Escape") return;
          if (pan) setPan(false);
          else if (
            panel &&
            !board.current?.querySelector(".has-drawer") &&
            !(event.target as Element).closest("input, textarea, select, dialog")
          ) {
            board.current?.querySelector<HTMLButtonElement>('[data-opens="' + panel + '"]')?.focus();
            setPanel(null);
          }
        }}
      >
        {children}
      </div>
    </BoardContext.Provider>
  );
}

function ToolIcon({ path }: { path: string }) {
  return (
    <svg
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d={path} />
    </svg>
  );
}

export function BoardMark() {
  return (
    <svg aria-hidden="true" className="board-mark" viewBox="0 0 36 36" width="40" height="40">
      <rect width="36" height="36" rx="9" fill="#225f4c" />
      <path d="M11 11h14M11 11v6h13v8" fill="none" stroke="white" strokeWidth="1.8" />
      <g fill="white">
        <rect x="7" y="7" width="8" height="8" rx="2" />
        <rect x="21" y="7" width="8" height="8" rx="2" />
        <rect x="20" y="21" width="8" height="8" rx="2" />
      </g>
    </svg>
  );
}

export function BoardTools({ children }: { children?: ReactNode }) {
  const state = useMapBoard();
  if (!state) return <>{children}</>;
  const { pan, setPan, panel, toggle, kind } = state;
  return (
    <div className="board-tools" role="group" aria-label="キャンバス操作">
      <button type="button" aria-pressed={!pan} onClick={() => setPan(false)}>
        <ToolIcon path="M4 3l16 9-7 2-3 7z" />
        選択
      </button>
      <button
        type="button"
        aria-pressed={pan}
        onClick={() => setPan(true)}
        title="ドラッグして表示位置を移動"
      >
        <ToolIcon path="M7 12V6a1.5 1.5 0 013 0v5-7a1.5 1.5 0 013 0v7-6a1.5 1.5 0 013 0v6-4a1.5 1.5 0 013 0v8a7 7 0 01-7 7c-3 0-5-3-9-9a1.5 1.5 0 012-2l2 2" />
        移動
      </button>
      <div onClickCapture={() => setPan(false)}>{children}</div>
      {kind === "INTEGRATION" && (
        <button
          type="button"
          data-opens="merge"
          aria-expanded={panel === "merge"}
          onClick={() => toggle("merge")}
        >
          <ToolIcon path="M5 20v-4l7-7 7 7v4M12 9V3M8 7l4-4 4 4" />
          マージ
        </button>
      )}
    </div>
  );
}

export function BoardPanels() {
  const state = useMapBoard();
  if (!state) return null;
  const { kind, practice, panel, toggle } = state;
  return (
    <>
      {practice && (
        <button
          type="button"
          data-opens="tasks"
          aria-expanded={panel === "tasks"}
          onClick={() => toggle("tasks")}
        >
          課題
        </button>
      )}
      {kind !== "PRIOR" && (
        <button
          type="button"
          data-opens="materials"
          aria-expanded={panel === "materials"}
          onClick={() => toggle("materials")}
        >
          {kind === "KB" ? "キット" : panel === "materials" ? "資料を閉じる" : "資料を開く"}
        </button>
      )}
    </>
  );
}

// Only the transparent pan surface captures pointers. Editing gestures stay on ConceptCanvas.
export function PanSurface({ viewport }: { viewport: React.RefObject<HTMLDivElement | null> }) {
  const state = useMapBoard();
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const exitTap = useRef<{ id: number; x: number; y: number } | null>(null);
  if (!state?.pan) return null;
  function start(event: ReactPointerEvent<HTMLDivElement>) {
    const port = viewport.current;
    if (!port || event.button !== 0 || !event.isPrimary || (event.target as Element).closest("button"))
      return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      id: event.pointerId,
      x: port.scrollLeft + event.clientX,
      y: port.scrollTop + event.clientY,
    };
    port.focus({ preventScroll: true });
  }
  return (
    <div
      className="board-pan"
      onPointerDown={start}
      onPointerMove={(event) => {
        const from = drag.current;
        if (from?.id === event.pointerId)
          viewport.current?.scrollTo(from.x - event.clientX, from.y - event.clientY);
      }}
      onWheel={(event) => viewport.current?.scrollBy(event.deltaX, event.deltaY)}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
    >
      <button
        type="button"
        onClick={() => state.setPan(false)}
        onPointerDown={(event) => {
          exitTap.current = null;
          const root = event.currentTarget.closest(".learner-board");
          if (!root || root.clientWidth > 270 || event.pointerType !== "touch" ||
              !event.isPrimary || event.button !== 0) return;
          exitTap.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
          // Keep the existing touch exit usable immediately after a pan gesture.
          event.preventDefault();
        }}
        onPointerMove={(event) => {
          const down = exitTap.current;
          if (down?.id === event.pointerId && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 8)
            exitTap.current = null;
        }}
        onPointerCancel={() => { exitTap.current = null; }}
        onPointerUp={(event) => {
          const down = exitTap.current;
          exitTap.current = null;
          if (!down || down.id !== event.pointerId ||
              Math.hypot(event.clientX - down.x, event.clientY - down.y) > 8) return;
          const hit = event.currentTarget.ownerDocument.elementFromPoint(event.clientX, event.clientY);
          if (!hit || !event.currentTarget.contains(hit)) return;
          event.preventDefault();
          state.setPan(false);
        }}
      >
        選択に戻る
      </button>
    </div>
  );
}
