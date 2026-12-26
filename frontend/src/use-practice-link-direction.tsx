import { useRef, useState } from "react";

type Endpoints = { sourceConceptId: string; targetConceptId: string };
type Link = Endpoints & { id: string };
type Reversal = { id: string; before: Endpoints; after: Endpoints };

function sameEndpoints(link: Endpoints, endpoints: Endpoints) {
  return link.sourceConceptId === endpoints.sourceConceptId &&
    link.targetConceptId === endpoints.targetConceptId;
}

// Practice graphs use their own storage, with no learner-map history endpoint.
export function usePracticeLinkDirection<T extends Link>(
  link: T | undefined,
  blocked: boolean,
  save: (link: T, source: string, target: string) => Promise<void>,
) {
  const [history, setHistory] = useState<{ undo: Reversal[]; redo: Reversal[] }>({ undo: [], redo: [] });
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [failure, setFailure] = useState<{ linkId: string; message: string } | null>(null);
  const undo = history.undo.at(-1);
  const redo = history.redo.at(-1);
  const canUndo = !!link && undo?.id === link.id && sameEndpoints(link, undo.after);
  const canRedo = !!link && redo?.id === link.id && sameEndpoints(link, redo.before);
  const reverseDisabled = blocked || saving || !link?.sourceConceptId || !link.targetConceptId ||
    link.sourceConceptId === link.targetConceptId;

  async function change(action: "reverse" | "undo" | "redo") {
    if (!link || reverseDisabled || savingRef.current) return;
    const entry = {
      id: link.id,
      before: { sourceConceptId: link.sourceConceptId, targetConceptId: link.targetConceptId },
      after: { sourceConceptId: link.targetConceptId, targetConceptId: link.sourceConceptId },
    };
    const next = action === "undo" ? (canUndo ? undo?.before : null)
      : action === "redo" ? (canRedo ? redo?.after : null) : entry.after;
    if (!next) return;
    savingRef.current = true;
    setSaving(true);
    setFailure(null);
    try {
      await save(link, next.sourceConceptId, next.targetConceptId);
      if (action === "undo" && undo) setHistory({ undo: history.undo.slice(0, -1), redo: [...history.redo, undo] });
      else if (action === "redo" && redo) setHistory({ undo: [...history.undo, redo], redo: history.redo.slice(0, -1) });
      else setHistory({ undo: [...history.undo.slice(-99), entry], redo: [] });
    } catch (error) {
      setFailure({ linkId: link.id, message: error instanceof Error ? error.message : "リンクの向きを変更できませんでした。" });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return {
    onReverse: () => void change("reverse"),
    reverseDisabled,
    directionHistory: <>
      {canUndo && <button type="button" disabled={reverseDisabled} onClick={() => void change("undo")}>反転を元に戻す</button>}
      {canRedo && <button type="button" disabled={reverseDisabled} onClick={() => void change("redo")}>反転をやり直す</button>}
      {failure && failure.linkId === link?.id && <p role="alert">{failure.message}</p>}
    </>,
  };
}
