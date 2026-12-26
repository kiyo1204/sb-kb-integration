import { BoardContext, useMapBoard, type Panel } from "./map-board-state";
import { useRef, useState, type ReactNode } from "react";

export function MapBoard({
  kind,
  kitOnly = false,
  practice = false,
  enabled = true,
  children,
}: {
  kind: string;
  kitOnly?: boolean;
  practice?: boolean;
  enabled?: boolean;
  children: ReactNode;
}) {
  const [panel, setPanel] = useState<Panel>(practice ? "tasks" : kind === "KB" ? "materials" : null);
  const board = useRef<HTMLDivElement>(null);
  if (!enabled) return <>{children}</>;
  const toggle = (key: Panel) => {
    setPanel((current) => (key === current ? null : key));
  };
  return (
    <BoardContext.Provider value={{ panel, toggle, practice, kind, kitOnly }}>
      <div
        ref={board}
        className="learner-board"
        data-panel={panel ?? "none"}
        data-practice={practice}
        data-kind={kind}
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.nativeEvent.isComposing || event.key !== "Escape") return;
          if (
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

export function BoardTools({ children, beforeOpenMerge, mergeDisabled, mergeObscured }: {
  children?: ReactNode;
  beforeOpenMerge?: () => boolean;
  mergeDisabled?: boolean;
  mergeObscured?: boolean;
}) {
  const state = useMapBoard();
  if (!state) return <>{children}</>;
  const { panel, toggle, kind } = state;
  return (
    <div className="board-tools" role="group" aria-label="キャンバス操作">
      {children && <div>{children}</div>}
      {kind === "INTEGRATION" && (
        <button
          type="button"
          data-opens="merge"
          aria-expanded={panel === "merge" && !mergeObscured}
          disabled={mergeDisabled}
          onClick={() => {
            if (panel === "merge" && !mergeObscured) toggle("merge");
            else if (beforeOpenMerge?.() !== false && panel !== "merge") toggle("merge");
          }}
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
  const { kind, practice, panel, toggle, kitOnly } = state;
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
          {kind === "KB" ? "キット" : (kitOnly ? "キット" : "資料") + (panel === "materials" ? "を閉じる" : "を開く")}
        </button>
      )}
    </>
  );
}
