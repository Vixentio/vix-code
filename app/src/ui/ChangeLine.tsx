import { Button, StatusDot } from "@vixentio/ui";
import { CircleX, ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";

import { proof as engineProof } from "../ipc.ts";
import { foldsFor } from "../model/answer.ts";
import { laneFeature } from "../model/engineFeatures.ts";
import { serverControls, whyItFailed } from "../model/environment.ts";
import { exchangeAt } from "../model/exchange.ts";
import { finishOf, heldByReview, isOver, making, passSays, report, together } from "../model/finish.ts";
import { checksWord, oneChange } from "../model/oneChange.ts";
import { parseProof, type Proof } from "../model/proof.ts";
import { writers } from "../model/publication.ts";
import { summariseRequest, type Request } from "../model/request.ts";
import { ownProof } from "../model/turnWork.ts";
import { wrapUp } from "../model/wrapUp.ts";
import { COPYABLE, CopyMessage } from "./CopyMessage.tsx";
import { tryAgentsApp } from "./Environment.tsx";
import { AgentParts } from "./AgentParts.tsx";
import { Answer, Fold } from "./Answer.tsx";
import { useAppeared } from "./motion.ts";
import { useActions, useStoreValue } from "./useStore.ts";
import { Voice } from "./Voice.tsx";

/** What each agent's checks and pictures say of the finished change, read once it's finished. An engine that keeps no checks says nothing. */
export function useProofs(request: Request, finished: boolean): (Proof | null)[] {
  const engine = useStoreValue((state) => state.engine);
  const agents = finished && laneFeature(engine, "proof") ? writers(request) : [];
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

/** Vix Code's last words on an exchange, as ChangeLine shows them. */
export function lastSaid(request: Request, view: Request, index: number): string {
  const past = request.exchanges?.[index];
  const said = past && !view.finish?.quiet ? past.said : (past || !!oneChange(request)) && !making(view.finish) && wrapUp(view) ? report(view) : undefined;
  return said?.lead ? `${said.lead} ${said.words}` : "";
}

/** Vix Code's last words on finished work several agents did: what is true of it, in a sentence or two, then Try it and
 *  Review. What each agent said is one press away. With one agent, its own last message says it. `view`: the message it is
 *  about, in the request's shape; of an earlier one (`past`) the words stay as they were `said` then. `onReview`: only under
 *  the last one that changed something. `waits`: while the person's newest message is worked on, its buttons keep their place
 *  and wait for it. */
export function ChangeLine({ request, view, past, said: before, onReview, waits = false, row }: {
  request: Request; view: Request; past: boolean; said?: { lead: string; words: string }; onReview?: (() => void) | null; waits?: boolean; row?: string;
}) {
  const [open, setOpen] = useState(false);
  // While the work is put together and checked, its progress says so (RunProgress).
  const done = past || (!!oneChange(request) && !making(request.finish));
  const parts = done ? wrapUp(view) : null;
  const whole = parts && report(view);
  // Its checks can go on after a later message that changed nothing: then they say how it ended.
  const said = !past ? whole : !before?.lead ? null : !view.finish?.quiet ? before : making(view.finish) ? null : whole;
  const shown = !!said || (done && (!!onReview || waits));
  const entering = useAppeared(shown);
  if (!shown) return null;
  // Whole: a question for the person comes last in it.
  // Of an earlier message it is one press away, with what the others said.
  const pass = !past && whole?.passWords ? passSays(view) : undefined;
  return (
    <li className={`message ${entering ? "animate-vx-enter" : ""}`} data-key={row}>
      {said && <div className={COPYABLE}>
        <Voice at={view.updatedAt} />
        <p className="selectable talk-words whitespace-pre-line"><strong className="font-semibold">{said.lead}</strong> {said.words}</p>
        {pass && <div className="mt-2"><Answer id={`${view.id}:pass`} text={pass} folds={foldsFor(view.instruction, true)} className="selectable md-talk text-fg-secondary" /></div>}
        <CopyMessage text={[`${said.lead} ${said.words}`, pass].filter(Boolean).join("\n\n")} always={!past} />
      </div>}
      {(waits || onReview) && <div aria-live="off" data-find-skip="" className={said ? "mt-3" : undefined}>{waits ? (
        <div className="flex gap-2" title="Vix Code is working on your newest message">
          {(!!request.candidate || !!request.app) && <Button disabled><ExternalLink size={14} aria-hidden />Try it</Button>}
          <Button disabled>Review</Button>
        </div>
      ) : <ChangeActions request={request} onReview={onReview!} />}</div>}
      {said && !!parts?.length && <div aria-live="off" data-find-skip="">
        <Fold label="What each agent did" open={open} toggle={() => setOpen(!open)} className="mt-3">
          <AgentParts request={request.id} parts={parts.filter(({ lane }) => !pass || lane !== view.finish?.by)} />
        </Fold>
      </div>}
    </li>
  );
}

/** Try it (the finished app in the browser, with everybody's work in it) and Review, at the start of the line. */
export function ChangeActions({ request, onReview }: { request: Request; onReview: () => void }) {
  const store = useActions(), environments = useStoreValue((state) => state.environments), engine = useStoreValue((state) => state.engine);
  const change = oneChange(request);
  const several = together(request) && laneFeature(engine, "finishedApp");
  const finish = several ? finishOf(request) : undefined;
  const proofs = useProofs(request, !!change && !several);
  const checks = checksWord(proofs);
  if (!change) return null;
  // One agent's own steps say what it tried, as far as they are all here.
  const alone = !several && writers(request).length === 1 ? writers(request)[0]!.thread : undefined, shows = alone && ownProof(alone.items);
  // One agent's copy is the whole of it; with an older engine, the last agent's has the most.
  const own = writers(request).at(-1)?.threadId;
  const id = several ? finish?.app : own;
  const env = id ? environments.lanes[id] : undefined;
  // What a review found is decided where it is listed: the checks have nothing to try again.
  const stuck = (finish?.phase === "needsYou" && !heldByReview(exchangeAt(request))) || finish?.phase === "failed";
  // One that couldn't be put together, or has nothing to start, isn't offered; nor is one made for work that is out or put away.
  const over = several && isOver(request);
  const has = several ? !over && (stuck ? !!finish.started : finish?.server !== false) : request.app || !!env?.configured || proofs.some((proof) => proof?.app);
  const { status, open } = env ? serverControls(env) : { status: null, open: false };
  const starting = making(finish) || env?.state === "starting";
  const failed = checks === "failed" ? "A check failed" : !checks && shows?.tests === false ? "Tests failed" : "";
  const notes = [checks === "passed" ? "Checks passed" : checks === "notRun" ? "Checks not run" : !checks && shows?.tests ? "Tests passed" : "",
    has && !open && !starting && shows && !shows.opened && !alone?.earlier ? "Not opened in the browser" : ""].filter(Boolean);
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
        {failed && <span className="ml-1.5 flex items-center gap-1 text-xs text-danger"><CircleX size={12} aria-hidden />{failed}</span>}
        {notes.length > 0 && <span className="ml-1.5 text-xs text-fg-secondary">{notes.join(" · ")}</span>}
      </div>
      {error && !starting && <p role="status" className="selectable text-xs wrap-anywhere text-danger">{error}</p>}
    </div>
  );
}
