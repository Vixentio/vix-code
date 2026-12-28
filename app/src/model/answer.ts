// A finished answer as the conversation shows it: what the person wants to know, and the technical part one press away. The
// agent marks that part itself, with the heading its instructions name (model/finish.ts `END`, the engine's own). Of an
// answer without it only what is plainly technical folds, and in doubt more is shown. Nothing is rewritten: every line of the
// answer is in one of the two, and what copies it takes the whole of it as it was written. Pure.

import { mayAsk } from "./asides.ts";
import { plainLine } from "./markdown.ts";

export const DETAILS = "Implementation details";

/** What may fold: nothing; only what the agent marked; also what reads as technical. */
export type Folds = "nothing" | "marked" | "details";
export interface Answer { main: string; details: string }

const IN_DETAIL = /\b(?:in (?:more |full |great |technical )?detail|technical details?|explain|walk me through|step by step|which files)\b/i;
/** What may fold of the answer to `asked`. One that changed no file is the answer to a question, and so are the details when
 *  those were asked for. "Can you fix it?" may be a question too: there it is the agent's to say. */
export const foldsFor = (asked: string, changed: boolean): Folds => (!changed || IN_DETAIL.test(asked) ? "nothing" : mayAsk(asked) ? "marked" : "details");

interface Block { at: number; text: string; kind: "heading" | "item" | "code" | "text"; heading?: string }

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADINGS = [/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/, /^\s*(?:\*\*|__)([^*_]{1,60})(?:\*\*|__):?\s*$/, /^([A-Z][\w’' ]{2,40}):\s*$/];
/** The answer in its parts, each as it was written: headings, list items at the margin, code blocks, and paragraphs. */
function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  let lines: string[] = [], kind: Block["kind"] = "text", heading: string | undefined, fence = "";
  const end = () => {
    if (lines.some((line) => line.trim())) blocks.push({ at: blocks.length, text: lines.join("\n") + "\n", kind, ...(heading === undefined ? {} : { heading }) });
    [lines, kind, heading] = [[], "text", undefined];
  };
  for (const line of text.split("\n")) {
    const mark = FENCE.exec(line)?.[1];
    if (fence) {
      lines.push(line);
      if (mark?.startsWith(fence) && !line.trim().slice(mark.length).trim()) { fence = ""; if (kind === "code") end(); }
      continue;
    }
    // Code under a list item, set in like its words, is a part of that item.
    if (mark) { if (kind !== "item" || !/^\s/.test(line)) { end(); kind = "code"; } fence = mark; lines.push(line); continue; }
    const title = HEADINGS.map((each) => each.exec(line)?.[1]).find(Boolean);
    if (title) { end(); [lines, kind, heading] = [[line], "heading", title.replace(/[*_`:]/g, "").trim()]; end(); continue; }
    if (/^(?:[-*+]|\d+[.)])\s/.test(line)) { end(); [lines, kind] = [[line], "item"]; continue; }
    // A paragraph ends at an empty line; an item goes on after one, as far as its lines are set in.
    if (line.trim() && !/^\s/.test(line) && lines.length && !lines.at(-1)!.trim()) end();
    if (line.trim() || lines.length) lines.push(line);
    else if (blocks.length) blocks.at(-1)!.text += "\n";
  }
  end();
  return blocks;
}

/** Parts in a row, as they were written; an empty line where something between two of them went. */
const written = (blocks: readonly Block[]): string => blocks.reduce((all, block, index) => {
  const before = blocks[index - 1];
  return all + (before && before.at !== block.at - 1 && !(before.kind === "item" && block.kind === "item") ? "\n" : "") + block.text;
}, "").replace(/\n{3,}/g, (gap) => (gap.length > 3 ? gap : "\n\n")).trim();

/** Headings of what a developer would want: the cause, the files, the tests, how it is built. */
const TECHNICAL = /^(?:what (?:was|went) wrong|(?:the |root )*cause|what (?:i |we )?(?:changed|did|ran)|(?:summary of |key |code )?changes|(?:changed |new |modified )?files(?: changed)?|implementation|how it works|(?:technical |more )?(?:details|notes)|design|architecture|decisions|approach|under the hood|tests?(?: added)?|testing|checks|verification|verified|validation)\b/i;
/** What was wrong before says "failed" and "couldn't" of what works now. */
const BEFORE = /^(?:what (?:was|went) wrong|(?:the |root )*cause)\b/i;
/** Everything under one of these is open. */
const LEFT = /^(?:limits?|limitations?|known issues?|not (?:done|checked|tested|verified|covered)|(?:what(?:[’']s| is) )?(?:left|missing|open)|open (?:points|questions)|to ?do|next(?: steps)?|for you)\b/i;
/** Something failed, unless none did, or it is about what happens when one does ("bills that failed to print"). */
const FAILS = String.raw`(?<!\b(?:0|no|none|nothing|never|if|when|whenever|what)(?:\s+[\w’']+){0,3}\s+)(?<!\b(?:that|which)\s+(?:has\s+|have\s+|had\s+)?)\bfail(?:s|ed|ing)?\b`;
/** What doesn't work, what an agent wouldn't do, and what it needs the person for. */
const WRONG = new RegExp([
  String.raw`\b(?:I|we) (?:won[’']t|will not|(?:still )?need|stopped)\b`, String.raw`\bstill (?:fails?|missing|needs?)\b`, String.raw`\b(?:is|are|still|remains?) broken\b`,
  String.raw`\bneeds? you\b`, String.raw`\byou(?:[’']ll| will)? (?:still )?(?:need|have) to\b`, String.raw`\bknown issues?\b`, FAILS,
].join("|"), "i");
/** What it says that it didn't do or look at. */
const UNSURE = new RegExp([
  String.raw`(?:^|\b(?:I|we)\s+)(?:could ?n[o’']t|can ?not|can[’']t|was(?:n[’']t| not) able|did(?:n[’']t| not) (?:\w+ )?(?:test|check|verif|run|try|open|finish|look|cover|get)\w*|have(?:n[’']t| not))\b`,
  String.raw`\bunable to\b`, String.raw`(?:\bcan ?not|can[’']t)\b[^.!?\n]*\byet\b`, String.raw`(?:\bnot|n[’']t) (?:yet |been |fully )*(?:verified|tested|checked|tried|run|done|covered|finished)\b`,
  String.raw`\bun(?:verified|tested|checked|finished|resolved)\b`, String.raw`\bskipped\b`,
].join("|"), "i");
/** That it left alone what others work on. */
const OTHERS = /\b(?:the |any )?(?:others?|remaining|rest of the)(?: \w+)? (?:pages?|parts?|areas?|sections?|features?|agents?|people|tasks?|work)\b|\bbelongs? to (?:others?|another|some(?:body|one))\b|\bsome(?:body|one) else/i;
/** A list item that starts with a name in code, as a list of files does. */
const NAMED = /^(?:[-*+]|\d+[.)])\s+(?:\*\*)?`/;
/** A command the person is to run: agents leave those in a block of their own (engine, "for the person"). */
const isCommand = (block: Block | undefined): boolean => block?.kind === "code" && /^\s*(?:`{3,}|~{3,})\s*(?:sh|bash|zsh|shell|console)\b/.test(block.text);
const asks = (block: Block): boolean => block.kind !== "code" && block.kind !== "heading" && /\?[)”"’'*_]*(?:\s|$)/.test(block.text.replace(/`[^`\n]*`/g, ""));
const isMark = (block: Block): boolean => block.heading?.toLowerCase() === DETAILS.toLowerCase();

/** A last line that may become the heading of the details isn't shown yet. */
function settled(text: string): string {
  const at = text.lastIndexOf("\n") + 1, line = text.slice(at), words = /^\s{0,3}(?:#{1,6}(?:\s+|$)|\*\*|__)(.*)$/.exec(line)?.[1];
  return words !== undefined && DETAILS.toLowerCase().startsWith(words.trim().toLowerCase()) ? text.slice(0, at) : text;
}

const SHORT = 600;

/** `writing`: more of it comes. Then a part goes where it will stand in a long answer, so nothing that is being read is taken
 *  away at the end; a short one opens up. */
export function splitAnswer(text: string, { folds = "details", writing = false }: { folds?: Folds; writing?: boolean } = {}): Answer {
  const all = (writing ? settled(text) : text).trim(), whole = { main: all, details: "" };
  if (folds === "nothing") return whole;
  const blocks = blocksOf(all), mark = blocks.findIndex(isMark);
  let section = "";
  const parts = blocks.map((block) => ({ block, section: section = block.heading ?? section }));
  let main: Block[], rest: typeof parts;
  if (mark >= 0) [main, rest] = [blocks.slice(0, mark), parts.slice(mark + 1)];
  else {
    if (folds === "marked" || (!writing && all.length <= SHORT)) return whole;
    // Told by its heading or its first characters, so nothing that is being read turns out to be technical later.
    const technical = ({ block, section }: (typeof parts)[number]) => TECHNICAL.test(section) || (block.kind === "item" && NAMED.test(block.text));
    [main, rest] = [parts.filter((part) => !technical(part)).map(({ block }) => block), parts.filter(technical)];
  }
  // What is for the person never folds: a command to run with the line that leads to it, a question, and what isn't done or
  // wasn't checked. A list of that keeps its heading; one line of it stands before the first list with a heading of its own.
  const stays = new Set<Block>(), up: Block[] = [];
  for (const [index, { block, section }] of rest.entries()) {
    if (LEFT.test(section) || isCommand(block) || (isCommand(rest[index + 1]?.block) && /:\s*$/.test(block.text)) || (!writing && asks(block))) stays.add(block);
    else if ((block.kind === "item" || block.kind === "text") && !BEFORE.test(section) && (WRONG.test(block.text) || UNSURE.test(block.text))) up.push(block);
  }
  const first = main.findIndex(({ kind }) => kind === "heading"), lead = first < 0 ? main.length : first;
  main = [...main.slice(0, lead), ...up, ...main.slice(lead), ...rest.flatMap(({ block }) => (stays.has(block) ? [block] : []))];
  // A heading with nothing under it any more says nothing.
  const kept = (list: Block[]) => list.filter((block, index) => block.kind !== "heading" || isCommand(list[index + 1]) || (list[index + 1] && list[index + 1]!.kind !== "heading"));
  const under = kept(rest.map(({ block }) => block).filter((block) => !stays.has(block) && !up.includes(block)));
  if (!kept(main).some((block) => block.kind !== "heading") || !under.some((block) => block.kind !== "heading")) return mark >= 0 && writing && main.length ? { main: written(main), details: "" } : whole;
  return { main: written(kept(main)), details: written(under) };
}

/** What one of several agents leaves for the person, in its own words, a line each: what doesn't work or waits for them, or
 *  else the first thing it didn't look at, and what it asks. Its whole answer is one press away. */
export function leftOpen(text: string): string[] {
  let section = "";
  const said = blocksOf(text.trim()).flatMap((block) => {
    section = block.heading ?? section;
    if (block.kind === "code" || block.kind === "heading" || BEFORE.test(section)) return [];
    return block.text.split(/(?<=[.!?…])\s+(?=[\p{Lu}\d`*"“])|\n/u).flatMap((part) => {
      const line = plainLine(part);
      return !line ? [] : [{ line, kind: asks({ ...block, text: part }) ? "asks" : WRONG.test(line) ? "wrong" : (LEFT.test(section) || UNSURE.test(line)) && !OTHERS.test(line) ? "unsure" : null }];
    });
  });
  const of = (kind: string, most: number) => said.filter((each) => each.kind === kind).slice(0, most).map(({ line }) => line), wrong = of("wrong", 2);
  return [...new Set([...(wrong.length ? wrong : of("unsure", 1)), ...of("asks", 2)])];
}
