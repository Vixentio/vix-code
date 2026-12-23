// What a description or a comment on GitHub or GitLab says to a person, without what a machine left in it: hidden HTML
// comments (a template's notes, a bot's bookkeeping), layout tags, and the lines a tool signs with. Still Markdown and
// still someone else's text: it is drawn only through ui/Markdown.tsx. Code is never touched. Pure.
//
// What an agent is sent goes through here too (pullPage.ts `reviewSteer`): it reads what the person can see on the page,
// so words hidden in a comment can't ask it for something nobody saw.
import { splitCodeSpans } from "./markdown.ts";

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** Tags GitHub takes for layout; their words stay. Anything else in angle brackets stays as it was written. */
const LAYOUT = /<\/?(?:details|p|div|span|center|sub|sup|kbd|picture|source|h[1-6]|ul|ol|table|tbody|thead|tr|td|th|font|ins)(?:\s[^<>]*)?\/?>/gi;

const attribute = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(1).find(Boolean) ?? "";
const plain = (words: string) => words.replace(/[[\]\n]/g, " ").trim();

function untagged(line: string): string {
  if (!line.includes("<")) return line;
  const table = line.trimStart().startsWith("|");
  return splitCodeSpans(line).map(({ code, text }) => (code ? `\`${text}\`` : text
    .replace(/<summary(?:\s[^<>]*)?>(.*?)<\/summary>/gi, (_, words: string) => `**${words.trim()}**`)
    .replace(/<img\s[^<>]*>/gi, (tag) => `![${plain(attribute(tag, "alt"))}](${attribute(tag, "src")})`)
    .replace(/<a\s[^<>]*>(.*?)<\/a>/gi, (tag, words: string) => `[${words}](${attribute(tag, "href")})`)
    .replace(/<\/?(?:b|strong)>/gi, "**").replace(/<\/?(?:i|em)>/gi, "_")
    .replace(/<br\s*\/?>/gi, table ? " " : "\n")
    .replace(LAYOUT, ""))).join("");
}

/** A line a tool signs with, and nothing a person wrote: "🤖 Generated with …" or with a link to the tool, a co-author. */
const SIGNED = /^(?:\p{Extended_Pictographic}\ufe0f? ?(?:generated|created|made|opened) (?:with|by|using) .{1,160}|(?:generated|created|made|opened) (?:with|by|using) \[.{1,160}|co-authored-by: .{1,200})$/iu;
/** Only lines that end the text count, with the rules drawn above them. */
function unsigned(lines: string[]): string[] {
  let end = lines.length;
  const blank = (line: string) => !line.trim() || /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line);
  while (end > 0) {
    let at = end;
    while (at > 0 && blank(lines[at - 1]!)) at -= 1;
    if (at === 0 || !SIGNED.test(lines[at - 1]!.trim())) break;
    end = at - 1;
  }
  if (end === lines.length) return lines;
  while (end > 0 && blank(lines[end - 1]!)) end -= 1;
  return lines.slice(0, end);
}

export function shownWords(source: string): string {
  if (!/[<]|co-authored-by|(?:generated|created|made|opened) (?:with|by|using)/i.test(source)) return source.trim();
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let fence = "";
  let hidden = false;
  for (const [index, raw] of lines.entries()) {
    let line = raw;
    if (hidden) {
      const end = line.indexOf("-->");
      if (end === -1) continue;
      line = line.slice(end + 3);
      hidden = false;
      if (!line.trim()) continue;
    }
    const mark = FENCE.exec(line)?.[1];
    if (fence) {
      if (mark?.startsWith(fence) && line.trim() === mark) fence = "";
      out.push(line);
      continue;
    }
    if (mark) {
      fence = mark;
      out.push(line);
      continue;
    }
    if (line.includes("<!--")) {
      // A comment in a code span is something to read; one that never ends is shown rather than taken for one.
      let kept = "";
      for (const { code, text } of splitCodeSpans(line)) {
        if (code) kept += `\`${text}\``;
        else {
          const words = text.replace(/<!--.*?-->/g, "");
          const start = words.indexOf("<!--");
          if (start !== -1 && lines.slice(index + 1).some((later) => later.includes("-->"))) {
            kept += words.slice(0, start);
            hidden = true;
            break;
          }
          kept += words;
        }
      }
      if (!kept.trim()) continue;
      line = kept;
    }
    out.push(untagged(line));
  }
  return unsigned(out).join("\n").trim();
}
