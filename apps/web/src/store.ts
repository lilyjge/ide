import { create } from "zustand";
import type {
  WorkspaceState,
  GraphDiff,
  SourceAnchor,
  EdgeKind,
} from "@arch/core";
interface ViewState {
  workspace: WorkspaceState | null;
  focus?: string;
  expanded: string[];
  selected: string[];
  mode: "actual" | "proposals" | "diff";
  diff?: GraphDiff;
  search: string;
  kinds: EdgeKind[];
  sourceRange?: SourceAnchor;
  panel: "inspect" | "agent";
  sourceOpen: boolean;
  set: (value: Partial<ViewState>) => void;
}
export const useWorkspace = create<ViewState>((set) => ({
  workspace: null,
  expanded: [],
  selected: [],
  mode: "actual",
  search: "",
  kinds: ["imports", "calls", "extends", "implements"],
  panel: "inspect",
  sourceOpen: false,
  set,
}));
