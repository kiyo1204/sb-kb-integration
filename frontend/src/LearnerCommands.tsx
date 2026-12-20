import {
  useCallback,
  useContext,
  useId,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import {
  getObservationRevision,
  subscribeObservationContext,
} from "./auth-client";
import {
  CommandContext,
  type CommandGuard,
  type LearnerCommand,
  type MapCommands,
  type PracticeSkipCommand,
} from "./learner-commands";
import { createPortal } from "react-dom";
import "./learner-commands.css";

export function LearnerCommandMenuSlot() {
  const context = useContext(CommandContext);
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (context && host.current) return context.registerMenuHost(host.current);
  }, [context]);
  return context ? <div ref={host} className="learner-command-menu-slot" /> : null;
}

export default function LearnerCommands({
  children,
  onSwitch,
}: {
  children: ReactNode;
  onSwitch: () => void;
}) {
  const [map, setMap] = useState<MapCommands | null>(null);
  const [menuHost, setMenuHost] = useState<HTMLElement | null>(null);
  const hosts = useRef<HTMLElement[]>([]);
  const practiceSkip = useRef<PracticeSkipCommand | null>(null);
  const [context] = useState(() => ({
    guards: new Set<CommandGuard>(),
    registerMenuHost(host: HTMLElement) {
      hosts.current.push(host);
      setMenuHost(host);
      return () => {
        hosts.current = hosts.current.filter(item => item !== host);
        setMenuHost(hosts.current.at(-1) ?? null);
      };
    },
    setMap,
    registerPracticeSkip(command: PracticeSkipCommand) {
      practiceSkip.current = command;
      return () => {
        if (practiceSkip.current === command) practiceSkip.current = null;
      };
    },
  }));
  return (
    <CommandContext.Provider value={context}>
      <CommandEntry
        key={map?.mapId ?? "session"}
        map={map}
        menuHost={menuHost}
        guards={context.guards}
        practiceSkip={practiceSkip}
        onSwitch={onSwitch}
      />
      {children}
    </CommandContext.Provider>
  );
}

function isCommand(value: string): value is LearnerCommand {
  return (
    value === "switch-code" || value === "skip-kb" || value === "skip-practice"
  );
}

function isTextEntry(target: EventTarget | null) {
  if (!(target instanceof Element)) return false;
  if (
    target.closest(
      "textarea, select, [contenteditable]:not([contenteditable=false])",
    )
  )
    return true;
  return (
    target instanceof HTMLInputElement &&
    ![
      "checkbox",
      "radio",
      "button",
      "range",
      "submit",
      "reset",
      "file",
      "color",
    ].includes(target.type)
  );
}

