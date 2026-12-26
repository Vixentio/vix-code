import { Button, StatusDot } from "@vixentio/ui";
import { ChevronRight, CircleX, ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";

import { proof as engineProof } from "../ipc.ts";
import { laneFeature } from "../model/engineFeatures.ts";
import { serverControls, whyItFailed } from "../model/environment.ts";
import { finishOf, isOver, making, passSays, report, together } from "../model/finish.ts";
import { checksWord, oneChange } from "../model/oneChange.ts";
import { parseProof, type Proof } from "../model/proof.ts";
import { writers } from "../model/publication.ts";
import { summariseRequest, type Request } from "../model/request.ts";
import { wrapUp } from "../model/wrapUp.ts";
import { tryAgentsApp } from "./Environment.tsx";
import { Markdown } from "./Markdown.tsx";
import { useAppeared } from "./motion.ts";
import { rightPanel } from "./rightPanel.ts";
import { useStore } from "./useStore.ts";
import { Voice } from "./Voice.tsx";

/** What each agent's checks and pictures say of the finished change, read once it's finished. An engine that keeps no checks says nothing. */
export function useProofs(request: Request, finished: boolean): (Proof | null)[] {
  const [state] = useStore();
  const agents = finished && laneFeature(state.engine, "proof") ? writers(request) : [];
  const of = agents.map(({ thread, threadId }) => [threadId, thread?.task?.state, thread?.task?.added, thread?.task?.removed].join(":")).join(" ");
  const [read, setRead] = useState<{ of: string; proofs: (Proof | null)[] }>({ of: "", proofs: [] });
  useEffect(() => {
    if (!of) return;
    let now = true;
    void Promise.all(agents.map((lane) => engineProof.read(lane.threadId).then(parseProof, () => null)))
      .then((proofs) => { if (now) setRead({ of, proofs }); });
    return () => { now = false; };
  }, [of]);
  return read.of === of ? read.proofs : [];
}

/** Vix Code's last words on finished work several agents did: what is true of it, in a sentence or two, then Try it and
 *  Review. What each agent said is one press away. With one agent, its own last message says it. */
export function ChangeLine({ request, onReview }: { request: Request; onReview: () => void }) {
  const [, store] = useStore();
  const [open, setOpen] = useState(false);
  const change = oneChange(request);
  // While the work is put together and checked, its progress says so (RunProgress).
  const shown = !!change && !making(request.finish);
  const parts = shown ? wrapUp(request) : null;
  const entering = useAppeared(shown);
  if (!shown) return null;
  const said = parts && report(request);
  // Whole: a question for the person comes last in it.
  const pass = said?.passWords ? passSays(request) : undefined;
  return (
    <li className={`message ${entering ? "animate-vx-enter" : ""}`}>
      {said && <>
        <Voice at={request.updatedAt} />
        <p className="talk-words"><strong className="font-semibold">{said.lead}</strong> {said.words}</p>
        {pass && <Markdown className="selectable md-talk mt-2 text-fg-secondary" text={pass} />}
      </>}
      <ChangeActions request={request} onReview={onReview} />
      {parts && <>
        <button type="button" className="mt-3 -ml-1 flex items-center gap-1 rounded-row px-1 text-xs text-fg-secondary hover:text-fg" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronRight size={14} aria-hidden className={`transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />What each agent did
        </button>
        {open && <ul className="mt-2 mb-1 flex flex-col gap-4 pl-5 animate-vx-fade">
          {parts.filter(({ lane }) => !pass || lane !== request.finish?.by).map((part) => (
            <li key={part.lane} className="min-w-0">
              <button type="button" title="Open this agent’s work" className="font-semibold hover:underline" onClick={() => rightPanel.openAgent(store, request.id, part.lane)}>{part.name}</button>
              <Markdown className="selectable md-talk mt-0.5 text-fg-secondary" text={part.text} />
            </li>
          ))}
        </ul>}
      </>}
    </li>
  );
}

/** Try it (the finished app in the browser, with everybody's work in it) and Review, at the start of the line. */
export function ChangeActions({ request, onReview }: { request: Request; onReview: () => void }) {
  const [{ environments, engine }, store] = useStore();
  const change = oneChange(request);
  const several = together(request) && laneFeature(engine, "finishedApp");
  const finish = several ? finishOf(request) : undefined;
  const proofs = useProofs(request, !!change && !several);
  const checks = checksWord(proofs);
  if (!change) return null;
  // One agent's copy is the whole of it; with an older engine, the last agent's has the most.
  const own = writers(request).at(-1)?.threadId;
  const id = several ? finish?.app : own;
  const env = id ? environments.lanes[id] : undefined;
  const stuck = finish?.phase === "needsYou" || finish?.phase === "failed";
  // One that couldn't be put together, or has nothing to start, isn't offered; nor is one made for work that is out or put away.
  const over = several && isOver(request);
  const has = several ? !over && (stuck ? !!finish.started : finish?.server !== false) : request.app || !!env?.configured || proofs.some((proof) => proof?.app);
  const { status, open } = env ? serverControls(env) : { status: null, open: false };
  const starting = making(finish) || env?.state === "starting";
  // Its whole log is in the dev server's line over the conversation.
  const error = env?.state === "failed" && !finish ? ["The app didn’t start.", whyItFailed(env.lines)].filter(Boolean).join(" ") : env?.error;
  return (
    <div className="mt-3 flex min-w-0 flex-col gap-2 first:mt-0">
      <div className="flex flex-wrap items-center gap-2">
        {stuck && !over && <Button variant="primary" onClick={() => void store.apps.again(request.id)}>Try again</Button>}
        {has && <Button variant={stuck ? undefined : "primary"} disabled={starting} title={open ? "Open the app in the browser" : "Start the app and open it in the browser"}
          onClick={() => void (several ? store.apps.tryIt(request.id) : own && tryAgentsApp(store, own))}><ExternalLink size={14} aria-hidden />Try it</Button>}
        <Button variant={has || stuck ? undefined : "primary"} onClick={onReview}>Review</Button>
        {(starting || (has && open)) && <span role="status" className="ml-1.5 flex items-center gap-2 text-xs text-fg-secondary">
          {starting ? <StatusDot tone="running" word={making(finish) ? summariseRequest(request).detail : "Starting the app"} /> : status && <StatusDot tone="done" word="The app is running" />}
          {open && !starting && id && <Button size="sm" variant="plain" disabled={env?.busy} onClick={() => void store.environment.stop(id)}>Stop</Button>}
        </span>}
        {checks === "failed" && <span className="ml-1.5 flex items-center gap-1 text-xs text-danger"><CircleX size={12} aria-hidden />A check failed</span>}
        {(checks === "passed" || checks === "notRun") && <span className="ml-1.5 text-xs text-fg-secondary">{checks === "passed" ? "Checks passed" : "Checks not run"}</span>}
      </div>
      {error && !starting && <p role="status" className="selectable text-xs wrap-anywhere text-danger">{error}</p>}
    </div>
  );
}
