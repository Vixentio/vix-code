// A lane's side chat (design § 3: "a temporary branch: questions about the work that don't steer it"): a sheet beside
// the lane's words, in place of its output while open. The lane's own agent answers read-only; the answer streams in
// through the safe Markdown components. "Send to the agent" puts the answer in the lane's composer as a draft.

import { Button } from "@vixentio/ui";
import { COMPOSER_BOX, sendClass } from "./Composer.tsx";
import { ArrowUp, CornerDownLeft, MessagesSquare, Square, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { SIDE_NOT_SAVED, SIDE_PLACEHOLDER, SIDE_QUESTION_LIMIT, sideInFlight, type SideExchange } from "../model/laneControls.ts";
import { LiveReply, useReply } from "./LiveReply.tsx";
import { useAppeared } from "./motion.ts";
import { Stream } from "./Events.tsx";
import { fitToWords } from "./messageBox.ts";
import { sends, shortcutText } from "./shortcuts.ts";
import { Words } from "./stream/Words.tsx";
import { useStore } from "./useStore.ts";

export function SideChatSheet({ thread, agent }: { thread: string; agent: string }) {
  const [state, store] = useStore();
  const chat = state.laneControls[thread]?.side;
  const asking = sideInFlight(chat);
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(() => store.lanes.sideDraft(thread));

  useEffect(() => {
    store.lanes.clearSideDraft(thread);
    field.current?.focus();
  }, [store, thread]);
  useLayoutEffect(() => {
    if (field.current) fitToWords(field.current);
  }, [text]);

  if (!chat) return null;
  const ready = !asking && !!text.trim();
  async function send() {
    if (!ready) return;
    if (await store.lanes.ask(thread, text)) setText("");
  }

  return (
    <section className="flex h-full flex-col" aria-label="Side chat"
      onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); store.lanes.closeSide(thread); } }}>
      {/* The pane's strip, as every pane has (40 px, chrome): one tab-shaped title, and closing at the right. Compact:
          in a 700 px window the sheet has the lower half of the lane, so the words get the room. */}
      <header className="flex h-10 shrink-0 items-stretch border-b border-hairline bg-surface-chrome">
        <div className="relative flex items-center gap-2 border-r border-hairline bg-surface-content px-3">
          <MessagesSquare size={14} className="text-fg-secondary" aria-hidden />
          <h3 className="shrink-0 text-[13px] whitespace-nowrap text-fg">Side chat</h3>
          <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-fg" />
        </div>
        <div className="ml-auto flex shrink-0 items-center px-2">
          <button type="button" aria-label="Close side chat" title="Close side chat (Esc)" onClick={() => store.lanes.closeSide(thread)}
            className="flex size-7 items-center justify-center rounded-control text-fg-secondary hover:bg-hover hover:text-fg">
            <X size={14} aria-hidden />
          </button>
        </div>
      </header>
      <Stream>
        <ol className="pb-2 leading-5 wrap-anywhere" aria-live="polite" aria-relevant="additions text">
          {chat.exchanges.length === 0 && (
            <li className="py-2 text-fg-secondary">Ask what {agent} did or why, where something lives, or what a change means. It reads the agent’s copy and changes nothing.</li>
          )}
          {chat.exchanges.map((exchange) => <Exchange key={exchange.id} thread={thread} exchange={exchange} agent={agent} />)}
        </ol>
      </Stream>
      <div className="shrink-0 px-6 pt-1 pb-3">
        <div className={`${COMPOSER_BOX} flex items-end gap-2 py-2 pr-2 pl-4`}>
          <textarea ref={field} rows={1} aria-label="Question about this work" placeholder={SIDE_PLACEHOLDER} maxLength={SIDE_QUESTION_LIMIT}
            value={text} onChange={(event) => setText(event.target.value)}
            className="selectable block max-h-32 min-h-7 min-w-0 flex-1 resize-none bg-transparent py-1 text-[14px] leading-5 outline-none placeholder:text-fg-tertiary"
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (sends(event)) {
                event.preventDefault();
                void send();
              }
            }} />
          <button type="button" aria-label="Ask" title={`Ask (${shortcutText("send")})`} disabled={!ready} onClick={() => void send()}
            className={sendClass(ready)}>
            <ArrowUp size={16} strokeWidth={2.25} aria-hidden />
          </button>
        </div>
        <p className="mt-1.5 flex gap-3 px-1 text-xs text-fg-tertiary">
          <span className="min-w-0 truncate" title={`Doesn’t steer ${agent}. ${SIDE_NOT_SAVED}`}>Doesn’t steer {agent}. {SIDE_NOT_SAVED}</span>
          <span className="ml-auto shrink-0" aria-hidden>Ask {shortcutText("send")}</span>
        </p>
      </div>
    </section>
  );
}

function Exchange({ thread, exchange, agent }: { thread: string; exchange: SideExchange; agent: string }) {
  const [, store] = useStore();
  const writing = !!useReply(exchange.side), fresh = useAppeared(!!exchange.answer);
  const working = exchange.status === "asking" || exchange.status === "answering";
  return (
    <li className="mt-4 first:mt-2">
      <p className="text-xs font-medium text-fg-secondary">You</p>
      <p className="selectable mt-0.5 whitespace-pre-wrap">{exchange.question}</p>
      {exchange.status !== "refused" && (
        <p className="mt-3 text-xs font-medium text-fg-secondary">{agent}</p>
      )}
      {exchange.answer && <Words id={exchange.side ?? exchange.id} text={exchange.answer} fresh={fresh} className="selectable mt-0.5" />}
      {working && <LiveReply of={exchange.side} className="mt-0.5" />}
      {working && (
        <div className="mt-1.5 flex items-center gap-2 text-xs text-fg-secondary" role="status">
          <span>{exchange.answer || writing ? "Answering…" : "Reading the agent’s copy…"}</span>
          <Button variant="plain" size="sm" disabled={!exchange.side} onClick={() => void store.lanes.stopSide(thread)}>
            <Square size={9} fill="currentColor" />Stop
          </Button>
        </div>
      )}
      {exchange.status === "stopped" && <p className="mt-1.5 text-xs text-fg-secondary">Stopped.</p>}
      {exchange.problem && (
        <p className={`mt-1.5 text-xs ${exchange.status === "refused" ? "text-fg-secondary" : "text-warning"}`} role="status">{exchange.problem}</p>
      )}
      {exchange.answer && !working && (
        <Button variant="plain" size="sm" className="mt-1.5 -ml-2" title="Put this answer in the agent’s message box to edit and send"
          onClick={() => store.lanes.sendToAgent(thread, exchange.id)}>
          <CornerDownLeft size={12} />Send to the agent
        </Button>
      )}
    </li>
  );
}
