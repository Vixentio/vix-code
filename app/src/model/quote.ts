// Quote in message (gap 3.8): words the person selected in an agent's message, quoted into the lane's composer as a
// Markdown quote, bounded so it never crowds out what they write. Pure. Nothing is sent: it goes into the composer.

/** The most of a selection a quote keeps; past it the quote ends with "…". */
export const QUOTE_LIMIT = 1500;

/** The selection as it's quoted: trailing spaces and empty lines at either end dropped, runs of blank lines made one,
 *  and at most `limit` characters. Null when nothing is left. */
export function quotedWords(selection: string, limit = QUOTE_LIMIT): string | null {
  const lines = selection.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").split("\n").map((line) => line.replace(/\s+$/u, ""));
  while (lines.length && !lines[0]!.trim()) lines.shift();
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  const text = lines.join("\n").replace(/\n{3,}/g, "\n\n");
  if (!text.trim()) return null;
  return text.length > limit ? `${text.slice(0, Math.max(1, limit - 1)).trimEnd()}…` : text;
}

/** "> line" for each line (a blank line stays inside the quote). */
export const blockQuote = (words: string): string => words.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n");

/**
 * The composer's words with the selection quoted after them, then a blank line to write under it, within the
 * composer's limit: a long selection is cut to fit. Refused when not even a few words fit.
 */
export function quoteInto(draft: string, selection: string, limit: number): { text: string } | { error: string } {
  if (!quotedWords(selection)) return { error: "Select some words in a message first." };
  const lead = draft.trimEnd();
  const join = lead ? "\n\n" : "";
  let room = QUOTE_LIMIT;
  for (;;) {
    const words = quotedWords(selection, room);
    if (!words || room < 40) return { error: "The message is too long to add more. Send it or make it shorter first." };
    const text = `${lead}${join}${blockQuote(words)}\n\n`;
    if (text.length <= limit) return { text };
    room = Math.floor(Math.min(room, limit - lead.length - join.length - 2) * 0.9);
  }
}
