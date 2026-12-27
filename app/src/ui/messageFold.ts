// When a long message of the person's folds, and which ones they unfolded (LongMessage.tsx). No DOM here.

/** The lines a folded message shows. */
const LINES = 5;
/** Lines over that a message may have before it folds: folding away one line, for a control of the same height, saves nothing. */
const SLACK = 1;

/** The height a message whose words are `height` px tall folds to, or null when it's short enough to show whole. */
export function foldedHeight(height: number, line: number): number | null {
  return line > 0 && height > (LINES + SLACK) * line + 1 ? LINES * line : null;
}

const open = new Set<string>();
const listeners = new Set<() => void>();

/** The messages the person unfolded, by their own ids, while Vix Code runs: coming back to a conversation finds them so. */
export const unfolded = {
  has: (id: string): boolean => open.has(id),
  set(id: string, on: boolean): void {
    if (on) open.add(id);
    else open.delete(id);
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};
