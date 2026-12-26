// A message's attachments: screenshots pasted into the composer, files dropped on it or picked with Attach. The limits
// and types are the Rust core's (src-tauri/src/attachments.rs), which decides; the window checks them first so a file
// it would refuse never crosses IPC, and says why in one plain sentence. The window never holds a path: Rust keeps the
// copies and answers references (its name for the copy, the person's name, the size and the kind).
import { PICTURE_WORDS } from "./guidancePictures.ts";

/** One place for the numbers, mirrored in Rust's `MAX_COUNT`, `MAX_BYTES` and `MAX_TOTAL` and the engine's. */
export const ATTACHMENT_LIMITS = {
  /** Attachments on one message. */
  count: 10,
  /** One attachment, in bytes. */
  bytes: 20 * 1024 * 1024,
  /** One message's attachments together, in bytes. */
  total: 50 * 1024 * 1024,
} as const;

export const IMAGE_TYPES = ["png", "jpg", "jpeg", "gif", "webp"] as const;
/** What agents read as text, and PDFs. Never a program: nothing attached is run. */
export const DOCUMENT_TYPES = [
  "pdf", "txt", "md", "markdown", "json", "csv", "tsv", "log", "yaml", "yml", "toml", "xml", "html", "css", "scss", "svg", "js",
  "jsx", "mjs", "cjs", "ts", "tsx", "py", "rb", "go", "rs", "swift", "kt", "java", "c", "h", "cpp", "hpp", "cs", "php", "sh", "sql",
  "diff", "patch",
] as const;

/** The image types a pasted picture may come as, and the extension Rust keeps for each. */
const IMAGE_MIME: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

export type AttachmentKind = "image" | "file";

/** What Rust answers for a kept file. */
export interface KeptAttachment {
  /** Rust's name for the copy (`<stem>-<8 hex>.<ext>`). */
  id: string;
  /** The person's name for it, as shown. */
  name: string;
  size: number;
  kind: AttachmentKind;
}

/** A kept file waiting in a composer's draft; what a message sends and the conversation shows. */
export interface Attachment extends KeptAttachment {
  /** The draft folder Rust keeps it in until the message goes. */
  draft: string;
  /** The person chose Send anyway after the engine's scanner found a password or key in it. */
  approved?: true;
}

/** What `thread_start` and `thread_steer` take for each. */
export interface AttachmentRef {
  draft: string;
  id: string;
  approved?: true;
}

/** One finding of the engine's scanner (`attachments.check`, or a refused send): Rust's name for the file, the kind,
 *  how sure it is and the line. Never what was found. */
export interface SecretFinding {
  file: string;
  kind: string;
  confidence: "high" | "medium";
  line: number;
}

/** The scanner's kinds in plain words (Vixentio's `SecretScanner.displayName`); anything else is a password or key. */
const SECRET_NAMES: Record<string, string> = {
  private_key: "a private key",
  anthropic_key: "an Anthropic API key",
  openai_key: "an OpenAI API key",
  stripe_key: "a Stripe key",
  stripe_webhook_secret: "a Stripe webhook secret",
  supabase_secret_key: "a Supabase secret key",
  github_token: "a GitHub token",
  aws_access_key: "an AWS key",
  aws_secret_key: "an AWS key",
  google_api_key: "a Google API key",
  slack_token: "a Slack token",
  npm_token: "an npm token",
  jwt: "a signed token (JWT)",
  bearer_token: "a bearer token",
  env_value: "a .env value",
};

export const secretName = (kind: string) => SECRET_NAMES[kind] ?? "a password or key";

/** Text and code, which the engine reads for passwords and keys; never images or PDFs (Rust's `is_scanned`). */
export function isScanned(name: string): boolean {
  const ext = extensionOf(name);
  return ext !== "pdf" && (DOCUMENT_TYPES as readonly string[]).includes(ext);
}

export const WORDS = {
  type: "Vix Code attaches images (PNG, JPEG, GIF, WebP), PDFs and text files.",
  tooLarge: "Each attachment can be up to 20 MB.",
  tooMany: `A message takes up to ${ATTACHMENT_LIMITS.count} attachments.`,
  total: "A message's attachments can be up to 50 MB together.",
  empty: "That file is empty.",
  folder: "Folders can't be attached. Attach the files in it.",
  queue: "Attachments go with a message sent now, not a queued one.",
  cloud: "Attachments go only to agents on this computer.",
  older: "Update the engine to send attachments to an agent.",
  resume: "Resume the agent first, then send the attachments with your next message.",
  /** An engine that takes attachments but doesn't read text files for passwords and keys (Rust's words). */
  unscanned: "Update the engine to attach text files. Pictures and PDFs can go now.",
  checkFailed: "Vix Code couldn't check the attached files for passwords and keys, so nothing was sent.",
} as const;

