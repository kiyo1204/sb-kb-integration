import { useState } from "react";
import MapDeletionDialog, { type MapDeletionTarget } from "./MapDeletionDialog";

type Concept = { id: string; label: string };
type Link = Concept & { sourceConceptId: string | null; targetConceptId: string | null };
export function conceptDeletion(concept: Concept, links: readonly Link[], returning = false, displayLabels?: ReadonlyMap<string, string>): MapDeletionTarget {
  return {
    kind: "concept", label: displayLabels?.get(concept.id) ?? concept.label, returning,
    attached: links.filter(link => link.sourceConceptId === concept.id || link.targetConceptId === concept.id).length,
  };
}

export function linkDeletion(link: Link, concepts: readonly Concept[], returning = false, unsavedName = false, displayLabels?: ReadonlyMap<string, string>): MapDeletionTarget {
  const endpoint = (id: string | null) => id === null ? "未接続" : displayLabels?.get(id) ?? concepts.find(concept => concept.id === id)?.label ?? "不明な概念";
  return {
    kind: "link", label: [endpoint(link.sourceConceptId), link.label, endpoint(link.targetConceptId)].join(" → "),
    returning, unsavedName,
  };
}

type Request = {
  target: MapDeletionTarget;
  scope: readonly unknown[];
  confirm: () => void | Promise<void>;
  cancel?: () => void;
  isCurrent?: () => boolean;
};

export function useMapDeletion(scope: readonly unknown[], blocked: boolean) {
  const [request, setRequest] = useState<Request | null>(null);
  const current = request !== null && !blocked &&
    scope.length === request.scope.length && scope.every((entry, index) => Object.is(entry, request.scope[index]));
  return {
    ask(target: MapDeletionTarget, confirm: Request["confirm"], cancel?: Request["cancel"], isCurrent?: Request["isCurrent"]) {
      if (!blocked && !request) setRequest({ target, scope, confirm, cancel, isCurrent });
    },
    dialog: request && <MapDeletionDialog
      target={request.target}
      current={current}
      onCancel={() => {
        if (current && (request.isCurrent?.() ?? true)) request.cancel?.();
        setRequest(null);
      }}
      onConfirm={async () => {
        if (!current || !(request.isCurrent?.() ?? true)) {
          throw new Error("対象または編集状態が変わりました。閉じてから操作し直してください。");
        }
        await request.confirm();
        setRequest(null);
      }}
    />,
  };
}
