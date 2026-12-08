import type { ReactNode } from "react";

export function LearnerMapActions({ children }: { children: ReactNode }) {
  return <div className="map-editor-header-actions">{children}</div>;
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
      <ol>
        {tasks.map((task) => (
          <li key={task.key} aria-label={`${task.label}：${task.completed ? "完了" : task.achieved ? "以前に達成" : "未完了"}`}>
            <span aria-hidden="true">{task.achieved ? "✓" : "○"}</span>{" "}
            {task.label}
            {task.achieved && !task.completed && <span aria-hidden="true">（以前に達成）</span>}
          </li>
        ))}
      </ol>
    </section>
  );
}
