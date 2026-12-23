// Terminal output into the chat (gap 8.5): text the person selected in a terminal, quoted into the lane's composer as
// a fenced block under one plain line, bounded so it never crowds out what they write. Pure. Nothing is sent: it goes
// into the composer, where the person reads it, edits it and sends it (the engine redacts secrets in what's sent).

/** Lines and characters of a selection kept in the quote; past them the last ones are kept and the quote says so. */
export const QUOTE_LINES = 80;
export const QUOTE_CHARS = 3000;

/** A fence the text can't close. */
function fence(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`{3,}/g)].map((match) => match[0].length));
  return "`".repeat(Math.max(3, longest + 1));
}

/** The selection as it's quoted: escape sequences and trailing spaces dropped, empty lines at either end left out,
 *  then the last `lines` lines and `chars` characters. null when nothing is left. */
export function quotedOutput(selection: string, lines = QUOTE_LINES, chars = QUOTE_CHARS): { text: string; cut: boolean } | null {
  const plain = selection
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
  const all = plain.split("\n").map((line) => line.replace(/[ \t]+$/, ""));
  while (all.length && !all[0]) all.shift();
  while (all.length && !all[all.length - 1]) all.pop();
  if (!all.length) return null;
  let kept = all.slice(-lines);
  let text = kept.join("\n");
  let cut = kept.length < all.length;
  if (text.length > chars) {
    text = text.slice(text.length - chars);
    const lineBreak = text.indexOf("\n");
    if (lineBreak >= 0 && lineBreak < 200) text = text.slice(lineBreak + 1);
    kept = text.split("\n");
    cut = true;
  }
  return { text, cut };
}

/** The quote's block: a plain line, then the output in a fence. `where` says which folder, when that isn't the lane's own
 *  copy ("in my project folder"): an agent would otherwise take it for its own. */
export function terminalQuote(output: { text: string; cut: boolean }, title: string, where = ""): string {
  const fenceText = fence(output.text);
  const from = `Output from the terminal “${title}”${where && ` ${where}`}`;
  const head = output.cut ? `${from} (its last lines):` : `${from}:`;
  return `${head}\n${fenceText}text\n${output.text}\n${fenceText}`;
}

/**
 * The composer's words with the selection quoted after them, within the composer's limit: a long selection is cut to
 * its last lines to fit. Refused only when not even a few lines fit.
 */
export function addQuote(draft: string, selection: string, title: string, limit: number, where = ""): { text: string } | { error: string } {
  const output = quotedOutput(selection);
  if (!output) return { error: "Select some output first." };
  const lead = draft.trimEnd();
  const join = lead ? "\n\n" : "";
  let quote = terminalQuote(output, title, where);
  let room = QUOTE_CHARS;
  while (lead.length + join.length + quote.length + 1 > limit) {
    room = Math.floor(room / 2);
    const smaller = room >= 120 ? quotedOutput(selection, QUOTE_LINES, room) : null;
    if (!smaller) return { error: "The message is too long to add more. Send it or make it shorter first." };
    quote = terminalQuote({ ...smaller, cut: true }, title, where);
  }
  return { text: `${lead}${join}${quote}\n` };
}
