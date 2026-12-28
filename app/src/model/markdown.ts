// Agents' Markdown, parsed into a small tree that React renders node by node (ui/Markdown.tsx). Pure and bounded.
// The approach follows the web app's agent chat renderer (the website repository's src/editor/agents/chat/markdown.ts,
// Vixentio's own code): a hand-written parser to a safe tree, never HTML. It's written afresh here and does more:
// nested lists, task lists, tables, block quotes that hold blocks, images as text, mailto links and a streaming mode.
//
// Safety: nothing here produces markup. HTML in an agent's words stays text. Only http, https and mailto addresses
// become links, and the window never follows them (ui/Markdown.tsx shows the address with a copy action). Images are
// never loaded: they stay their alt text and address. Work is bounded: nesting depth, emphasis spans, table size.

export type Inline =
  | { kind: "text"; value: string }
  | { kind: "code"; value: string }
  /** TeX between \\( \\) or $ $ (ui/MathText.tsx draws it, or shows it as written). */
  | { kind: "math"; value: string }
  | { kind: "strong"; children: Inline[] }
  | { kind: "em"; children: Inline[] }
  | { kind: "del"; children: Inline[] }
  | { kind: "link"; href: string; children: Inline[] }
  | { kind: "image"; alt: string; src: string }
  | { kind: "break" };

export type Align = "left" | "center" | "right" | null;

export interface ListItem {
  /** null: an ordinary item; true or false: a task list item, checked or not. */
  task: boolean | null;
  children: Block[];
}

export type Block =
  | { kind: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; children: Inline[] }
  | { kind: "paragraph"; children: Inline[] }
  /** `closed` is false while a fence is still open (a streaming message, or one that never closed it). */
  | { kind: "code"; lang: string | null; value: string; closed: boolean }
  /** TeX on its own lines, between $$ $$ or \\[ \\]. */
  | { kind: "math"; value: string }
  | { kind: "quote"; children: Block[] }
  | { kind: "list"; ordered: boolean; start: number; tight: boolean; items: ListItem[] }
  | { kind: "table"; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { kind: "hr" };

export interface ParseOptions {
  /** The message is still arriving: an emphasis or code span opened near its end renders as if it were closed. */
  streaming?: boolean;
}

/** Quotes and lists nested deeper than this are shown as their text. */
export const MAX_BLOCK_DEPTH = 6;
/** Emphasis nested deeper than this is shown as its text. */
export const MAX_INLINE_DEPTH = 6;
/** An emphasis or strikethrough closes within this many characters, or it stays text. */
const MAX_SPAN = 4000;
/** A link's label closes within this many characters, or it stays text. */
const MAX_LABEL = 1000;
/** How many candidate closers an opener looks at before it stays text. */
const MAX_TRIES = 16;
const MAX_COLUMNS = 40;
/** Math closes within this many characters, or it stays text. */
export const MAX_MATH = 2000;
const MAX_ROWS = 2000;

const SAFE_SCHEMES = new Set(["http:", "https:", "mailto:"]);

/** The address as the person will see and copy it, or null when it isn't http, https or mailto. */
export function safeHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\s<>"\\]/.test(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!SAFE_SCHEMES.has(parsed.protocol)) return null;
  if (parsed.protocol !== "mailto:" && !parsed.hostname) return null;
  return trimmed;
}

/** A bare address as its host and an arrow, when it is exactly one of `known`; null for every other link, whose whole
 *  address is what the person has to judge it by. */
export function shortAddress(href: string, label: string, known: ReadonlySet<string>): string | null {
  if (label !== href || !known.has(href) || !href.startsWith("https://")) return null;
  const url = new URL(href);
  return url.username || url.password ? null : `${url.host} ↗`;
}

// ---------------------------------------------------------------------------------------------------------------
// Inline

const ESCAPABLE = /[\\`*_{}[\]()#+\-.!~|>$]/;
const WORD = /[\p{L}\p{N}]/u;
const BARE_URL = /^(?:https?:\/\/|mailto:)[^\s<>"'`]+/i;

/** A search for a delimiter that remembers its last answer, so a long message isn't rescanned for each opener. */
function finder(source: string) {
  const cache = new Map<string, { from: number; at: number }>();
  return (delimiter: string, from: number): number => {
    const known = cache.get(delimiter);
    if (known && from >= known.from && (known.at === -1 || from <= known.at)) return known.at;
    const at = source.indexOf(delimiter, from);
    cache.set(delimiter, { from, at });
    return at;
  };
}

