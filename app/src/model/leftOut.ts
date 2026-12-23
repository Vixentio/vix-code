// An agent's answer tells of every file it changed, and the person can put some of them back before Publish. Prose can't
// be checked against that, so once a file was left out nothing of it is used: the text is the list items that name a file
// still there and none that was left out, the files no item names, and the files left out. No wording is matched, and no
// model is asked. Pure.

/** What became of the files an answer may tell of. `partly`: there, without some of the agent's lines. */
export interface Outcome { kept: string[]; gone: string[]; partly: string[] }

const ITEM = /^(\s*)(?:[-*+]|\d{1,3}[.)])\s+/;
const FENCE = /^\s*(`{3,}|~{3,})/;
/** The most characters of items: the lines about files always fit after them. */
const ITEMS = 15_000;

const base = (path: string) => path.split("/").at(-1)!;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const indentOf = (line: string) => line.length - line.trimStart().length;

/** Which of `paths` a written name can mean: the ones it ends, or else the longest one in it (the answer may write a path
 *  from the repository's root, the change from the project's folder), or any file of that name. */
function meant(word: string, paths: readonly string[]): string[] {
  const bare = word.replace(/^.*\]\(/, "").replace(/^[([{*_~]+/, "").replace(/^\.?\//, "");
  const written = [word, bare].map((name) => name.toLowerCase());
  for (const name of written) {
    const ended = paths.filter((path) => `/${path.toLowerCase()}`.endsWith(`/${name}`));
    if (ended.length) return ended;
  }
  const inside = paths.filter((path) => written[1]!.endsWith(`/${path.toLowerCase()}`)).sort((one, other) => other.length - one.length);
  return inside.length ? inside.slice(0, 1) : paths.filter((path) => base(path).toLowerCase() === base(written[1]!));
}

/** Each place `text` writes one of the files' names as a word of its own, with the files it can mean there. */
function mentions(text: string, paths: readonly string[]): string[][] {
  return [...new Set(paths.map((path) => base(path).toLowerCase()))].filter((name) => text.toLowerCase().includes(name)).flatMap((name) =>
    [...text.matchAll(new RegExp(`(?<![\\w.-])(?:[^\\s\`'"<>|]*/)?${escaped(name)}(?![\\w-]|\\.\\w)`, "gi"))].map(([word]) => meant(word, paths)));
}

/** What the files an agent `changed` came to: `reverted` in Review (whole or in part), or not in `published`, the change's
 *  own list from the repository's root, once it is known. */
export function outcome(changed: readonly string[], reverted: readonly string[], published?: readonly string[]): Outcome {
  const known = [...new Set([...changed, ...reverted])];
  if (!published) return { kept: known.filter((path) => !reverted.includes(path)), gone: known.filter((path) => reverted.includes(path)), partly: [] };
  // The longest path that fits: with docs/index.html changed too, it isn't taken for the index.html that was put back.
  const kept = [...new Set(published.map((file) => known.filter((path) => file === path || file.endsWith(`/${path}`))
    .sort((a, b) => b.length - a.length)[0] ?? file))];
  return { kept, gone: known.filter((path) => !kept.includes(path)), partly: kept.filter((path) => reverted.includes(path)) };
}

