// A finished request's result to Slack: one quiet button on the request's page, then the exact message and where it goes,
// and only a press on Send posts it. The server writes the words and chooses the place (model/slack.ts); on a server
// without it, for a restricted request or a role that can't, there is no button.

import { Button, Card } from "@vixentio/ui";
import { MessagesSquare } from "lucide-react";
import { useEffect, useRef } from "react";

import { hasResult, leftOutWords, placeWords, sentWords } from "../model/slack.ts";
import type { WorkItem } from "../model/work.ts";
import { MessageTime } from "./Events.tsx";
import { useStore } from "./useStore.ts";

export function SlackResultRow({ item }: { item: WorkItem }) {
  const [{ slack }, store] = useStore();
  const finished = hasResult(item.state) && !item.restricted;
  // Read when the page opens and when the request moves on; never polled.
  useEffect(() => { if (finished) void store.slack.result(item.id); }, [store, finished, item.id, item.state, item.updatedAt]);
  const result = slack.results[item.id.toLowerCase()];
  // The message opens below the button, which goes: it comes into view whole, above the composer, and takes the focus.
  const card = useRef<HTMLDivElement>(null);
  const shown = result?.preview?.id;
  useEffect(() => {
    if (!shown) return;
    card.current?.focus({ preventScroll: true });
    card.current?.scrollIntoView({ block: "nearest" });
  }, [shown]);
  if (!finished || !result) return null;
  const { available, last, preview, busy, failure } = result;
  const at = last?.at ? Date.parse(last.at) : NaN;
  const note = preview && leftOutWords(preview.leftOut);
  if (!available && !last) return null;
  return (
    <li className="message mt-2">
      {last && (
        <p className={`flex min-h-8 flex-wrap items-center gap-2 text-xs ${last.state === "unsure" ? "text-fg" : "text-fg-secondary"}`}>
          <MessagesSquare aria-hidden size={14} className="shrink-0" />{sentWords(last)}
          {Number.isFinite(at) && <MessageTime at={at} />}
        </p>
      )}
      {preview ? (
        <div ref={card} tabIndex={-1} role="group" aria-label="Send this result to Slack" className="outline-none">
          <Card>
            <p className="font-medium">Send this result to Slack</p>
            <p className="mt-1 text-xs text-fg-secondary">{placeWords(preview.place)}. Everyone there can read it.</p>
            {/* The message as Slack shows it: plain words, exactly as they are sent. */}
            <p className="selectable mt-3 whitespace-pre-wrap rounded-control border border-hairline p-3" aria-label="The message">{preview.text}</p>
            {note && <p className="mt-2 text-xs text-fg-secondary">{note}</p>}
            {preview.sent && <p className="mt-2 text-xs text-fg-secondary">This exact message is there already, so it isn’t sent again.</p>}
            {failure && <p role="alert" className="mt-2 text-xs text-danger">{failure}</p>}
            <div className="mt-3 flex flex-wrap gap-2">
              {!preview.sent && <Button variant="primary" disabled={busy !== null} onClick={() => void store.slack.sendResult(item.id)}>{busy === "send" ? "Sending…" : "Send to Slack"}</Button>}
              <Button disabled={busy === "send"} onClick={() => store.slack.closeResult(item.id)}>{preview.sent ? "Close" : "Cancel"}</Button>
            </div>
          </Card>
        </div>
      ) : available && (
        <div className="flex min-h-8 flex-wrap items-center gap-2">
          <Button disabled={busy !== null} title="Shows the message before anything is sent" onClick={() => void store.slack.previewResult(item.id)}>
            <MessagesSquare aria-hidden size={13} />{busy === "preview" ? "Writing the message…" : "Send result to Slack…"}
          </Button>
          {failure && <span role="alert" className="text-xs text-danger">{failure}</span>}
        </div>
      )}
    </li>
  );
}
