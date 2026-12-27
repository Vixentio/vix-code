import type { ReactNode } from "react";

import type { Request } from "../model/request.ts";
import { requestTalk } from "../model/requestTalk.ts";
import { SentAttachments } from "./Attachments.tsx";
import { LongMessage } from "./LongMessage.tsx";
import { Markdown } from "./Markdown.tsx";
import { useArrivals } from "./motion.ts";
import { rightPanel } from "./rightPanel.ts";
import { useActions } from "./useStore.ts";
import { Voice } from "./Voice.tsx";

const names = new Intl.ListFormat("en", { type: "conjunction" });
/** Something Vix Code says at a moment (a coordinator's words), beside what the agents answered. */
export interface Said { id: string; at: number; node: ReactNode }

/** The middle of a request several agents work on, in the order it happened: the person's messages, what the agents
 *  answered to them, and Vix Code's words (`said`). How the work goes is one block under it (RunProgress).
 *  `continued`: Vix Code speaks already, so its first lines go under the name above. */
export function RequestTalk({ request, said = [], continued = false }: { request: Request; said?: Said[]; continued?: boolean }) {
  const store = useActions();
  const arrived = useArrivals();
  const all = [...said.map((each) => ({ ...each, kind: "said" as const })), ...requestTalk(request)].sort((a, b) => a.at - b.at);
  // One name over everything Vix Code says between two messages of the person's.
  const turns: (typeof all)[] = [];
  for (const entry of all) {
    const before = turns.at(-1);
    if (before && entry.kind !== "you" && before[0]!.kind !== "you") before.push(entry);
    else turns.push([entry]);
  }
  return <>{turns.map((entries, index) => {
    const first = entries[0]!;
    if (first.kind === "you") return (
      <li key={first.id} className={`message ${arrived(first.id) ? "animate-vx-enter" : ""}`}>
        <Voice you at={first.at}>{first.to && <span className="min-w-0 truncate text-fg-tertiary">to {names.format(first.to)}</span>}</Voice>
        {first.attachments && <SentAttachments items={first.attachments} thread={first.thread} />}
        <LongMessage id={first.id}><p className="selectable talk-words whitespace-pre-wrap">{first.text}</p></LongMessage>
      </li>
    );
    return (
      <li key={first.id} className="message">
        {!(continued && index === 0) && <Voice at={first.at} />}
        <div className="flex flex-col gap-2">
          {entries.map((entry) => (
            <div key={entry.id} className={arrived(entry.id) ? "animate-vx-enter" : undefined}>
              {entry.kind === "said" ? entry.node : entry.kind === "answer" && <>
                <button type="button" title="Open this agent’s work" className="font-semibold hover:underline" onClick={() => rightPanel.openAgent(store, request.id, entry.thread)}>{entry.name}</button>
                <Markdown className="selectable md-talk mt-0.5" text={entry.text} />
              </>}
            </div>
          ))}
        </div>
      </li>
    );
  })}</>;
}
