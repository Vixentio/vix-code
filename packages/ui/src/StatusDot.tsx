// A state as its shape (StateGlyph) and a word (the web's rule: never color alone). Tones follow the web's fleet lights; the two
// states that ask something of the person (Needs you, Failed) colour their word too, everywhere the word shows.

import { StateGlyph } from "./StateGlyph.tsx";

export type Tone = "needs-you" | "running" | "review" | "failed" | "waiting" | "draft" | "done";

const WORD: Partial<Record<Tone, string>> = {
  "needs-you": "text-fg font-medium",
  failed: "text-danger",
};

/**
 * `wordClassName` lets a tight layout hide or shrink the word (it stays in the title); the mark always shows.
 */
export function StatusDot({ tone, word, className = "", wordClassName = "" }: { tone: Tone; word?: string; className?: string; wordClassName?: string }) {
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 ${className}`} title={word}>
      <StateGlyph kind={tone} />
      {word ? <span className={`truncate ${WORD[tone] ?? "text-fg-secondary"} ${wordClassName}`}>{word}</span> : <span className="sr-only">{tone}</span>}
    </span>
  );
}
