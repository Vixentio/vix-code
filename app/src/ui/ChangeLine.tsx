import { Button, StatusDot } from "@vixentio/ui";
import { CircleX, ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";

import { together } from "../finishedAppStore.ts";
import { proof as engineProof } from "../ipc.ts";
import { laneFeature } from "../model/engineFeatures.ts";
import { serverControls } from "../model/environment.ts";
import { checksWord, oneChange } from "../model/oneChange.ts";
import { parseProof, type Proof } from "../model/proof.ts";
import { writers } from "../model/publication.ts";
import type { Request } from "../model/request.ts";
import { wrapUp } from "../model/wrapUp.ts";
import { openDevServer } from "./Environment.tsx";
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

/** Vix Code's last words on finished work: what each agent did, when there were several, then Try it and Review. */
export function ChangeLine({ request, onReview }: { request: Request; onReview: () => void }) {
  const [, store] = useStore();
  const change = oneChange(request);
  const parts = change && wrapUp(request);
  const entering = useAppeared(!!change);
  if (!change) return null;
  return (
    <li className={`message ${entering ? "animate-vx-enter" : ""}`}>
      {parts && <>
        <Voice at={request.updatedAt} />
        <p className="talk-words">{parts.length === 2 ? "Both agents are done." : `All ${parts.length} agents are done.`} Here’s what each one did.</p>
        <ul className="mt-3 mb-1 flex flex-col gap-4">
          {parts.map((part) => (
            <li key={part.lane} className="min-w-0">
              <button type="button" title="Open this agent’s work" className="font-semibold hover:underline" onClick={() => rightPanel.openAgent(store, request.id, part.lane)}>{part.name}</button>
              <Markdown className="selectable md-talk mt-0.5 text-fg-secondary" text={part.text} />
            </li>
          ))}
        </ul>
      </>}
      <ChangeActions request={request} onReview={onReview} />
    </li>
  );
}

/** Try it (the finished app in the browser, with everybody's work in it) and Review, at the start of the line. */
export function ChangeActions({ request, onReview }: { request: Request; onReview: () => void }) {
  const [{ environments, apps, engine }, store] = useStore();
  const change = oneChange(request);
  const checks = checksWord(useProofs(request, !!change));
  if (!change) return null;
  const several = together(request) && laneFeature(engine, "finishedApp");
  // One agent's copy is the whole of it; with an older engine, the last agent's has the most.
  const own = writers(request).at(-1)?.threadId;
  const app = several ? apps[request.id] : undefined;
  const id = several ? app?.id : own;
  const env = id ? environments.lanes[id] : undefined;
  const has = request.app || !!env?.configured;
  const { status, open } = env ? serverControls(env) : { status: null, open: false };
  const starting = !!app?.busy || env?.state === "starting";
  const error = app?.error ?? (env?.state === "failed" ? "The app didn’t start." : env?.error);
  return (
    <div className="mt-3 flex min-w-0 flex-col gap-2 first:mt-0">
      <div className="flex flex-wrap items-center gap-2">
        {has && <Button variant="primary" disabled={starting} title={open ? "Open the app in the browser" : "Start the app and open it in the browser"}
          onClick={() => void (several ? store.apps.tryIt(request.id) : own && openDevServer(store, own))}><ExternalLink size={14} aria-hidden />Try it</Button>}
        <Button variant={has ? undefined : "primary"} onClick={onReview}>Review</Button>
        {has && (starting || open) && <span role="status" className="ml-1.5 flex items-center gap-2 text-xs text-fg-secondary">
          {starting ? <StatusDot tone="running" word={several && app?.busy ? "Putting everyone’s work together" : "Starting the app"} /> : status && <StatusDot tone="done" word="The app is running" />}
          {open && !starting && id && <Button size="sm" variant="plain" disabled={env?.busy} onClick={() => void store.environment.stop(id)}>Stop</Button>}
        </span>}
        {checks === "failed" && <span className="ml-1.5 flex items-center gap-1 text-xs text-danger"><CircleX size={12} aria-hidden />A check failed</span>}
      </div>
      {error && !starting && <p role="status" className="text-xs text-danger">{error}</p>}
      {env?.state === "failed" && !starting && !!env.lines?.length && (
        <pre className="selectable max-h-32 overflow-auto rounded-control bg-surface-chrome px-3 py-2 font-mono text-[11px] text-fg-secondary">{env.lines.slice(-8).join("\n")}</pre>
      )}
    </div>
  );
}
