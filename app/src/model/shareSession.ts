// "Share this session": a finished request's words, messages, steps and result as the text a team would read. One text
// is built, cleaned (paths, the home folder's name, environment values, then the engine scanner's findings) and cut into
// messages; the sheet draws those messages and the send takes the same strings, so what is shown is what goes. Pure: the
// store reads the history, the code and the scanner (shareStore.ts).

import type { SecretFinding } from "./attachments.ts";
import { secretName } from "./attachments.ts";
import { agentVoice } from "./agents.ts";
import { looksSecret } from "./promptHistory.ts";
import { routedBy, writerOf } from "./laneMessages.ts";
import { contenders } from "./race.ts";
import { laneAgent, summariseRequest, wordsOf, type Lane, type Request } from "./request.ts";
import type { ChatItem } from "./thread.ts";

/** A chat message's most characters on the server (UTF-16), with room for a fence; and the most messages of one share. */
export const PART_LIMIT = 7_800;
export const MAX_PARTS = 20;

export interface ShareOptions {
  /** The whole history; else the request's words and the result. */
  whole: boolean;
  /** The changed files' code. Off unless the person turns it on. */
  code: boolean;
}
export const SHARE_DEFAULTS: ShareOptions = { whole: false, code: false };

/** One changed file's diff, or why it can't be read. */
export interface ShareFile { path: string; diff: string | null }

export interface ShareSource {
  request: Request;
  /** Each lane's items, the ones only on disk included, by thread id; a lane left out uses the items in hand. */
  items?: Readonly<Record<string, readonly ChatItem[]>>;
  files?: readonly ShareFile[];
  /** More files changed than the engine lists. */
  moreFiles?: boolean;
  /** The project folder, and every other folder this computer has as a project: only the first one's paths are kept. */
  root: string;
  otherRoots?: readonly string[];
}

export type Section = "The request" | "Messages and steps" | "The result" | "Code";
interface Block { section: Section; text: string; /** Code: fenced in the message, and cut without losing its fence. */ fence?: boolean }

/** One line that was taken out, and where it was. */
export interface Removal { section: Section; line: number; what: string }

export interface ShareText {
  /** The messages, in order, exactly as they are sent. */
  parts: string[];
  removals: Removal[];
  /** Paths, names and values replaced on their way (not whole lines). */
  replaced: { paths: number; names: number; values: number };
  /** What didn't fit: earlier messages and steps, and files. */
  left: { items: number; files: number };
}

// MARK: The words

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
/** Without the characters that could hide words from the person who reads the preview, or reorder them. */
const plain = (text: string) => text.replace(/\r\n?|[\u2028\u2029\u0085]/gu, "\n")
  .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu, "");
const oneLine = (text: string) => plain(text).replace(/\s+/gu, " ").trim();

/** The lanes a share is about: what ran on this computer, a decided race's winner alone. */
export const localLanes = (request: Request) => contenders(request).filter((lane) => lane.started && lane.thread && !lane.cloud && !lane.thread.cloud);

/** Why this request can't be shared, or null: only work that ran here, and only once nothing works on it. */
export function shareProblem(request: Request): string | null {
  if (request.cloud) return "This request is the team’s already.";
  if (!localLanes(request).length) return "Nothing ran on this computer yet.";
  const { counts } = summariseRequest(request);
  if (counts.running || counts.needsYou || counts.ready || counts.waiting) return "Share it once its agents finish.";
  return null;
}

function resultOf(lane: Lane, items: readonly ChatItem[]): string {
  const said = items.findLast((item) => item.kind === "agent");
  return said?.kind === "agent" ? plain(said.text).trim() : "";
}

