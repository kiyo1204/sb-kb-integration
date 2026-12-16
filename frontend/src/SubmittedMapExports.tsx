import { useEffect, useMemo, useRef, useState } from "react";
import { apiFetch, getAuthenticationRevision, subscribeObservationContext } from "./auth-client";
import {
  mapNames,
  parseSubmittedMaps,
  type Participant,
  type MapResult,
} from "./submitted-map-data";
import {
  drawSubmission,
  pngBlob,
  svgBlob,
  type Drawing,
} from "./submitted-map-image";
import type { RunKind } from "./experiment-run-list-location";
import { MapArchive } from "./submitted-map-zip";
import "./submitted-map-exports.css";

function baseName(kind: MapResult["kind"]) {
  return kind === "INTEGRATION" ? kind : mapNames[kind];
}

function saveFile(blob: Blob, name: string) {
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(href), 30000);
}

function csvCell(value: string) {
  // Keep participant-provided labels literal when opened in a spreadsheet.
  const literal = /^\s*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(value)
    ? "'" + value
    : value;
  return '"' + literal.replaceAll('"', '""') + '"';
}

async function batch(
  runId: string,
  participants: Participant[],
  progress: (text: string) => void,
  check: () => void,
) {
  const archive = new MapArchive();
  const manifest = [
    [
      "実施ID",
      "実施区分",
      "フォルダ",
      "仮名",
      "セッションID",
      "種類",
      "提出状態",
      "提出方式",
      "提出日時（UTC）",
      "欠測理由",
      "PNG",
      "SVG",
    ],
  ];
  for (const [index, p] of participants.entries()) {
    check();
    progress(`ZIP作成中（${index + 1} / ${participants.length}人）`);
    for (const map of p.maps) {
      check();
      const path = p.number + "/" + baseName(map.kind);
      let svg: Blob | undefined;
      let png: Blob | undefined;
      let reason = map.reason ?? "";
      if (map.graph) {
        try {
          const image = drawSubmission(map.graph);
          svg = svgBlob(image);
          png = await pngBlob(image);
        } catch (err) {
          reason = err instanceof Error && !(err instanceof DOMException)
            ? err.message : "提出画像の生成に失敗しました。";
        }
        check();
        // An archive limit error aborts the entire ZIP. Per-image failures
        // are reported in the manifest without discarding other submissions.
        if (svg) await archive.add(path + ".svg", svg);
        check();
        if (png) await archive.add(path + ".png", png);
      }
      manifest.push([
        runId,
        p.runKind,
        p.number,
        p.participantCode,
        p.id,
        baseName(map.kind),
        map.status,
        map.method ?? "",
        map.submittedAt ?? "",
        reason,
        png ? path + ".png" : "",
        svg ? path + ".svg" : "",
      ]);
    }
  }
  const csv = manifest.map((row) => row.map(csvCell).join(",")).join("\r\n");
  await archive.add("提出状況一覧.csv", new Blob(["\uFEFF", csv, "\r\n"]));
  return archive.finish();
}

