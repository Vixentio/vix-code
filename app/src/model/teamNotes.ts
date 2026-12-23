// Notes to the team on a team request (the server's teamNotes.ts): what one person tells the others. The person says so
// at the message box ("Note to the team"); nothing guesses. No agent reads one: a note goes out only by `teamNoteAdd`,
// never as guidance, and nothing that writes for an agent reads this state (teamNotes.test.ts).
//
// Read with the team watch (team.ts), on its ticks and hints. A server without notes, or with them switched off, answers
// so once and nothing here offers them.
import { checkOutgoing, type Sharing } from "./cloud.ts";

export const NOTE_MAX = 4_000;

export interface TeamNote {
  id: string;
  body: string;
  author: string;
  authorName: string;
  at: number;
  canRemove: boolean;
}

/** A note written here that the server hasn't answered for: on its way, or `problem` says why it didn't go. */
export interface UnsentNote { id: string; body: string; problem: string | null }

export interface TeamNotes {
  /** The oldest first. */
  list: readonly TeamNote[];
  /** This person may write one, so the message box offers it. */
  canWrite: boolean;
  unsent: readonly UnsentNote[];
  /** The note being deleted. */
  removing: string | null;
  /** Why a note couldn't be deleted. */
  problem: { note: string; words: string } | null;
}

type Row = Record<string, unknown>;
const object = (value: unknown): Row | null => (value && typeof value === "object" && !Array.isArray(value) ? value as Row : null);
const uuid = (value: unknown) => typeof value === "string" && /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value) ? value.toLowerCase() : null;
const reasonOf = (error: unknown) => String(object(error)?.reason ?? "");

/** A request's notes as the server answers them, or null when it isn't an answer about this request. */
export function parseNotes(answer: unknown, work: string): { list: TeamNote[]; canWrite: boolean } | null {
  const value = object(answer);
  if (!value || uuid(value.work) !== work || !Array.isArray(value.notes)) return null;
  const list = value.notes.slice(0, 500).flatMap((raw): TeamNote[] => {
    const item = object(raw), id = uuid(item?.id), author = uuid(item?.author);
    const at = typeof item?.createdAt === "string" ? Date.parse(item.createdAt) : NaN;
    if (!item || !id || !author || !Number.isFinite(at) || typeof item.body !== "string" || !item.body.trim()) return [];
    return [{ id, author, at, body: [...item.body].slice(0, NOTE_MAX).join(""),
      authorName: typeof item.authorName === "string" ? item.authorName.trim().slice(0, 100) : "", canRemove: item.canRemove === true }];
  });
  return { list, canWrite: value.canWrite === true };
}

/** Why a note didn't go, in plain words: from the failure's code only. */
export function noteRefusal(error: unknown): string {
  switch (reasonOf(error)) {
    case "secret_in_text": case "secret": return "This looks like it has a password or key in it, so it wasn’t sent. Take it out first.";
    case "notes_unavailable": case "invalid_action": case "unknown_action": return "Notes aren’t on for this team right now.";
    case "too_many_notes": return "This request already has 200 notes. Delete some first.";
    case "rate_limited": case "rateLimited": return "That was a lot at once. Wait a little, then try again.";
    case "work_not_found": case "work_not_allowed": return "You can’t see this request any more.";
    case "notAllowed": case "team_role_not_allowed": return "Your role in this team doesn’t allow that.";
    case "sessionEnded": return "Sign in again to send it.";
    case "offline": case "network": return "Vixentio can’t be reached. Check your connection, then try again.";
    default: return "That didn’t work. Try again.";
  }
}

/** Guidance and notes as one thread. Guidance keeps the server's order; each note goes before what came after it. */
export function inTimeOrder<T extends { at?: number }>(guidance: readonly T[], notes: readonly TeamNote[]): ({ guidance: T } | { note: TeamNote })[] {
  const rows: ({ guidance: T } | { note: TeamNote })[] = [];
  let next = 0;
  for (const item of guidance) {
    while (next < notes.length && item.at !== undefined && notes[next]!.at <= item.at) rows.push({ note: notes[next++]! });
    rows.push({ guidance: item });
  }
  return [...rows, ...notes.slice(next).map((note) => ({ note }))];
}

