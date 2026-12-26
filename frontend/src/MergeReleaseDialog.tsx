import './merge-release-dialog.css';
import { useEffect, useId, useRef, useState } from "react";

type Endpoint = "source" | "target";
export type MergeReleasePreview = {
  revision: string;
  sources: { id: string; label: string }[];
  choices: { linkId: string; end: Endpoint; label: string; sourceConceptId: string; targetConceptId: string }[];
};
export type MergeReleaseSelection = {
  revision: string;
  assignments: { linkId: string; end: Endpoint; conceptId: string }[];
};

export default function MergeReleaseDialog({ plan, conceptLabels, disabled, onCancel, onConfirm }: {
  plan: MergeReleasePreview;
  conceptLabels: ReadonlyMap<string, string>;
  disabled: boolean;
  onCancel: () => void;
  onConfirm: (selection: MergeReleaseSelection) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const title = useId();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    if (!element) return;
    element.showModal();
    return () => {
      element.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  function cancel() {
    if (!pending.current) onCancel();
  }

  const keyOf = ({ linkId, end }: MergeReleasePreview["choices"][number]) => linkId + "/" + end;
  const ready = plan.choices.every((choice) => Boolean(answers[keyOf(choice)]));

  async function confirm() {
    if (!ready || disabled || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      await onConfirm({
        revision: plan.revision,
        assignments: plan.choices.map((choice) => ({
          linkId: choice.linkId, end: choice.end, conceptId: answers[keyOf(choice)]!,
        })),
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "マージを解除できませんでした。");
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby={title} className="merge-release-dialog"
      onCancel={(event) => { event.preventDefault(); cancel(); }}>
      <h2 id={title}>マージを解除</h2>
      <p>直近のマージを解除し、「{plan.sources.map(({ label }) => label).join("」と「")}」に戻します。</p>
      {plan.choices.length > 0 && <p>マージ後に追加されたリンクの接続先を選んでください。</p>}
      {plan.choices.map((choice, index) => {
        const key = keyOf(choice);
        const source = conceptLabels.get(choice.sourceConceptId) ?? "マージ済み概念";
        const target = conceptLabels.get(choice.targetConceptId) ?? "マージ済み概念";
        return (
          <label key={key}>
            {index + 1}. {source} → {target}「{choice.label}」の{choice.end === "source" ? "始点" : "終点"}
            <select value={answers[key] ?? ""} disabled={saving || disabled}
              onChange={(event) => setAnswers((current) => ({ ...current, [key]: event.target.value }))}>
              <option value="">接続先を選択</option>
              {plan.sources.map(({ id, label }, sourceIndex) =>
                <option key={id} value={id}>{String.fromCharCode(65 + sourceIndex)}. {label}</option>)}
            </select>
          </label>
        );
      })}
      {error && <p role="alert">{error}</p>}
      <div className="map-editor-drawer-actions">
        <button type="button" disabled={saving} onClick={cancel}>キャンセル</button>
        <button type="button" disabled={!ready || disabled || saving} onClick={() => void confirm()}>
          {saving ? "保存中…" : "解除を確定"}
        </button>
      </div>
    </dialog>
  );
}
