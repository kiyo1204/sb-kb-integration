import { ResearchNavigation } from "./ResearchNavigation";
import { useResearcherOwner } from "./researcher-role";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { apiFetch, getAuthenticationRevision, uiText } from "./auth-client";

type GoalMap = {
  id: string;
  title: string | null;
  createdAt: string;
  conceptCount: number;
  linkCount: number;
  kitDefinitionId: string | null;
  kitDefinitionName: string | null;
};

type DeletionPreview = {
  id: string;
  title: string;
  conceptCount: number;
  linkCount: number;
  signature: string;
  historyCount?: number;
};

function DeleteGoalMapDialog({ preview, busy, onCancel, onDelete, onOrganize }: {
  preview: DeletionPreview;
  busy: boolean;
  onCancel: () => void;
  onDelete: () => void;
  onOrganize: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  function cancel() {
    ref.current?.close();
    onCancel();
  }
  return (
    <dialog
      ref={ref}
      className="participant-code-dialog goal-map-delete-dialog"
      aria-labelledby="goal-map-delete-title"
      aria-describedby="goal-map-delete-warning"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) cancel();
      }}
    >
      <h2 id="goal-map-delete-title">ゴールマップの下書きを削除</h2>
      <dl>
        <dt>対象名</dt>
        <dd>{preview.title}</dd>
        <dt>マップID</dt>
        <dd><code>{preview.id}</code></dd>
        <dt>削除される内容</dt>
        <dd>概念 {preview.conceptCount} 件、リンク {preview.linkCount} 件</dd>
        <dt>編集履歴</dt>
        <dd>{preview.historyCount ?? 0} 件</dd>
      </dl>
      <p id="goal-map-delete-warning">削除すると元に戻せません。</p>
      <div className="goal-map-create-control">
        <button type="button" className="home-refresh-button" autoFocus disabled={busy} onClick={cancel}>キャンセル</button>
        {(preview.historyCount ?? 0) > 0 && <button type="button" className="home-refresh-button" disabled={busy} onClick={onOrganize}>このタブの一覧から隠す</button>}
        <button type="button" className="home-refresh-button researcher-danger-button" disabled={busy} onClick={onDelete}>
          {busy ? "削除中…" : "この下書きを削除"}
        </button>
      </div>
    </dialog>
  );
}

