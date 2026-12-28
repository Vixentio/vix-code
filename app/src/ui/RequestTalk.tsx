import { useState, type ReactNode } from "react";

import { foldsFor } from "../model/answer.ts";
import { isPassedOn, type Aside } from "../model/asides.ts";
import type { Request } from "../model/request.ts";
import { passedTo, requestTalk, standing, toKnow, type Heard } from "../model/requestTalk.ts";
import { opening } from "../model/wrapUp.ts";
import { AgentName, AgentParts } from "./AgentParts.tsx";
import { Answer, Fold } from "./Answer.tsx";
import { AsideAnswer } from "./Asides.tsx";
import { SentAttachments } from "./Attachments.tsx";
import { COPYABLE, CopyMessage } from "./CopyMessage.tsx";
import { LongMessage } from "./LongMessage.tsx";
import { useAppeared, useArrivals } from "./motion.ts";
import { Tries } from "./RunProgress.tsx";
import { Voice } from "./Voice.tsx";

const names = new Intl.ListFormat("en", { type: "conjunction" });
/** Something Vix Code says at a moment (a coordinator's words), beside what the agents answered. */
export interface Said { id: string; at: number; node: ReactNode }

/** What came of one message at those who got it: how it gets on in one line that changes in place, what the person has to
 *  know, and what each was asked and answered one press away. The answer of a single one stands there itself. */
function HeardBy({ id, request, heard, own, message, together }: { id: string; request: string; heard: readonly Heard[]; own?: boolean; message: string; together?: readonly string[] }) {
  const [open, setOpen] = useState(false);
  const one = heard.length === 1 && heard[0]!.answer ? heard[0]! : null, fresh = useAppeared(!!one);
  const line = own || one ? "" : standing(heard);
  const know = one ? [] : heard.flatMap((each) => { const lines = toKnow(each); return lines.length ? [{ ...each, lines }] : []; });
  const parts = heard.filter(({ asked, answer }) => asked || answer);
  return <div className="flex flex-col gap-2 empty:hidden">
    {line && <p className="selectable talk-words text-fg-secondary" aria-live="off">{line}</p>}
    {one && <div className={COPYABLE}>
      <AgentName request={request} lane={one.thread} name={one.name} />
      <div className="mt-0.5"><Answer id={`${id}:${one.thread}`} text={one.answer} folds={foldsFor(message, one.changed)} fresh={fresh} /></div>
      <CopyMessage text={one.answer} />
    </div>}
    {know.map(({ thread, name, lines }) => <p key={thread} className="selectable talk-words"><AgentName request={request} lane={thread} name={name} /> {lines.join(" ")}</p>)}
    {!own && heard.length > 1 && parts.length > 0 && <Fold label={parts.some(({ asked }) => asked) ? "What each agent was asked" : "What each agent answered"} open={open} toggle={() => setOpen(!open)} className="">
      <AgentParts request={request} parts={parts.map(({ thread, name, asked, answer }) => ({ lane: thread, name, asked, text: opening(answer), whole: answer }))} />
      {!!together?.length && <div className="pl-5 text-xs text-fg-secondary"><Tries tries={together} /></div>}
    </Fold>}
  </div>;
}

/** The middle of a request several agents work on, in the order it happened: the person's messages, what the agents
 *  answered to them, and Vix Code's words (`said`). How the work goes is one block under it (RunProgress).
 *  `continued`: Vix Code speaks already, so its first lines go under the name above. `asides`: what the person asked beside
 *  the work, each with its answer right under it. */
export function RequestTalk({ request, said = [], continued = false, asides = [] }: { request: Request; said?: Said[]; continued?: boolean; asides?: readonly Aside[] }) {
  const arrived = useArrivals();
  const beside = asides.flatMap((aside) => {
    // Its pictures are kept with one who got them.
    const thread = aside.to?.find(({ state }) => state !== "missed")?.thread;
    return [
      { id: aside.id, at: aside.at, kind: "you" as const, text: aside.question, to: null, thread: thread ?? "", ...(thread && aside.attachments ? { attachments: aside.attachments } : {}) },
      { id: `${aside.id}:answer`, at: aside.at, kind: "said" as const, node: <div className="flex flex-col gap-2">
        <AsideAnswer aside={aside} />
        {isPassedOn(aside) && <HeardBy id={aside.id} request={request.id} heard={passedTo(request, aside)} message={aside.question} together={aside.together} />}
      </div> },
    ];
  });
  const all = [...said.map((each) => ({ ...each, kind: "said" as const })), ...requestTalk(request), ...beside].sort((a, b) => a.at - b.at);
  // The person's words by their message, for what came of them.
  const asked = new Map(all.flatMap((entry) => (entry.kind === "you" ? [[entry.id, entry.text]] : [])));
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
      <li key={first.id} className={`message ${COPYABLE} ${arrived(first.id) ? "animate-vx-enter" : ""}`}>
        <Voice you at={first.at}>{first.to && <span className="min-w-0 truncate text-fg-tertiary">to {names.format(first.to)}</span>}</Voice>
        {"attachments" in first && first.attachments && <SentAttachments items={first.attachments} thread={first.thread} />}
        <LongMessage id={first.id}><p className="selectable talk-words whitespace-pre-wrap">{first.text}</p></LongMessage>
        <CopyMessage text={first.text} />
      </li>
    );
    return (
      <li key={first.id} className="message">
        {!(continued && index === 0) && <Voice at={first.at} />}
        <div className="flex flex-col gap-2">
          {entries.map((entry) => (
            <div key={entry.id} className={`${entry.kind === "answer" ? COPYABLE : ""} ${arrived(entry.id) ? "animate-vx-enter" : ""}`}>
              {entry.kind === "said" ? entry.node : entry.kind === "heard" ? <HeardBy id={entry.id} request={request.id} heard={entry.heard} own={entry.own} message={asked.get(entry.id.replace(/:heard$/, "")) ?? request.instruction} /> : entry.kind === "answer" && <>
                {entry.name && <AgentName request={request.id} lane={entry.thread} name={entry.name} />}
                <div className={entry.name ? "mt-0.5" : undefined}><Answer id={entry.id} text={entry.text} folds={entry.whole ? "nothing" : entry.folds} fresh={arrived(entry.id)} /></div>
                <CopyMessage text={entry.whole ?? entry.text} />
              </>}
            </div>
          ))}
        </div>
      </li>
    );
  })}</>;
}