function pushText(nodes: Inline[], value: string) {
  if (!value) return;
  const previous = nodes[nodes.length - 1];
  if (previous?.kind === "text") previous.value += value;
  else nodes.push({ kind: "text", value });
}

/** A link label's closing bracket, within MAX_LABEL characters (none at all after `from`: answered at once). */
function closingBracket(source: string, from: number, find: (delimiter: string, from: number) => number): number {
  const first = find("]", from);
  if (first === -1 || first - from > MAX_LABEL) return -1;
  let depth = 1;
  for (let i = from; i < source.length && i < from + MAX_LABEL; i += 1) {
    const ch = source[i];
    if (ch === "\\") i += 1;
    else if (ch === "`") {
      // A code span inside a label hides its brackets.
      const end = find("`", i + 1);
      if (end !== -1 && end < from + MAX_LABEL) i = end;
    } else if (ch === "[") depth += 1;
    else if (ch === "]" && --depth === 0) return i;
  }
  return -1;
}

/** `(address "title")` after a label: the address and where the destination ends, or null. */
function destination(source: string, open: number): { href: string; end: number } | null {
  if (source[open] !== "(") return null;
  let depth = 1;
  let i = open + 1;
  for (; i < source.length && i < open + 2100; i += 1) {
    const ch = source[i];
    if (ch === "\\") i += 1;
    else if (ch === "(") depth += 1;
    else if (ch === ")" && --depth === 0) break;
    else if (ch === "\n") return null;
  }
  if (depth !== 0) return null;
  let inner = source.slice(open + 1, i).trim();
  const titled = /^(\S+)\s+(?:"[^"]*"|'[^']*')$/.exec(inner);
  if (titled) inner = titled[1]!;
  if (inner.startsWith("<") && inner.endsWith(">")) inner = inner.slice(1, -1);
  return { href: inner, end: i + 1 };
}

