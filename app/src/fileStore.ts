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
  if (!add) throw Error("Open this lane’s composer to attach a file.");
  add(file);
}

// Keep an unsaved edit across panel changes, never in persistent storage.
export const edits = new Map<string, { project: boolean; path: string; original: TextFile; draft: string }>();
export const problem = (error: unknown) => isFailure(error) || error instanceof Error ? error.message : "Couldn’t finish that action.";
