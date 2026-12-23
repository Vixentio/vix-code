import { Button, DIALOG, FIELD, SCRIM, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE } from "@vixentio/ui";
import { useEffect, useRef, useState } from "react";

import { QUEUED_TEXT_LIMIT } from "../model/queue.ts";
import { NOTES_LIMIT, type Request } from "../model/request.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { requestTitle } from "./selectors.ts";
import { useStore } from "./useStore.ts";

const PAUSE = 600;

/** A request's notes: the person's own words about it, on this computer. No agent and no teammate sees them unless
 *  the person puts them in a message. */
export function RequestNotes() {
  const [state] = useStore();
  const request = state.noting ? state.requests[state.noting] : undefined;
  return request ? <Notes key={request.id} request={request} /> : null;
}

function Notes({ request }: { request: Request }) {
  const [state, store] = useStore();
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const [text, setText] = useState(request.notes ?? "");
  // Kept a pause after each change, and on closing whichever way it closes.
  const latest = useRef(text);
  latest.current = text;
  const keep = useRef(() => store.keepNotes(request.id, latest.current)).current;
  useEffect(() => {
    const timer = setTimeout(keep, PAUSE);
    return () => clearTimeout(timer);
  }, [text, keep]);
  useEffect(() => () => keep(), [keep]);

  const lane = request.lanes.find((each) => each.threadId === request.followed) ?? request.lanes[0];
  const draft = lane ? state.drafts[request.id]?.[lane.threadId]?.trimEnd() ?? "" : "";
  const message = [draft, text.trim()].filter(Boolean).join("\n\n");
  const tooLong = message.length > QUEUED_TEXT_LIMIT;
  const close = () => store.askNotes(null);
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="notes-title" aria-describedby="notes-body"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } else trap(event); }}
        className={`absolute top-[12vh] left-1/2 -translate-x-1/2 ${DIALOG}`}>
        <p className="truncate text-xs text-fg-tertiary">{requestTitle(request)}</p>
        <h2 id="notes-title" className={`mt-1 ${SHEET_TITLE}`}>Notes</h2>
        <textarea autoFocus rows={12} aria-label="Notes" placeholder="Write in Markdown…" maxLength={NOTES_LIMIT} value={text} onChange={(event) => setText(event.target.value)}
          className={`selectable mt-4 h-auto! w-full resize-y py-1.5 leading-5 ${FIELD}`} />
        <p id="notes-body" className={`mt-2 ${SHEET_TEXT}`}>Kept on this computer as you write. Agents don’t see them.{tooLong ? ` A message holds up to ${QUEUED_TEXT_LIMIT.toLocaleString("en-US")} characters, so these notes don’t fit in one.` : ""}</p>
        <div className={SHEET_ACTIONS}>
          {lane?.started && !lane.gone && <Button className="mr-auto" disabled={!text.trim() || tooLong} onClick={() => { store.editDraft(request.id, lane.threadId, message); close(); }}>Put in my message</Button>}
          <Button variant="primary" onClick={close}>Done</Button>
        </div>
      </div>
    </div>
  );
}
