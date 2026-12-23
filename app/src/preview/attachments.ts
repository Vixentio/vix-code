// Development only: a message's attachments over any preview with a lane, by address. Rust's attachment commands
// answer as Rust would (src-tauri/src/attachments.rs), with a picture drawn here for every thumbnail.
// &attach=composer pastes a screenshot into the followed lane's composer and picks a notes file with Attach, so the
//                  chips show; &attach=sent sends the followed lane a message with both, so the conversation shows them;
//                  &attach=refused tries a file Vix Code doesn't attach; &attach=secret attaches a config file and notes
//                  and presses Send, so the scanner's findings show (an AWS key, and a maybe-password in the notes);
//                  &attach=unscanned picks a text file for an engine that doesn't read them. Nothing here reaches past
//                  the preview.

import type { Store } from "../store.ts";
import type { Attachment, KeptAttachment } from "../model/attachments.ts";

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until<T>(find: () => T | null | undefined, tries = 80): Promise<T | null> {
  for (let i = 0; i < tries; i += 1) {
    const found = find();
    if (found) return found;
    await later(50);
  }
  return null;
}

/** A small made-up screenshot: a page with a header, a card and a button. */
let picture: Promise<Blob> | null = null;
function screenshot(): Promise<Blob> {
  picture ??= new Promise((resolve) => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 400;
    const g = canvas.getContext("2d")!;
    g.fillStyle = "#f4f4f5"; g.fillRect(0, 0, 640, 400);
    g.fillStyle = "#18181b"; g.fillRect(0, 0, 640, 56);
    g.fillStyle = "#3b82f6"; g.fillRect(24, 18, 96, 20);
    g.fillStyle = "#ffffff"; g.fillRect(48, 96, 544, 248);
    g.fillStyle = "#d4d4d8"; g.fillRect(80, 128, 300, 18); g.fillRect(80, 162, 420, 12); g.fillRect(80, 184, 380, 12);
    g.fillStyle = "#ef4444"; g.fillRect(80, 280, 140, 36);
    canvas.toBlob((blob) => resolve(blob!), "image/png");
  });
  return picture;
}

let kept = 0;
const hex = () => Math.random().toString(16).slice(2, 10).padEnd(8, "0");
const isPng = (bytes: Uint8Array) => bytes[0] === 0x89 && bytes[1] === 0x50;

const NOTES: KeptAttachment = { id: "", name: "checkout-notes.md", size: 2_380, kind: "file" };
const CONFIG: KeptAttachment = { id: "", name: "staging-config.yaml", size: 812, kind: "file" };

/** Rust's attachment commands, or undefined for any other command. */
export function previewAttachments(command: string, args: unknown): unknown {
  const params = (args ?? {}) as Record<string, unknown>;
  switch (command) {
    case "attachment_add": {
      // The window's bytes arrive raw; the preview can't read the name header, so it names what it sees.
      const bytes = args instanceof Uint8Array ? args : new Uint8Array();
      kept += 1;
      return isPng(bytes)
        ? { id: `screenshot-${kept}-${hex()}.png`, name: `Screenshot ${kept}.png`, size: bytes.length, kind: "image" } satisfies KeptAttachment
        : { ...NOTES, id: `checkout-notes-${hex()}.md` } satisfies KeptAttachment;
    }
    case "attachment_pick": {
      const word = new URLSearchParams(location.search).get("attach");
      if (word === "refused") return { added: [], refused: [{ name: "installer.dmg", message: "Vix Code attaches images (PNG, JPEG, GIF, WebP), PDFs and text files." }] };
      const notes = { ...NOTES, id: `checkout-notes-${hex()}.md` };
      return { added: word === "secret" ? [{ ...CONFIG, id: `staging-config-${hex()}.yaml` }, notes] : [notes], refused: [] };
    }
    case "attachment_check": {
      // The engine's scanner, as it answers: the file, the kind and the line; never what it found.
      const refs = (params.attachments ?? []) as { id: string }[];
      return refs.flatMap(({ id }) => id.startsWith("staging-config-")
        ? [{ file: id, kind: "aws_access_key", confidence: "high", line: 14 }, { file: id, kind: "stripe_key", confidence: "high", line: 15 }]
        : id.startsWith("checkout-notes-") ? [{ file: id, kind: "credential_assignment", confidence: "medium", line: 42 }] : []);
    }
    case "attachment_remove":
      return null;
    case "attachment_preview":
      return String(params.id).endsWith(".png") ? screenshot().then((blob) => blob.arrayBuffer()) : Promise.reject({ reason: "invalidInput", message: "Only images have a preview." });
    default:
      return undefined;
  }
}

/** Pastes the made-up screenshot into a composer's box, as the person would. */
export async function pasteScreenshot(field: HTMLTextAreaElement) {
  const file = new File([await screenshot()], "image.png", { type: "image/png" });
  const data = new DataTransfer();
  data.items.add(file);
  field.focus();
  field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}

export async function seedAttachments(store: Store) {
  const word = new URLSearchParams(location.search).get("attach");
  if (!word) return;
  const followed = await until(() => {
    const { view, requests } = store.get();
    return view.kind === "thread" ? requests[view.id]?.followed : null;
  });
  if (!followed) return;
  await later(400);
  if (word === "sent") {
    const draft = crypto.randomUUID();
    const blob = await screenshot();
    const items: Attachment[] = [
      { draft, id: `screenshot-1-${hex()}.png`, name: "Screenshot 1.png", size: blob.size, kind: "image" },
      { draft, ...NOTES, id: `checkout-notes-${hex()}.md` },
    ];
    await store.steer(followed, "The Pay button is red on checkout. Make it match the screenshot, and see my notes for the copy.", items);
    return;
  }
  const field = await until(() => document.querySelector<HTMLTextAreaElement>("textarea[aria-label='Message to the agent']"));
  if (!field) return;
  if (word === "secret") {
    document.querySelector<HTMLButtonElement>("button[aria-label='Attach files']")?.click();
    await until(() => document.querySelector("[aria-label='Attachments'] li"));
    await later(200);
    // The words as the person would type them (React reads the native setter's value).
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, "Point the checkout at staging with these settings.");
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await later(100);
    document.querySelector<HTMLButtonElement>("button[aria-label='Send']")?.click();
    return;
  }
  if (word === "composer") {
    const file = new File([await screenshot()], "image.png", { type: "image/png" });
    const data = new DataTransfer();
    data.items.add(file);
    field.focus();
    field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    await later(300);
  }
  document.querySelector<HTMLButtonElement>("button[aria-label='Attach files']")?.click();
}
