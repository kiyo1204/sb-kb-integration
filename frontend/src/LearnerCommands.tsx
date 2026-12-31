import {
  useCallback,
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
  RehearsalSkipNotice,
  type CommandGuard,
  type LearnerCommand,
  type MapCommands,
  type PracticeSkipCommand,
} from "./learner-commands";
import { isLearnerCommandShortcut } from "./learner-command-shortcut";
import "./learner-commands.css";

export default function LearnerCommands({
  children,
  onSwitch,
}: {
  children: ReactNode;
  onSwitch: () => void;
}) {
  const [map, setMap] = useState<MapCommands | null>(null);
  const practiceSkip = useRef<PracticeSkipCommand | null>(null);
  const [context] = useState(() => ({
    guards: new Set<CommandGuard>(),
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
  guards,
  practiceSkip,
  onSwitch,
}: {
  map: MapCommands | null;
  guards: Set<CommandGuard>;
  practiceSkip: RefObject<PracticeSkipCommand | null>;
  onSwitch: () => void;
}) {
  const [open, setOpen] = useState(false);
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
  const entryPanel = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(false);
  const composing = useRef(false);
  const compositionTarget = useRef<EventTarget | null>(null);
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
    () => {
      if (!open) {
        origin.current =
          (document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null);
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
    if (open) {
      entryPanel.current?.showPopover?.();
      input.current?.focus({ preventScroll: true });
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      if (origin.current?.isConnected) origin.current.focus({ preventScroll: true });
    }
  }, [open]);
  useEffect(() => {
    const beginComposition = (event: CompositionEvent) => {
      compositionTarget.current = event.target;
    };
    const endComposition = (event: Event) => {
      if (compositionTarget.current === event.target) compositionTarget.current = null;
    };
    function shortcut(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        (compositionTarget.current !== null &&
          (compositionTarget.current === event.target || compositionTarget.current === window)) ||
        composing.current ||
        (!open && isTextEntry(event.target)) ||
        !isLearnerCommandShortcut(event) ||
        document.querySelector("dialog[open]")
      )
        return;
      event.preventDefault();
      show();
    }
    window.addEventListener("keydown", shortcut, true);
    window.addEventListener("compositionstart", beginComposition, true);
    window.addEventListener("compositionend", endComposition, true);
    window.addEventListener("focusout", endComposition, true);
    return () => {
      window.removeEventListener("keydown", shortcut, true);
      window.removeEventListener("compositionstart", beginComposition, true);
      window.removeEventListener("compositionend", endComposition, true);
      window.removeEventListener("focusout", endComposition, true);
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
      (compositionTarget.current !== null &&
        (compositionTarget.current === document.activeElement || compositionTarget.current === window)) ||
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
    } catch (error) {
      if (
        getObservationRevision() === requestedRevision &&
        executing.current === requestedRevision
      )
        setWarning(
          error instanceof RehearsalSkipNotice ? error.message :
            "スキップを確認できませんでした。画面を再読み込みして進行状況を確認してください。",
        );
    } finally {
      if (executing.current === requestedRevision) executing.current = null;
    }
  }
  return (
    <>
      {open && (
        <div ref={entryPanel} popover="manual" className="learner-commands">
          <form
            aria-label="コマンド入力"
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
            <button type="submit" className="session-primary-button" disabled={!canConfirm || practiceDialogOpen}>
              確認へ進む
            </button>
            <button
              type="button"
              className="session-secondary-button"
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
