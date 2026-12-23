import { Button, FIELD, OBJECT, StatusDot } from "@vixentio/ui";
import { ChevronRight, Folder, X } from "lucide-react";
import type { ReactNode } from "react";

import { namesOthers, PART_TITLE, PART_WORDS, partsReady, type AcrossPlan } from "../model/acrossPlan.ts";
import { named } from "../model/across.ts";
import { agentName, DEFAULT_AGENT } from "../model/agents.ts";
import { newAgentsBlocked } from "../model/engineHealth.ts";
import { matchedTeam, summariseRequest, type Request } from "../model/request.ts";
import { MODES } from "../model/words.ts";
import { AgentMark } from "./AgentMarks.tsx";
import { MessageTime } from "./Events.tsx";
import { Markdown } from "./Markdown.tsx";
import { useAppeared } from "./motion.ts";
import { PlanCost, PlanHeading, useActionKeys } from "./RequestPlan.tsx";
import { requestTitle } from "./selectors.ts";
import { useStore } from "./useStore.ts";

const WELL = "w-full resize-y rounded-control border border-hairline bg-surface-content px-2 py-1.5 text-[13px] leading-5 text-fg outline-none placeholder:text-fg-tertiary focus:border-control";

function PartProject({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-xs text-fg-secondary">
      <Folder size={13} aria-hidden className="shrink-0 text-fg-tertiary" />
      <strong className="truncate text-[13px] font-medium text-fg">{name}</strong>
      {children}
    </div>
  );
}

/** One plan across repositories (model/acrossPlan.ts): made while the person waits, then its parts to read, edit and
 *  approve. A part's words are exactly what its agent gets, so they are the fields themselves. Once approved, each part
 *  leads to the request it started. */
