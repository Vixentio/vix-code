import { Button } from "@vixentio/ui";
import { FileText, Image as ImageIcon, PenLine, X } from "lucide-react";
import { useEffect, useState } from "react";

import { attachmentLabel, formatSize, secretRows, type Attachment, type AttachmentsState } from "../model/attachments.ts";
import { cachedThumbnail, loadThumbnail } from "./useAttachments.ts";

/** An image's thumbnail, from this session's drawing or Rust's copy; the kind's icon until (or unless) there is one. */
function Thumbnail({ owners, item, size }: { owners: readonly string[]; item: Attachment; size: "chip" | "message" }) {
  const [picture, setPicture] = useState(() => (item.kind === "image" ? cachedThumbnail(owners, item.id) : undefined));
  const key = owners.join("|");
  useEffect(() => {
    if (item.kind !== "image" || picture) return;
    let live = true;
    void loadThumbnail(key.split("|"), item.id).then((found) => { if (live && found) setPicture(found); });
    return () => { live = false; };
  }, [key, item.id, item.kind, picture]);
  const box = size === "chip" ? "size-8 rounded-[6px]" : "h-24 max-w-48 min-w-16 rounded-control";
  if (picture) return <img src={picture} alt="" className={`${box} shrink-0 border border-hairline bg-fill object-cover`} />;
  const Icon = item.kind === "image" ? ImageIcon : FileText;
  return (
    // A message's picture keeps its height while it loads, so the conversation doesn't move under the reader.
    <span aria-hidden className={`${size === "chip" ? "size-8 rounded-[6px]" : item.kind === "image" ? "size-24 rounded-control" : "size-9 rounded-control"} grid shrink-0 place-items-center bg-fill text-fg-tertiary`}>
      <Icon size={size === "chip" ? 14 : 16} />
    </span>
  );
}

/** The composer's attachments as chips over the words: a thumbnail or the file's icon, its name and size, and Remove. */
export function AttachmentChips({ items, pending, remove, markup }: {
  items: readonly Attachment[];
  pending: readonly { key: string; name: string; size: number }[];
  remove: (id: string) => void;
  /** Opens a picture to mark it up. */
  markup?: (item: Attachment) => void;
}) {
  if (!items.length && !pending.length) return null;
  return (
    <ul aria-label="Attachments" className="flex flex-wrap gap-1.5 px-3 pt-3">
      {items.map((item) => (
        <li key={item.id}
          className="group flex h-10 max-w-60 min-w-0 items-center gap-2 rounded-control border border-hairline bg-surface-content py-1 pr-1 pl-1 animate-vx-enter">
          <Thumbnail owners={[item.draft]} item={item} size="chip" />
          <span className="flex min-w-0 flex-col leading-4">
            <span className="truncate text-[12.5px] text-fg" title={item.name}>{item.name}</span>
            <span className="text-[11px] text-fg-tertiary">{formatSize(item.size)}</span>
          </span>
          {markup && item.kind === "image" && (
            <button type="button" aria-label={`Mark up ${item.name}`} title="Mark up: arrows, boxes, text and blur" onClick={() => markup(item)}
              className="-mr-1 grid size-6 shrink-0 place-items-center rounded-full text-fg-tertiary transition-colors duration-150 hover:bg-hover hover:text-fg focus-visible:text-fg">
              <PenLine size={12} aria-hidden />
            </button>
          )}
          <button type="button" aria-label={`Remove ${item.name}`} title="Remove" onClick={() => remove(item.id)}
            className="grid size-6 shrink-0 place-items-center rounded-full text-fg-tertiary transition-colors duration-150 hover:bg-hover hover:text-fg focus-visible:text-fg">
            <X size={13} aria-hidden />
          </button>
        </li>
      ))}
      {pending.map((item) => (
        <li key={item.key} aria-busy="true"
          className="flex h-10 max-w-60 min-w-0 items-center gap-2 rounded-control border border-dashed border-hairline py-1 pr-2.5 pl-1 text-fg-tertiary">
          <span aria-hidden className="size-8 shrink-0 rounded-[6px] bg-fill animate-pulse motion-reduce:animate-none" />
          <span className="flex min-w-0 flex-col leading-4">
            <span className="truncate text-[12.5px]">{item.name}</span>
            <span className="text-[11px]">Adding…</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** What the engine's scanner found in attached text files, while the message waits: per file, the kinds and lines
 *  (never what was found), Remove, and Send anyway for that file only. */
export function SecretFindings({ state, remove, sendAnyway }: {
  state: AttachmentsState;
  remove: (id: string) => void;
  sendAnyway: (id: string) => void;
}) {
  const rows = secretRows(state);
  if (!rows.length) return null;
  return (
    <section role="alert" aria-label="Possible passwords or keys" className="mx-3 mb-2.5 border-t border-hairline pt-2">
      <p className="pb-1 text-xs text-fg-secondary">
        Not sent yet. {rows.length === 1 ? "This file looks" : "These files look"} like {rows.length === 1 ? "it holds" : "they hold"} a password or key, and the agent would read {rows.length === 1 ? "it" : "them"}.
      </p>
      <ul>
        {rows.map((row) => (
          <li key={row.id} className="flex min-w-0 items-center gap-2.5 py-1.5">
            <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${row.high ? "bg-danger" : "bg-warning"}`} />
            <span className="flex min-w-0 flex-1 flex-col leading-5">
              <span className="truncate text-[13px] text-fg" title={row.name}>{row.name}</span>
              <span className={`text-xs ${row.high ? "text-danger" : "text-warning"}`}>{row.sentence}</span>
            </span>
            <Button size="sm" variant="plain" aria-label={`Remove ${row.name}`} onClick={() => remove(row.id)}>Remove</Button>
            <Button size="sm" variant="quiet" aria-label={`Send ${row.name} anyway`} onClick={() => sendAnyway(row.id)}>Send anyway</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What a sent message carried: images as thumbnails, other files as a name and size. `thread` is where Rust keeps the
 *  copies once sent; the draft is asked when the thread hasn't got them (yet). */
export function SentAttachments({ items, thread }: { items: readonly Attachment[]; thread: string }) {
  const images = items.filter((item) => item.kind === "image");
  const files = items.filter((item) => item.kind !== "image");
  return (
    <ul aria-label="Attachments" className="mb-1.5 flex flex-wrap justify-end gap-1.5">
      {images.map((item) => (
        <li key={item.id} title={`${item.name} · ${formatSize(item.size)}`}>
          <Thumbnail owners={[thread, item.draft]} item={item} size="message" />
          <span className="sr-only">{attachmentLabel(item)}</span>
        </li>
      ))}
      {files.map((item) => (
        <li key={item.id}
          className="flex h-11 max-w-60 min-w-0 items-center gap-2 rounded-control border border-hairline bg-surface-raised py-1 pr-3 pl-1">
          <Thumbnail owners={[thread, item.draft]} item={item} size="message" />
          <span className="flex min-w-0 flex-col leading-4">
            <span className="truncate text-[12.5px] text-fg" title={item.name}>{item.name}</span>
            <span className="text-[11px] text-fg-tertiary">{formatSize(item.size)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