function CommandEntry({
  map,
  menuHost,
  guards,
  practiceSkip,
  onSwitch,
}: {
  map: MapCommands | null;
  menuHost: HTMLElement | null;
  guards: Set<CommandGuard>;
  practiceSkip: RefObject<PracticeSkipCommand | null>;
  onSwitch: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [entry, setEntry] = useState("");
  const [warning, setWarning] = useState<string | null>(null);
  const [practiceConfirmation, setPracticeConfirmation] = useState<
    number | null
  >(null);
  const [practicePendingRevision, setPracticePendingRevision] = useState<
    number | null
  >(null);
  const [practiceError, setPracticeError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const menuRoot = useRef<HTMLDivElement>(null);
  const menuItem = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(false);
  const composing = useRef(false);
  const pageComposing = useRef(false);
  const executing = useRef<number | null>(null);
  const practiceExecuting = useRef<number | null>(null);
  const revision = useSyncExternalStore(
    subscribeObservationContext,
    getObservationRevision,
  );
  const practiceDialogOpen = practiceConfirmation === revision;
  const practicePending = practicePendingRevision === revision;
  const stalePracticeDialog =
    practiceConfirmation !== null && !practiceDialogOpen;
  const command = entry.trim();
  const skip = command === "skip-kb" ? map?.skip : undefined;
  const canConfirm =
    !map?.busy &&
    (command === "switch-code" ||
      command === "skip-practice" ||
      (skip && !map?.saving));

  const show = useCallback(
    (from?: HTMLElement | null) => {
      if (!open) {
        origin.current =
          from ??
          (document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null);
        setMenuOpen(false);
        setOpen(true);
      } else input.current?.focus();
    },
    [open],
  );
  function close() {
    composing.current = false;
    restoreFocus.current = true;
    setOpen(false);
    setEntry("");
    setWarning(null);
    setPracticeConfirmation(null);
  }
  useLayoutEffect(() => {
    if (open) input.current?.focus();
    else if (restoreFocus.current) {
      restoreFocus.current = false;
      if (origin.current?.isConnected) origin.current.focus();
      else menuButton.current?.focus();
    }
  }, [open]);
  useLayoutEffect(() => {
    if (menuOpen && !open) menuItem.current?.focus();
  }, [menuOpen, open, menuHost]);
  useEffect(() => {
    if (!menuOpen) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRoot.current?.contains(event.target)) setMenuOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [menuOpen]);
  useEffect(() => {
    const beginComposition = () => {
      pageComposing.current = true;
    };
    const endComposition = () => {
      pageComposing.current = false;
    };
    function shortcut(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        pageComposing.current ||
        composing.current ||
        event.repeat ||
        (!open && isTextEntry(event.target)) ||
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
    window.addEventListener("compositionstart", beginComposition);
    window.addEventListener("compositionend", endComposition);
    return () => {
      window.removeEventListener("keydown", shortcut);
      window.removeEventListener("compositionstart", beginComposition);
      window.removeEventListener("compositionend", endComposition);
    };
  }, [open, show]);

  useLayoutEffect(() => {
    if (practiceDialogOpen) {
      if (!dialog.current?.open) dialog.current?.showModal();
      cancelButton.current?.focus();
    } else if (stalePracticeDialog) input.current?.focus();
  }, [practiceDialogOpen, stalePracticeDialog]);
  function guardMessage(value: LearnerCommand) {
    for (const guard of guards) {
      const message = guard(value);
      if (message) return message;
    }
    return null;
  }
  function cancelPractice() {
    if (practiceExecuting.current === getObservationRevision()) return;
    dialog.current?.close();
    setPracticeConfirmation(null);
    setPracticeError(null);
    close();
  }
  async function confirmPractice() {
    if (
      practiceExecuting.current === getObservationRevision() ||
      practiceConfirmation !== getObservationRevision()
    )
      return;
    const handler = practiceSkip.current;
    const blocked = guardMessage("skip-practice");
    if (!handler || blocked) {
      setPracticeError(blocked ?? "この画面では操作練習を省略できません。");
      return;
    }
    const confirmedRevision = getObservationRevision();
    practiceExecuting.current = confirmedRevision;
    setPracticePendingRevision(confirmedRevision);
    setPracticeError(null);
    try {
      const message = await handler();
      if (confirmedRevision !== getObservationRevision()) return;
      if (message) {
        setPracticeError(message);
        return;
      }
      dialog.current?.close();
      setPracticeConfirmation(null);
      close();
    } catch {
      if (confirmedRevision === getObservationRevision())
        setPracticeError(
          "利用状態を確認できません。練習内容を保持しています。",
        );
    } finally {
      if (practiceExecuting.current === confirmedRevision) {
        practiceExecuting.current = null;
        setPracticePendingRevision(null);
      }
    }
  }
  async function confirm() {
    const requestedRevision = getObservationRevision();
    if (
      !canConfirm ||
      composing.current ||
      pageComposing.current ||
      executing.current === requestedRevision ||
      !isCommand(command) ||
      practiceDialogOpen ||
      document.querySelector("dialog[open]")
    )
      return;
    const blocked = guardMessage(command);
    if (blocked) {
      setWarning(blocked);
      return;
    }
    if (command === "skip-practice") {
      if (!practiceSkip.current) {
        setWarning("この画面では操作練習を省略できません。");
        return;
      }
      setPracticeError(null);
      setPracticeConfirmation(requestedRevision);
      return;
    }
    if (command === "switch-code") {
      if (
        window.confirm(
          "アクセスコードを切り替えますか？ 保存済みの内容は残り、コード入力画面に戻ります。",
        )
      ) {
        close();
        onSwitch();
      }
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
    executing.current = requestedRevision;
    try {
      await skip();
      if (
        getObservationRevision() === requestedRevision &&
        executing.current === requestedRevision
      )
        close();
    } catch {
      if (
        getObservationRevision() === requestedRevision &&
        executing.current === requestedRevision
      )
        setWarning(
          "スキップを確認できませんでした。画面を再読み込みして進行状況を確認してください。",
        );
    } finally {
      if (executing.current === requestedRevision) executing.current = null;
    }
  }
  return (
    <>
      {menuHost && createPortal(
      <div className="learner-operation-menu" ref={menuRoot} hidden={open}
        onKeyDown={event => {
          if (event.key === "Escape" && menuOpen) {
            event.preventDefault();
            event.stopPropagation();
            setMenuOpen(false);
            menuButton.current?.focus();
          }
        }}>
        <button
          ref={menuButton}
          type="button"
          aria-label="操作メニュー"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? menuId : undefined}
          onClick={() => setMenuOpen((value) => !value)}
        >
          <span aria-hidden="true">⋯</span>
        </button>
        {menuOpen && (
          <div className="learner-operation-menu-items" id={menuId}>
            <button
              ref={menuItem}
              type="button"
              aria-keyshortcuts="Alt+Shift+K"
              onClick={() => show(menuButton.current)}
            >
              コマンド入力
            </button>
          </div>
        )}
      </div>, menuHost)}
      {open && (
        <div className="learner-commands">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void confirm();
            }}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.stopPropagation();
              if (
                event.nativeEvent.isComposing ||
                composing.current ||
                map?.busy ||
                practiceDialogOpen
              )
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
                disabled={map?.busy || practiceDialogOpen}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                onCompositionStart={() => {
                  composing.current = true;
                }}
                onCompositionEnd={() => {
                  composing.current = false;
                }}
                onChange={(event) => {
                  setEntry(event.target.value);
                  setWarning(null);
                }}
              />
            </label>
            <button type="submit" disabled={!canConfirm || practiceDialogOpen}>
              確認へ進む
            </button>
            <button
              type="button"
              disabled={map?.busy || practiceDialogOpen}
              onClick={close}
            >
              入力を閉じる
            </button>
            {(warning || stalePracticeDialog) && (
              <p role="alert">
                {warning ??
                  "利用画面が変わりました。操作コードを再確認してください。"}
              </p>
            )}
          </form>
        </div>
      )}
      {practiceDialogOpen && (
        <dialog
          ref={dialog}
          className="participant-code-dialog"
          aria-labelledby="practice-skip-heading"
          aria-describedby="practice-skip-description"
          onCancel={(event) => {
            event.preventDefault();
            cancelPractice();
          }}
        >
          <h2 id="practice-skip-heading">操作練習をスキップしますか？</h2>
          <p id="practice-skip-description">
            SB・KB・統合マップの操作練習を省略し、セッション開始画面に戻ります。現在の練習内容は保持されます。
          </p>
          {practiceError && <p role="alert">{practiceError}</p>}
          <div className="goal-map-create-control">
            <button
              ref={cancelButton}
              type="button"
              className="session-secondary-button"
              disabled={practicePending}
              onClick={cancelPractice}
            >
              キャンセル
            </button>
            <button
              type="button"
              className="session-primary-button"
              disabled={practicePending}
              onClick={() => void confirmPractice()}
            >
              練習をスキップ
            </button>
          </div>
        </dialog>
      )}
    </>
  );
}
