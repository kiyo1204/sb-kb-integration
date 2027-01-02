import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { apiFetch, getObservationRevision, subscribeObservationContext } from "./auth-client";
import { ReadOnlyMapSnapshot, type HistoricalMapSnapshot } from "./MapPage";
import type { IntegrationNodeColorMode } from "./integration-display-settings";

type ColorMode = { integrationNodeColorMode?: IntegrationNodeColorMode | null };

type MapType = HistoricalMapSnapshot["mapType"];
type MapStatus = "submitted" | "skipped" | "missing";
type MapAvailability = { mapType: MapType; status: MapStatus };

const mapTypes = ["PRIOR", "KB", "INTEGRATION"] as const;
const titles: Record<MapType, string> = {
  PRIOR: "Scratch-Build",
  KB: "Kit-Build",
  INTEGRATION: "統合マップ",
};

function initialSelection(): MapType | null {
  const selected = new URL(window.location.href).searchParams.get("completedMap");
  return mapTypes.find((type) => type === selected) ?? null;
}

export default function CompletedSessionMaps({ sessionId, integrationNodeColorMode }: { sessionId: string } & ColorMode) {
  const revision = useSyncExternalStore(subscribeObservationContext, getObservationRevision);
  return <CompletedMaps key={sessionId + ":" + revision} sessionId={sessionId} revision={revision}
    integrationNodeColorMode={integrationNodeColorMode} />;
}

function CompletedMaps({ sessionId, revision, integrationNodeColorMode }: { sessionId: string; revision: number } & ColorMode) {
  const url = `/api/sessions/${sessionId}/completed-maps`;
  const [selected, setSelected] = useState(initialSelection);
  const [availability, setAvailability] = useState<MapAvailability[] | "error" | null>(null);
  const [retry, setRetry] = useState(0);
  const viewing = selected !== null;

  useEffect(() => {
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && getObservationRevision() === revision;
    let pending = false;
    async function load() {
      if (!current() || pending) return;
      pending = true;
      try {
        const response = await apiFetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error("completed_maps_unavailable");
        const result = await response.json() as { maps: MapAvailability[] };
        if (current()) setAvailability(result.maps);
      } catch {
        if (current()) setAvailability("error");
      } finally {
        pending = false;
      }
    }
    void load();
    const timer = viewing ? window.setInterval(() => void load(), 5000) : undefined;
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [url, retry, revision, viewing]);

  function select(type: MapType | null) {
    const location = new URL(window.location.href);
    if (type) location.searchParams.set("completedMap", type);
    else location.searchParams.delete("completedMap");
    window.history.replaceState(window.history.state, "", location);
    setSelected(type);
  }

  return (
    <section className="completed-map-list" aria-label="提出済みマップ">
      <h3>提出済みマップ</h3>
      {availability === null && <p role="status">提出状況を確認しています…</p>}
      {availability === "error" && (
        <>
          <p className="learner-notice is-error" role="alert">提出済みマップを確認できませんでした。</p>
          <button type="button" className="session-secondary-button" onClick={() => {
            setAvailability(null);
            setRetry((value) => value + 1);
          }}>再読み込み</button>
        </>
      )}
      {Array.isArray(availability) && (
        <>
          <ul>
            {mapTypes.map((type) => {
              const status = availability.find((map) => map.mapType === type)?.status;
              return <li key={type}>
                <div><strong>{titles[type]}</strong>
                  <span>{status === "submitted" ? "提出済み・閲覧のみ" : status === "skipped"
                    ? "スキップしたため提出済みマップはありません"
                    : "提出済みマップはありません"}</span>
                </div>
                {status === "submitted" && (
                  <button type="button" className="session-secondary-button"
                    aria-pressed={selected === type}
                    onClick={() => select(selected === type ? null : type)}>
                    {titles[type]}を開く
                  </button>
                )}
              </li>;
            })}
          </ul>
          {selected && availability.some((map) => map.mapType === selected && map.status === "submitted") && (
            <CompletedMap key={selected} url={url + "/" + selected} type={selected} revision={revision}
              integrationNodeColorMode={integrationNodeColorMode} />
          )}
        </>
      )}
    </section>
  );
}

function CompletedMap({ url, type, revision, integrationNodeColorMode }: {
  url: string; type: MapType; revision: number;
} & ColorMode) {
  const container = useRef<HTMLDivElement>(null);
  const [snapshot, setSnapshot] = useState<HistoricalMapSnapshot | "error" | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && getObservationRevision() === revision;
    void (async () => {
      try {
        const response = await apiFetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error("completed_map_unavailable");
        const result = await response.json() as HistoricalMapSnapshot;
        if (current()) setSnapshot(result);
      } catch {
        if (current()) setSnapshot("error");
      }
    })();
    return () => controller.abort();
  }, [url, revision]);

  useEffect(() => {
    if (!snapshot || snapshot === "error") return;
    container.current?.scrollIntoView({ block: "nearest" });
  }, [snapshot]);

  if (snapshot === null) return <p role="status">マップを読み込んでいます…</p>;
  if (snapshot === "error") return <p role="alert">マップを開けませんでした。もう一度お試しください。</p>;
  return <div ref={container} className="completed-map-view"><ReadOnlyMapSnapshot snapshot={snapshot} title={titles[type] + "（読み取り専用）"}
    integrationNodeColorMode={type === "INTEGRATION" ? integrationNodeColorMode : undefined} allowZoom completedReview /></div>;
}
