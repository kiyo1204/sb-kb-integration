import { useLayoutEffect, useState, type RefObject } from "react";
import { conceptLabelFontSize } from "./concept-display-labels";

const mainCanvasSelector =
  ".map-editor-page.is-learner.is-experiment:is(.is-prior, .is-kb, .is-integration) .map-editor-canvas-column > .is-map-editor-canvas > .concept-canvas-viewport > .concept-canvas";
const fontProperty = "--concept-label-font-size";
const minimumFontSize = 16;
const maximumCacheEntries = 512;

type MeasuredLabel = { signature: string; readOnly: boolean };
type PendingLabel = {
  nodes: { node: HTMLElement; signature: string }[];
  key: string;
  probe: HTMLDivElement;
  budget: number;
  size: number;
};

// Cache per mounted canvas. The weak map also avoids style reads for unchanged
// DOM elements after graph updates (including position-only changes).
function createLabelMeasurements() {
  let applied = new WeakMap<HTMLElement, MeasuredLabel>();
  const sizes = new Map<string, number>();

  function update(canvas: HTMLDivElement, preserveDuringLock: boolean, invalidate = false) {
    if (!canvas.matches(mainCanvasSelector)) return;
    if (invalidate) {
      applied = new WeakMap();
      sizes.clear();
    }
    const pending = new Map<string, PendingLabel>();
    const writes: { node: HTMLElement; signature: string; size: number }[] = [];
    const readOnly = canvas.classList.contains("is-read-only");

    for (const node of canvas.querySelectorAll<HTMLElement>(":scope > .concept-node")) {
      const heading = node.querySelector<HTMLElement>(":scope > h3");
      if (!heading) continue;
      const text = heading.textContent ?? "";
      const tags = [...node.children].filter((child) => child !== heading) as HTMLElement[];
      const signature = JSON.stringify([text, tags.map((tag) => [tag.className, tag.textContent])]);
      const previous = applied.get(node);
      // A transient save lock removes the editable border, increasing the
      // available space. Keep the already fitted label stable until unlock.
      if (previous?.signature === signature &&
        (previous.readOnly === readOnly || preserveDuringLock)) continue;

      const initialSize = conceptLabelFontSize(text);
      if (initialSize === minimumFontSize) {
        writes.push({ node, signature, size: initialSize });
        continue;
      }

      const nodeStyle = getComputedStyle(node);
      const textStyle = getComputedStyle(heading);
      const width = parseFloat(nodeStyle.width) -
        parseFloat(nodeStyle.borderLeftWidth) - parseFloat(nodeStyle.borderRightWidth) -
        parseFloat(nodeStyle.paddingLeft) - parseFloat(nodeStyle.paddingRight);
      const budget = parseFloat(nodeStyle.minHeight) -
        parseFloat(nodeStyle.borderTopWidth) - parseFloat(nodeStyle.borderBottomWidth) -
        parseFloat(nodeStyle.paddingTop) - parseFloat(nodeStyle.paddingBottom) -
        tags.reduce((height, tag) => {
          // offsetHeight rounds after zoom has affected layout. Round the
          // computed logical border box instead, so a restored zoom does not
          // change the font decision for the same label.
          const style = getComputedStyle(tag);
          const boxHeight = parseFloat(style.height) + (style.boxSizing === "border-box" ? 0 :
            parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) +
            parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth));
          return height + (Number.isFinite(boxHeight) ? Math.round(boxHeight) : tag.offsetHeight);
        }, 0);
      const typography = {
        fontFamily: textStyle.fontFamily,
        fontWeight: textStyle.fontWeight,
        fontStyle: textStyle.fontStyle,
        letterSpacing: textStyle.letterSpacing,
        wordBreak: textStyle.wordBreak,
        overflowWrap: textStyle.overflowWrap,
      };
      const key = JSON.stringify([text, initialSize, width, budget, typography]);
      const cached = sizes.get(key);
      if (cached !== undefined) {
        writes.push({ node, signature, size: cached });
        continue;
      }
      const existing = pending.get(key);
      if (existing) {
        existing.nodes.push({ node, signature });
        continue;
      }
      const probe = document.createElement("div");
      Object.assign(probe.style, typography, {
        width: `${width}px`,
        fontSize: `${initialSize}px`,
        lineHeight: "1.35",
        textAlign: "center",
        whiteSpace: "normal",
        minHeight: "0",
        maxHeight: "none",
        height: "auto",
        margin: "0",
        padding: "0",
        border: "0",
        boxSizing: "content-box",
      });
      probe.textContent = text;
      pending.set(key, { nodes: [{ node, signature }], key, probe, budget, size: initialSize });
    }

    if (pending.size > 0) {
      // Inspect the same unzoomed wrapping as the comparison prototype.
      // Batch the reads for each font size before writing any smaller sizes.
      const container = document.createElement("div");
      container.setAttribute("aria-hidden", "true");
      container.className = "concept-label-measurements";
      Object.assign(container.style, {
        position: "fixed", left: "-20000px", top: "0",
        visibility: "hidden", pointerEvents: "none",
      });
      for (const item of pending.values()) container.append(item.probe);
      document.body.append(container);
      try {
        let active = [...pending.values()];
        while (active.length > 0) {
          active = active.filter((item) =>
            item.size > minimumFontSize && item.probe.offsetHeight > item.budget + 0.5,
          );
          for (const item of active) {
            item.size--;
            item.probe.style.fontSize = `${item.size}px`;
          }
        }
      } finally {
        container.remove();
      }
      for (const item of pending.values()) {
        sizes.set(item.key, item.size);
        if (sizes.size > maximumCacheEntries) {
          const oldest = sizes.keys().next().value;
          if (oldest !== undefined) sizes.delete(oldest);
        }
        for (const { node, signature } of item.nodes) {
          writes.push({ node, signature, size: item.size });
        }
      }
    }

    for (const { node, signature, size } of writes) {
      if (node.style.getPropertyValue(fontProperty) !== `${size}px`) {
        node.style.setProperty(fontProperty, `${size}px`);
      }
      applied.set(node, { signature, readOnly });
    }
  }

  return update;
}

export function useAdaptiveConceptLabelSizes(
  canvasRef: RefObject<HTMLDivElement | null>,
  concepts: readonly { id: string; label: string }[],
  displayLabels: ReadonlyMap<string, string> | undefined,
  readOnly: boolean,
  preserveDuringLock: boolean,
) {
  const [update] = useState(createLabelMeasurements);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (canvas) update(canvas, preserveDuringLock);
  }, [canvasRef, concepts, displayLabels, readOnly, preserveDuringLock, update]);

  useLayoutEffect(() => {
    // A newly available font can change wrapping without changing the label.
    // Invalidate only on font settlement, never on node ResizeObserver events.
    const onFontsSettled = () => {
      const canvas = canvasRef.current;
      if (canvas) update(canvas, preserveDuringLock, true);
    };
    document.fonts.addEventListener("loadingdone", onFontsSettled);
    document.fonts.addEventListener("loadingerror", onFontsSettled);
    return () => {
      document.fonts.removeEventListener("loadingdone", onFontsSettled);
      document.fonts.removeEventListener("loadingerror", onFontsSettled);
    };
  }, [canvasRef, preserveDuringLock, update]);
}
