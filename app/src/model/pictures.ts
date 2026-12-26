// The pictures, PDFs and videos of a change, which a text diff can't show (src-tauri/src/base_diff.rs `sides`): what's shown for
// each side. Pure; Rust decides what a file really is and refuses the rest.

import { formatSize } from "./attachments.ts";

export type FileSide = { size: number; data?: string; reason?: string };
/** `before` is where the copy left its base branch, `now` the copy; null where the file isn't there. */
export type FileSides = { type: string; base: string | null; before: FileSide | null; now: FileSide | null };

/** Whether a change's path is one Rust shows as a picture or a video. */
export const isPicture = (path: string) => /\.(?:png|jpe?g|gif|webp|pdf|mp4|mov|webm)$/iu.test(path);

/** Whether a change's path is one Rust shows as a page of its own. */
export const isPage = (path: string) => /\.html?$/iu.test(path);

const TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "video/mp4", "video/quicktime", "video/webm"]);

export const isVideo = (type: string) => type.startsWith("video/");

/** A video's length as shown: "0:07", "12:30". */
export function videoLength(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

export type ShownSide = { title: string; /** Its `data:` address; null when only words are shown. */ source: string | null; words: string | null; size: string | null };

/** The two sides as shown, before then now. */
export function shownSides({ type, base, before, now }: FileSides): [ShownSide, ShownSide] {
  const one = (title: string, side: FileSide | null, absent: string): ShownSide => {
    if (!side) return { title, source: null, words: absent, size: null };
    const source = side.data && TYPES.has(type) ? `data:${type};base64,${side.data}` : null;
    const words = source ? null : side.reason === "tooLarge" ? "Too large to show here." : `Not a ${isVideo(type) ? "video" : "picture"} this app can show.`;
    return { title, source, words, size: formatSize(side.size) };
  };
  return [
    one(base ? `Before, on ${base}` : "Before", before, base ? `Not on ${base}: this file is new.` : "No main branch to compare with."),
    one("Now, in this agent’s copy", now, "Deleted in this change."),
  ];
}