/** Why text files can't attach here though pictures can: an engine without `attachmentSecretsV1` would hand them to
 *  the agent unread. Null when they can (or while the engine hasn't said). */
export function textOff(engine?: string | null): string | null {
  return engine && engine !== "available" ? WORDS.unscanned : null;
}

/** Why a composer can't take attachments, or null when it can: a cloud run takes words only, an engine without
 *  `attachmentsV1` would drop them (absent while the engine hasn't said: Rust still refuses then), and a stopped
 *  lane's Resume takes words only. */
export function attachOff(facts: { cloud: boolean; engine?: string | null; resumable?: boolean }): string | null {
  if (facts.cloud) return WORDS.cloud;
  if (facts.engine && facts.engine !== "available") return WORDS.older;
  if (facts.resumable) return WORDS.resume;
  return null;
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : "";
}

/** The kind a file attaches as, or null when Vix Code doesn't attach its type. */
export function kindOf(name: string): AttachmentKind | null {
  const ext = extensionOf(name);
  if ((IMAGE_TYPES as readonly string[]).includes(ext)) return "image";
  if ((DOCUMENT_TYPES as readonly string[]).includes(ext)) return "file";
  return null;
}

/** A candidate before it goes to Rust: its name, size and MIME type (a pasted picture has no name of its own). */
export interface Candidate {
  name: string;
  size: number;
  type?: string;
}

/** Why `candidate` can't join `kept` (the composer's attachments so far), or null when it can. `text` says why text
 *  files can't go here (`textOff`). */
export function refusal(kept: readonly { size: number }[], candidate: Candidate, text: string | null = null, pictures: number | null = null): string | null {
  if (!candidate.type && candidate.size === 0 && !extensionOf(candidate.name)) return WORDS.folder;
  if (!kindOf(candidate.name)) return WORDS.type;
  // Guidance to a teammate's or team's run: pictures only, a few at most (model/guidancePictures.ts).
  if (pictures !== null && kindOf(candidate.name) !== "image") return PICTURE_WORDS.only;
  if (pictures !== null && kept.length >= pictures) return PICTURE_WORDS.many;
  if (text && isScanned(candidate.name)) return text;
  if (candidate.size === 0) return WORDS.empty;
  if (candidate.size > ATTACHMENT_LIMITS.bytes) return WORDS.tooLarge;
  if (kept.length >= ATTACHMENT_LIMITS.count) return WORDS.tooMany;
  if (kept.reduce((sum, item) => sum + item.size, 0) + candidate.size > ATTACHMENT_LIMITS.total) return WORDS.total;
  return null;
}

/** A pasted picture's name: "Screenshot 3.png" (the third this composer took), by its MIME type. */
export function pastedName(type: string, n: number): string | null {
  const ext = IMAGE_MIME[type];
  return ext ? `Screenshot ${n}.${ext}` : null;
}

/** "980 bytes", "12 KB", "3.4 MB". */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** What a screen reader hears for one: "Screenshot 1.png, image, 1.2 MB". */
export function attachmentLabel(item: Pick<KeptAttachment, "name" | "kind" | "size">): string {
  return `${item.name}, ${item.kind === "image" ? "image" : "file"}, ${formatSize(item.size)}`;
}

export const refsOf = (items: readonly Attachment[]): AttachmentRef[] =>
  items.map(({ draft, id, approved }) => (approved ? { draft, id, approved } : { draft, id }));

const ID = /^[a-z0-9][a-z0-9_-]{0,48}\.[a-z0-9]{1,8}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** Attachments read back from a saved request or chat item: only well-formed ones, at most ten; none is absent. */
export function savedAttachments(value: unknown): Attachment[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.flatMap((raw): Attachment[] => {
    if (!raw || typeof raw !== "object") return [];
    const { draft, id, name, size, kind, approved } = raw as Record<string, unknown>;
    if (typeof draft !== "string" || !UUID.test(draft) || typeof id !== "string" || !ID.test(id) || !kindOf(id)) return [];
    if (typeof name !== "string" || !name || name.length > 120 || /[\u0000-\u001f\u007f]/u.test(name)) return [];
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1 || size > ATTACHMENT_LIMITS.bytes) return [];
    if (kind !== "image" && kind !== "file") return [];
    return [approved === true ? { draft, id, name, size, kind, approved } : { draft, id, name, size, kind }];
  }).slice(0, ATTACHMENT_LIMITS.count);
  return items.length ? items : undefined;
}

