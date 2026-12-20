import {
  createContext,
  useContext,
  useLayoutEffect,
  type Dispatch,
} from "react";

export type LearnerCommand = "switch-code" | "skip-kb" | "skip-practice";
export type CommandGuard = (command: LearnerCommand) => string | null;
export type PracticeSkipCommand = () => Promise<string | null>;
export type MapCommands = {
  mapId: string;
  skip?: () => Promise<void>;
  busy: boolean;
  saving: boolean;
};
export const CommandContext = createContext<{
  guards: Set<CommandGuard>;
  registerPracticeSkip: (command: PracticeSkipCommand) => () => void;
  setMap: Dispatch<MapCommands | null>;
  registerMenuHost: (host: HTMLElement) => () => void;
} | null>(null);

// Read transient input (including a drag in progress) again at confirmation.
export function useCommandGuard(guard: CommandGuard) {
  const context = useContext(CommandContext);
  useLayoutEffect(() => {
    if (!context) return;
    context.guards.add(guard);
    return () => {
      context.guards.delete(guard);
    };
  }, [context, guard]);
}

export function useMapCommands(map: MapCommands) {
  const context = useContext(CommandContext);
  useLayoutEffect(() => {
    if (!context) return;
    context.setMap(map);
    return () => context.setMap(null);
  }, [context, map]);
}

export function usePracticeSkipCommand(command: PracticeSkipCommand) {
  const context = useContext(CommandContext);
  useLayoutEffect(
    () => context?.registerPracticeSkip(command),
    [context, command],
  );
}
