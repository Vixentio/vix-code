// Pictures sent with guidance to a teammate's run or a team's cloud run (`20270710000100_guidance_pictures_several.sql`):
// up to four screenshots with the words. Each is re-encoded here (drawn and saved again as PNG, or JPEG when that's too
// large, so whatever metadata the file carried is dropped), then handed to Rust, which checks it again, strips any
// metadata left at the byte level, computes its SHA-256 and uploads it as a work attachment of kind `guidance`
// (`src-tauri/src/guidance_pictures.rs`). The guidance names them in its selection: `{picture}` for one (what every
// server takes), `{picture, pictures}` for several. A server without several pictures refuses that; the guidance then
// goes with the first picture alone and the person is told.
import type { Attachment } from "./attachments.ts";

/** Pictures one guidance takes (the server's bound). */
export const GUIDANCE_PICTURES = 4;
/** One picture, in bytes, after re-encoding (the server's bound). */
export const PICTURE_BYTES = 5_242_880;
/** Guidance pictures one request takes in all (the server answers `too_many_attachments` past it). */
export const PICTURES_PER_REQUEST = 20;

export const PICTURE_WORDS = {
  only: "Guidance takes pictures only (PNG, JPEG, GIF or WebP).",
  many: `Guidance takes up to ${GUIDANCE_PICTURES} pictures.`,
  large: "A picture is too large to send, even made smaller. Crop it and try again.",
  unreadable: "Vix Code couldn’t read a picture to send. Remove it and try again.",
  tooMany: `This request already has ${PICTURES_PER_REQUEST} pictures from guidance. Send words only.`,
  firstOnly: "Only the first picture went with your guidance: this server takes one picture per guidance.",
} as const;

/** Why these attachments can't go with guidance, or null when they can: pictures only, at most four. */
export function pictureRefusal(items: readonly Pick<Attachment, "kind">[]): string | null {
  if (items.some((item) => item.kind !== "image")) return PICTURE_WORDS.only;
  if (items.length > GUIDANCE_PICTURES) return PICTURE_WORDS.many;
  return null;
}

export type PictureType = "image/png" | "image/jpeg";

/** One way to save a picture again: as PNG or JPEG (with its quality), at this scale of its size. */
export interface Encoding {
  type: PictureType;
  quality: number;
  scale: number;
}

/**
 * The next way to try after `previous` came out `size` bytes (over `PICTURE_BYTES`), or null to give up: PNG first
 * (screenshots stay sharp), then JPEG, then JPEG at a smaller size, sized from how far over the bound it was.
 */
export function nextEncoding(previous: Encoding | null, size = 0, tries = 0): Encoding | null {
  if (!previous) return { type: "image/png", quality: 1, scale: 1 };
  if (tries >= 5) return null;
  if (previous.type === "image/png") return { type: "image/jpeg", quality: 0.9, scale: previous.scale };
  const ratio = size > 0 ? Math.sqrt(PICTURE_BYTES / size) * 0.9 : 0.7;
  const scale = Math.max(0.1, Math.min(previous.scale * 0.9, previous.scale * ratio));
  return { type: "image/jpeg", quality: 0.82, scale };
}

/** Whether these bytes start the way their type says (PNG's signature, JPEG's start of image). */
export function looksLike(type: PictureType, bytes: Uint8Array): boolean {
  if (type === "image/png") return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => bytes[index] === byte);
  return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

export interface PicturePorts {
  /** A kept attachment's bytes (Rust's copy in the composer's draft). */
  read(draft: string, id: string): Promise<ArrayBuffer>;
  /** Drawn and saved again: no metadata, within `PICTURE_BYTES` when it can be. */
  encode(bytes: ArrayBuffer): Promise<{ type: PictureType; bytes: Uint8Array }>;
  /** Rust's `guidance_picture_upload`: answers the attachment's id once uploaded. */
  upload(work: string, attachment: string, type: PictureType, bytes: Uint8Array): Promise<{ id: string }>;
  newID(): string;
}

/**
 * Uploads the composer's pictures for one guidance, in order, and answers their ids. A picture uploaded before (a send
 * that failed after its uploads) isn't uploaded again: `uploaded` keeps them by work and attachment.
 */
export async function uploadGuidancePictures(
  work: string, items: readonly Attachment[], ports: PicturePorts, uploaded: Map<string, string>,
): Promise<string[]> {
  const refused = pictureRefusal(items);
  if (refused) throw { reason: "invalid_attachment", message: refused };
  const ids: string[] = [];
  for (const item of items) {
    const key = `${work}:${item.draft}:${item.id}`;
    const known = uploaded.get(key);
    if (known) { ids.push(known); continue; }
    let encoded: { type: PictureType; bytes: Uint8Array };
    try {
      encoded = await ports.encode(await ports.read(item.draft, item.id));
    } catch {
      throw { reason: "invalid_attachment", message: PICTURE_WORDS.unreadable };
    }
    if (encoded.bytes.length === 0 || !looksLike(encoded.type, encoded.bytes)) throw { reason: "invalid_attachment", message: PICTURE_WORDS.unreadable };
    if (encoded.bytes.length > PICTURE_BYTES) throw { reason: "invalid_attachment", message: PICTURE_WORDS.large };
    const id = ports.newID();
    const answer = await ports.upload(work, id, encoded.type, encoded.bytes);
    if (answer?.id?.toLowerCase() !== id.toLowerCase()) throw { reason: "invalid_answer" };
    uploaded.set(key, id);
    ids.push(id);
  }
  return ids;
}

/** The guidance's selection for its pictures: `{picture}` for one, `{picture, pictures}` for several, none for none. */
export function pictureSelection(ids: readonly string[]): { picture: string; pictures?: string[] } | null {
  if (!ids.length) return null;
  return ids.length === 1 ? { picture: ids[0]! } : { picture: ids[0]!, pictures: [...ids] };
}

/** Words for a refused picture upload or a guidance refused for its pictures. */
export function pictureWords(error: unknown): string | null {
  const failure = error as { reason?: string; message?: string } | null;
  if (failure?.reason === "too_many_attachments") return PICTURE_WORDS.tooMany;
  // Only this file's own sentences: never a message that came from elsewhere.
  if (failure?.reason === "invalid_attachment" && (Object.values(PICTURE_WORDS) as string[]).includes(failure.message ?? "")) return failure.message!;
  if (failure?.reason === "invalid_attachment" || failure?.reason === "tooLarge") return PICTURE_WORDS.large;
  return null;
}
