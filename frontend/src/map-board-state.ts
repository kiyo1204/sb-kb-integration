import { createContext, useContext } from "react";

export type Panel = "tasks" | "materials" | "merge" | null;
type BoardState = {
  panel: Panel;
  toggle: (panel: Panel) => void;
  pan: boolean;
  setPan: (on: boolean) => void;
  practice: boolean;
  kind: string;
};
export const BoardContext = createContext<BoardState | null>(null);
export function useMapBoard() {
  return useContext(BoardContext);
}
