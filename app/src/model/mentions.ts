// The composer's `@` (gap 3.7): a reference to something the agent can read, put into the person's words. Three kinds:
// a file of the lane's copy (Rust lists them, bounded, as git sees them, so `.gitignore`d files never show), a
// terminal's last output, and the agent's to-do list. A file goes in as its path inside the copy, never anything
// outside it; output and the list go in as quoted text, bounded. Pure: nothing is sent, the person reads it first.

import { quotedOutput, terminalQuote } from "../terminal/quote.ts";
import { todoText, type TodoItem } from "./agentWork.ts";

export const MENTION_QUERY_LIMIT = 200;
/** A terminal's lines and characters a mention quotes (its last ones). */
export const MENTION_OUTPUT_LINES = 40;
export const MENTION_OUTPUT_CHARS = 2000;

export interface TerminalOutput {
  id: string;
  title: string;
  /** Its scrollback as Rust keeps it (escape sequences and all). */
  text: string;
}

export type MentionOption =
  | { kind: "file"; path: string }
  | { kind: "terminal"; terminal: TerminalOutput }
  | { kind: "todos"; items: TodoItem[] };

/** The `@word` the caret is in: an `@` at the start or after a space, bracket or quote, then no spaces. */
export function mentionAt(value: string, caret: number): { start: number; query: string } | null {
  const before = value.slice(0, Math.max(0, Math.min(caret, value.length)));
  const match = /(^|[\s([{"'`])@([^\s@]*)$/u.exec(before);
  if (!match) return null;
  const query = match[2]!;
  if (query.length > MENTION_QUERY_LIMIT) return null;
  return { start: before.length - query.length - 1, query };
}

/**
 * A path as Rust listed it, checked again here: relative to the copy, no `..` or `.` parts, no backslash, no control
 * characters, not inside `.git`. Null for anything else, which is never offered.
 */
export function lanePath(path: unknown): string | null {
  if (typeof path !== "string" || !path || path.length > 1024) return null;
  if (path.startsWith("/") || /^[A-Za-z]:/u.test(path) || path.includes("\\") || /[\u0000-\u001f\u007f]/u.test(path)) return null;
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return null;
  if (parts[0]!.toLowerCase() === ".git") return null;
  return path;
}

/** `lane_files`' answer, checked: the paths to offer, best first. */
export function parseLaneFiles(answer: unknown): { files: string[]; truncated: boolean } {
  const raw = answer && typeof answer === "object" ? (answer as Record<string, unknown>) : {};
  const files = Array.isArray(raw.files) ? raw.files.slice(0, 200).flatMap((path) => lanePath(path) ?? []) : [];
  return { files, truncated: raw.truncated === true };
}

/** A file's reference: `@path`, or ``@`path` `` when it has spaces or backticks can't confuse it. */
export function fileReference(path: string): string {
  return /[\s()[\]{}"']/u.test(path) && !path.includes("`") ? `@\`${path}\`` : `@${path}`;
}

/** A terminal's last output as a quoted block, or null when it has none. */
export function terminalMention(terminal: TerminalOutput): string | null {
  const output = quotedOutput(terminal.text, MENTION_OUTPUT_LINES, MENTION_OUTPUT_CHARS);
  return output ? terminalQuote(output, terminal.title) : null;
}

/** The to-do list as a quoted block. */
export function todoMention(items: readonly TodoItem[]): string {
  return `The agent’s to-do list:\n${todoText(items)}`;
}

/** The words that replace the `@word`. A block (output, the list) goes on lines of its own. */
export function mentionText(option: MentionOption): { text: string; block: boolean } | null {
  if (option.kind === "file") {
    const path = lanePath(option.path);
    return path ? { text: fileReference(path), block: false } : null;
  }
  if (option.kind === "terminal") {
    const text = terminalMention(option.terminal);
    return text ? { text, block: true } : null;
  }
  return option.items.length ? { text: todoMention(option.items), block: true } : null;
}

export const MENTION_TOO_LONG = "That doesn’t fit in this message. Send it or make it shorter first.";

/** The composer's words with the `@word` replaced by the option's reference, and where the caret goes; refused when
 *  the message would grow past `limit`. */
export function insertMention(value: string, at: { start: number; query: string }, option: MentionOption, limit: number):
  { value: string; caret: number } | { error: string } {
  const made = mentionText(option);
  if (!made) return { error: "There’s nothing to add from it yet." };
  const end = at.start + 1 + at.query.length;
  const head = value.slice(0, at.start);
  const tail = value.slice(end);
  let insert: string;
  if (made.block) {
    const lead = head && !head.endsWith("\n") ? "\n" : "";
    const trail = tail.startsWith("\n") ? "" : "\n";
    insert = `${lead}${made.text}\n${trail}`;
  } else {
    insert = tail.startsWith(" ") || tail.startsWith("\n") ? made.text : `${made.text} `;
  }
  const next = head + insert + tail;
  if (next.length > limit) return { error: MENTION_TOO_LONG };
  return { value: next, caret: head.length + insert.length };
}

/** What `@` offers besides files, for the words typed after it: terminals with output, then the to-do list. */
export function otherOptions(query: string, terminals: readonly TerminalOutput[], todos: readonly TodoItem[] | null): MentionOption[] {
  const q = query.toLowerCase();
  const options: MentionOption[] = [];
  for (const terminal of terminals) {
    if (!quotedOutput(terminal.text, 1, 200)) continue;
    if (!q || "terminal".startsWith(q) || "output".startsWith(q) || terminal.title.toLowerCase().includes(q)) options.push({ kind: "terminal", terminal });
  }
  if (todos?.length && (!q || ["todos", "to-dos", "plan", "checklist"].some((word) => word.startsWith(q)))) options.push({ kind: "todos", items: [...todos] });
  return options;
}
