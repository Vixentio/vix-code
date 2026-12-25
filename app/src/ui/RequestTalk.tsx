import { StateGlyph } from "@vixentio/ui";
import type { ReactNode } from "react";

import type { Request } from "../model/request.ts";
import { requestTalk, type TalkEntry } from "../model/requestTalk.ts";
import { SentAttachments } from "./Attachments.tsx";
import { useArrivals } from "./motion.ts";
import { rightPanel } from "./rightPanel.ts";
import { useStore } from "./useStore.ts";
import { Voice } from "./Voice.tsx";

const names = new Intl.ListFormat("en", { type: "conjunction" });
type News = Exclude<TalkEntry, { kind: "you" }>;
/** Something Vix Code says at a moment (a coordinator's words), beside what the agents did. */
export interface Said { id: string; at: number; node: ReactNode }

/** The middle of a request several agents work on, in the order it happened: the person's messages, Vix Code's words
 *  (`said`), and when agents started and finished, a line each. An agent's line opens it on the right.
 *  `continued`: Vix Code speaks already, so its first lines go under the name above. `brief`: what each agent did is told
 *  under them (ChangeLine), so its line only says that it finished. */
export function RequestTalk({ request, said = [], continued = false, brief = false }: { request: Request; said?: Said[]; continued?: boolean; brief?: boolean }) {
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
        <p className="selectable talk-words whitespace-pre-wrap">{first.text}</p>
      </li>
    );
    return (
      <li key={first.id} className="message">
        {!(continued && index === 0) && <Voice at={first.at} />}
        <div className="flex flex-col gap-1">
          {entries.map((entry) => (
            <div key={entry.id} className={arrived(entry.id) ? "animate-vx-enter" : undefined}>
              {entry.kind === "said" ? entry.node : entry.kind !== "you" && <NewsLine request={request} news={brief && entry.kind === "finished" ? { ...entry, words: "" } : entry} />}
            </div>
          ))}
        </div>
      </li>
    );
  })}</>;
}

const LINE = "flex min-h-6 w-full min-w-0 items-center gap-2 text-left text-fg-secondary";
const ENDED = { finished: { word: "finished", glyph: "review" }, failed: { word: "failed", glyph: "failed" }, stopped: { word: "stopped", glyph: "paused" } } as const;

function NewsLine({ request, news }: { request: Request; news: News }) {
  const [, store] = useStore();
  if (news.kind === "started") return <p className={LINE}><span className="min-w-0">Started {names.format(news.agents.map(({ name }) => name))}</span></p>;
  const { word, glyph } = ENDED[news.kind];
  return (
    <button type="button" title={news.words || undefined} onClick={() => rightPanel.openAgent(store, request.id, news.thread)}
      className={`${LINE} -mx-1.5 w-[calc(100%+0.75rem)] rounded-row px-1.5 hover:bg-hover`}>
      <StateGlyph kind={glyph} />
      <span className="min-w-0 truncate"><strong className="font-semibold text-fg">{news.name}</strong> <span className={news.kind === "failed" ? "text-danger" : ""}>{word}</span>{news.words && `: ${news.words}`}</span>
    </button>
  );
}
