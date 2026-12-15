import { useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import "./map-contents.css";

export type MapContentTarget = { kind: "concept" | "link"; id: string };

type ContentConcept = { id: string; label: string };
type ContentLink = { id: string; label: string; source: string; target: string };

export default function MapContents({
  concepts,
  links,
  highlight,
  onHighlight,
  isInView,
}: {
  concepts: readonly ContentConcept[];
  links: readonly ContentLink[];
  highlight: MapContentTarget | null;
  onHighlight: (target: MapContentTarget | null) => void;
  isInView: (target: MapContentTarget) => boolean;
}) {
  const panelId = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const highlightButton = useRef<HTMLButtonElement>(null);
  const region = useRef<HTMLElement>(null);
  const restoreScroll = useRef<{ left: number; top: number } | null>(null);
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState<MapContentTarget | null>(null);
  const [highlightMessage, setHighlightMessage] = useState("");

  const selectedItems = selection?.kind === "link" ? links : concepts;
  const selectedIndex = selection ? selectedItems.findIndex(({ id }) => id === selection.id) : -1;
  if (selection && selectedIndex === -1) setSelection(null);
  const concept = selection?.kind === "concept" ? concepts[selectedIndex] : undefined;
  const link = selection?.kind === "link" ? links[selectedIndex] : undefined;
  const optionValue = selectedIndex < 0 ? "" : `${selection?.kind}:${selectedIndex}`;
  const parallel = link && links.some((other) => other.id !== link.id &&
    link.source === other.source && link.target === other.target);

  useLayoutEffect(() => {
    const saved = restoreScroll.current;
    if (open) {
      region.current?.focus({ preventScroll: true });
      region.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else if (saved) {
      restoreScroll.current = null;
      opener.current?.focus({ preventScroll: true });
      window.scrollTo(saved);
    }
  }, [open]);

  function close() {
    onHighlight(null);
    setSelection(null);
    setOpen(false);
  }

  function dismiss(event: KeyboardEvent) {
    if (open && event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.stopPropagation();
      event.preventDefault();
      close();
    }
  }

  return (
    <div className="map-contents" onKeyDown={dismiss}>
      <button
        ref={opener}
        type="button"
        className="session-secondary-button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          if (open) close();
          else {
            restoreScroll.current = { left: window.scrollX, top: window.scrollY };
            setOpen(true);
          }
        }}
      >
        マップの内容一覧
      </button>
      <section
        className="map-contents-panel"
        id={panelId}
        aria-labelledby={`${panelId}-title`}
        hidden={!open}
        ref={region}
        tabIndex={-1}
      >
        {open && <>
          <header className="map-contents-header">
            <h2 id={`${panelId}-title`}>マップの内容一覧</h2>
            <button className="session-secondary-button" type="button" onClick={close}>閉じる</button>
          </header>
          <p>概念 {concepts.length}件・関係語 {links.length}件</p>
          {concepts.length + links.length > 0 ? (
            <label className="map-contents-field" htmlFor={`${panelId}-target`}>
              全文を読む対象
              <select
                id={`${panelId}-target`}
                value={optionValue}
                onChange={(event) => {
                  const [kind, index] = event.currentTarget.value.split(":");
                  const item = (kind === "link" ? links : concepts)[Number(index)];
                  setSelection(item && (kind === "concept" || kind === "link") ? { kind, id: item.id } : null);
                  onHighlight(null);
                }}
              >
                <option value="">対象を選択</option>
                {concepts.length > 0 && <optgroup label="概念">
                  {concepts.map(({ id, label }, index) => <option key={id} value={`concept:${index}`}>{label}</option>)}
                </optgroup>}
                {links.length > 0 && <optgroup label="関係語">
                  {links.map(({ id, label }, index) => (
                    <option key={id} value={`link:${index}`}>関係語 {index + 1}{" "}{label}</option>
                  ))}
                </optgroup>}
              </select>
            </label>
          ) : <p>マップにはまだ概念や関係語がありません。</p>}
          {concept && <p className="map-contents-full">{concept.label}</p>}
          {link && <>
            <dl className="map-contents-relation">
              <div><dt>始点</dt><dd>{concepts.find(({ id }) => id === link.source)?.label}</dd></div>
              <div><dt>関係語</dt><dd>{link.label}</dd></div>
              <div><dt>終点</dt><dd>{concepts.find(({ id }) => id === link.target)?.label}</dd></div>
            </dl>
            {link.source === link.target && <p>自己ループ</p>}
            {parallel && <p>平行リンク</p>}
          </>}
          {selection && selectedIndex !== -1 && (
            <div className="map-contents-actions">
              <button ref={highlightButton} className="session-secondary-button" type="button" onClick={() => {
                setHighlightMessage(isInView(selection)
                  ? "対象を強調しました。"
                  : "対象を強調しました。表示範囲外のため、マップをスクロールして確認してください。");
                onHighlight(selection);
              }}>マップで強調</button>
              {highlight && <button className="session-secondary-button" type="button" onClick={() => {
                onHighlight(null);
                highlightButton.current?.focus({ preventScroll: true });
              }}>強調を解除</button>}
            </div>
          )}
          <p role="status">{highlight ? highlightMessage : ""}</p>
        </>}
      </section>
    </div>
  );
}
