// What is going to happen, in the planner's own words: written before it answers, kept above the plan after. A planner that
// says nothing (Vixentio's own) leaves the plan to say what comes first (model/plan.ts `planReason`).

import { useId, useSyncExternalStore, type ReactNode } from "react";

import type { Request } from "../model/request.ts";
import { replies } from "../model/replies.ts";
import { COPYABLE, CopyMessage } from "./CopyMessage.tsx";
import { LiveReply } from "./LiveReply.tsx";
import { useAppeared } from "./motion.ts";
import { useReveal } from "./stream/reveal.ts";
import { Words } from "./stream/Words.tsx";
import { Thinking } from "./Thinking.tsx";
import { thinkingOf } from "./thinkingKind.ts";

/** `trailing`: what stands on the line while it thinks (Cancel). `past`: of an earlier message only its words are left. */
export function PlanThinking({ request, trailing, past = false }: { request: Request; trailing?: ReactNode; past?: boolean }) {
  const run = request.herePlan;
  const writing = useSyncExternalStore(replies.subscribe, () => !!replies.of(run?.id));
  const fresh = useAppeared(!!run?.words);
  const thinking = !request.proposal;
  if (!thinking && !run?.words) return null;
  return (
    <div className="flex flex-col items-start gap-2.5">
      {run?.words && <div className={`w-full ${COPYABLE}`}><Words id={run.id} text={run.words} fresh={fresh} /><CopyMessage text={run.words} /></div>}
      <LiveReply of={run?.id} />
      {thinking ? <Thinking {...thinkingOf(request, writing)} trailing={trailing} />
        : !past && !!run?.seconds && <p className="text-xs text-fg-tertiary" data-find-skip="">Thought for {run.seconds}s</p>}
    </div>
  );
}

/** Words Vix Code has whole, as they are: shown in a moment when they `arrived` while the request is open. */
export function Said({ text, arrived }: { text: string; arrived: boolean }) {
  const { area, shown, busy, enters } = useReveal<HTMLParagraphElement>({ id: useId(), text, fresh: arrived });
  return <div className={COPYABLE}><p ref={area} aria-busy={busy || undefined} className={`selectable talk-words ${enters ? "animate-vx-fade" : ""}`}>{shown}</p><CopyMessage text={text} /></div>;
}
