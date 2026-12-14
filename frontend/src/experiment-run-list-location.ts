const listPath = "/research/experiment-runs";

export type RunKind = "normal" | "rehearsal";
export type RunListView = RunKind | "hidden";
export type RunStateFilter = "all" | "active" | "preparing" | "running" | "ended";

export const runListLabels: Record<RunListView, string> = {
  normal: "通常実施",
  rehearsal: "リハーサル実施",
  hidden: "非表示の実施",
};

export type RunListLocation = {
  view: RunListView;
  query: string;
  state: RunStateFilter;
  page: number;
};

export function defaultRunList(view: RunListView): RunListLocation {
  return { view, query: "", state: view === "rehearsal" ? "active" : "all", page: 1 };
}

export function readRunListLocation(search: string, hash: string): RunListLocation {
  const params = new URLSearchParams(search);
  const view = params.get("visibility") === "hidden"
    ? "hidden"
    : params.get("kind") === "rehearsal" ? "rehearsal" : "normal";
  const defaults = defaultRunList(view);
  const state = params.get("state");
  const page = Number(params.get("page"));
  return {
    ...defaults,
    query: (new URLSearchParams(hash.slice(1)).get("q") ?? "").slice(0, 120),
    state: state === "all" || state === "active" || state === "preparing"
      || state === "running" || state === "ended" ? state : defaults.state,
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
  };
}

function listQuery(location: RunListLocation) {
  const params = new URLSearchParams();
  if (location.view === "hidden") params.set("visibility", "hidden");
  if (location.view === "rehearsal") params.set("kind", "rehearsal");
  if (location.state !== defaultRunList(location.view).state) params.set("state", location.state);
  if (location.page > 1) params.set("page", String(location.page));
  return params;
}

function listFragment(query: string) {
  return query ? "#" + new URLSearchParams({ q: query }).toString() : "";
}

export function runListHref(location: RunListLocation, created?: string) {
  const params = listQuery(location);
  if (created) params.set("created", created);
  return (params.size ? listPath + "?" + params.toString() : listPath) + listFragment(location.query);
}

export function runDetailsHref(id: string, location: RunListLocation) {
  const params = listQuery(location);
  params.set("from", "list");
  return listPath + "/" + encodeURIComponent(id) + "?" + params.toString() + listFragment(location.query);
}

export function runListReturnHref(search: string, hash: string, fallback: RunListView) {
  return runListHref(new URLSearchParams(search).get("from") === "list"
    ? readRunListLocation(search, hash)
    : defaultRunList(fallback));
}
