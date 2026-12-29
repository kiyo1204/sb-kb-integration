import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  registerRunDeletionPasskey,
  RunDeletionRequestError,
} from "./run-deletion-passkey-client";
import "./run-deletion.css";
import "./research-operations.css";

const runListPath = "/research/experiment-runs";
export const runDeletionEnrollmentPath = runListPath + "/passkey-registration";

function enrollmentError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "AbortError" || error.name === "TimeoutError") {
      return "端末での操作が取り消されたか、時間切れになりました。登録先の認証器を確認してから、登録許可を再入力してください。";
    }
    if (error.name === "InvalidStateError") {
      return "このパスキーは既に登録されています。別の認証器を選ぶか、管理担当に連絡してください。";
    }
  }
  if (error instanceof RunDeletionRequestError) {
    if (error.status === 401) return "アクセスコードで再ログインしてください。";
    if (error.status === 404) return "パスキー登録は現在利用できません。管理担当に連絡してください。";
    if (error.status === 429) return "試行回数が上限に達しました。時間をおいてから試してください。";
    if (error.status === 400 || error.status === 403) {
      return "登録が許可されませんでした。発行者IDと登録許可を確認してください。期限切れ、使用済み、または無効な許可は管理担当に再発行を依頼してください。";
    }
  }
  return "登録結果を確認できませんでした。通信状態を確認し、再操作の前に管理担当に登録状況を確認してください。";
}

export default function RunDeletionEnrollmentPage() {
  const issuerInput = useRef<HTMLInputElement>(null);
  const permissionInput = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, []);

  const supported = window.isSecureContext &&
    typeof window.PublicKeyCredential?.parseCreationOptionsFromJSON === "function" &&
    typeof window.PublicKeyCredential?.prototype.toJSON === "function" &&
    typeof navigator.credentials?.create === "function" &&
    typeof AbortSignal.any === "function";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supported || active.current || !issuerInput.current || !permissionInput.current) return;
    const issuer = issuerInput.current.value.trim();
    const permission = permissionInput.current.value.trim();
    permissionInput.current.value = "";
    setError("");
    setNotice("");
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(issuer) ||
        !/^[a-f0-9]{64}$/.test(permission)) {
      setError("管理担当から受け取った発行者IDと登録許可を入力してください。");
      return;
    }
    issuerInput.current.value = "";
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    try {
      const result = await registerRunDeletionPasskey(issuer, permission, controller.signal);
      if (result.registered !== true) throw new Error("Registration outcome unknown");
      if (active.current === controller) {
        setNotice("パスキーを登録しました。登録した認証器で本人確認できることを確かめてください。");
      }
    } catch (error) {
      if (active.current === controller) setError(enrollmentError(error));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <main className="materials-page researcher-non-map passkey-enrollment-page">
      <div className="materials-content">
        <h1>管理用パスキー登録</h1>
        <section className="material-panel material-main" aria-label="実施管理用パスキーの登録">
          <h2>認証器ごとの登録</h2>
          <p>管理担当が本人確認を済ませた発行者向けの画面です。</p>
          <dl className="passkey-roles">
            <div><dt>主認証器</dt><dd>管理操作に使う認証器</dd></div>
            <div><dt>予備認証器</dt><dd>主認証器を使えないときの認証器</dd></div>
          </dl>
          <p id="enrollment-help">
            発行者IDと、登録する認証器用に受け取った登録許可を入力します。
            主認証器と予備認証器にはそれぞれ別の許可が必要です。
            許可は発行から10分間、一度だけ使用できます。
          </p>
          {!supported && <p role="alert">このブラウザーではパスキーを登録できません。対応する最新版のブラウザーで、正式なHTTPSのアドレスを開いてください。</p>}
          <form className="run-deletion-fields" onSubmit={submit} autoComplete="off" aria-describedby="enrollment-help">
            <label>
              発行者ID
              <input ref={issuerInput} autoComplete="off" autoCapitalize="none" spellCheck={false} required disabled={busy || !supported} />
            </label>
            <label>
              登録許可
              <input ref={permissionInput} type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} required disabled={busy || !supported} />
            </label>
            <div className="material-actions">
              <button type="submit" className="session-primary-button" disabled={busy || !supported}>
                パスキー登録を開始
              </button>
            </div>
          </form>
          <p role="status">{busy ? "端末の案内に従って認証器を選び、本人確認してください。中止する場合は端末の画面で取り消してください。" : notice}</p>
          {error && <p role="alert">{error}</p>}
        </section>
        <p className="material-footer"><a href={runListPath}>実施一覧へ戻る</a></p>
      </div>
    </main>
  );
}