/** A bare address ends before trailing punctuation that belongs to the sentence (and an unbalanced paren). */
function trimBareUrl(url: string): string {
  let end = url.length;
  while (end > 0 && /[.,;:!?'"*_~]/.test(url[end - 1]!)) end -= 1;
  let trimmed = url.slice(0, end);
  while (trimmed.endsWith(")") && (trimmed.match(/\(/g)?.length ?? 0) < (trimmed.match(/\)/g)?.length ?? 0)) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed;
}

/** Math opening at `i`, or null. `$` is also money and a shell variable, so between single dollars it's math only on
 *  one line, with no space inside either dollar, and where neither touches a word: "$5 and $10" and "$HOME/$PATH" stay
 *  text. */
function mathAt(source: string, i: number, find: (delimiter: string, from: number) => number): { value: string; end: number } | null {
  const close = source.startsWith("\\(", i) ? "\\)" : source.startsWith("$$", i) ? "$$" : source[i] === "$" ? "$" : null;
  if (!close) return null;
  const from = i + (close === "$" ? 1 : 2);
  const end = find(close, from);
  if (end === -1 || end - from > MAX_MATH) return null;
  const value = source.slice(from, end);
  if (!value.trim()) return null;
  if (close === "$") {
    const outside = (ch: string | undefined) => !ch || !(WORD.test(ch) || ch === "$" || ch === "_");
    if (/^\s|\s$|[\n`]/.test(value) || !outside(source[i - 1]) || !outside(source[end + 1])) return null;
    // A dollar amount up to the next dollar sign: "$5/$".
    if (/^[\d.,]+[kKmMbB]?\W*$/.test(value)) return null;
  }
  return { value: value.trim(), end: end + close.length };
}

/** Parses inline Markdown. `openEnd`: the text is a streaming message's tail, so an unclosed span runs to its end. */
export function parseInline(source: string, depth = 0, openEnd = false): Inline[] {
  const nodes: Inline[] = [];
  if (depth > MAX_INLINE_DEPTH) {
    pushText(nodes, source);
    return nodes;
  }
  const find = finder(source);
  const n = source.length;
  let i = 0;
  while (i < n) {
    const ch = source[i]!;

    if (ch === "\n") {
      nodes.push({ kind: "break" });
      i += 1;
      continue;
    }

    if (ch === "$" || (ch === "\\" && source[i + 1] === "(")) {
      const math = mathAt(source, i, find);
      if (math) {
        nodes.push({ kind: "math", value: math.value });
        i = math.end;
        continue;
      }
    }

    if (ch === "\\" && i + 1 < n && ESCAPABLE.test(source[i + 1]!)) {
      pushText(nodes, source[i + 1]!);
      i += 2;
      continue;
    }

    if (ch === "`") {
      let ticks = 1;
      while (i + ticks < n && source[i + ticks] === "`") ticks += 1;
      const fence = "`".repeat(ticks);
      // The closer is a run of exactly as many backticks.
      let end = find(fence, i + ticks);
      let tries = 0;
      while (end !== -1 && tries < MAX_TRIES && (source[end + ticks] === "`" || source[end - 1] === "`")) {
        let next = end;
        while (source[next] === "`") next += 1;
        end = find(fence, next);
        tries += 1;
      }
      if (end !== -1 && tries < MAX_TRIES) {
        let value = source.slice(i + ticks, end).replace(/\n/g, " ");
        if (value.length > 2 && value.startsWith(" ") && value.endsWith(" ") && value.trim()) value = value.slice(1, -1);
        nodes.push({ kind: "code", value });
        i = end + ticks;
        continue;
      }
      if (openEnd && find("\n", i) === -1) {
        const value = source.slice(i + ticks);
        if (value) nodes.push({ kind: "code", value });
        return nodes;
      }
      pushText(nodes, fence);
      i += ticks;
      continue;
    }

    // Images are never loaded: ![alt](address) becomes its alt text and address.
    if (ch === "!" && source[i + 1] === "[") {
      const close = closingBracket(source, i + 2, find);
      const target = close === -1 ? null : destination(source, close + 1);
      if (target) {
        nodes.push({ kind: "image", alt: source.slice(i + 2, close).trim(), src: target.href.trim() });
        i = target.end;
        continue;
      }
    }

    if (ch === "[") {
      const close = closingBracket(source, i + 1, find);
      const target = close === -1 ? null : destination(source, close + 1);
      if (target) {
        const label = source.slice(i + 1, close);
        const href = safeHref(target.href);
        if (href && label.trim()) nodes.push({ kind: "link", href, children: parseInline(label, depth + 1) });
        // An address that isn't allowed keeps its label as text and drops the address.
        else pushText(nodes, label || target.href);
        i = target.end;
        continue;
      }
    }

    if (ch === "<") {
      const auto = /^<((?:https?|mailto):[^\s<>]+)>/i.exec(source.slice(i, i + 2100));
      const href = auto && safeHref(auto[1]!);
      if (auto && href) {
        nodes.push({ kind: "link", href, children: [{ kind: "text", value: href.replace(/^mailto:/i, "") }] });
        i += auto[0].length;
        continue;
      }
    }

    if ((ch === "h" || ch === "H" || ch === "m" || ch === "M") && (i === 0 || !WORD.test(source[i - 1]!))) {
      const bare = BARE_URL.exec(source.slice(i, i + 2100));
      if (bare) {
        const url = trimBareUrl(bare[0]);
        const href = safeHref(url);
        if (href && url.length > 8) {
          nodes.push({ kind: "link", href, children: [{ kind: "text", value: url.replace(/^mailto:/i, "") }] });
          i += url.length;
          continue;
        }
      }
    }

    if (ch === "*" || ch === "_" || ch === "~") {
      let run = 1;
      while (i + run < n && source[i + run] === ch) run += 1;
      const span = emphasis(source, i, ch, run, depth, find, openEnd);
      if (span) {
        if (span.node) nodes.push(span.node);
        i = span.end;
        continue;
      }
      pushText(nodes, source.slice(i, i + run));
      i += run;
      continue;
    }

    // Plain text up to the next character that may start something.
    let j = i + 1;
    while (j < n && !/[\n\\`![<*_~$hHmM]/.test(source[j]!)) j += 1;
    pushText(nodes, source.slice(i, j));
    i = j;
  }
  return nodes;
}

/** An emphasis, strong or strikethrough span opening at `i` with a run of `run` delimiter characters. */
function emphasis(source: string, i: number, ch: string, run: number, depth: number,
  find: (delimiter: string, from: number) => number, openEnd: boolean): { node: Inline | null; end: number } | null {
  const before = i > 0 ? source[i - 1]! : " ";
  const after = source[i + run] ?? "";
  // While streaming, marks at the very end are a span just opening: show nothing rather than the raw marks.
  if (!after && openEnd) return { node: null, end: source.length };
  // An opener is followed by something other than a space, and an underscore doesn't open inside a word (snake_case).
  if (!after || /\s/.test(after)) return null;
  if (ch === "_" && WORD.test(before)) return null;
  if (ch === "~" && run !== 2) return null;
  const width = ch === "~" ? 2 : Math.min(run, 3);
  const delimiter = ch.repeat(width);
  const start = i + run - width;
  if (start !== i) return null; // A run longer than three: the extra characters stay text.
  let end = find(delimiter, i + width);
  let tries = 0;
  while (end !== -1 && end - i <= MAX_SPAN && tries < MAX_TRIES) {
    let length = 0;
    while (source[end + length] === ch) length += 1;
    // A longer run closes with its last characters: `**bold *and it***` closes the italic, then the bold.
    const close = end + length - width;
    const last = source[end - 1]!;
    const next = source[close + width] ?? "";
    const closes = close > i + width && !/\s/.test(last) && !(ch === "_" && WORD.test(next)) && (ch !== "~" || length === 2);
    if (closes) {
      end = close;
      break;
    }
    end = find(delimiter, end + length);
    tries += 1;
  }
  const inner = end !== -1 && end - i <= MAX_SPAN && tries < MAX_TRIES ? source.slice(i + width, end) : null;
  if (inner === null) {
    // While streaming, a span opened on the message's last line runs to its end.
    if (!openEnd || find("\n", i) !== -1) return null;
    const rest = source.slice(i + width);
    return { node: rest.trim() ? wrap(ch, width, parseInline(rest, depth + 1, true)) : null, end: source.length };
  }
  return { node: wrap(ch, width, parseInline(inner, depth + 1)), end: end + width };
}

function wrap(ch: string, width: number, children: Inline[]): Inline {
  if (ch === "~") return { kind: "del", children };
  if (width === 3) return { kind: "strong", children: [{ kind: "em", children }] };
  return width === 2 ? { kind: "strong", children } : { kind: "em", children };
}

// ---------------------------------------------------------------------------------------------------------------
// Blocks

const FENCE = /^( {0,3})(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/;
const TABLE_DELIMITER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const MATH_OPEN = /^ {0,3}(\$\$|\\\[)/;
const LANG = /^[a-z0-9_+#.-]{1,24}$/i;

function expandTabs(line: string): string {
  return line.includes("\t") ? line.replace(/^[ \t]+/, (lead) => lead.replace(/\t/g, "    ")) : line;
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

interface ItemStart { indent: number; ordered: boolean; number: number; marker: string; content: string; contentIndent: number }

function itemStart(line: string): ItemStart | null {
  const match = ITEM.exec(line);
  if (!match) return null;
  const [, lead = "", marker = "", spaces = "", content = ""] = match;
  // "-" alone on a line is an empty item; "-text" isn't an item at all.
  if (!spaces && content) return null;
  const ordered = /\d/.test(marker);
  const gap = spaces.length === 0 ? 1 : spaces.length > 4 ? 1 : spaces.length;
  return {
    indent: lead.length, ordered, number: ordered ? Number.parseInt(marker, 10) : 0,
    marker: ordered ? marker.slice(-1) : marker, content: spaces.length > 4 ? " ".repeat(spaces.length - 1) + content : content,
    contentIndent: lead.length + marker.length + gap,
  };
}

function cells(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  const out: string[] = [];
  let current = "";
  let code = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === "\\" && text[i + 1] === "|") {
      current += "|";
      i += 1;
    } else if (ch === "`") {
      code = !code;
      current += ch;
    } else if (ch === "|" && !code) {
      out.push(current.trim());
      current = "";
    } else current += ch;
  }
  out.push(current.trim());
  return out;
}

function isTableStart(lines: string[], i: number): boolean {
  const head = lines[i];
  const delimiter = lines[i + 1];
  if (head === undefined || delimiter === undefined || !head.includes("|") || !delimiter.includes("-")) return false;
  if (!TABLE_DELIMITER.test(delimiter) || (!delimiter.includes("|") && !head.trim().startsWith("|"))) return false;
  return cells(head).length === cells(delimiter).length;
}

/** Math on its own lines from `i`: its TeX and the line after it, or null when it doesn't close at a line's end. */
function mathBlock(lines: string[], i: number): { value: string; end: number } | null {
  const open = MATH_OPEN.exec(lines[i]!);
  if (!open) return null;
  const close = open[1] === "$$" ? "$$" : "\\]";
  const body: string[] = [];
  let length = 0;
  for (let at = i; at < lines.length && length <= MAX_MATH; at += 1) {
    const text = at === i ? lines[i]!.slice(open[0].length) : lines[at]!;
    const end = text.indexOf(close);
    body.push(end === -1 ? text : text.slice(0, end));
    length += body[body.length - 1]!.length + 1;
    if (end === -1) continue;
    const value = body.join("\n").trim();
    return value && value.length <= MAX_MATH && !text.slice(end + 2).trim() ? { value, end: at + 1 } : null;
  }
  return null;
}

function startsBlock(lines: string[], i: number): boolean {
  const line = lines[i]!;
  if (mathBlock(lines, i)) return true;
  if (FENCE.test(line) || HEADING.test(line) || HR.test(line) || QUOTE.test(line)) return true;
  const item = itemStart(line);
  // A list interrupts a paragraph only with content, and an ordered one only from 1 (so "2024. was" stays text).
  if (item && item.indent < 4 && item.content.trim() && (!item.ordered || item.number === 1)) return true;
  return isTableStart(lines, i);
}

/** Parses an agent's Markdown into blocks. Never throws; malformed Markdown comes back as text. */
/** A piece of the person's own words: text as typed, or a closed fenced code block. */
export type FencedPiece = { kind: "text"; text: string } | { kind: "code"; lang: string | null; value: string };

/**
 * The person's own words split at their closed fenced code blocks (a diff comment's quoted line, a pasted snippet): the
 * rest stays as typed, never read as Markdown. A fence that doesn't close stays text. Blank lines at the edges of the
 * text around a block are left out, as the block stands on its own.
 */
export function splitFences(source: string): FencedPiece[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const pieces: FencedPiece[] = [];
  let text: string[] = [];
  const flush = () => {
    while (text.length && !text[0]!.trim()) text.shift();
    while (text.length && !text[text.length - 1]!.trim()) text.pop();
    if (text.length) pieces.push({ kind: "text", text: text.join("\n") });
    text = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const fence = FENCE.exec(line);
    if (fence) {
      const [, lead = "", marker = "", info = ""] = fence;
      const close = new RegExp(`^ {0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}\\s*$`);
      const end = lines.findIndex((other, index) => index > i && close.test(other));
      if (end > i) {
        flush();
        const value = lines.slice(i + 1, end).map((body) => body.slice(Math.min(lead.length, indentOf(body)))).join("\n");
        pieces.push({ kind: "code", lang: info && LANG.test(info) ? info.toLowerCase() : null, value });
        i = end + 1;
        continue;
      }
    }
    text.push(line);
    i += 1;
  }
  flush();
  // Words without a block are kept exactly, blank lines and all.
  return pieces.some((piece) => piece.kind === "code") ? pieces : source ? [{ kind: "text", text: source }] : [];
}

/** A person's own line split at its closed `code` spans: every other mark stays as typed. */
export function splitCodeSpans(text: string): { code: boolean; text: string }[] {
  return text.split(/(?<!`)`([^`\n]+)`(?!`)/).map((part, index) => ({ code: index % 2 === 1, text: part })).filter((part) => part.text);
}

export function parseMarkdown(source: string, options: ParseOptions = {}): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").replace(/\u0000/g, "\uFFFD").split("\n").map(expandTabs);
  const blocks = parseBlocks(lines, 0);
  if (options.streaming) openTail(blocks);
  return blocks;
}

/** Re-parses the last paragraph, heading or table cell (or the last one in the last list item or quote) with its spans left open. */
function openTail(blocks: Block[]) {
  const last = blocks[blocks.length - 1];
  if (!last) return;
  const source = tails.get(last);
  if (source !== undefined && last.kind === "table") {
    const row = last.rows[last.rows.length - 1] ?? last.head;
    row[source.at] = parseInline(source.text, 0, true);
  } else if (source !== undefined) blocks[blocks.length - 1] = { ...last as Extract<Block, { kind: "paragraph" | "heading" }>, children: parseInline(source.text, 0, true) };
  else if (last.kind === "quote") openTail(last.children);
  else if (last.kind === "list") {
    const item = last.items[last.items.length - 1];
    if (item) openTail(item.children);
  }
}

/** What the streaming pass parses again: a paragraph's or heading's text, or the last filled cell of a table and its column. */
const tails = new WeakMap<Block, { text: string; at: number }>();
const withTail = (block: Block, text: string, at = 0): Block => { tails.set(block, { text, at }); return block; };

function parseBlocks(lines: string[], depth: number): Block[] {
  const blocks: Block[] = [];
  if (depth > MAX_BLOCK_DEPTH) {
    const text = lines.join("\n").trim();
    if (text) blocks.push(paragraph(text));
    return blocks;
  }
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const [, lead = "", marker = "", info = ""] = fence;
      const close = new RegExp(`^ {0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}\\s*$`);
      const body: string[] = [];
      let closed = false;
      i += 1;
      while (i < lines.length) {
        if (close.test(lines[i]!)) {
          closed = true;
          i += 1;
          break;
        }
        const text = lines[i]!;
        body.push(text.slice(Math.min(lead.length, indentOf(text))));
        i += 1;
      }
      const lang = info && LANG.test(info) ? info.toLowerCase() : null;
      blocks.push({ kind: "code", lang, value: body.join("\n"), closed });
      continue;
    }

    const math = mathBlock(lines, i);
    if (math) {
      blocks.push({ kind: "math", value: math.value });
      i = math.end;
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const words = (heading[2] ?? "").trim();
      blocks.push(withTail({ kind: "heading", level: heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6, children: parseInline(words, 0) }, words));
      i += 1;
      continue;
    }

    if (HR.test(line)) {
      blocks.push({ kind: "hr" });
      i += 1;
      continue;
    }

    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length) {
        const quoted = QUOTE.exec(lines[i]!);
        if (quoted) inner.push(quoted[1]!);
        // A line right after quoted text continues its paragraph (a lazy continuation).
        else if (lines[i]!.trim() && inner.length && inner[inner.length - 1]!.trim() && !startsBlock(lines, i)) inner.push(lines[i]!);
        else break;
        i += 1;
      }
      blocks.push({ kind: "quote", children: parseBlocks(inner, depth + 1) });
      continue;
    }

    const item = itemStart(line);
    if (item && item.indent < 4) {
      const parsed = parseList(lines, i, item, depth);
      blocks.push(parsed.list);
      i = parsed.end;
      continue;
    }

    if (isTableStart(lines, i)) {
      const parsed = parseTable(lines, i);
      blocks.push(parsed.table);
      i = parsed.end;
      continue;
    }

    const text: string[] = [line.trim()];
    i += 1;
    while (i < lines.length && lines[i]!.trim() && !startsBlock(lines, i)) {
      text.push(lines[i]!.trim());
      i += 1;
    }
    blocks.push(paragraph(text.join("\n")));
  }
  return blocks;
}

function paragraph(text: string): Block {
  return withTail({ kind: "paragraph", children: parseInline(text, 0) }, text);
}

function parseList(lines: string[], from: number, first: ItemStart, depth: number): { list: Block; end: number } {
  const items: ListItem[] = [];
  let tight = true;
  let i = from;
  let current: ItemStart | null = first;
  while (current) {
    const body: string[] = [current.content];
    const nested = Math.min(current.contentIndent, current.indent + 2);
    i += 1;
    let blankBefore = false;
    let ended = false;
    let openFence: RegExp | null = FENCE.test(current.content.trim()) ? fenceCloser(current.content.trim()) : null;
    while (i < lines.length) {
      const line = lines[i]!;
      if (!line.trim()) {
        body.push("");
        blankBefore = true;
        i += 1;
        continue;
      }
      const indent = indentOf(line);
      if (openFence || indent >= nested) {
        // Inside the item: a nested block, a continuation, or the lines of a fence it opened.
        const text = line.slice(Math.min(indent, current.contentIndent));
        if (openFence) {
          if (openFence.test(text.trim()) || openFence.test(line.trim())) openFence = null;
        } else if (FENCE.test(text.trim()) && indent >= nested) openFence = fenceCloser(text.trim());
        if (blankBefore) tight = false;
        body.push(text);
        blankBefore = false;
        i += 1;
        continue;
      }
      const sibling = itemStart(line);
      if (sibling && sibling.indent < nested && sibling.ordered === first.ordered && sibling.marker === first.marker) {
        if (blankBefore) tight = false;
        break;
      }
      // Text right after the item's text continues it (a lazy continuation); anything else ends the list.
      if (!blankBefore && !startsBlock(lines, i) && body[body.length - 1]!.trim()) {
        body.push(line.trim());
        i += 1;
        continue;
      }
      ended = true;
      break;
    }
    while (body.length && !body[body.length - 1]!.trim()) body.pop();
    let task: boolean | null = null;
    const box = /^\[([ xX])\](?:[ \t]+|$)/.exec(body[0] ?? "");
    if (box) {
      task = box[1] !== " ";
      body[0] = body[0]!.slice(box[0].length);
    }
    items.push({ task, children: parseBlocks(body, depth + 1) });
    if (ended || i >= lines.length) break;
    const next = itemStart(lines[i]!);
    current = next && next.ordered === first.ordered && next.marker === first.marker ? next : null;
  }
  return { list: { kind: "list", ordered: first.ordered, start: first.number, tight, items }, end: i };
}

function fenceCloser(open: string): RegExp {
  const marker = /^(`{3,}|~{3,})/.exec(open)![1]!;
  return new RegExp(`^${marker[0] === "`" ? "`" : "~"}{${marker.length},}\\s*$`);
}

function parseTable(lines: string[], from: number): { table: Block; end: number } {
  const head = cells(lines[from]!).slice(0, MAX_COLUMNS);
  const align = cells(lines[from + 1]!).slice(0, MAX_COLUMNS).map((cell): Align => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    return left && right ? "center" : right ? "right" : left ? "left" : null;
  });
  const rows: Inline[][][] = [];
  let newest = head;
  let i = from + 2;
  while (i < lines.length && lines[i]!.trim() && rows.length < MAX_ROWS) {
    if (!lines[i]!.includes("|") && startsBlock(lines, i)) break;
    if (!lines[i]!.includes("|")) break;
    const row = cells(lines[i]!).slice(0, head.length);
    while (row.length < head.length) row.push("");
    rows.push(row.map((cell) => parseInline(cell, 0)));
    newest = row;
    i += 1;
  }
  const at = Math.max(0, newest.findLastIndex(Boolean));
  return { table: withTail({ kind: "table", align, head: head.map((cell) => parseInline(cell, 0)), rows }, newest[at] ?? "", at), end: i };
}

// ---------------------------------------------------------------------------------------------------------------
// Plain text

/** The words of inline Markdown without its marks (for a tooltip, an accessible name or a one-line summary). */
export function inlineText(nodes: Inline[]): string {
  return nodes.map((node) => {
    switch (node.kind) {
      case "text":
      case "code":
      case "math":
        return node.value;
      case "break":
        return " ";
      case "image":
        return node.alt;
      default:
        return inlineText(node.children);
    }
  }).join("");
}

/** The first line of an agent's Markdown that has words, with its block marks removed, still as inline Markdown. */
export function firstLine(source: string): string {
  let fenced = false;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(`{3,}|~{3,})/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (!line || HR.test(line) || TABLE_DELIMITER.test(line) && line.includes("-")) continue;
    const words = fenced ? line : line
      .replace(/^(?:>\s?)+/, "")
      .replace(/^#{1,6}\s+/, "")
      .replace(/^(?:[-*+]|\d{1,9}[.)])\s+/, "")
      .replace(/^\[[ xX]\]\s+/, "")
      .replace(/\s+#+$/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (words) return fenced ? "`" + words.replace(/`/g, "") + "`" : words;
  }
  return "";
}

/** The first line's words as plain text: `**Nereye?**` is "Nereye?". */
export function plainLine(source: string): string {
  return inlineText(parseInline(firstLine(source))).trim();
}
