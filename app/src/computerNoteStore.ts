// The person's words about their own computers (model/computerNotes.ts), kept on this computer, and the list of those
// computers as the server has it (`devicesList`, already allowed in src-tauri/src/backend.rs).

import { cleanNote, NOTES_KEY, noteProblem, ownComputers, parseNotes, type ComputerNotes, type OwnComputer } from "./model/computerNotes.ts";
import type { Ports, State } from "./store.ts";

export interface ComputerNotesState {
  notes: ComputerNotes;
  /** The person's other computers; null until they were read. */
  own: OwnComputer[] | null;
  failure: string | null;
}

export function readComputerNotes(ports: Pick<Ports, "preferences">): ComputerNotesState {
  let saved: string | null = null;
  try { saved = ports.preferences?.getItem(NOTES_KEY) ?? null; } catch { /* Nothing kept to read. */ }
  return { notes: parseNotes(saved), own: null, failure: null };
}

export function createComputerNotes(ports: Ports, read: () => State, set: (change: ComputerNotesState) => void) {
  let loading = false;
  return {
    /** Keeps the words for `HERE` or a device; empty words clear them. Answers why they weren't kept, or null. */
    write(key: string, value: string): string | null {
      const problem = noteProblem(value);
      if (problem) return problem;
      const now = read().computerNotes, note = cleanNote(value);
      const { [key]: _, ...rest } = now.notes;
      const notes = note ? { ...rest, [key]: note } : rest;
      set({ ...now, notes });
      try {
        ports.preferences?.setItem(NOTES_KEY, JSON.stringify(notes));
      } catch {
        return "It couldn’t be kept on this computer. It applies until you quit.";
      }
      return null;
    },

    /** The person's other computers. This one must be known first, so it's never listed as another. */
    async load() {
      const { account, localOnly, host } = read();
      if (loading || !account?.signedIn || localOnly || !host.device || !ports.sharing) return;
      loading = true;
      let change: Partial<ComputerNotesState>;
      try {
        change = { own: ownComputers(await ports.sharing("devicesList", {}), host.device), failure: null };
      } catch {
        change = { failure: "Your other computers couldn’t be read." };
      } finally {
        loading = false;
      }
      if (read().account === account) set({ ...read().computerNotes, ...change });
    },
  };
}
