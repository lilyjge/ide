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
  attachedIds: string[];
  attachedRange?: SourceAnchor;
  mode: "actual" | "proposals" | "diff";
  diff?: GraphDiff;
  comparisonRefs?: { before: string; after: string };
  reviewChangesOnly: boolean;
  search: string;
  kinds: EdgeKind[];
  sourceRange?: SourceAnchor;
  panel: "inspect" | "agent";
  sourceOpen: boolean;
  showDependencies: boolean;
  rightOpen: boolean;
  set: (value: Partial<ViewState>) => void;
}
export const useWorkspace = create<ViewState>((set) => ({
  workspace: null,
  expanded: [],
  selected: [],
  attachedIds: [],
  mode: "actual",
  reviewChangesOnly: true,
  search: "",
  kinds: ["imports", "calls", "extends", "implements"],
  panel: "agent",
  sourceOpen: false,
  showDependencies: false,
  rightOpen: true,
  set: (value) =>
    set({ ...value, ...(value.panel ? { rightOpen: true } : {}) }),
}));
