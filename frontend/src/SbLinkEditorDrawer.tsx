import { LinkEditorFields } from "./KitPartActions";
import { useId, type FormEvent, type ReactNode } from "react";

// Presentation only. Each parent owns its existing graph, save and cancellation contract.
export default function SbLinkEditorDrawer({
  label, value, sourceLabel, targetLabel, onChange, onClose, onDisconnect, onReverse, onDelete, onSave,
  inputId, disabled = false, closeDisabled = false, disconnectDisabled = false, reverseDisabled = false, directionHistory, saving = false, feedback,
}: {
  label: string;
  value: string;
  sourceLabel: string;
  targetLabel: string;
  onChange: (value: string) => void;
  onClose: () => void;
  onDisconnect: () => void;
  onReverse?: () => void;
  onDelete: () => void;
  onSave: (event: FormEvent<HTMLFormElement>) => void;
  inputId?: string;
  disabled?: boolean;
  closeDisabled?: boolean;
  disconnectDisabled?: boolean;
  reverseDisabled?: boolean;
  directionHistory?: ReactNode;
  saving?: boolean;
  feedback?: { type: "error" | "success"; message: string } | null;
}) {
  const generatedId = useId();
  const fieldId = inputId ?? generatedId;
  return (
    <aside className="map-editor-drawer sb-link-editor-drawer kit-part-drawer" aria-label="マップ編集">
      <div className="map-editor-drawer-heading">
        <h2>リンクを編集</h2>
        <button type="button" aria-label="編集欄を閉じる" disabled={closeDisabled} onClick={onClose}>×</button>
      </div>
      <form className="map-editor-drawer-form" onSubmit={onSave}>
        <LinkEditorFields label={label} sourceLabel={sourceLabel} targetLabel={targetLabel}
          onEditConnection={onDisconnect} connectionLabel="接続を解除" editDisabled={disabled || disconnectDisabled}
          onReverse={onReverse} reverseDisabled={disabled || reverseDisabled} directionHistory={directionHistory}>
          <label htmlFor={fieldId}>リンク名</label>
          <input id={fieldId} type="text" autoComplete="off" value={value} required disabled={disabled}
            aria-describedby={`${fieldId}-endpoints`} onChange={(event) => onChange(event.target.value)} />
          <span id={`${fieldId}-endpoints`} className="sb-link-editor-accessible-endpoints">
            接続元：{sourceLabel}、接続先：{targetLabel}
          </span>
        </LinkEditorFields>
        <p className="map-editor-drawer-hint">解除後、マップ上の丸と矢印をドラッグして両端をつなぎ直せます。</p>
        <div className="map-editor-drawer-actions">
          <button type="button" className="is-danger" disabled={disabled} onClick={onDelete}>リンクを削除</button>
          <button type="submit" disabled={disabled || !value.trim()}>{saving ? "保存中…" : "保存"}</button>
        </div>
      </form>
      {feedback && <p className={`map-editor-drawer-feedback is-${feedback.type}`}
        role={feedback.type === "error" ? "alert" : "status"} aria-live="polite">{feedback.message}</p>}
    </aside>
  );
}
