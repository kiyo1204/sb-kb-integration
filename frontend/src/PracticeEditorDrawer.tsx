import { useId, type FormEvent } from "react";
import ConceptNameField from "./ConceptNameField";
import type { PracticeConcept, PracticeLink } from "./practice-progress";

export default function PracticeEditorDrawer({
  drawer, close, conceptLabel, setConceptLabel, linkLabel, setLinkLabel, editLabel, setEditLabel,
  activeConcept, activeLink, links, addConcept, startLinkCreation, editConnection,
  connectionAction = "edit", saveSelection, deleteSelection, duplicateNameConcepts,
}: {
  drawer: { kind: "add-concept" | "add-link" | "edit-concept" | "edit-link" };
  close: () => void;
  conceptLabel: string;
  setConceptLabel: (value: string) => void;
  linkLabel: string;
  setLinkLabel: (value: string) => void;
  editLabel: string;
  setEditLabel: (value: string) => void;
  activeConcept: (PracticeConcept & { isMergeResult?: boolean }) | undefined;
  duplicateNameConcepts?: readonly PracticeConcept[];
  activeLink: PracticeLink | undefined;
  links: PracticeLink[];
  addConcept: (event: FormEvent) => void;
  startLinkCreation: (event: FormEvent) => void;
  editConnection: () => void;
  connectionAction?: "edit" | "disconnect";
  saveSelection: (event: FormEvent) => void;
  deleteSelection: () => void;
}) {
  const fieldId = useId();
  return (
    <aside className="map-editor-drawer" aria-label="マップ編集">
      <div className="map-editor-drawer-heading">
        <h2>
          {drawer.kind === "add-concept"
            ? "概念を追加"
            : drawer.kind === "add-link"
              ? "リンクを追加"
              : drawer.kind === "edit-concept"
                ? "概念を編集"
                : "リンクを編集"}
        </h2>
        <button
          type="button"
          aria-label="編集を閉じる"
          onClick={close}
        >
          ×
        </button>
      </div>
      {drawer.kind === "add-concept" && (
        <form className="map-editor-drawer-form" onSubmit={addConcept}>
          <label htmlFor={fieldId}>概念名</label>
          <ConceptNameField
            id={fieldId}
            autoFocus
            value={conceptLabel}
            concepts={duplicateNameConcepts}
            onChange={(event) => setConceptLabel(event.target.value)}
          />
          <div className="map-editor-drawer-actions">
            <button type="button" className="is-secondary" onClick={close}>
              キャンセル
            </button>
            <button type="submit" disabled={!conceptLabel.trim()}>
              概念を追加
            </button>
          </div>
        </form>
      )}

      {drawer.kind === "add-link" && (
        <form className="map-editor-drawer-form" onSubmit={startLinkCreation}>
          <label htmlFor={fieldId}>リンク名</label>
          <input
            id={fieldId}
            type="text"
            autoComplete="off"
            autoFocus
            value={linkLabel}
            onChange={(event) => setLinkLabel(event.target.value)}
            required
          />
          <p className="map-editor-drawer-hint">
            接続を開始した後、リンクの両端を概念へドラッグします。
          </p>
          <div className="map-editor-drawer-actions">
            <button type="button" className="is-secondary" onClick={close}>
              キャンセル
            </button>
            <button type="submit" disabled={!linkLabel.trim()}>
              接続を開始
            </button>
          </div>
        </form>
      )}

      {(drawer.kind === "edit-concept" || drawer.kind === "edit-link") && (
        <form className="map-editor-drawer-form" onSubmit={saveSelection}>
          {drawer.kind === "edit-concept" && activeConcept ? (
            <>
              <p className="map-editor-drawer-hint">
                選択中の概念：<strong>{activeConcept.label}</strong>。削除すると、この概念に接続するリンク
                {links.filter((link) => link.sourceConceptId === activeConcept.id || link.targetConceptId === activeConcept.id).length}件も削除されます。
                {activeConcept.isMergeResult && " 削除してもマージ前の2つの概念には戻りません。"}
              </p>
              <label htmlFor={fieldId}>概念名</label>
              <ConceptNameField
                key={activeConcept.id}
                id={fieldId}
                value={editLabel}
                concepts={duplicateNameConcepts}
                editedConcept={activeConcept}
                onChange={(event) => setEditLabel(event.target.value)}
              />
            </>
          ) : activeLink ? (
            <>
              <p className="map-editor-drawer-hint">
                選択中のリンク：<strong>{activeLink.label}</strong>
              </p>
              {activeLink.kitLinkItemId ? (
                <p className="link-label-fixed">キット由来のリンク名：<strong>{activeLink.label}</strong></p>
              ) : (
                <>
                  <label htmlFor={fieldId}>リンク名</label>
                  <input
                    id={fieldId}
                    type="text"
                    autoComplete="off"
                    value={editLabel}
                    onChange={(event) => setEditLabel(event.target.value)}
                    required
                  />
                </>
              )}
              <button type="button" className="is-secondary" onClick={editConnection}>
                {connectionAction === "disconnect" ? "接続を解除" : "接続を編集"}
              </button>
              <p className="map-editor-drawer-hint">
                {connectionAction === "disconnect"
                  ? "解除後、マップ上の丸をドラッグして両端をつなぎ直せます。"
                  : "接続を編集すると、マップ上の丸をドラッグして両端をつなぎ直せます。"}
              </p>
            </>
          ) : null}
          <div className="map-editor-drawer-actions">
            <button type="button" className="is-danger" onClick={deleteSelection}>
              {drawer.kind === "edit-concept" ? "削除" : "リンクを削除"}
            </button>
            {!activeLink?.kitLinkItemId && (
              <button type="submit" disabled={!editLabel.trim()}>保存</button>
            )}
          </div>
        </form>
      )}
    </aside>
  );
}
