import { attachments, isFailure } from "./ipc.ts";
import type { AttachmentRef, SecretFinding } from "./model/attachments.ts";
import type { TextFile } from "./model/files.ts";

interface Scanner {
  add(draft: string, name: string, bytes: Uint8Array): Promise<{ id: string }>;
  check(refs: AttachmentRef[]): Promise<unknown[]>;
  remove(draft: string, id: string): Promise<void>;
}

// Reuse the engine's text attachment scanner even when quoting a selection or asking for a subject.
export async function checkedText(text: string, scanner: Scanner = attachments) {
  if ((await scanText(text, scanner)).length) throw Error("This may contain a password or key. Remove it before sharing.");
}

/** What the engine's scanner stops at in a text, with the lines. */
export async function scanText(text: string, scanner: Scanner = attachments): Promise<SecretFinding[]> {
  const draft = crypto.randomUUID();
  const { id } = await scanner.add(draft, "selection.txt", new TextEncoder().encode(text));
  try {
    return await scanner.check([{ draft, id }]) as SecretFinding[];
  } finally {
    await scanner.remove(draft, id);
  }
}

const composers = new Map<string, (file: File) => void>();
export function receiveFile(lane: string, add: (file: File) => void) {
  composers.set(lane, add);
  return () => { if (composers.get(lane) === add) composers.delete(lane); };
}

export function attachFile(lane: string, file: File) {
  const add = composers.get(lane);
  if (!add) throw Error("Open this agent’s composer to attach a file.");
  add(file);
}

/** A file open in a lane's Files page: of the lane's copy, or of the project folder. */
export interface OpenFile { project: boolean; path: string }
export const fileKey = (lane: string, { project, path }: OpenFile) => `${lane}:${project ? "project" : "copy"}:${path}`;

// What's open and what isn't saved, across panel changes; never in persistent storage.
export const openFiles = new Map<string, { files: OpenFile[]; shown: string | null }>();
class Edits extends Map<string, { original: TextFile; draft: string }> {
  /** Told when a file starts or stops having edits: a restart to update waits for them. */
  changed: () => void = () => {};
  set(key: string, edit: { original: TextFile; draft: string }) {
    const had = this.has(key);
    super.set(key, edit);
    if (!had) this.changed();
    return this;
  }
  delete(key: string) {
    const had = super.delete(key);
    if (had) this.changed();
    return had;
  }
}
export const edits = new Edits();

/** A request left this computer: nothing shows its lanes' files any more, so their edits can't be saved or closed. */
export function forgetFiles(lanes: readonly string[]) {
  for (const lane of lanes) {
    openFiles.delete(lane);
    for (const key of [...edits.keys()]) if (key.startsWith(`${lane}:`)) edits.delete(key);
  }
}

/** A file's text as the editor has it, and an edited text with the file's own line ends. */
export const editorText = (text: string) => text.replace(/\r\n?/g, "\n");
export const diskText = (original: string, draft: string) => (original.includes("\r\n") ? draft.replace(/\n/g, "\r\n") : draft);
export const problem = (error: unknown) => isFailure(error) || error instanceof Error ? error.message : "Couldn’t finish that action.";
