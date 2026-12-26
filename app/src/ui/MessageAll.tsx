import { Button, DIALOG, FIELD, SCRIM, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE } from "@vixentio/ui";
import { useRef, useState } from "react";

import { followUpsHere, laneFeature } from "../model/engineFeatures.ts";
import { messageAll } from "../model/messageAll.ts";
import type { Request } from "../model/request.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { requestTitle } from "./selectors.ts";
import { sends } from "./shortcuts.ts";
import { useStore } from "./useStore.ts";

const nameList = new Intl.ListFormat("en", { type: "conjunction" });

/** Message every agent: one message, said to each agent of a request that takes one now. */
export function MessageAll() {
  const [state] = useStore();
  const request = state.messaging ? state.requests[state.messaging.id] : undefined;
  return request ? <Sheet key={request.id} request={request} /> : null;
}

function Sheet({ request }: { request: Request }) {
  const [state, store] = useStore();
  const box = useRef<HTMLFormElement>(null);
  const trap = useDialogFocus(box);
  const [text, setText] = useState("");
  const { busy, failed } = state.messaging!;
  const { gets, not } = messageAll(request, followUpsHere(state.engine), laneFeature(state.engine, "plans2"));
  // After a send that reached only some, another try goes to the ones it missed.
  const to = failed ? gets.filter((lane) => failed.includes(lane.threadId)) : gets;
  const ready = !busy && !!text.trim() && to.length > 0;
  const send = () => { if (ready) void store.messageAll(request.id, text, to.map((lane) => lane.threadId)); };
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget && !text.trim()) store.askMessageAll(null); }}>
      <form ref={box} role="dialog" aria-modal="true" aria-labelledby="message-all-title" aria-describedby="message-all-to"
        onSubmit={(event) => { event.preventDefault(); send(); }}
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); store.askMessageAll(null); } else trap(event); }}
        className={`absolute top-[18vh] left-1/2 -translate-x-1/2 ${DIALOG}`}>
        <p className="truncate text-xs text-fg-tertiary">{requestTitle(request)}</p>
        <h2 id="message-all-title" className={`mt-1 ${SHEET_TITLE}`}>Message every agent</h2>
        <textarea autoFocus rows={4} aria-label="Message" placeholder="What should they all know?" value={text} disabled={busy}
          className={`mt-4 h-auto! w-full resize-none py-1.5 ${FIELD}`} onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => { if (!event.nativeEvent.isComposing && sends(event)) { event.preventDefault(); send(); } }} />
        <div id="message-all-to" className={`mt-2 space-y-1 ${SHEET_TEXT}`}>
          <p>{to.length ? `Goes to ${nameList.format(to.map((lane) => lane.name))} now.` : "No agent takes a message now."}</p>
          {not.map(({ lane, why }) => <p key={lane.id}>{why || `${lane.name} doesn’t get it.`}</p>)}
        </div>
        {failed && !busy && <p role="alert" className="mt-3 text-danger">It didn’t reach {nameList.format(request.lanes.filter((lane) => failed.includes(lane.threadId)).map((lane) => lane.name))}. The others have it.</p>}
        <div className={SHEET_ACTIONS}>
          <Button disabled={busy} onClick={() => store.askMessageAll(null)}>{failed ? "Close" : "Cancel"}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>{busy ? "Sending…" : failed ? "Try again" : `Send to ${to.length}`}</Button>
        </div>
      </form>
    </div>
  );
}
