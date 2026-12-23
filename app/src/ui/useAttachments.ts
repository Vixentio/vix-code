// A composer's attachments: pasted pictures, dropped files and the ones picked with Attach. The bytes of a pasted or
// dropped file go to Rust (the window has no path for them, and never wants one); Attach asks Rust to open the file
// dialog. Rust keeps copies in this composer's draft folder and answers references. Thumbnails are small data images
// drawn here from the bytes (the page's content policy allows `data:` images, never `blob:`), kept for the session.

import { useCallback, useRef, useState } from "react";

import { attachments as port, isFailure } from "../ipc.ts";
import { PICTURE_WORDS } from "../model/guidancePictures.ts";
import { markedName, type Mark } from "../model/markup.ts";
import {
  admit, added, adding, approved, ATTACHMENT_LIMITS, EMPTY_ATTACHMENTS, found, isScanned, pastedName, refsOf, refused, removed, replaced, toCheck, waiting, WORDS, type Attachment,
  type AttachmentsState,
} from "../model/attachments.ts";

/** Thumbnails by `<owner>:<id>`, where the owner is the draft or the thread an attachment went to. */
const thumbnails = new Map<string, string>();
const loading = new Map<string, Promise<string | null>>();
const THUMBNAIL = 160;
/** What a marked picture was made from, by the marked copy's id: its unmarked copy, untouched in the first draft's
 *  folder, and the marks, so marking it up again starts from both. This session's only. */
const markedFrom = new Map<string, { original: Attachment; marks: Mark[] }>();

/** A small picture of an image's bytes, as a data URL; null when the browser can't read it. */
export async function thumbnailOf(blob: Blob): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, THUMBNAIL / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

export function cachedThumbnail(owners: readonly string[], id: string): string | undefined {
  for (const owner of owners) {
    const found = thumbnails.get(`${owner}:${id}`);
    if (found) return found;
  }
  return undefined;
}

/** An image's thumbnail, read from Rust's copy (the thread's, else the draft's) when this session didn't draw it. */
export function loadThumbnail(owners: readonly string[], id: string): Promise<string | null> {
  const cached = cachedThumbnail(owners, id);
  if (cached) return Promise.resolve(cached);
  const key = `${owners.join("|")}:${id}`;
  const running = loading.get(key);
  if (running) return running;
  const work = (async () => {
    for (const owner of owners) {
      try {
        const bytes = await port.preview(owner, id);
        const picture = await thumbnailOf(new Blob([bytes]));
        if (picture) {
          thumbnails.set(`${owner}:${id}`, picture);
          return picture;
        }
      } catch {
        // Not with this owner; try the next.
      }
    }
    return null;
  })();
  loading.set(key, work);
  void work.finally(() => loading.delete(key));
  return work;
}

export interface AttachControl {
  state: AttachmentsState;
  /** What a screen reader hears after a change ("Added Screenshot 1.png"). */
  said: string;
  add(files: readonly File[], from: "paste" | "drop"): void;
  pick(): void;
  remove(id: string): void;
  /** A picture as it was before any marks, with the marks it has now. */
  unmarked(item: Attachment): { load: () => Promise<Blob>; marks: readonly Mark[] };
  /** Puts a marked copy in the picture's place; the unmarked copy isn't changed. Why it couldn't, or null. */
  mark(item: Attachment, picture: Blob, marks: Mark[]): Promise<string | null>;
  /** Says why a file can't be attached here (a cloud lane, an older engine). */
  refuse(problem: string): void;
  /** The message went with them: the composer starts a new draft. */
  sent(): void;
  /** Before a message goes: the engine reads the text files for passwords and keys. The attachments to send (the ones
   *  sent anyway marked) when nothing waits for the person's choice; null when something was found (the box says what)
   *  or the check failed. */
  check(): Promise<Attachment[] | null>;
  /** Send anyway, for one file the scanner found something in. */
  approve(id: string): void;
}

