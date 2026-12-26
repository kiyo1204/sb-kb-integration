import { useEffect, useId, useRef, useState } from "react";
import "./map-deletion-dialog.css";

export type MapDeletionTarget = {
  kind: "concept" | "link";
  label: string;
  attached?: number;
  returning?: boolean;
  unsavedName?: boolean;
};

export default function MapDeletionDialog({ target, current, onConfirm, onCancel }: {
  target: MapDeletionTarget;
  current: boolean;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const titleId = useId();
  const descriptionId = useId();
  const noun = target.kind === "concept" ? "概念" : "リンク";
  const action = target.returning ? "パレットに戻す" : "削除する";

  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement;
    const canvas = element.closest(".map-editor-page, .integration-practice, .concept-canvas")?.querySelector<HTMLElement>(".concept-canvas-viewport[tabindex]");
    element.showModal();
    cancelButton.current?.focus({ preventScroll: true });
    element.scrollTop = 0;
    return () => {
      element.close();
      if (previous instanceof HTMLElement && previous.isConnected && previous.getClientRects().length > 0) {
        previous.focus({ preventScroll: true });
      } else {
        canvas?.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    if (error && !saving) cancelButton.current?.focus();
  }, [error, saving]);

  function cancel() {
    if (!pending.current) onCancel();
  }

  async function confirm() {
    if (!current || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      await onConfirm();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "操作を保存できませんでした。");
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} className="map-deletion-dialog" aria-labelledby={titleId} aria-describedby={descriptionId}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => { event.preventDefault(); cancel(); }}>
      <h2 id={titleId}>{noun}を{target.returning ? "パレットに戻しますか？" : "削除しますか？"}</h2>
      <div id={descriptionId}>
        <p>{target.kind === "concept" ? "『" + target.label + "』" : target.label}{target.returning
          ? "をパレットに戻します。" : target.kind === "concept" ? "を削除します。" : ""}</p>
        {!target.returning && target.attached !== undefined && <p>{target.attached === 0
          ? "この概念に接続されているリンクはありません（0件）。"
          : `この概念に接続されている${target.attached}件のリンクも削除されます。`}</p>}
        {target.unsavedName && <p>未保存の{noun}名も破棄されます。</p>}
      </div>
      {!current && !saving && !error && <p role="alert">対象または編集状態が変わりました。閉じてから操作し直してください。</p>}
      {error && <p role="alert">{error}</p>}
      {saving && <p role="status">処理中…</p>}
      <div className="map-editor-drawer-actions">
        <button ref={cancelButton} type="button" className="is-secondary" disabled={saving} onClick={cancel}>キャンセル</button>
        <button type="button" className={target.returning ? undefined : "is-danger"} disabled={!current || saving} onClick={() => void confirm()}>{action}</button>
      </div>
    </dialog>
  );
}