function MapCard({
  map,
  busy,
  onSave,
}: {
  map: MapResult;
  busy: boolean;
  onSave: (map: MapResult, image: Drawing, format: "png" | "svg") => void;
}) {
  const [zoom, setZoom] = useState(false);
  const drawing = useMemo(() => {
    try {
      return map.graph ? drawSubmission(map.graph) : null;
    } catch {
      return null;
    }
  }, [map.graph]);
  const label = mapNames[map.kind];
  return (
    <article className="submitted-map-card">
      <h4>{label}</h4>
      <span>
        {map.status}
        {map.method && " · " + map.method}
      </span>
      {map.reason && <p>{map.reason}</p>}
      {map.graph && !drawing && (
        <p role="alert">提出画像を描画できませんでした。</p>
      )}
      {map.submittedAt && (
        <time dateTime={map.submittedAt}>
          {new Date(map.submittedAt).toLocaleString("ja-JP")}
        </time>
      )}
      {drawing && map.graph && map.submittedAt && (
        <>
          <div
            className="submitted-map-frame"
            tabIndex={zoom ? 0 : undefined}
            role="region"
            aria-label={label + "の提出画像"}
          >
            <img
              className={zoom ? "is-original" : ""}
              src={
                "data:image/svg+xml;charset=utf-8," +
                encodeURIComponent(drawing.svg)
              }
              alt={label + "の提出マップ"}
            />
          </div>
          <button
            type="button"
            aria-pressed={zoom}
            onClick={() => setZoom(!zoom)}
          >
            {zoom ? "全体を表示" : "原寸で表示"}
          </button>
          <div className="submitted-map-actions">
            <button
              className="session-secondary-button"
              type="button"
              disabled={busy}
              onClick={() => onSave(map, drawing, "png")}
            >
              PNGを保存
            </button>
            <button
              className="session-secondary-button"
              type="button"
              disabled={busy}
              onClick={() => onSave(map, drawing, "svg")}
            >
              SVGを保存
            </button>
          </div>
          <MapText map={map.graph} />
        </>
      )}
    </article>
  );
}

function MapText({ map }: { map: NonNullable<MapResult["graph"]> }) {
  const nodes = map.concepts.filter((c) => c.mergedIntoConceptId == null);
  const numbers = new Map(nodes.map((c, i) => [c.id, i + 1]));
  const labels = new Set<string>();
  const duplicates = new Set<string>();
  for (const node of nodes) {
    if (labels.has(node.label)) duplicates.add(node.label);
    labels.add(node.label);
  }
  return (
    <details>
      <summary>
        概念 {nodes.length}件・関係語 {map.links.length}件
      </summary>
      <ol>
        {nodes.map((c) => (
          <li key={c.id}>
            <span>{c.label}</span>
            {duplicates.has(c.label) && (
              <small>
                （左上の位置 {c.positionX}, {c.positionY}）
              </small>
            )}
          </li>
        ))}
      </ol>
      <ul>
        {map.links.map((l) => (
          <li key={l.id}>
            {numbers.get(l.sourceConceptId)} → {numbers.get(l.targetConceptId)}·{" "}
            {l.label}
          </li>
        ))}
      </ul>
    </details>
  );
}

type PanelProps = { runId: string; runKind: RunKind };
export function SubmittedMapExports(props: PanelProps) {
  return <RunPanel key={props.runId + props.runKind} {...props} />;
}

