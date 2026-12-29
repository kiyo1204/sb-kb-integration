import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

export type AccessIssue = {
  kind: "invalid" | "connection" | "unavailable";
  message: string;
};

export function AccessScreen({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="access-screen">
      <header className="access-header">
        <p>SB・KB統合システム</p>
      </header>
      <main className="access-main" aria-labelledby="home-entry-heading">
        <h1 id="home-entry-heading">{title}</h1>
        {children}
      </main>
    </div>
  );
}

export function AccessCodeEntry({
  code,
  issue,
  switched,
  revocationMessage,
  onChange,
  onSubmit,
}: {
  code: string;
  issue: AccessIssue | null;
  switched: boolean;
  revocationMessage: string;
  onChange: (code: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const submissionPending = useRef(false);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (switched || issue?.kind === "unavailable") input.current?.focus();
  }, [switched, issue?.kind]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submissionPending.current) return;
    submissionPending.current = true;
    setPending(true);
    try {
      await onSubmit(event);
    } finally {
      submissionPending.current = false;
      setPending(false);
    }
  }

  const issueHeading = issue && {
    invalid: "アクセスコードを確認してください",
    connection: "通信状態を確認してください",
    unavailable: "アクセスできません",
  }[issue.kind];

  return (
    <AccessScreen title="アクセスコードを入力">
      <p className="access-description" id="access-code-help">
        研究者コードまたは学習者コードを入力してください。学習者コードは割り当てられたセッション専用です。
      </p>
      {switched && (
        <div className="access-notice" role="status">
          <strong>アクセスコードを切り替える</strong>
          <p>次の利用者のアクセスコードを入力してください。</p>
        </div>
      )}
      {issue && (
        <div className="access-notice" data-tone={issue.kind === "connection" ? "warning" : "danger"} role="alert" id="home-code-error">
          <strong>{issueHeading}</strong>
          <p>{issue.message}</p>
        </div>
      )}
      <form className="home-access-form" onSubmit={(event) => void submit(event)} aria-busy={pending}>
        <label htmlFor="home-access-code">アクセスコード</label>
        <div className="home-access-control">
          <input
            ref={input}
            id="home-access-code"
            type="password"
            autoComplete="off"
            placeholder="アクセスコードを入力"
            value={code}
            onChange={(event) => onChange(event.target.value)}
            minLength={32}
            aria-invalid={issue && issue.kind !== "connection" ? true : undefined}
            aria-describedby={issue ? "access-code-help home-code-error" : "access-code-help"}
            required
          />
          <button className="home-primary-button" type="submit" disabled={pending}>
            {pending ? "確認中…" : "続行"}
          </button>
        </div>
      </form>
      {pending && <p className="access-notice" role="status">コードを確認しています…</p>}
      {revocationMessage && <p className="access-notice run-deletion-logout-status" role="status">{revocationMessage}</p>}
      <footer className="home-development-note">
        学習者にはセッション専用コードを渡してください。研究者コードは共有しないでください。
      </footer>
    </AccessScreen>
  );
}
