import type { ReactNode } from "react";

export function KitLinkEditorFields({
  label, sourceLabel, targetLabel, ...actions
}: KitPartActionsProps & { label: string; sourceLabel: string; targetLabel: string }) {
  return (
    <div className="map-editor-drawer-form">
      <p className="link-label-fixed"><strong>{label}</strong></p>
      <p className="map-editor-drawer-hint">{sourceLabel} → {targetLabel}</p>
      <KitPartActions {...actions} />
    </div>
  );
}

export function LinkReconnectionStatus({
  error, disabled, onRetry, onCancel,
}: {
  error: string | null;
  disabled: boolean;
  onRetry?: () => void;
  onCancel: () => void;
}) {
  return (
    <section className="map-editor-link-creation-status" aria-label="保存済みリンクの接続編集">
      {error && <p role="alert">{error}</p>}
      {error && onRetry && (
        <button type="button" disabled={disabled} onClick={onRetry}>接続の保存を再試行</button>
      )}
      <button type="button" disabled={disabled} onClick={onCancel}>接続編集を取消</button>
    </section>
  );
}

type KitPartActionsProps = {
  onEditConnection?: () => void;
  onReverse?: () => void;
  reverseDisabled?: boolean;
  directionHistory?: ReactNode;
  editDisabled?: boolean;
  onReturn: () => void;
  returnDisabled?: boolean;
};

export function KitPartActions({
  onEditConnection,
  editDisabled,
  onReverse,
  reverseDisabled,
  directionHistory,
  onReturn,
  returnDisabled,
}: KitPartActionsProps) {
  return (
    <div className="map-editor-drawer-actions kit-part-actions">
      {onEditConnection && (
        <button
          type="button"
          className="kit-edit-connection"
          disabled={editDisabled}
          onClick={onEditConnection}
        >
          接続を編集
        </button>
      )}
      {onReverse && <button type="button" disabled={reverseDisabled} onClick={onReverse}>向きを反転</button>}
      {directionHistory}
      <button type="button" disabled={returnDisabled} onClick={onReturn}>
        パレットに戻す
      </button>
    </div>
  );
}