function RunPanel({ runId, runKind }: PanelProps) {
  const [people, setPeople] = useState<Participant[]>();
  const [selected, setSelected] = useState(0);
  const [view, setView] = useState<MapResult["kind"] | "all">("all");
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const loadButton = useRef<HTMLButtonElement>(null);
  const current = people?.[selected];
  const busy = !!pending;
  useEffect(() => {
    const revision = getAuthenticationRevision();
    const unsubscribe = subscribeObservationContext(() => {
      if (revision === getAuthenticationRevision()) return;
      request.current?.abort();
      setPeople(undefined);
      setError("");
    });
    return () => {
      unsubscribe();
      request.current?.abort();
    };
  }, []);

  async function perform(
    operation: (signal: AbortSignal, check: () => void) => Promise<void>,
    message: string,
  ) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const rev = getAuthenticationRevision();
    setPending(message);
    setError("");
    try {
      await operation(controller.signal, () => {
        if (controller.signal.aborted || rev !== getAuthenticationRevision())
          throw new Error("操作を中止しました。");
      });
    } catch (err) {
      if (!controller.signal.aborted)
        setError(
          err instanceof Error &&
            !(
              err instanceof TypeError ||
              err instanceof DOMException ||
              err instanceof SyntaxError
            )
            ? err.message
            : "処理できませんでした。通信環境と対象を確認し、再度お試しください。",
        );
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending("");
      }
    }
  }

  function load() {
    void perform(async (signal, check) => {
      setPeople(undefined);
      const response = await apiFetch(
        "/api/research/experiment-runs/" +
          encodeURIComponent(runId) +
          "/research.json",
        { signal, cache: "no-store" },
      );
      if (!response.ok)
        throw new Error(
          "提出マップを取得できませんでした。実施と閲覧権限を確認してください。",
        );
      const data = parseSubmittedMaps(await response.json(), runId, runKind);
      await document.fonts.ready;
      check();
      setSelected(0);
      setView("all");
      setPeople(data);
    }, "提出マップを読み込み中…");
  }

  function save(map: MapResult, image: Drawing, format: "png" | "svg") {
    if (!current) return;
    void perform(async (_, check) => {
      const file = format === "png" ? await pngBlob(image) : svgBlob(image);
      check();
      saveFile(
        file,
        [runId, current.number, baseName(map.kind)].join("-") + "." + format,
      );
    }, "画像を作成中…");
  }

  function saveAll() {
    if (!people?.length) return;
    void perform(async (_, check) => {
      const file = await batch(runId, people, setPending, check);
      check();
      saveFile(file, "run-" + runId + "-提出マップ.zip");
    }, "ZIP作成中…");
  }

  return (
    <section
      className="material-panel material-series submitted-map-exports"
      aria-label="提出マップの比較と保存"
    >
      <h2>提出マップの比較と保存</h2>
      <p>
        参加者を選んで最終提出マップを比較できます。提出状態と欠測理由は、画面とZIP内の提出状況一覧で確認できます。
      </p>
      <div className="submitted-map-actions" role="group" aria-label="提出マップの取得と一括保存">
        <button
          ref={loadButton}
          type="button"
          disabled={busy}
          className="session-secondary-button"
          onClick={load}
        >
          {people ? "提出マップを再読み込み" : "提出マップを読み込む"}
        </button>
        {current && (
          <>
            <button
              type="button"
              disabled={busy}
              className="session-primary-button"
              onClick={saveAll}
            >
              全参加者をZIPで保存
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setPeople(undefined);
                setError("");
                loadButton.current?.focus();
              }}
            >
              比較を閉じる
            </button>
          </>
        )}
        {busy && (
          <button type="button" onClick={() => request.current?.abort()}>
            中止
          </button>
        )}
      </div>
      {pending && <p role="status">{pending}</p>}
      {error && (
        <p role="alert" className="session-error">
          {error}
        </p>
      )}
      {people?.length === 0 && <p role="status">対象の参加者はいません。</p>}
      {people && current && (
        <>
          <div className="submitted-map-selection">
            <label>
              比較する参加者
              <select
                disabled={busy}
                value={selected}
                onChange={(e) => setSelected(Number(e.target.value))}
              >
                {people.map((p, i) => (
                  <option key={p.id} value={i}>
                    {p.number} · {p.participantCode}
                  </option>
                ))}
              </select>
            </label>
            <div
              className="submitted-map-switch"
              role="group"
              aria-label="比較するマップ"
            >
              <button
                type="button"
                aria-pressed={view === "all"}
                onClick={() => setView("all")}
              >
                すべて
              </button>
              {current.maps.map((m) => (
                <button
                  type="button"
                  key={m.kind}
                  aria-pressed={view === m.kind}
                  onClick={() => setView(m.kind)}
                >
                  {mapNames[m.kind]}
                </button>
              ))}
            </div>
          </div>
          <div className="submitted-map-grid" data-single={view !== "all"}>
            {current.maps
              .filter((m) => view === "all" || m.kind === view)
              .map((map) => (
                <MapCard
                  key={current.id + map.kind}
                  map={map}
                  busy={busy}
                  onSave={save}
                />
              ))}
          </div>
        </>
      )}
    </section>
  );
}
