// Pictures a program prints in the terminal: iTerm2's inline picture sequence (OSC 1337, `File=` or its multipart
// form), which imgcat, chafa and timg write. xterm.js draws none, so a picture is taken out of the output before it's
// kept or drawn: its bytes stay here, bounded, and a short mark of ours stands in the output, where the view draws it
// (pictureView.ts). Rust keeps only the word "[picture]" (terminal_saved.rs), so none reaches the disk.
// The bytes come from whatever the person ran, so everything is checked: the length, the type by its first bytes, and
// the size it says it has before anything decodes it. A download (`inline=0`) is dropped: nothing saves a file here.

const START = "\x1b]1337;";
/** One picture's base64, in characters: about 7.5 MB. */
export const PICTURE_CHARACTERS = 10 * 1024 * 1024;
const HEADER_CHARACTERS = 4096;
/** Pictures kept, and their bytes together, over every terminal. The oldest go first. */
export const PICTURES_KEPT = 24;
export const PICTURES_BYTES = 48 * 1024 * 1024;
/** The most pixels a picture may say it has. */
const MOST_PIXELS = 40_000_000;

/** A size as the program gives it: cells, pixels, a share of the terminal, or the picture's own. */
export type Length = { unit: "auto" } | { unit: "cells" | "px" | "%"; value: number };
export interface PictureLook { width: Length; height: Length; keepRatio: boolean }
export interface TerminalPicture extends PictureLook {
  type: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  bytes: Uint8Array;
  /** Its own size, in pixels. */
  pixels: { width: number; height: number };
}

const MARK = /\x1b\]1337;VixCodePicture=([0-9a-f-]{36})\x07/;
const markOf = (id: string) => `${START}VixCodePicture=${id}\x07`;

/** Output around the first picture's mark in it, or null when it has none. */
export function atPicture(text: string): { before: string; id: string; after: string } | null {
  const found = MARK.exec(text);
  return found ? { before: text.slice(0, found.index), id: found[1]!, after: text.slice(found.index + found[0].length) } : null;
}

export function createPictures(newID: () => string = () => crypto.randomUUID()) {
  const kept = new Map<string, TerminalPicture>();
  return {
    keep(picture: TerminalPicture): string {
      const id = newID();
      kept.set(id, picture);
      let bytes = [...kept.values()].reduce((sum, each) => sum + each.bytes.length, 0);
      for (const [old, each] of kept) {
        if (old === id || (kept.size <= PICTURES_KEPT && bytes <= PICTURES_BYTES)) break;
        kept.delete(old);
        bytes -= each.bytes.length;
      }
      return id;
    },
    get: (id: string) => kept.get(id),
  };
}
export type Pictures = ReturnType<typeof createPictures>;

function lengthOf(text: string | undefined): Length {
  const found = /^(\d{1,5})(px|%)?$/.exec(text ?? "");
  const value = Number(found?.[1]);
  return found && value > 0 ? { unit: found[2] === "px" ? "px" : found[2] === "%" ? "%" : "cells", value } : { unit: "auto" };
}

/** `name=…;inline=1;width=40` as its fields; the name is only the program's word for it, so it isn't read. */
function fieldsOf(header: string): Map<string, string> {
  return new Map(header.split(";").map((field) => {
    const at = field.indexOf("=");
    return at < 0 ? [field, ""] : [field.slice(0, at), field.slice(at + 1)];
  }));
}

/** The type and size the bytes themselves say, or null for anything that isn't one of the four. */
export function measure(bytes: Uint8Array): Pick<TerminalPicture, "type" | "pixels"> | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));
  if (bytes.length < 30) return null;
  if (text(1, 3) === "PNG" && bytes[0] === 0x89 && text(12, 4) === "IHDR") return { type: "image/png", pixels: { width: view.getUint32(16), height: view.getUint32(20) } };
  if (text(0, 4) === "GIF8") return { type: "image/gif", pixels: { width: view.getUint16(6, true), height: view.getUint16(8, true) } };
  if (text(0, 4) === "RIFF" && text(8, 4) === "WEBP") {
    const u24 = (at: number) => bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16);
    const kind = text(12, 4);
    if (kind === "VP8X") return { type: "image/webp", pixels: { width: u24(24) + 1, height: u24(27) + 1 } };
    if (kind === "VP8L") {
      const bits = view.getUint32(21, true);
      return { type: "image/webp", pixels: { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 } };
    }
    return kind === "VP8 " ? { type: "image/webp", pixels: { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff } } : null;
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  // JPEG: from one marker to the next until the frame's, which has the size.
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) { at += 1; continue; }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { type: "image/jpeg", pixels: { width: view.getUint16(at + 7), height: view.getUint16(at + 5) } };
    at += 2 + view.getUint16(at + 2);
  }
  return null;
}

function pictureOf(header: string, base64: string): TerminalPicture | null {
  const fields = fieldsOf(header);
  if (fields.get("inline") !== "1") return null;
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
  } catch {
    return null;
  }
  const measured = measure(bytes);
  if (!measured) return null;
  const { width, height } = measured.pixels;
  if (!width || !height || width * height > MOST_PIXELS) return null;
  return { ...measured, bytes, width: lengthOf(fields.get("width")), height: lengthOf(fields.get("height")), keepRatio: fields.get("preserveAspectRatio") !== "0" };
}

