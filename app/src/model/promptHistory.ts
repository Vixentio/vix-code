// What the person sent before, per project, so an empty composer's Up brings it back and a list finds it. Kept in this
// window's own storage on this computer and nowhere else. Words that hold a password or key are never kept: the
// patterns below are the engine scanner's kinds (Vixentio's SecretScanner), read here before anything is written, and
// the store forgets a message whose send the scanner stopped.

export interface PromptEntry {
  text: string;
  /** When it was last sent (ms). */
  at: number;
}

/** Each project's sent words, newest first, by project id (a cloud request's: the team project's). */
export type PromptHistory = Readonly<Record<string, readonly PromptEntry[]>>;

export const HISTORY_KEY = "vix.promptHistory";
export const HISTORY_LIMITS = { perProject: 100, /** One entry's characters: a request's most. */ length: 20_000, /** All of them together. */ total: 600_000 } as const;

const NONE: readonly PromptEntry[] = [];
export const promptsOf = (history: PromptHistory, project: string | null | undefined) => (project ? history[project] : undefined) ?? NONE;

const SECRETS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/u,
  /\bsk-[A-Za-z0-9_-]{20,}/u,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{12,}/u,
  /\bwhsec_[A-Za-z0-9+/=]{16,}/u,
  /\bsb_secret_[A-Za-z0-9_-]{16,}/u,
  /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/u,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/u,
  /\bAIza[A-Za-z0-9_-]{30,}/u,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/u,
  /\bnpm_[A-Za-z0-9]{30,}/u,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/u,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/iu,
  // An address with a password in it.
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s:/@]{4,}@/iu,
  // `DB_PASSWORD=hunter2…`, `api_key: "…"`: a name for a secret, then a value that isn't a variable or a sentence.
  /(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)["']?\s*(?:=|:)\s*["']?(?![$<{%])(?=[^\s"']*\d)[^\s"',;]{8,}/iu,
];

/** Whether words hold what reads as a password or key. */
export const looksSecret = (text: string) => SECRETS.some((pattern) => pattern.test(text));

/** The history with these words as the project's newest; the same history when they aren't kept. */
export function rememberPrompt(history: PromptHistory, project: string, words: string, at: number): PromptHistory {
  const text = words.trim();
  if (!text || text.length > HISTORY_LIMITS.length || looksSecret(text)) return history;
  const entries = [{ text, at }, ...promptsOf(history, project).filter((entry) => entry.text !== text)].slice(0, HISTORY_LIMITS.perProject);
  return withinTotal({ ...history, [project]: entries });
}

/** Without the oldest entries, of any project, that go past the whole's limit. */
function withinTotal(history: PromptHistory): PromptHistory {
  let total = 0;
  for (const entries of Object.values(history)) for (const entry of entries) total += entry.text.length;
  if (total <= HISTORY_LIMITS.total) return history;
  const drop = new Set<PromptEntry>();
  for (const entry of Object.values(history).flat().sort((a, b) => a.at - b.at)) {
    if (total <= HISTORY_LIMITS.total) break;
    drop.add(entry);
    total -= entry.text.length;
  }
  return keep(history, (entry) => !drop.has(entry));
}

function keep(history: PromptHistory, wanted: (entry: PromptEntry) => boolean): PromptHistory {
  return Object.fromEntries(Object.entries(history).map(([project, entries]) => [project, entries.filter(wanted)] as const).filter(([, entries]) => entries.length));
}

/** Without one entry, or (no words) without the project's. */
export function forgetPrompt(history: PromptHistory, project: string, words?: string): PromptHistory {
  if (!history[project]) return history;
  const { [project]: entries, ...others } = history;
  const left = words === undefined ? [] : entries!.filter((entry) => entry.text !== words.trim());
  return left.length ? { ...others, [project]: left } : others;
}

/** The saved history, checked; anything it can't read is none. */
export function parseHistory(raw: string | null): PromptHistory {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const history: Record<string, PromptEntry[]> = {};
    for (const [project, list] of Object.entries(value)) {
      if (!Array.isArray(list)) continue;
      const entries = list.filter((entry): entry is PromptEntry => !!entry && typeof entry.text === "string" && !!entry.text.trim()
        && entry.text.length <= HISTORY_LIMITS.length && Number.isFinite(entry.at)).slice(0, HISTORY_LIMITS.perProject);
      if (entries.length) history[project] = entries.map(({ text, at }) => ({ text, at }));
    }
    return withinTotal(history);
  } catch {
    return {};
  }
}

/** The entries that hold every word, in any order, newest first. */
export function searchPrompts(entries: readonly PromptEntry[], query: string): readonly PromptEntry[] {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  if (!words.length) return entries;
  return entries.filter((entry) => {
    const text = entry.text.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/**
 * Up (-1) or Down (1) in the composer. From an empty box Up brings back the newest; while the box still holds what was
 * brought back, untouched and with the caret at its end, Up goes further back and Down comes forward, to the empty box
 * again. Null: the arrow is the field's own.
 */
export function stepHistory(entries: readonly PromptEntry[], index: number | null, box: { text: string; start: number; end: number }, direction: -1 | 1):
  { index: number | null; text: string } | null {
  const walking = index !== null && entries[index]?.text === box.text;
  if (!walking) {
    if (box.text || direction === 1 || !entries.length) return null;
    return { index: 0, text: entries[0]!.text };
  }
  if (box.start !== box.text.length || box.end !== box.text.length) return null;
  const next = index - direction;
  if (next < 0) return { index: null, text: "" };
  const at = Math.min(next, entries.length - 1);
  return { index: at, text: entries[at]!.text };
}