const NOT_OFFERED = ["notes_unavailable", "invalid_action", "unknown_action", "notAllowed", "feature_off"];
/** Hints say when notes change; without one they're read this often. */
const READ_MS = 30_000;

interface Options {
  work: string;
  call: Sharing;
  newID: () => string;
  now: () => number;
  /** The notes that haven't gone yet, kept while the person looks at something else. */
  kept: { get(): readonly UnsentNote[]; set(notes: readonly UnsentNote[]): void };
  update: (notes: TeamNotes | null) => void;
}

export function requestNotes({ work, call, newID, now, kept, update }: Options) {
  let list: readonly TeamNote[] = [], canWrite = false, offered = false;
  let removing: string | null = null, problem: TeamNotes["problem"] = null;
  // A read that began before a write ended would bring back what was there before it.
  let next = 0, reading = false, writes = 0;
  const show = () => update(offered || kept.get().length ? { list, canWrite, unsent: kept.get(), removing, problem } : null);

  function place(answer: unknown) {
    const read = parseNotes(answer, work);
    if (!read) throw { reason: "invalid_answer" };
    ({ list, canWrite } = read);
    offered = true;
    kept.set(kept.get().filter((note) => !list.some((each) => each.id === note.id)));
    show();
  }
  async function send(note: { id: string; body: string }) {
    const mark = (problem: string | null) => {
      kept.set(kept.get().map((each) => (each.id === note.id ? { ...each, problem } : each)));
      show();
    };
    mark(null);
    try {
      const answer = await call("teamNoteAdd", { work, note: note.id, body: note.body });
      writes += 1;
      place(answer);
    } catch (error) {
      mark(noteRefusal(error));
    }
  }

  /** The person can't see the request any more, or the team has no notes: nothing of them stays on screen. */
  function clear() {
    list = [];
    canWrite = offered = false;
    writes += 1;
    show();
  }

  return {
    clear,
    /** Read them if it's time to: called on the watch's ticks. */
    async tick() {
      if (reading || now() < next) return;
      reading = true;
      next = now() + READ_MS;
      const before = writes;
      try {
        const answer = await call("teamNoteList", { work });
        if (before === writes) place(answer);
      } catch (error) {
        if (NOT_OFFERED.includes(reasonOf(error))) {
          next = Infinity;
          clear();
        }
      } finally {
        reading = false;
      }
    },
    /** Something changed on the request: the next tick reads them. */
    hint() { if (next !== Infinity) next = 0; },
    /** Sends a note, or answers why it can't go yet (and the words stay in the box). It's in the thread at once. */
    add(text: string): string | null {
      const body = text.trim();
      if (!canWrite) return "Notes aren’t on for this team right now. Nothing was sent.";
      if (!body || [...body].length > NOTE_MAX) return `A note holds up to ${NOTE_MAX.toLocaleString("en-US")} characters.`;
      try {
        checkOutgoing(body);
      } catch (error) {
        return noteRefusal(error);
      }
      const note = { id: newID(), body, problem: null };
      kept.set([...kept.get(), note]);
      void send(note);
      return null;
    },
    /** Sends one that didn't go again, by the same id: it's there once. */
    retry(id: string) {
      const note = kept.get().find((each) => each.id === id);
      if (note?.problem) void send(note);
    },
    discard(id: string) {
      kept.set(kept.get().filter((each) => each.id !== id || !each.problem));
      show();
    },
    async remove(id: string) {
      if (removing || !list.some((note) => note.id === id && note.canRemove)) return;
      removing = id;
      problem = null;
      show();
      try {
        const answer = await call("teamNoteRemove", { note: id });
        writes += 1;
        removing = null;
        place(answer);
      } catch (error) {
        removing = null;
        // Somebody else deleted it a moment ago.
        if (reasonOf(error) === "note_not_found") list = list.filter((note) => note.id !== id);
        else problem = { note: id, words: noteRefusal(error) };
        show();
      }
    },
  };
}
