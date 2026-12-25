// How a request came to be one agent's or several's, in its planner's own words: written as it thinks, kept above the plan
// after. A planner that says nothing (Vixentio's own) leaves the plan to say why (model/plan.ts `planReason`).

import { ThinkingLoader } from "@vixentio/ui/affect/thinking-loader-clean";
import { useSyncExternalStore } from "react";

import type { Request } from "../model/request.ts";
import { replies } from "../model/replies.ts";
import { LiveReply } from "./LiveReply.tsx";
import { Markdown } from "./Markdown.tsx";

const PHASES = ["Reading your request", "Looking through the project", "Deciding who does what"];
const CLOUD = ["Reading the repository in the cloud"];

export function PlanThinking({ request }: { request: Request }) {
  const run = request.herePlan;
  const writing = useSyncExternalStore(replies.subscribe, () => !!replies.of(run?.id));
  const thinking = !request.proposal;
  if (!thinking && !run?.words) return null;
  const phase = run?.words || writing ? 2 : run?.reads ? 1 : 0;
  return (
    <div className="flex flex-col items-start gap-2.5">
      {run?.words && <Markdown className="selectable md-talk" text={run.words} />}
      <LiveReply of={run?.id} />
      {(thinking || run?.seconds) && (
        <ThinkingLoader size="sm" variant="plain" className="vx-thinking" phases={request.cloud ? CLOUD : PHASES} phase={request.cloud ? 0 : phase}
          done={!thinking} doneLabel={`Thought for ${run?.seconds ?? 1}s`} />
      )}
    </div>
  );
}

/** Words Vix Code has whole, said a word at a time when they `arrived` while the request is open. */
export function Said({ text, arrived }: { text: string; arrived: boolean }) {
  if (!arrived) return <p className="selectable">{text}</p>;
  return <p className="selectable">{text.split(/(\s+)/).map((word, index) => (
    /\s/.test(word) ? word : <span key={index} className="animate-vx-word" style={{ animationDelay: `${Math.min(index * 14, 900)}ms` }}>{word}</span>
  ))}</p>;
}
