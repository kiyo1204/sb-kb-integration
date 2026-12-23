import { BoardPanels } from "./MapBoard";
import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";

export function LearnerMapActions({ children, withViewControls = false }: {
  children: ReactNode;
  withViewControls?: boolean;
}) {
  return <div className={"map-editor-header-actions" + (withViewControls ? " has-map-view-actions" : "")}><BoardPanels />{children}</div>;
}

export function LearnerMapViewActions({ history, zoomTargetRef }: {
  history?: ReactNode;
  zoomTargetRef: Ref<HTMLDivElement>;
}) {
  return (
    <div className="learner-map-view-actions">
      {history}
      <div className="learner-map-zoom-host" ref={zoomTargetRef} />
    </div>
  );
}

export function PracticeSaveStatus({ saved }: { saved: boolean }) {
  return <span className="tutorial-save-status" role="status">{saved ? "保存済み" : ""}</span>;
}

export function PracticeTaskProgress({ tasks }: {
  tasks: { key: string; label: string; achieved: boolean; completed: boolean }[];
}) {
  return (
    <section className="tutorial-task-progress" aria-label="操作練習の課題">
      <h3>操作練習の課題</h3>
      <p role="status">{tasks.filter((task) => task.achieved).length} / {tasks.length} 件達成</p>
      <progress aria-label="課題の達成数" max={tasks.length} value={tasks.filter(task => task.achieved).length} />
      <ol>
        {tasks.map((task) => (
          <li key={task.key} aria-current={task === tasks.find(item => !item.achieved) ? "step" : undefined} aria-label={`${task.label}：${task.completed ? "完了" : task.achieved ? "以前に達成" : "未完了"}`}>
            <span aria-hidden="true">{task.achieved ? "✓" : "○"}</span>{" "}
            {task.label}
            {task.achieved && !task.completed && <span aria-hidden="true">（以前に達成）</span>}
          </li>
        ))}
      </ol>
    </section>
  );
}

// A late reason can add a wrapped row above the canvas. Keep its visual
// line breaks stable until the pointer handler has saved the drop point.
export function HistoryReason({ text }: { text: string }) {
  const [held, setHeld] = useState<string | null>(null);
  const nativeDrag = useRef(false);
  useLayoutEffect(() => {
    function begin(event: Event) {
      if (!(event.target instanceof Element) ||
        !event.target.closest(".map-editor-workspace")) return;
      if (event.type === "dragstart") nativeDrag.current = true;
      setHeld(current => current ?? text);
    }
    function finish(event: Event) {
      // HTML drag dispatches pointercancel while the native drag is active.
      if (nativeDrag.current && event.type === "pointercancel") return;
      nativeDrag.current = false;
      setHeld(null);
    }
    window.addEventListener("pointerdown", begin, true);
    window.addEventListener("dragstart", begin, true);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("dragend", finish);
    window.addEventListener("blur", finish);
    return () => {
      window.removeEventListener("pointerdown", begin, true);
      window.removeEventListener("dragstart", begin, true);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("dragend", finish);
      window.removeEventListener("blur", finish);
    };
  }, [text]);

  if (held === null || held === text) return text ? <span role="status">{text}</span> : null;
  return <>
    {held && <span aria-hidden="true">{held}</span>}
    {text && <span className="map-editor-history-live-status" role="status">{text}</span>}
  </>;
}