export default function Stage1GoalMapsPage() {
  const owner = useResearcherOwner();
  const [goalMaps, setGoalMaps] = useState<GoalMap[]>([]);
  const [title, setTitle] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [transferBusy, setTransferBusy] = useState(false);
  const [copySourceId, setCopySourceId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deletion, setDeletion] = useState<DeletionPreview | null>(null);
  const deletionTrigger = useRef<HTMLButtonElement | null>(null);
  const deletionPending = useRef(false);
  const [organized, setOrganized] = useState<string[]>([]);
  const organizedMaps = goalMaps.filter((map) => organized.includes(map.id) && !map.kitDefinitionId);
  const listedMaps = goalMaps.filter((map) => map.kitDefinitionId || !organized.includes(map.id));
  const [notice, setNotice] = useState<string | null>(null);

  const loadGoalMaps = useCallback(async () => {
    const response = await apiFetch("/api/research/goal-maps");
    const payload = (await response.json().catch(() => null)) as {
      goalMaps?: GoalMap[];
      message?: string;
    } | null;
    if (!response.ok || !payload || !Array.isArray(payload.goalMaps)) {
      throw new Error(
        payload?.message ?? "ゴールマップ一覧を取得できませんでした。",
      );
    }
    setGoalMaps(payload.goalMaps);
  }, []);

  useEffect(() => {
    let active = true;
    apiFetch("/api/research/goal-maps")
      .then(async (response) => {
        const payload = (await response.json().catch(() => null)) as {
          goalMaps?: GoalMap[];
          message?: string;
        } | null;
        if (!response.ok || !payload || !Array.isArray(payload.goalMaps)) {
          throw new Error(
            payload?.message ?? "ゴールマップ一覧を取得できませんでした。",
          );
        }
        if (active) setGoalMaps(payload.goalMaps);
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(
            loadError instanceof Error
              ? uiText(loadError.message)
              : "ゴールマップ一覧を取得できませんでした。",
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function createGoalMap(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const mapTitle = title.trim();
    if (!mapTitle || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await apiFetch("/api/research/goal-maps", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: mapTitle }),
      });
      const payload = (await response.json().catch(() => null)) as {
        id?: string;
        message?: string;
      } | null;
      if (!response.ok || !payload || typeof payload.id !== "string") {
        throw new Error(payload?.message ?? "ゴールマップを作成できませんでした。");
      }
      window.location.assign(`/maps/${encodeURIComponent(payload.id)}`);
    } catch (createError) {
      setError(
        createError instanceof Error
          ? uiText(createError.message)
          : "ゴールマップを作成できませんでした。",
      );
      setBusy(false);
    }
  }

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      await loadGoalMaps();
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? uiText(loadError.message)
          : "ゴールマップ一覧を取得できませんでした。",
      );
    } finally {
      setLoading(false);
    }
  }

  async function importGoalMap(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const edit = submitter instanceof HTMLButtonElement && submitter.value === "edit";
    const input = event.currentTarget.elements.namedItem("goal-map-json") as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!file || transferBusy) return;
    setTransferBusy(true);
    setError(null);
    try {
      if (file.size > 4_000_000) throw new Error("JSONファイルは4MB以内にしてください。");
      const text = await file.text();
      let document: unknown;
      try {
        document = JSON.parse(text);
      } catch {
        throw new Error("JSONを読み取れませんでした。ファイルの内容を確認してください。");
      }
      const response = await apiFetch(edit ? "/api/research/goal-maps/import?mode=edit" : "/api/research/goal-maps/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(document),
      });
      const payload = (await response.json().catch(() => null)) as { id?: string; message?: string } | null;
      if (!response.ok || !payload || typeof payload.id !== "string") {
        throw new Error(payload?.message ?? "ゴールマップを取り込めませんでした。");
      }
      if (edit) {
        window.location.assign(`/maps/${encodeURIComponent(payload.id)}`);
        return;
      }
      if (input) input.value = "";
      await loadGoalMaps();
    } catch (importError) {
      setError(importError instanceof Error ? uiText(importError.message) : "ゴールマップを取り込めませんでした。");
    } finally {
      setTransferBusy(false);
    }
  }

  async function copyGoalMap(event: FormEvent<HTMLFormElement>, sourceId: string) {
    event.preventDefault();
    const title = String(new FormData(event.currentTarget).get("copy-title") ?? "").trim();
    if (!title || transferBusy) return;
    setTransferBusy(true);
    setError(null);
    try {
      const response = await apiFetch(`/api/research/goal-maps/${encodeURIComponent(sourceId)}/copy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      const payload = (await response.json().catch(() => null)) as { id?: string; message?: string } | null;
      if (!response.ok || typeof payload?.id !== "string") {
        throw new Error(payload?.message ?? "編集用コピーを作成できませんでした。");
      }
      window.location.assign(`/maps/${encodeURIComponent(payload.id)}`);
    } catch (copyError) {
      setError(copyError instanceof Error ? uiText(copyError.message) : "編集用コピーを作成できませんでした。");
    } finally {
      setTransferBusy(false);
    }
  }

  async function previewDeletion(mapId: string, trigger: HTMLButtonElement) {
    if (transferBusy || deletionPending.current) return;
    deletionPending.current = true;
    deletionTrigger.current = trigger;
    setTransferBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await apiFetch("/api/research/goal-maps/" + encodeURIComponent(mapId) + "/deletion-preview", {
        cache: "no-store",
      });
      const payload = (await response.json().catch(() => null)) as (DeletionPreview & { message?: string; blocker?: string }) | null;
      if (!response.ok || payload?.id !== mapId) {
        throw new Error(payload?.message ?? "削除する下書きを確認できませんでした。");
      }
      setDeletion(payload);
    } catch (problem) {
      setError(problem instanceof Error ? uiText(problem.message) : "削除する下書きを確認できませんでした。");
    } finally {
      deletionPending.current = false;
      setTransferBusy(false);
    }
  }

  async function confirmDeletion() {
    if (!deletion || transferBusy || deletionPending.current) return;
    deletionPending.current = true;
    setTransferBusy(true);
    setError(null);
    try {
      const response = await apiFetch("/api/research/goal-maps/" + encodeURIComponent(deletion.id), {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmed: true, signature: deletion.signature }),
      });
      if (response.status !== 204) {
        const payload = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(payload?.message ?? "削除の状態を確認できませんでした。一覧を再読み込みしてください。");
      }
      setGoalMaps((maps) => maps.filter(({ id }) => id !== deletion.id));
      setNotice("ゴールマップの下書きを削除しました。");
    } catch (problem) {
      setError(problem instanceof Error ? uiText(problem.message) : "削除の状態を確認できませんでした。一覧を再読み込みしてください。");
    } finally {
      deletionPending.current = false;
      setDeletion(null);
      setTransferBusy(false);
    }
  }

  async function exportGoalMap(mapId: string) {
    if (transferBusy) return;
    setTransferBusy(true);
    setError(null);
    try {
      const revision = getAuthenticationRevision();
      const response = await apiFetch(`/api/research/goal-maps/${encodeURIComponent(mapId)}/export`);
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(payload?.message ?? "JSONを書き出せませんでした。");
      }
      const blob = await response.blob();
      if (revision !== getAuthenticationRevision()) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `goal-map-${mapId}.json`;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (exportError) {
      setError(exportError instanceof Error ? uiText(exportError.message) : "JSONを書き出せませんでした。");
    } finally {
      setTransferBusy(false);
    }
  }

  return (
    <div className="researcher-nav-frame">
      <ResearchNavigation current="ゴールマップ" />
    <main className="goal-map-page researcher-non-map">
      <header className="goal-map-page-heading">
        <div>
          <p className="eyebrow">研究者 / 教材管理</p>
          <h1>ゴールマップ</h1>
          <p>
            ゴールマップを作成・編集し、キットとして登録できます。
          </p>
        </div>
        <a className="back-link" href="/">
          トップへ戻る
        </a>
      </header>

      <section className="goal-map-create-card" aria-labelledby="goal-map-transfer-title">
        <div>
          <p className="home-card-kicker">JSON</p>
          <h2 id="goal-map-transfer-title">ゴールマップを取り込む</h2>
          <p>書き出したゴールマップを新しいマップとして追加します。同じ名前のマップがある場合は、JSON内の名前を変更してから取り込んでください。</p>
        </div>
        <form className="goal-map-create-form" onSubmit={(event) => void importGoalMap(event)}>
          <label htmlFor="goal-map-json">JSONファイル（4MB以内）</label>
          <div className="goal-map-create-control">
            <input id="goal-map-json" name="goal-map-json" type="file" accept="application/json,.json" required />
            <button type="submit" className="home-primary-button" disabled={transferBusy}>
              取り込んでキット登録
            </button>
            <button type="submit" value="edit" className="home-refresh-button" disabled={transferBusy}>
              取り込んで編集
            </button>
          </div>
        </form>
      </section>

      <section
        className="goal-map-create-card"
        aria-labelledby="goal-map-create-title"
      >
        <div>
          <p className="home-card-kicker">新規作成</p>
          <h2 id="goal-map-create-title">ゴールマップを作る</h2>
          <p>
            作成後に編集画面が開きます。概念とリンクを編集し、キット名を入力して登録してください。
          </p>
        </div>
        <form
          className="goal-map-create-form"
          onSubmit={(event) => void createGoalMap(event)}
        >
          <label htmlFor="goal-map-title">ゴールマップ名</label>
          <div className="goal-map-create-control">
            <input
              id="goal-map-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={120}
              placeholder="例：光合成の仕組み"
              required
            />
            <button
              type="submit"
              className="home-primary-button"
              disabled={busy}
            >
              {busy ? "作成中…" : "作成して編集"}
            </button>
          </div>
        </form>
      </section>

      {notice && <p role="status">{notice}</p>}
      {deletion && <DeleteGoalMapDialog preview={deletion} busy={transferBusy}
        onCancel={() => {
          setDeletion(null);
          deletionTrigger.current?.focus();
        }} onDelete={() => void confirmDeletion()} onOrganize={() => {
          const id = deletion.id;
          setOrganized((ids) => ids.includes(id) ? ids : [...ids, id]);
          setNotice("このタブの一覧から隠しました。下部の「一覧に戻す」で復元できます。");
          setDeletion(null);
        }} />}
      {error && (
        <p className="goal-map-error" role="alert">
          {error}
        </p>
      )}

      <section
        className="goal-map-list-section"
        aria-labelledby="goal-map-list-title"
      >
        <div className="goal-map-list-heading">
          <div>
            <p className="home-card-kicker">保存済み</p>
            <h2 id="goal-map-list-title">ゴールマップ一覧</h2>
          </div>
          <button
            type="button"
            className="home-refresh-button"
            onClick={() => void refresh()}
            disabled={loading}
          >
            再読み込み
          </button>
        </div>
        {loading ? (
          <p role="status">読み込み中…</p>
        ) : listedMaps.length === 0 ? (
          <p className="goal-map-empty">表示中のゴールマップはありません。</p>
        ) : (
          <ul className="goal-map-list">
            {listedMaps.map((map) => (
              <li key={map.id} className="goal-map-list-item">
                <div className="goal-map-list-item-main">
                  <h3>{map.title || map.kitDefinitionName || "ゴールマップ"}</h3>
                  <p>
                    概念 {map.conceptCount}件 · リンク {map.linkCount}件
                    {map.kitDefinitionName
                      ? ` · キット登録済み：${map.kitDefinitionName}`
                      : " · キット未登録"}
                  </p>
                  <time dateTime={map.createdAt}>
                    作成：{new Date(map.createdAt).toLocaleString()}
                  </time>
                </div>
                <a
                  className="goal-map-open-link"
                  href={`/maps/${encodeURIComponent(map.id)}`}
                >
                  {map.kitDefinitionId ? "内容を確認" : "編集する"}
                  <span aria-hidden="true">→</span>
                </a>
                <button type="button" className="home-refresh-button" disabled={transferBusy} onClick={() => void exportGoalMap(map.id)}>
                  JSONを書き出す
                </button>
                {owner && <button type="button" className="home-refresh-button" disabled={transferBusy}
                  onClick={(event) => void previewDeletion(map.id, event.currentTarget)}>
                  {map.kitDefinitionId ? "削除できるか確認" : "下書きを削除"}
                </button>}
                {map.kitDefinitionId && (copySourceId === map.id ? (
                  <form className="goal-map-create-form" onSubmit={(event) => void copyGoalMap(event, map.id)}>
                    <label htmlFor={`copy-title-${map.id}`}>コピーのゴールマップ名</label>
                    <div className="goal-map-create-control">
                      <input id={`copy-title-${map.id}`} name="copy-title" maxLength={120} required disabled={transferBusy} />
                      <button type="submit" className="home-primary-button" disabled={transferBusy}>コピーして編集</button>
                      <button type="button" className="home-refresh-button" disabled={transferBusy} onClick={() => setCopySourceId(null)}>キャンセル</button>
                    </div>
                  </form>
                ) : (
                  <button type="button" className="home-refresh-button" disabled={transferBusy} onClick={() => setCopySourceId(map.id)}>
                    編集用コピーを作る
                  </button>
                ))}
              </li>
            ))}
          </ul>
        )}
        {organizedMaps.length > 0 && (
          <details>
            <summary>このタブで隠したゴールマップ（{organizedMaps.length}件）</summary>
            <ul>
              {organizedMaps.map((map) => (
                <li key={map.id}>
                  {map.title || "ゴールマップ"}{" "}
                  <button type="button" className="home-refresh-button"
                    onClick={() => setOrganized((ids) => ids.filter((id) => id !== map.id))}>一覧に戻す</button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
    </main>
    </div>
  );
}