/** A list's items with what belongs to each, and the runs of lines between them. */
function blocks(lines: readonly string[]): { item: boolean; lines: string[] }[] {
  const found: { item: boolean; lines: string[] }[] = [];
  let fence: string | null = null;
  let indent: number | null = null;
  let before = "";
  for (const line of lines) {
    const mark = FENCE.exec(line)?.[1];
    if (fence) {
      found.at(-1)!.lines.push(line);
      if (mark?.startsWith(fence) && line.trim() === mark) fence = null;
      before = "";
      continue;
    }
    // Indented under the item, or its paragraph going on at the margin.
    const inside = indent !== null && (!line.trim() || indentOf(line) > indent || (!!before.trim() && !ITEM.test(line) && !mark && !/^\s*#/.test(line)));
    if (!inside && ITEM.test(line)) {
      indent = indentOf(line);
      found.push({ item: true, lines: [line] });
    } else if (inside || (indent === null && found.length)) found.at(-1)!.lines.push(line);
    else {
      indent = null;
      found.push({ item: false, lines: [line] });
    }
    if (mark) fence = mark;
    before = mark ? "" : line;
  }
  return found;
}

/** The items that name a file still there and no other; what is under one stays, but for its own items about others. */
function items(lines: readonly string[], { kept, gone, partly }: Outcome): string[] {
  const others = [...gone, ...partly], all = [...kept, ...gone];
  const about = (text: string) => mentions(text, all).some((files) => files.some((path) => others.includes(path)));
  const own = (item: readonly string[]) => [item[0]!, ...blocks(item.slice(1)).filter((block) => !block.item).flatMap((block) => block.lines)].join("\n");
  const under = (item: readonly string[]): string[] => [item[0]!, ...blocks(item.slice(1))
    .flatMap((block) => !block.item ? block.lines : about(own(block.lines)) ? [] : under(block.lines))];
  return blocks(lines).filter((block) => block.item).flatMap(({ lines: item }) => {
    const text = own(item), indent = indentOf(item[0]!);
    if (about(text)) return [];
    if (!mentions(text, kept).length) return items(item.slice(1), { kept, gone, partly });
    // Its number means nothing without the others.
    return [under(item).map((line) => line.slice(Math.min(indent, indentOf(line)))).join("\n").trimEnd().replace(/^\d{1,3}[.)]\s/, "- ")];
  });
}

const listed = (paths: readonly string[]) => paths.slice(0, 20).map((path) => (/^[\w./-]+$/.test(path) && !path.includes("_") ? path : `\`${path}\``));
const more = (paths: readonly string[]) => (paths.length > 20 ? ` and ${paths.length - 20} more` : "");

/** What is certain of `answers` once some of what they tell of was left out. */
export function certain(answers: readonly string[], files: Outcome): string {
  const list: string[] = [];
  let length = 0;
  for (const item of answers.flatMap((text) => items(text.split("\n"), files))) {
    if ((length += item.length) > ITEMS) break;
    list.push(item);
  }
  // A name two files share tells of neither for certain.
  const told = new Set(list.flatMap((item) => mentions(item, files.kept)).filter((each) => each.length === 1).flat());
  const rest = files.kept.filter((path) => !told.has(path));
  return [
    list.join("\n"),
    rest.length && `${list.length ? "Also changed" : "Changed"}: ${listed(rest).join(", ")}${more(rest)}`,
    files.gone.length + files.partly.length > 0 && `Left out before publishing: ${[files.gone.length && listed(files.gone).join(", ") + more(files.gone),
      files.partly.length && `part of ${listed(files.partly).join(", ")}${more(files.partly)}`].filter(Boolean).join(", ")}.`,
  ].filter(Boolean).join("\n\n");
}

const few = (paths: readonly string[]) => `${paths.slice(0, 3).join(", ")}${paths.length > 3 ? ` and ${paths.length - 3} more` : ""}`;

/** What to check in words that aren't rewritten: a title that names a file left out, and a description the person wrote
 *  before they left one out. `seen`: what was left out when they last wrote it; null: it isn't theirs. */
export function toCheck(title: string, seen: readonly string[] | null, { kept, gone, partly }: Outcome): string[] {
  const named = [...new Set(mentions(title, [...kept, ...gone]).flat())].filter((path) => gone.includes(path));
  const since = seen ? [...gone, ...partly].filter((path) => !seen.includes(path)) : [];
  return [
    ...(named.length ? [`The title names ${few(named)}, which ${named.length === 1 ? "was" : "were"} left out. Check it before you publish.`] : []),
    ...(since.length ? [`You wrote the description before leaving out changes in ${few(since)}. Check that it still fits.`] : []),
  ];
}