const failureWords = (error: unknown) => (isFailure(error) ? error.message : "Vix Code couldn't keep that attachment.");

/** `text`: why text files can't attach here (an engine that doesn't read them), or null. */
export function useAttachments(text: string | null = null, pictures: number | null = null): AttachControl {
  const [state, setState] = useState<AttachmentsState>(EMPTY_ATTACHMENTS);
  const textOff = useRef(text);
  textOff.current = text;
  // Pictures only, at most this many (guidance to a teammate's or team's run); null: any kind.
  const picturesOnly = useRef(pictures);
  picturesOnly.current = pictures;
  const [said, setSaid] = useState("");
  const current = useRef(state);
  const draft = useRef<string>(crypto.randomUUID());
  const pastes = useRef(0);
  const update = useCallback((change: (state: AttachmentsState) => AttachmentsState) => {
    current.current = change(current.current);
    setState(current.current);
  }, []);

  const keep = useCallback(async (file: File, name: string) => {
    const candidate = { name, size: file.size, type: file.type };
    const problem = admit(current.current, candidate, textOff.current, picturesOnly.current);
    if (problem) {
      update((state) => refused(state, problem));
      return;
    }
    const key = crypto.randomUUID();
    const owner = draft.current;
    update((state) => adding(state, key, candidate));
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const kept = await port.add(owner, name, bytes);
      if (owner !== draft.current) return;
      if (kept.kind === "image") {
        const picture = await thumbnailOf(file);
        if (picture) thumbnails.set(`${owner}:${kept.id}`, picture);
      }
      update((state) => added(state, key, { item: { ...kept, draft: owner } }));
      setSaid(`Added ${kept.name}`);
    } catch (error) {
      if (owner === draft.current) update((state) => added(state, key, { problem: failureWords(error) }));
    }
  }, [update]);

  const add = useCallback((files: readonly File[], from: "paste" | "drop") => {
    for (const file of files) {
      // A pasted picture comes as "image.png": it gets a name of its own ("Screenshot 2.png").
      const generic = !file.name || /^image\.(png|jpe?g|gif|webp)$/iu.test(file.name);
      const name = from === "paste" && generic ? pastedName(file.type, (pastes.current += 1)) : file.name;
      if (!name) {
        update((state) => refused(state, WORDS.type));
        continue;
      }
      void keep(file, name);
    }
  }, [keep, update]);

  const pick = useCallback(() => {
    const full = admit(current.current, { name: "x.png", size: 1 }, null, picturesOnly.current);
    if (full === WORDS.tooMany || full === PICTURE_WORDS.many) {
      update((state) => refused(state, full));
      return;
    }
    const owner = draft.current;
    void port.pick(owner).then((picked) => {
      if (!picked || owner !== draft.current) return;
      // The dialog can't know this engine doesn't read text files: those go back, with why.
      const text = textOff.current;
      const unread = text ? picked.added.filter((item) => isScanned(item.id)) : [];
      for (const item of unread) void port.remove(owner, item.id).catch(() => {});
      if (unread.length) picked = { ...picked, added: picked.added.filter((item) => !unread.includes(item)), refused: [{ name: unread[0]!.name, message: text! }, ...picked.refused] };
      // Guidance takes pictures only, a few at most: the rest go back, with why.
      const most = picturesOnly.current;
      if (most !== null) {
        const room = Math.max(0, most - current.current.items.length - current.current.pending.length);
        const pictures = picked.added.filter((item) => item.kind === "image").slice(0, room);
        const back = picked.added.filter((item) => !pictures.includes(item));
        for (const item of back) void port.remove(owner, item.id).catch(() => {});
        if (back.length) {
          const why = back.some((item) => item.kind !== "image") ? PICTURE_WORDS.only : PICTURE_WORDS.many;
          picked = { ...picked, added: pictures, refused: [{ name: back[0]!.name, message: why }, ...picked.refused] };
        }
      }
      for (const item of picked.added) update((state) => ({ ...state, items: [...state.items, { ...item, draft: owner }], problem: null }));
      const first = picked.refused[0];
      if (first) {
        const more = picked.refused.length > 1 ? ` (and ${picked.refused.length - 1} more)` : "";
        update((state) => refused(state, `${first.name}: ${first.message}${more}`));
      }
      if (picked.added.length) setSaid(`Added ${picked.added.map((item) => item.name).join(", ")}`);
      // Pictures picked in the dialog get their thumbnails from Rust's copies.
      for (const item of picked.added) if (item.kind === "image") void loadThumbnail([owner], item.id).then(() => update((state) => ({ ...state })));
    }, (error) => update((state) => refused(state, failureWords(error))));
  }, [update]);

  const remove = useCallback((id: string) => {
    const item = current.current.items.find((entry) => entry.id === id);
    if (!item) return;
    update((state) => removed(state, id));
    setSaid(`Removed ${item.name}`);
    void port.remove(item.draft, id).catch(() => {});
    const from = markedFrom.get(id);
    markedFrom.delete(id);
    if (from) void port.remove(from.original.draft, from.original.id).catch(() => {});
  }, [update]);

  const unmarked = useCallback((item: Attachment) => {
    const from = markedFrom.get(item.id);
    const { draft: owner, id } = from?.original ?? item;
    return { load: async () => new Blob([await port.preview(owner, id)]), marks: from?.marks ?? [] };
  }, []);

  const mark = useCallback(async (item: Attachment, picture: Blob, marks: Mark[]) => {
    const original = markedFrom.get(item.id)?.original ?? item;
    const others = current.current.items.filter((each) => each.id !== item.id).reduce((sum, each) => sum + each.size, 0);
    if (picture.size > ATTACHMENT_LIMITS.bytes) return "The marked picture is over 20 MB. Take a smaller picture and mark that.";
    if (others + picture.size > ATTACHMENT_LIMITS.total) return WORDS.total;
    // A folder of its own: the draft's holds the unmarked copy, which would count toward the message's ten.
    const owner = crypto.randomUUID();
    try {
      const back = marks.length ? { ...await port.add(owner, markedName(original.name), new Uint8Array(await picture.arrayBuffer())), draft: owner } : original;
      const small = marks.length ? await thumbnailOf(picture) : null;
      if (small) thumbnails.set(`${owner}:${back.id}`, small);
      if (back !== original) markedFrom.set(back.id, { original, marks });
      update((state) => replaced(state, item.id, back));
      setSaid(marks.length ? `Marked up ${original.name}` : `Removed the marks from ${original.name}`);
      // The copy marked before goes; the unmarked one stays.
      if (item !== original && item.id !== original.id) {
        markedFrom.delete(item.id);
        void port.remove(item.draft, item.id).catch(() => {});
      }
      return null;
    } catch (error) {
      return failureWords(error);
    }
  }, [update]);

  const refuse = useCallback((problem: string) => update((state) => refused(state, problem)), [update]);

  const sent = useCallback(() => {
    draft.current = crypto.randomUUID();
    pastes.current = 0;
    update(() => EMPTY_ATTACHMENTS);
  }, [update]);

  const check = useCallback(async () => {
    const ready = () => (waiting(current.current) ? null : current.current.items);
    const files = toCheck(current.current);
    if (!files.length) return ready();
    try {
      const findings = await port.check(refsOf(files));
      update((state) => found(state, findings));
      if (waiting(current.current)) setSaid("An attachment looks like it holds a password or key. Remove it or send it anyway.");
      return ready();
    } catch (error) {
      update((state) => refused(state, isFailure(error) && error.reason === "protocolMismatch" ? error.message : WORDS.checkFailed));
      return null;
    }
  }, [update]);

  const approve = useCallback((id: string) => update((state) => approved(state, id)), [update]);

  return { state, said, add, pick, remove, unmarked, mark, refuse, sent, check, approve };
}

export type { Attachment };
