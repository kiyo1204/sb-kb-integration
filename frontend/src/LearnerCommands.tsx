import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CommandContext, type MapCommands } from "./learner-commands";
import "./learner-commands.css";

export default function LearnerCommands({
  children,
  onSwitch,
}: {
  children: ReactNode;
  onSwitch: () => void;
}) {
  const [map, setMap] = useState<MapCommands | null>(null);
  const [context] = useState(() => ({
    guards: new Set<() => string | null>(),
    setMap,
  }));
  return (
    <CommandContext.Provider value={context}>
      <CommandEntry
        key={map?.mapId ?? "session"}
        map={map}
        guards={context.guards}
        onSwitch={onSwitch}
      />
      {children}
    </CommandContext.Provider>
  );
}

function CommandEntry({
  map,
  guards,
  onSwitch,
}: {
  map: MapCommands | null;
  guards: Set<() => string | null>;
  onSwitch: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [entry, setEntry] = useState("");
  const [warning, setWarning] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const composing = useRef(false);
  const command = entry.trim();
  const skip = command === "skip-kb" ? map?.skip : undefined;
  const canConfirm =
    !map?.busy && (command === "switch-code" || (skip && !map?.saving));

  const show = useCallback(() => {
    if (!open) {
      origin.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setOpen(true);
    } else input.current?.focus();
  }, [open]);
  function close() {
    composing.current = false;
    setOpen(false);
    setEntry("");
    setWarning(null);
    if (origin.current?.isConnected) origin.current.focus();
  }
  useEffect(() => {
    if (open) input.current?.focus();
    function shortcut(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing || composing.current ||
        event.repeat ||
        !event.altKey ||
        !event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.code !== "KeyK" ||
        document.querySelector("dialog[open]")
      )
        return;
      event.preventDefault();
      show();
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [open, show]);

  async function confirm() {
    if (!canConfirm || composing.current) return;
    for (const guard of guards) {
      const message = guard();
      if (message) {
        setWarning(message);
        return;
      }
    }
    if (command === "switch-code") {
      if (
        window.confirm(
          "アクセスコードを切り替えますか？ 保存済みの内容は残り、コード入力画面に戻ります。",
        )
      )
        onSwitch();
      return;
    }
    if (
      !skip ||
      !window.confirm(
        "保存済みのマップを下書きとして残し、Kit-Buildをスキップして統合マップへ進みますか？",
      )
    )
      return;
    setWarning(null);
    try {
      await skip();
    } catch {
      setWarning(
        "スキップを確認できませんでした。画面を再読み込みして進行状況を確認してください。",
      );
    }
  }

  return (
    <div className="learner-commands">
      <button
        type="button"
        className="learner-command-trigger"
        aria-keyshortcuts="Alt+Shift+K"
        aria-expanded={open}
        onClick={show}
      >
        コマンド入力
      </button>
      {open && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void confirm();
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            if (event.nativeEvent.isComposing || composing.current || map?.busy)
              return;
            event.preventDefault();
            close();
          }}
        >
          <label>
            操作コード
            <input
              ref={input}
              value={entry}
              disabled={map?.busy}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; }}
              onChange={(event) => {
                setEntry(event.target.value);
                setWarning(null);
              }}
            />
          </label>
          <button type="submit" disabled={!canConfirm}>
            確認へ進む
          </button>
          <button type="button" disabled={map?.busy} onClick={close}>
            入力を閉じる
          </button>
          {warning && <p role="alert">{warning}</p>}
        </form>
      )}
    </div>
  );
}
