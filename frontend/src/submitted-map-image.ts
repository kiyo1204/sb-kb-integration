import type { HistoricalMapSnapshot as Graph } from "./MapPage";

type Point = { x: number; y: number };
type Box = Point & { w: number; h: number };
const font = '"Yu Gothic", "Meiryo", sans-serif';
const graphemes = new Intl.Segmenter("ja", { granularity: "grapheme" });
const xml = (text: string) =>
  text
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "�")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

// Preserve the learner's card origin and relationship label centre, including zeroes.
function boundary(box: Box, point: Point) {
  const dx = point.x - box.x,
    dy = point.y - box.y;
  const scale =
    Math.max(Math.abs(dx) / (box.w / 2), Math.abs(dy) / (box.h / 2)) || 1;
  return { x: box.x + dx / scale, y: box.y + dy / scale };
}
function defaultLabel(a: Box, b: Box, offset: number) {
  if (a.x === b.x && a.y === b.y) return { x: a.x, y: a.y + a.h / 2 + 34 };
  const s = boundary(a, b),
    t = boundary(b, a);
  const dx = t.x - s.x,
    dy = t.y - s.y,
    length = Math.hypot(dx, dy) || 1;
  return {
    x: (s.x + t.x - (dy * offset) / length) / 2,
    y: (s.y + t.y + (dx * offset) / length) / 2 - 9,
  };
}

export function drawSubmission(graph: Graph) {
  if (graph.concepts.length > 2000 || graph.links.length > 5000)
    throw new Error("画像化できる要素数の上限を超えました。");
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) throw new Error("画像を作成できません。");
  const nodes = new Map<string, Box>();
  const lines: string[] = [],
    cards: string[] = [];
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  function label(text: string, point: Point, node: boolean) {
    const size = node ? 18 : 14,
      step = node ? 25 : 20,
      limit = node ? 162 : 132;
    if (text.length > 2000)
      throw new Error("画像化できる文字数の上限を超えました。");
    ctx!.font = (node ? "bold " : "") + size + "px " + font;
    const rows: string[] = [];
    for (const para of text.split(/\r\n?|\n/u)) {
      let row = "";
      for (const { segment: char } of graphemes.segment(para)) {
        if (row && ctx!.measureText(row + char).width > limit) {
          rows.push(row);
          row = "";
        }
        row += char;
      }
      rows.push(row);
    }
    const w = node
      ? 190
      : 18 +
        Math.ceil(Math.max(...rows.map((row) => ctx!.measureText(row).width)));
    const h = node
      ? Math.max(88, 24 + rows.length * step)
      : 10 + rows.length * step;
    const x = node ? point.x : point.x - w / 2,
      y = node ? point.y : point.y - h / 2;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + w);
    bottom = Math.max(bottom, y + h);
    const cx = x + w / 2,
      cy = y + h / 2;
    const spans = rows
      .map(
        (row, i) =>
          `<tspan x="${cx}" y="${cy + (i - (rows.length - 1) / 2) * step + size * 0.34}">${xml(row)}</tspan>`,
      )
      .join("");
    cards.push(
      `<g><title>${xml(text)}</title><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${node ? 10 : 5}" fill="${node ? "#f3f8fe" : "#ffffff"}" stroke="${node ? "#2b5273" : "#94a3b8"}" stroke-width="${node ? 2 : 1}"/><text text-anchor="middle" xml:space="preserve" font-size="${size}" font-weight="${node ? 700 : 400}">${spans}</text></g>`,
    );
    return { x: cx, y: cy, w, h };
  }
  for (const c of graph.concepts) {
    if (c.mergedIntoConceptId == null)
      nodes.set(c.id, label(c.label, { x: c.positionX, y: c.positionY }, true));
  }
  const parallel = new Map<string, Graph["links"]>();
  for (const edge of graph.links) {
    const key = edge.sourceConceptId + ":" + edge.targetConceptId;
    const group = parallel.get(key) ?? [];
    group.push(edge);
    parallel.set(key, group);
  }
  for (const group of parallel.values()) {
    group.forEach((edge, i) => {
      const a = nodes.get(edge.sourceConceptId)!,
        b = nodes.get(edge.targetConceptId)!;
      const center =
        edge.labelPositionX != null && edge.labelPositionY != null
          ? { x: edge.labelPositionX, y: edge.labelPositionY }
          : defaultLabel(a, b, (i - (group.length - 1) / 2) * 24 +
              (a !== b && parallel.has(edge.targetConceptId + ":" + edge.sourceConceptId) ? group.length * 12 : 0));
      const start =
        a === b
          ? { x: a.x + a.w * 0.18, y: a.y + a.h / 2 }
          : boundary(a, center);
      const end =
        a === b
          ? { x: a.x - a.w * 0.18, y: a.y + a.h / 2 }
          : boundary(b, center);
      label(edge.label, center, false);
      lines.push(
        `<path d="M ${start.x} ${start.y} L ${center.x} ${center.y} L ${end.x} ${end.y}" marker-end="url(#arrow)" />`,
      );
    });
  }
  if (!nodes.size) {
    left = top = 0;
    right = 240;
    bottom = 100;
    cards.push(
      '<text x="120" y="55" text-anchor="middle">概念のない提出マップ</text>',
    );
  }
  const width = Math.ceil(right - left) + 48,
    height = Math.ceil(bottom - top) + 48;
  if (!Number.isFinite(width * height) || width > 32768 || height > 32768)
    throw new Error("画像の寸法が上限を超えました。");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${left - 24} ${top - 24} ${width} ${height}" font-family='${font}'>
  <defs><marker id="arrow" markerWidth="13" markerHeight="12" refX="12" refY="6" orient="auto" markerUnits="userSpaceOnUse"><path d="M0 0L13 6L0 12Z" fill="#334155"/></marker></defs>
  <rect x="${left - 24}" y="${top - 24}" width="${width}" height="${height}" fill="white"/>
  <g fill="none" stroke="#334155" stroke-width="2">${lines.join("")}</g>${cards.join("")}</svg>`;
  return { width, height, svg };
}

export type Drawing = ReturnType<typeof drawSubmission>;
export const svgBlob = ({ svg }: Drawing) =>
  new Blob([svg], { type: "image/svg+xml;charset=utf-8" });

export async function pngBlob(drawing: Drawing) {
  const { width, height } = drawing;
  // Keep long maps within browser canvas and image-decoder budgets.
  const scale = Math.min(
    1,
    8192 / width,
    8192 / height,
    Math.sqrt(16_000_000 / (width * height)),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const url = URL.createObjectURL(svgBlob(drawing));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("PNGを作成できません。");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(new Error("PNGを作成できません。")),
        "image/png",
      ),
    );
  } finally {
    URL.revokeObjectURL(url);
    canvas.width = 0;
  }
}
