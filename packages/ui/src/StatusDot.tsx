// A state as a 6 px dot and a word (the web's rule: never color alone). Tones follow the web's fleet lights; the two
// states that ask something of the person (Needs you, Failed) colour their word too, everywhere the word shows.

import { StateGlyph } from "./StateGlyph.tsx";

export type Tone = "needs-you" | "running" | "review" | "failed" | "waiting" | "draft" | "done";

const DOT: Record<Tone, string> = {
  "needs-you": "bg-warning",
  running: "bg-accent animate-vx-pulse",
  review: "bg-success",
  failed: "bg-danger",
  waiting: "border border-fg-tertiary bg-transparent",
  draft: "border border-dashed border-fg-tertiary bg-transparent",
  done: "bg-fg-tertiary",
};

const WORD: Partial<Record<Tone, string>> = {
  "needs-you": "text-warning",
  failed: "text-danger",
};

/**
 * `wordClassName` lets a tight layout hide or shrink the word (it stays in the title); the mark always shows. Where
 * the word may not show (`shape`, or no word at all) the mark is the state's own shape (StateGlyph), so the state is
 * never colour alone; beside its word it is the plain dot.
 */
export function StatusDot({ tone, word, shape = !word, className = "", wordClassName = "" }: { tone: Tone; word?: string; shape?: boolean; className?: string; wordClassName?: string }) {
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 ${className}`} title={word}>
      {shape ? <StateGlyph kind={tone} /> : <span aria-hidden className={`inline-block size-1.5 shrink-0 rounded-full ${DOT[tone]}`} />}
      {word ? <span className={`truncate ${WORD[tone] ?? "text-fg-secondary"} ${wordClassName}`}>{word}</span> : <span className="sr-only">{tone}</span>}
    </span>
  );
}
