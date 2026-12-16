import {
  createContext,
  useContext,
  useLayoutEffect,
  type Dispatch,
} from "react";

type Guard = () => string | null;
export type MapCommands = {
  mapId: string;
  skip?: () => Promise<void>;
  busy: boolean;
  saving: boolean;
};
export const CommandContext = createContext<{
  guards: Set<Guard>;
  setMap: Dispatch<MapCommands | null>;
} | null>(null);

// Read transient input (including a drag in progress) again at confirmation.
export function useCommandGuard(guard: Guard) {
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
