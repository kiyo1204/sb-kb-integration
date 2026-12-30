import { LinkEditorFields } from "./KitPartActions";
import { useId, type FormEvent, type ReactNode } from "react";
import ConceptNameField from "./ConceptNameField";
import type { PracticeConcept, PracticeLink } from "./practice-progress";

export default function PracticeEditorDrawer({
  drawer, close, conceptLabel, setConceptLabel, linkLabel, setLinkLabel, editLabel, setEditLabel,
  activeConcept, activeLink, conceptLabels, links, addConcept, startLinkCreation, editConnection,
  onReverse, reverseDisabled, directionHistory,
  saveSelection, deleteSelection, returnKitPart = false, deleteBlocked = false, duplicateNameConcepts, releaseMerge, releaseFeedback,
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
  conceptLabels?: ReadonlyMap<string, string>;
  links: PracticeLink[];
  addConcept: (event: FormEvent) => void;
  startLinkCreation: (event: FormEvent) => void;
  editConnection: () => void;
  onReverse?: () => void;
  reverseDisabled?: boolean;
  directionHistory?: ReactNode;
  saveSelection: (event: FormEvent) => void;
  deleteSelection: () => void;
  returnKitPart?: boolean;
  deleteBlocked?: boolean;
  releaseMerge?: () => void;
  releaseFeedback?: string;
}) {
  const fieldId = useId();
  return (
    <aside className="map-editor-drawer kit-part-drawer" aria-label="マップ編集">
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
              <p>選択中の概念：<strong>{activeConcept.label}</strong></p>
              <p className="map-editor-drawer-hint">
                {activeConcept.isMergeResult && releaseMerge
                  ? "選択した概念の直近のマージを解除できます。"
                  : deleteBlocked
                    ? "接続しているリンクを先に取り除くか、別の概念へつなぎ直してください。"
                    : returnKitPart
                      ? "この概念をパレットに戻すと再配置できます。"
                      : "削除すると、この概念に接続するリンク" +
                    links.filter((link) => link.sourceConceptId === activeConcept.id || link.targetConceptId === activeConcept.id).length +
                    "件も削除されます。"}
              </p>
              {releaseFeedback && <p role="alert">{releaseFeedback}</p>}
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
              <LinkEditorFields label={activeLink.label}
                sourceLabel={conceptLabels?.get(activeLink.sourceConceptId) ?? "概念が見つかりません"}
                targetLabel={conceptLabels?.get(activeLink.targetConceptId) ?? "概念が見つかりません"}
                onEditConnection={editConnection}
                onReverse={onReverse} reverseDisabled={reverseDisabled} directionHistory={directionHistory} />
              {activeLink.kitLinkItemId ? (
                <p className="map-editor-drawer-hint">キット由来のリンク名：変更できません。</p>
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
            </>
          ) : null}
          <div className="map-editor-drawer-actions">
            {drawer.kind === "edit-concept" && activeConcept?.isMergeResult && releaseMerge ? (
              <button type="button" onClick={releaseMerge}>マージを解除</button>
            ) : (
              <button type="button" className="is-danger" disabled={deleteBlocked} onClick={deleteSelection}>
                {returnKitPart ? "パレットに戻す" : drawer.kind === "edit-concept" ? "削除" : "リンクを削除"}
              </button>
            )}
            {!activeLink?.kitLinkItemId && (
              <button type="submit" disabled={!editLabel.trim()}>保存</button>
            )}
          </div>
        </form>
      )}
    </aside>
  );
}
