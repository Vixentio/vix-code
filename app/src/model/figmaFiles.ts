// The Figma files a bot reads comments from. Figma has no "my recent files" for an app to ask about, so the person pastes
// each file's link; only the file's key and a short name are kept (in the bot's record), never the link. Rust and the
// engine check the key again. Pure.

export interface BotFile { key: string; name: string }

export const MOST_FILES = 3;
const KINDS: readonly string[] = ["file", "design", "board"];
const KEY = /^[A-Za-z0-9]{15,40}$/;
const NAME = 60;

export const FILE_WORDS = {
  heading: "Files it reads comments from",
  placeholder: "Paste a Figma file link",
  note: "Open comments of the last two days. The design isn’t read.",
  notAFile: "Paste the link of a Figma file, design or board, like figma.com/design/…",
  again: "This file is already here.",
  full: "A bot reads up to three files. Remove one to add another.",
  none: "Add a link to a Figma file for this bot to read.",
} as const;

/** One line of plain words: no control or invisible formatting characters, at most sixty. */
const shortName = (text: string) => [...text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim()].slice(0, NAME).join("").trim();

/** The file a pasted link names: figma.com's file, design and board pages (a branch's own key for a branch); null for
 *  anything else. The name is the link's own last word, "Checkout-v3" as "Checkout v3". */
export function figmaFile(link: string): BotFile | null {
  const text = link.trim();
  if (!text || text.length > 2_000 || /\s/.test(text)) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
  if (url.hostname !== "figma.com" && url.hostname !== "www.figma.com") return null;
  const [kind = "", file = "", ...rest] = url.pathname.split("/").filter(Boolean);
  if (!KINDS.includes(kind) || !KEY.test(file)) return null;
  const branch = rest[0] === "branch";
  const key = branch ? rest[1] ?? "" : file;
  if (!KEY.test(key)) return null;
  let slug = rest[branch ? 2 : 0] ?? "";
  try {
    slug = decodeURIComponent(slug);
  } catch {
    slug = "";
  }
  return { key, name: shortName(slug.replaceAll("-", " ")) || "Figma file" };
}

/** The files with a pasted link's file, or why it can't be added, in words. */
export function withFile(files: readonly BotFile[], link: string): BotFile[] | string {
  const file = figmaFile(link);
  if (!file) return FILE_WORDS.notAFile;
  if (files.some((f) => f.key === file.key)) return FILE_WORDS.again;
  return files.length >= MOST_FILES ? FILE_WORDS.full : [...files, file];
}

/** A record's files, read back: valid keys with a name, each once, at most three. */
export function parseFiles(value: unknown): BotFile[] {
  const files: BotFile[] = [];
  for (const row of Array.isArray(value) ? value as unknown[] : []) {
    const { key, name } = (row ?? {}) as Record<string, unknown>;
    if (typeof key !== "string" || !KEY.test(key) || typeof name !== "string" || files.some((f) => f.key === key)) continue;
    files.push({ key, name: name.trim() || "Figma file" });
    if (files.length === MOST_FILES) break;
  }
  return files;
}