/** One item as the team reads it; null for what isn't part of the story (a turn's divider, the app's own notices). */
function entry(item: ChatItem, voice: string): string | null {
  switch (item.kind) {
    case "you": return `**${item.from === "coordinator" ? "Coordinator" : item.from === "app" || routedBy(item.from) ? "Vix Code" : writerOf(item.from) ? `${plain(writerOf(item.from)!)}, another agent` : "Follow-up"}:** ${plain(item.text).trim()}`;
    case "agent": return `**${voice}:** ${plain(item.text).trim()}`;
    case "tool": return `- ${oneLine(item.summary)}${item.allowed === false ? " (not allowed)" : item.succeeded === false ? " (failed)" : ""}`;
    case "question": return `- Asked: ${oneLine(item.summary)}`;
    case "notice": return item.tone === "failed" ? `- Failed: ${oneLine(item.text)}` : null;
    case "turn": return null;
  }
}

/** Files whose text is values rather than code: their diff never goes. */
const VALUE_FILE = /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.envrc|\.netrc|\.npmrc|\.pypirc|credentials|id_[a-z0-9]+|[^/]*\.(?:pem|key|p12|pfx|keystore|tfvars))$/iu;

export const titleOf = (request: Request) =>
  [...oneLine(request.title || request.instruction.split("\n").find((line) => line.trim()) || "Request")].slice(0, 200).join("");

function blocksOf(source: ShareSource, options: ShareOptions): { blocks: Block[]; left: ShareText["left"] } {
  const { request } = source;
  const lanes = localLanes(request);
  const several = lanes.length > 1;
  const itemsOf = (lane: Lane) => source.items?.[lane.threadId] ?? lane.thread!.items;
  const files = lanes.reduce((sum, lane) => sum + (lane.thread!.task?.files ?? 0), 0);
  const agents = [...new Set(lanes.map((lane) => agentVoice(laneAgent(lane))))].join(", ");
  const title = titleOf(request);
  const words = plain(wordsOf(request)).trim();
  const blocks: Block[] = [{
    section: "The request",
    text: [`**Shared session: ${title}**`, [request.projectName, agents, files ? `${plural(files, "changed file")}` : "no files changed"].filter(Boolean).join(" · "), "", "**The request**", words].join("\n"),
  }];
  const left = { items: 0, files: 0 };
  // The most the history and the code may take together, so the result always goes.
  let room = (MAX_PARTS - 4) * PART_LIMIT - words.length;
  const result: Block = {
    section: "The result",
    text: ["**The result**", ...lanes.map((lane) => {
      const said = resultOf(lane, itemsOf(lane)) || "The agent said nothing at the end.";
      return several ? `**${oneLine(lane.name)}:** ${said}` : said;
    })].join("\n"),
  };
  room -= result.text.length;
  if (options.whole) {
    const entries = lanes.flatMap((lane) => {
      const voice = several ? oneLine(lane.name) : agentVoice(laneAgent(lane));
      const items = itemsOf(lane);
      const last = items.findLast((item) => item.kind === "agent");
      // The request's own words and the result have their places above and below.
      return items.flatMap((item, index) => {
        if (item === last || (index === 0 && item.kind === "you")) return [];
        const text = entry(item, voice);
        return text ? [text] : [];
      });
    });
    const kept: string[] = [];
    // The newest are kept when there isn't room for all. Code keeps a third of the room when it goes too.
    let own = Math.max(0, options.code ? Math.floor(room * 2 / 3) : room);
    for (const text of [...entries].reverse()) {
      if (text.length + 1 > own) break;
      kept.unshift(text);
      own -= text.length + 1;
    }
    left.items = entries.length - kept.length;
    room -= kept.reduce((sum, text) => sum + text.length + 1, 0);
    if (entries.length) {
      blocks.push({ section: "Messages and steps", text: ["**Messages and steps**",
        ...(left.items ? [`(${plural(left.items, "earlier message or step", "earlier messages and steps")} left out: too long to send)`] : []), ...kept].join("\n") });
    }
  }
  blocks.push(result);
  if (options.code) {
    const whole = source.files ?? [];
    const names: string[] = [];
    for (const file of whole) {
      const path = oneLine(file.path);
      if (VALUE_FILE.test(path) || file.diff === null) { names.push(path); continue; }
      const text = `${path}\n${plain(file.diff).trimEnd()}`;
      if (text.length > room) { left.files += 1; names.push(path); continue; }
      room -= text.length;
      blocks.push({ section: "Code", text, fence: true });
    }
    if (names.length) blocks.push({ section: "Code", text: ["**Changed, without their code**", ...names.map((name) => `- ${name}`)].join("\n") });
    if (source.moreFiles) blocks.push({ section: "Code", text: "More files changed than can be listed here." });
  }
  return { blocks, left };
}

