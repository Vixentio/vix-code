// Messages as their agents write them (engine `thread.writing`): the words so far, a few times a second, until the whole
// message arrives as an ordinary item and takes their place. Kept beside the store, not in it: only the row that shows
// them draws again with each piece, and nothing of them is ever saved. The key is what writes: a lane, a coordinator or
// a side chat.

export function createReplies() {
  const writing = new Map<string, string>();
  /** Items that were read while they were written, and what wrote them: they take the row's place without moving in. */
  const seen = new Map<string, string | undefined>();
  const listeners = new Set<() => void>();
  const changed = () => { for (const listener of listeners) listener(); };
  return {
    of: (key: string | null | undefined): string => (key ? writing.get(key) ?? "" : ""),
    write(key: string, text: string) {
      if (!key || writing.get(key) === text) return;
      writing.set(key, text);
      changed();
    },
    /** The message is whole, or its writer stopped: answers what was on screen. */
    end(key: string): string {
      const text = writing.get(key) ?? "";
      if (writing.delete(key)) changed();
      return text;
    },
    clear() {
      if (!writing.size) return;
      writing.clear();
      changed();
    },
    read(item: string, from?: string) { seen.set(item, from); },
    wasRead: (item: string) => seen.has(item),
    /** What wrote an item while it was read. */
    from: (item: string) => seen.get(item),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export const replies = createReplies();