/** A composer's attachments: the kept ones, and the ones on their way to Rust (by a key of the composer's own). */
export interface AttachmentsState {
  items: Attachment[];
  pending: { key: string; name: string; size: number }[];
  /** The last refusal, said under the box until the next change. */
  problem: string | null;
  /** What the engine's scanner found, by attachment id, waiting for the person: Remove, or Send anyway. */
  secrets?: Record<string, SecretFinding[]>;
}

export const EMPTY_ATTACHMENTS: AttachmentsState = { items: [], pending: [], problem: null };

/** Room for `candidate`, counting the ones still on their way. */
export function admit(state: AttachmentsState, candidate: Candidate, text: string | null = null, pictures: number | null = null): string | null {
  return refusal([...state.items, ...state.pending], candidate, text, pictures);
}

/** A marked copy takes the place of the picture it was made from (model/markup.ts); one removed meanwhile stays gone. */
export function replaced(state: AttachmentsState, id: string, item: Attachment): AttachmentsState {
  return { ...state, problem: null, items: state.items.map((each) => (each.id === id ? item : each)) };
}

/** The attachments the engine must read before the message goes: text files the person hasn't sent anyway. */
export const toCheck = (state: AttachmentsState): Attachment[] => state.items.filter((item) => isScanned(item.id) && !item.approved);

/** The scanner's answer: its findings by file, for files still in the box. An answer with none clears them. */
export function found(state: AttachmentsState, findings: readonly SecretFinding[]): AttachmentsState {
  const secrets: Record<string, SecretFinding[]> = {};
  for (const finding of findings) {
    if (!state.items.some((item) => item.id === finding.file && !item.approved)) continue;
    (secrets[finding.file] ??= []).push(finding);
  }
  return { ...state, problem: null, secrets: Object.keys(secrets).length ? secrets : undefined };
}

/** Send anyway for one file: it goes as it is; the others' findings still wait. */
export function approved(state: AttachmentsState, id: string): AttachmentsState {
  const { [id]: _, ...rest } = state.secrets ?? {};
  return {
    ...state,
    items: state.items.map((item) => (item.id === id ? { ...item, approved: true } : item)),
    secrets: Object.keys(rest).length ? rest : undefined,
  };
}

/** Findings still waiting for the person's choice. */
export const waiting = (state: AttachmentsState) => Object.keys(state.secrets ?? {}).length > 0;

/** One file's findings as the composer says them: "an AWS key on line 2 and a password or key on line 3". Medium ones
 *  "may" be one; the kinds and lines only, never what was found. */
export interface SecretRow {
  id: string;
  name: string;
  /** Any high-confidence finding: the warning reads as a finding, not a maybe. */
  high: boolean;
  sentence: string;
}

export function secretRows(state: AttachmentsState): SecretRow[] {
  return state.items.flatMap((item) => {
    const findings = state.secrets?.[item.id];
    if (!findings?.length) return [];
    const high = findings.some((finding) => finding.confidence === "high");
    const parts = findings.map((finding) => `${secretName(finding.kind)} on line ${finding.line.toLocaleString("en-US")}`);
    const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]!;
    const sentence = high ? `Looks like it holds ${list}.` : `May hold ${list}.`;
    return [{ id: item.id, name: item.name, high, sentence }];
  });
}

export function adding(state: AttachmentsState, key: string, candidate: Candidate): AttachmentsState {
  return { ...state, pending: [...state.pending, { key, name: candidate.name, size: candidate.size }], problem: null };
}

/** Rust kept it (or refused it with `problem`). */
export function added(state: AttachmentsState, key: string, result: { item: Attachment } | { problem: string }): AttachmentsState {
  const pending = state.pending.filter((item) => item.key !== key);
  return "item" in result
    ? { ...state, pending, items: [...state.items, result.item] }
    : { ...state, pending, problem: result.problem };
}

export function removed(state: AttachmentsState, id: string): AttachmentsState {
  const { [id]: _, ...secrets } = state.secrets ?? {};
  return {
    ...state,
    items: state.items.filter((item) => item.id !== id),
    problem: null,
    secrets: Object.keys(secrets).length ? secrets : undefined,
  };
}

export function refused(state: AttachmentsState, problem: string): AttachmentsState {
  return { ...state, problem };
}