export function AcrossPlanView({ request, plan }: { request: Request; plan: AcrossPlan }) {
  const [state, store] = useStore();
  const { id, phase } = request;
  const actions = useActionKeys(phase === "awaitingApproval");
  const arrived = useAppeared(phase === "awaitingApproval");
  const blocked = newAgentsBlocked(state.engine);
  const ready = state.engine.state === "ready" && !blocked;
  const names = named(plan.projects.map(({ name }) => name));
  const cost = <PlanCost request={request} />;

  if (phase === "cancelled") return <li className="message text-fg-secondary">Plan cancelled.</li>;
  if (phase === "failed") return (
    <li className="message">
      <p role="status" className="selectable text-fg-secondary">{request.planError?.message}</p>
      <Button variant="primary" className="mt-3" disabled={!ready} onClick={() => void store.acrossPlans.retry(id)}>Try again</Button>
    </li>
  );
  return (
    <li className="message">
      <p className="mb-1.5 flex items-center gap-1.5 text-xs text-fg-secondary"><AgentMark />Claude · plans
        {request.proposalAt !== undefined && <span className="sr-only"><MessageTime at={request.proposalAt} /></span>}</p>
      {phase === "planning" ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="text-fg-secondary">
            Reading {names}…{plan.reads > 0 && <span className="text-fg-tertiary tabular-nums"> {plan.reads} {plan.reads === 1 ? "read" : "reads"}</span>}
          </p>
          <Button variant="plain" onClick={() => store.cancelRequest(id)}>Cancel</Button>
        </div>
      ) : phase === "active" ? (
        <>
          {plan.summary && <Markdown className="selectable md-talk" text={plan.summary} />}
          <PlanHeading title="Plan" count={`${plan.parts.length} ${plan.parts.length === 1 ? "part" : "parts"} started`}>{cost}</PlanHeading>
          <ol className={`${OBJECT} mt-1 divide-y divide-hairline px-4`} aria-label="Parts of the plan">
            {plan.parts.map((part) => {
              const started = part.request ? state.requests[part.request] : undefined;
              const now = started && summariseRequest(started).state;
              return (
                <li key={part.project} aria-label={`The part in ${plan.projects.find((each) => each.id === part.project)!.name}`} className="py-3">
                  <PartProject name={plan.projects.find((each) => each.id === part.project)!.name}>
                    {now ? <span className="ml-auto shrink-0"><StatusDot tone={now.tone} word={now.word} /></span> : <span className="ml-auto shrink-0 text-fg-tertiary">Removed</span>}
                  </PartProject>
                  {started ? <button type="button" onClick={() => store.show({ kind: "thread", id: started.id })}
                    className="mt-1.5 block max-w-full truncate text-left font-medium text-fg hover:underline">{requestTitle(started)}</button>
                    : <p className="mt-1.5 truncate font-medium text-fg-secondary">{part.title}</p>}
                  <details className="group mt-1 text-xs text-fg-secondary">
                    <summary className="flex w-fit items-center gap-1 rounded-row hover:text-fg"><ChevronRight aria-hidden size={12} className="group-open:rotate-90" />What its agent was asked</summary>
                    <p className="selectable mt-1.5 text-[13px] leading-5 whitespace-pre-wrap">{part.words}</p>
                  </details>
                </li>
              );
            })}
          </ol>
        </>
      ) : (
        <div className={arrived ? "animate-vx-enter" : undefined}>
          {plan.summary && <Markdown className="selectable md-talk" text={plan.summary} />}
          <PlanHeading title="Plan" count={`${plan.parts.length} ${plan.parts.length === 1 ? "part" : "parts"}`}>
            {cost}
          </PlanHeading>
          <div className={`${OBJECT} mt-1 px-4 pb-3`}>
            <ol className="divide-y divide-hairline" aria-label="Parts of the plan">
              {plan.parts.map((part) => {
                const project = plan.projects.find((each) => each.id === part.project)!;
                const others = namesOthers(part, plan.projects);
                const team = state.account?.signedIn && !state.localOnly && state.shareRequests[part.project] !== false ? matchedTeam(part.project, state.teamProjects) : undefined;
                return (
                  <li key={part.project} aria-label={`The part in ${project.name}`} className="py-3">
                    <PartProject name={project.name}>
                      <span className="ml-auto shrink-0">{agentName(request.agent ?? DEFAULT_AGENT, state.agents)} · {MODES.find((mode) => mode.id === project.mode)?.word}{team && ` · Shared with ${team.teamTitle}`}</span>
                      {plan.parts.length > 1 && (
                        <button type="button" aria-label={`Remove the part in ${project.name}`} title="Leave this project out" onClick={() => store.acrossPlans.drop(id, part.project)}
                          className="grid size-5 shrink-0 place-items-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg"><X size={12} aria-hidden /></button>
                      )}
                    </PartProject>
                    <input type="text" value={part.title} maxLength={PART_TITLE} aria-label={`Title of the part in ${project.name}`} placeholder="What this part does"
                      onChange={(event) => store.acrossPlans.edit(id, part.project, { title: event.target.value })} className={`${FIELD} mt-2 w-full font-medium`} />
                    <textarea value={part.words} rows={Math.min(14, Math.max(4, Math.ceil(part.words.length / 90) + part.words.split("\n").length))} maxLength={PART_WORDS}
                      aria-label={`What the agent in ${project.name} is asked`} placeholder="What to do in this project"
                      onChange={(event) => store.acrossPlans.edit(id, part.project, { words: event.target.value })} className={`${WELL} mt-1.5`} />
                    {others.length > 0 && <p role="status" className="mt-1.5 text-xs leading-[18px] text-warning">
                      This part names {named(others)}. What it says can end up in {project.name}’s branch name, commits and pull request.
                    </p>}
                  </li>
                );
              })}
            </ol>
            <p className="border-t border-hairline pt-3 text-xs leading-[18px] text-fg-tertiary">
              Each agent gets only its own part’s title and words, and works in a copy of its own project. The parts start together, here on this computer.
              {" "}The title names the part’s branch and pull request.
            </p>
            {plan.problem && <p role="alert" className="mt-2 text-xs text-danger">{plan.problem}</p>}
            {blocked && <p role="status" className="mt-2 text-xs text-fg-secondary">{blocked}</p>}
            <div ref={actions} className="mt-3 flex flex-wrap justify-end gap-2">
              <Button variant="plain" onClick={() => store.cancelRequest(id)}>Cancel</Button>
              <Button data-key="a" data-command="approve-plan" variant="primary" disabled={!ready || !partsReady(plan)} onClick={() => void store.approveRequest(id)}>Approve <kbd>A</kbd></Button>
            </div>
          </div>
        </div>
      )}
    </li>
  );
}
