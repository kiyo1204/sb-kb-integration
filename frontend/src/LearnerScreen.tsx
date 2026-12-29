import { useId, type ReactNode } from "react";

export function LearnerScreenHeader() {
  return (
    <header className="learner-screen-header">
      <strong>SB・KB統合システム</strong>
    </header>
  );
}

export function LearnerStatusScreen({
  title,
  children,
  tone = "neutral",
  className = "",
}: {
  title: string;
  children: ReactNode;
  tone?: "neutral" | "warning";
  className?: string;
}) {
  const headingId = useId();
  return (
    <main className={`page learner-status-screen ${className}`.trim()}>
      <LearnerScreenHeader />
      <section className="session-card learner-status-content" data-tone={tone} aria-labelledby={headingId}>
        <h1 id={headingId}>{title}</h1>
        {children}
      </section>
    </main>
  );
}
