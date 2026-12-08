import type { ReactNode } from "react";

export function LearnerMapActions({ children }: { children: ReactNode }) {
  return <div className="map-editor-header-actions">{children}</div>;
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
          <li key={task.key}>
            <span aria-hidden="true">{task.achieved ? "✓" : "○"}</span>{" "}
            {task.label}
            <span className="tutorial-task-result">
              {task.completed ? "完了" : task.achieved ? "以前に達成" : "未完了"}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