// MARK: Cleaning

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
/** The person's name in a home folder's path. */
const HOME = /(?:(?:(?<![\w.-])|(?<=(?<![\w-])-[A-Za-z])|(?<=\\[nrt]))\/(?:Users|home)\/|[A-Za-z]:\\Users\\)([^/\\\s:"'`]+)/giu;
const PUBLIC_HOMES = new Set(["shared", "public", "default"]);
/** The first folder of a path on this computer, so an address or an app's route (`/api/users`) stays. */
const SYSTEM = "Users|home|private|tmp|var|opt|etc|usr|Library|Applications|Volumes|System|root|mnt|srv|dev|proc|cores|nix";
const SEGMENT = "[^\\s/\\\\'\"`<>|:;,()\\[\\]{}*]+";
/** Words with spaces between two slashes are one folder's name ("My Projects"). */
const TAIL = `(?:/(?:${SEGMENT}(?: ${SEGMENT}){0,4}(?=/)|${SEGMENT})?)*`;
/** Not inside an address or a relative path; but right after a compiler's flag (`-I/usr/include`) or an escaped line end. */
const STARTS = "(?:(?<![\\w.-])|(?<=(?<![\\w-])-[A-Za-z])|(?<=\\\\[nrt]))";
const OUTSIDE = [
  new RegExp(`(?:file://)?${STARTS}/(?:${SYSTEM})(?=/)${TAIL}`, "gu"),
  new RegExp(`file://${TAIL}`, "gu"),
  new RegExp(`(?<![\\w/~.-])~[A-Za-z0-9_-]*(?=/)${TAIL}`, "gu"),
  /(?<![A-Za-z0-9])[A-Za-z]:\\(?:[^\s\\/:*?"<>|'`]+(?: [^\s\\/:*?"<>|'`]+){0,4}(?=\\)\\?|[^\s\\/:*?"<>|'`]+\\?)*/gu,
];
/** A path that climbs out of the project; in code it is an import's, so there it stays. */
const CLIMBS = new RegExp(`(?<![\\w/.-])\\.\\.(?=/)${TAIL}`, "gu");
const ENV = /(^|[\s;&|"'`+\-([])((?:export |setenv )?[A-Z][A-Z0-9_]{2,}=)("[^"\n]*"|'[^'\n]*'|`[^`\n]*`|(?![=>\s])[^\s"'`]+)/gmu;

export const PATH_WORDS = "[path outside the project]";
export const NAME_WORDS = "[home folder]";
export const VALUE_WORDS = "[value removed]";

/** The names of home folders these paths are in. */
export function homeNames(texts: readonly string[]): string[] {
  const names = new Set<string>();
  for (const text of texts) for (const [, name] of text.matchAll(HOME)) if (name && name.length > 1 && !PUBLIC_HOMES.has(name.toLowerCase())) names.add(name);
  return [...names].sort((a, b) => b.length - a.length);
}

interface Clean { root: string; names: readonly string[] }

/** One block without paths outside the project, the home folder's name and environment values. */
function cleaned(block: Block, { root, names }: Clean, count: ShareText["replaced"]): string {
  let text = block.text;
  const folder = root.replace(/[/\\]+$/u, "");
  if (folder) {
    // As it is, as a shell escapes it and as an address holds it. Only the whole folder's name: "/work/app-old" isn't in "/work/app".
    for (const form of new Set([folder, folder.replace(/ /gu, "\\ "), encodeURI(folder)])) {
      text = text.replace(new RegExp(`(?:file://)?${escaped(form)}(?:[/\\\\](?=[^\\s"'\`)])(?!\\.\\.)|(?![\\w.-]|[/\\\\]\\.\\.))`, "gu"), (found) => (/[/\\]$/u.test(found) ? "" : "the project folder"));
    }
  }
  for (const pattern of block.section === "Code" ? OUTSIDE : [...OUTSIDE, CLIMBS]) {
    text = text.replace(pattern, () => { count.paths += 1; return PATH_WORDS; });
  }
  text = text.replace(ENV, (_all, before: string, name: string) => { count.values += 1; return `${before}${name}${VALUE_WORDS}`; });
  for (const name of names) {
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${escaped(name)}(?![\\p{L}\\p{N}_])`, "giu"), () => { count.names += 1; return NAME_WORDS; });
  }
  return text;
}

const KEY_BEGINS = /-----BEGIN [A-Z ]*PRIVATE KEY/u;
const KEY_ENDS = /-----END [A-Z ]*PRIVATE KEY/u;
/** A private key without its last line: this many lines after its first go with it. */
const KEY_LINES = 200;

/** The scanner names at most fifty lines a time, so a long text may need several; one that needs more isn't shared. */
const SCANS = 20;

/** The engine's scanner, over one text: its findings with their lines (from 1). */
export type Scan = (text: string) => Promise<readonly Pick<SecretFinding, "kind" | "line">[]>;

const same = (a: Block, b: string): Block => ({ ...a, text: b });

/** The blocks without the lines the scanner stopped at. It reads them again until it stops at none. */
async function withoutSecrets(blocks: Block[], scan: Scan): Promise<{ blocks: Block[]; removals: Removal[] }> {
  const removals: Removal[] = [];
  let left = blocks;
  for (let pass = 0; pass < SCANS; pass += 1) {
    const rows = left.flatMap((block, at) => block.text.split("\n").map((text, index) => ({ at, line: index + 1, text })));
    const found = new Map<number, string>();
    for (const { kind, line } of await scan(rows.map((row) => row.text).join("\n"))) {
      // A line the scanner names that isn't there: its answer can't be trusted with the rest.
      if (!rows[line - 1]) throw { reason: "scanFailed" };
      found.set(line - 1, secretName(kind));
    }
    rows.forEach((row, index) => { if (!found.has(index) && looksSecret(row.text)) found.set(index, secretName("")); });
    for (const index of [...found.keys()]) {
      if (!KEY_BEGINS.test(rows[index]!.text)) continue;
      found.set(index, secretName("private_key"));
      if (KEY_ENDS.test(rows[index]!.text)) continue;
      for (let next = index + 1; next < Math.min(rows.length, index + KEY_LINES) && rows[next]!.at === rows[index]!.at; next += 1) {
        found.set(next, secretName("private_key"));
        if (KEY_ENDS.test(rows[next]!.text)) break;
      }
    }
    if (!found.size) return { blocks: left, removals };
    for (const [index, what] of [...found].sort(([a], [b]) => a - b)) {
      const row = rows[index]!;
      const words = `[line removed: ${what}]`;
      if (row.text === words) throw { reason: "scanFailed" };
      removals.push({ section: left[row.at]!.section, line: row.line, what });
      row.text = words;
    }
    left = left.map((block, at) => same(block, rows.filter((row) => row.at === at).map((row) => row.text).join("\n")));
  }
  throw { reason: "scanFailed" };
}

// MARK: The messages

const fenceFor = (text: string) => "`".repeat(Math.max(3, 1 + Math.max(0, ...[...text.matchAll(/`{3,}/gu)].map((match) => match[0].length))));

/** Text cut at its lines, or inside a line that is longer than a message; never through half of a pair. */
function pieces(text: string, limit: number): string[] {
  const out: string[] = [];
  let current: string | null = null;
  for (let line of text.split("\n")) {
    if (current !== null && current.length + 1 + line.length <= limit) { current += `\n${line}`; continue; }
    if (current !== null) out.push(current);
    while (line.length > limit) {
      const cut = /[\ud800-\udbff]/u.test(line[limit - 1]!) ? limit - 1 : limit;
      out.push(line.slice(0, cut));
      line = line.slice(cut);
    }
    current = line;
  }
  if (current !== null) out.push(current);
  return out;
}

/** The blocks as chat messages: as many together as fit, a long one over several, code always inside its own fence. */
export function messagesOf(blocks: readonly Block[]): string[] {
  const parts: string[] = [];
  for (const block of blocks) {
    const fence = block.fence ? fenceFor(block.text) : "";
    const chunks = block.fence
      ? pieces(block.text, PART_LIMIT - 2 * fence.length - 8).map((piece) => `${fence}diff\n${piece}\n${fence}`)
      : pieces(block.text, PART_LIMIT);
    for (const chunk of chunks) {
      const last = parts.at(-1);
      if (last !== undefined && last.length + 2 + chunk.length <= PART_LIMIT) parts[parts.length - 1] = `${last}\n\n${chunk}`;
      else if (chunk.trim()) parts.push(chunk);
    }
  }
  return parts.map((part) => part.trim());
}

/** The share's text with these choices. Refuses (`{reason}`) when the scanner can't answer: nothing unread goes. */
export async function shareText(source: ShareSource, options: ShareOptions, scan: Scan): Promise<ShareText> {
  const { blocks, left } = blocksOf(source, options);
  const replaced = { paths: 0, names: 0, values: 0 };
  const names = homeNames([source.root, ...(source.otherRoots ?? []), ...blocks.map((block) => block.text)]);
  const clean = blocks.map((block) => same(block, cleaned(block, { root: source.root, names }, replaced)));
  const safe = await withoutSecrets(clean, scan);
  const parts = messagesOf(safe.blocks);
  if (parts.length > MAX_PARTS) throw { reason: "tooLong" };
  return { parts, removals: safe.removals, replaced, left };
}

/** The same messages as one Markdown text, for Copy and Save. */
export const markdownOf = (parts: readonly string[]) => `${parts.join("\n\n")}\n`;

// MARK: What the sheet says

/** "2 lines taken out: an npm token in Messages and steps, line 14; …". Null when nothing was. */
export function removalWords(removals: readonly Removal[]): { count: string; where: string[] } | null {
  if (!removals.length) return null;
  const groups: { section: Section; what: string; from: number; to: number }[] = [];
  for (const { section, what, line } of removals) {
    const last = groups.at(-1);
    if (last && last.section === section && last.what === what && line === last.to + 1) last.to = line;
    else groups.push({ section, what, from: line, to: line });
  }
  return {
    count: `${plural(removals.length, "line")} taken out as ${removals.length === 1 ? "a possible secret" : "possible secrets"}`,
    where: groups.map(({ section, what, from, to }) => `${what.replace(/^./u, (c) => c.toUpperCase())}: ${section}, ${from === to ? `line ${from}` : `lines ${from} to ${to}`}`),
  };
}

/** What was replaced inside lines, and what didn't fit. */
export function otherWords({ replaced, left }: Pick<ShareText, "replaced" | "left">): string[] {
  return [
    replaced.paths ? `${plural(replaced.paths, "path")} outside the project replaced` : "",
    replaced.names ? `Your home folder’s name replaced ${replaced.names === 1 ? "once" : `${replaced.names} times`}` : "",
    replaced.values ? `${plural(replaced.values, "environment value")} replaced` : "",
    left.items ? `${plural(left.items, "earlier message or step", "earlier messages and steps")} left out: too long` : "",
    left.files ? `${plural(left.files, "file")} without ${left.files === 1 ? "its" : "their"} code: too long` : "",
  ].filter(Boolean);
}

/** A file's name for Save as file: the request's title in plain letters. */
export function fileNameOf(title: string): string {
  const slug = title.normalize("NFKD").replace(/[^A-Za-z0-9]+/gu, "-").replace(/^-+|-+$/gu, "").slice(0, 60).replace(/-+$/u, "").toLowerCase();
  return `${slug || "session"}.md`;
}
