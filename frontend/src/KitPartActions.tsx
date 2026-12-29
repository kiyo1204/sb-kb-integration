import type { ReactNode } from "react";

type LinkSummary = { label: string; sourceLabel: string; targetLabel: string };

export function LinkEditorFields({ label, sourceLabel, targetLabel, children, ...actions }: LinkActions & LinkSummary & { children?: ReactNode }) {
  return (
    <>
      <p className="link-label-fixed">選択中のリンク：<strong>{label}</strong></p>
      <p className="map-editor-drawer-hint">{sourceLabel} → {targetLabel}</p>
      {children}
      <PartActions {...actions} />
    </>
  );
}

export function KitLinkEditorFields(props: KitPartActionsProps & LinkSummary) {
  return (
    <div className="map-editor-drawer-form">
      <LinkEditorFields {...props} />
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

type LinkActions = {
  connectionLabel?: string;
  onEditConnection?: () => void;
  onReverse?: () => void;
  reverseDisabled?: boolean;
  directionHistory?: ReactNode;
  editDisabled?: boolean;
};
type KitPartActionsProps = LinkActions & {
  onReturn: () => void;
  returnDisabled?: boolean;
};

export function KitPartActions(props: KitPartActionsProps) {
  return <PartActions {...props} />;
}

function PartActions({
  connectionLabel = "接続を編集",
  onEditConnection,
  editDisabled,
  onReverse,
  reverseDisabled,
  directionHistory,
  onReturn,
  returnDisabled,
}: LinkActions & Partial<KitPartActionsProps>) {
  return (
    <div className="map-editor-drawer-actions kit-part-actions">
      {onEditConnection && (
        <button
          type="button"
          className="kit-edit-connection"
          disabled={editDisabled}
          onClick={onEditConnection}
        >
          {connectionLabel}
        </button>
      )}
      {onReverse && <button type="button" disabled={reverseDisabled} onClick={onReverse}>向きを反転</button>}
      {directionHistory}
      {onReturn && <button type="button" disabled={returnDisabled} onClick={onReturn}>
        パレットに戻す
      </button>}
    </div>
  );
}
