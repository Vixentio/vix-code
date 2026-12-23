// A project's other git worktrees, as Rust listed them (src-tauri/src/worktrees.rs). Shown, never changed.

export interface Worktree {
  folder: string;
  /** `refs/heads/…`; null for a detached one. */
  branch: string | null;
  head: string;
  locked: boolean;
  missing: boolean;
  /** Null when it couldn't be read. */
  changed: boolean | null;
}

export function parseWorktrees(answer: unknown): Worktree[] {
  return (Array.isArray(answer) ? answer : []).slice(0, 50).flatMap((each): Worktree[] => {
    const raw = (each && typeof each === "object" ? each : {}) as Record<string, unknown>;
    if (typeof raw.folder !== "string" || !raw.folder) return [];
    return [{
      folder: raw.folder, branch: typeof raw.branch === "string" && raw.branch.startsWith("refs/heads/") ? raw.branch : null,
      head: typeof raw.head === "string" ? raw.head : "", locked: raw.locked === true, missing: raw.missing === true,
      changed: typeof raw.changed === "boolean" ? raw.changed : null,
    }];
  });
}

export const worktreeName = (tree: Worktree): string => tree.branch?.replace(/^refs\/heads\//u, "") ?? `Detached at ${tree.head}`;

/** What stands out about it, in a few words. */
export function worktreeWords(tree: Worktree): string {
  if (tree.missing) return "Its folder is gone";
  const state = tree.changed === null ? "Couldn’t read its changes" : tree.changed ? "Has changes" : "No changes";
  return tree.locked ? `${state}, locked` : state;
}