/**
 * One terminal's output with each picture replaced by its mark, whatever pieces it comes in. An unfinished sequence
 * waits for its next piece, up to its bound; past it the rest is dropped up to the sequence's end, as a terminal does.
 * What isn't a picture passes unchanged.
 */
export function createPictureFilter(pictures: Pictures): (data: string) => string {
  /** The sequence under way, from its first letter; null outside one. */
  let open: { parts: string[]; length: number; dropped: boolean } | null = null;
  /** The end of the last piece, when it may be the start of a sequence or, inside one, of its end. */
  let tail = "";
  /** The multipart picture under way. */
  let parts: { header: string; body: string[]; length: number } | null = null;

  function finish(content: string, dropped: boolean): string {
    const at = content.indexOf("=");
    const name = at < 0 ? content : content.slice(0, at);
    const rest = at < 0 ? "" : content.slice(at + 1);
    const drawn = (picture: TerminalPicture | null) => (picture ? markOf(pictures.keep(picture)) : "");
    if (name === "File") {
      const colon = rest.indexOf(":");
      return dropped || colon < 0 || colon > HEADER_CHARACTERS ? "" : drawn(pictureOf(rest.slice(0, colon), rest.slice(colon + 1)));
    }
    if (name === "MultipartFile") {
      parts = dropped || rest.length > HEADER_CHARACTERS ? null : { header: rest, body: [], length: 0 };
      return "";
    }
    if (name === "FilePart") {
      if (parts) {
        parts.length += rest.length;
        if (dropped || parts.length > PICTURE_CHARACTERS) parts = null;
        else parts.body.push(rest);
      }
      return "";
    }
    if (name === "FileEnd") {
      const whole = parts;
      parts = null;
      return whole ? drawn(pictureOf(whole.header, whole.body.join(""))) : "";
    }
    // A program can't name a picture itself: only this filter writes the mark. The rest of iTerm2's words draw nothing.
    return name === "VixCodePicture" || dropped ? "" : `${START}${content}\x07`;
  }

  return (data) => {
    let text = tail + data;
    tail = "";
    let out = "";
    while (text) {
      if (!open) {
        const start = text.indexOf(START);
        if (start < 0) {
          // The start may be cut between two pieces.
          let cut = Math.min(START.length - 1, text.length);
          while (cut && !START.startsWith(text.slice(-cut))) cut -= 1;
          tail = cut ? text.slice(-cut) : "";
          return out + (cut ? text.slice(0, -cut) : text);
        }
        out += text.slice(0, start);
        text = text.slice(start + START.length);
        open = { parts: [], length: 0, dropped: false };
        continue;
      }
      const end = text.search(/[\x07\x18\x1a\x1b]/);
      const piece = end < 0 ? text : text.slice(0, end);
      open.length += piece.length;
      if (open.length > PICTURE_CHARACTERS + HEADER_CHARACTERS) {
        // Its first letters still say what it was.
        if (!open.dropped) open.parts = [open.parts.join("").slice(0, 64) || piece.slice(0, 64)];
        open.dropped = true;
      } else open.parts.push(piece);
      if (end < 0) return out;
      if (text[end] === "\x1b" && end + 1 === text.length) {
        // ESC \ ends it, and the second letter hasn't come.
        tail = "\x1b";
        return out;
      }
      const whole = text[end] === "\x07" || text.startsWith("\x1b\\", end);
      if (whole) out += finish(open.parts.join(""), open.dropped);
      open = null;
      // Any other escape or a cancel breaks the sequence off; an escape then starts its own.
      text = text.slice(end + (text[end] === "\x1b" ? (whole ? 2 : 0) : 1));
    }
    return out;
  };
}

/** The cells a picture takes: what the program asked for, never wider than the space right of the cursor or taller than
 *  the terminal, and in its own proportions unless the program gave them up. Also the size it's drawn at, in pixels. */
export function pictureCells(picture: Pick<TerminalPicture, "pixels" | "width" | "height" | "keepRatio">, cell: { width: number; height: number }, space: { cols: number; rows: number }) {
  const asked = (length: Length, one: number, all: number) =>
    length.unit === "cells" ? length.value * one : length.unit === "px" ? length.value : length.unit === "%" ? (all * one * Math.min(100, length.value)) / 100 : null;
  const { pixels, keepRatio } = picture;
  let width = asked(picture.width, cell.width, space.cols);
  let height = asked(picture.height, cell.height, space.rows);
  if (width === null && height === null) ({ width, height } = pixels);
  else if (width === null) width = keepRatio ? (height! * pixels.width) / pixels.height : pixels.width;
  else if (height === null) height = keepRatio ? (width * pixels.height) / pixels.width : pixels.height;
  else if (keepRatio) {
    const scale = Math.min(width / pixels.width, height / pixels.height);
    width = pixels.width * scale;
    height = pixels.height * scale;
  }
  const most = { width: space.cols * cell.width, height: space.rows * cell.height };
  const fit = { width: Math.min(1, most.width / width!), height: Math.min(1, most.height / height!) };
  if (keepRatio) fit.width = fit.height = Math.min(fit.width, fit.height);
  const drawn = { width: Math.max(1, width! * fit.width), height: Math.max(1, height! * fit.height) };
  // A rounding hair over a cell isn't another cell.
  const count = (size: number, one: number, all: number) => Math.min(all, Math.max(1, Math.ceil(size / one - 0.01)));
  return { cols: count(drawn.width, cell.width, space.cols), rows: count(drawn.height, cell.height, space.rows), drawn };
}
