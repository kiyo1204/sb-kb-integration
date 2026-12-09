type KitPartActionsProps = {
  onEditConnection?: () => void;
  editDisabled?: boolean;
  onReturn: () => void;
  returnDisabled?: boolean;
};

export function KitPartActions({
  onEditConnection,
  editDisabled,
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
      <button type="button" disabled={returnDisabled} onClick={onReturn}>
        パレットに戻す
      </button>
    </div>
  );
}
