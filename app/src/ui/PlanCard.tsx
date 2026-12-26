import { Button, FIELD, StateGlyph } from "@vixentio/ui";
import { useId, useState } from "react";

import { oneAgent } from "../model/coordinator.ts";
import { laneFeature } from "../model/engineFeatures.ts";
import { newAgentsBlocked } from "../model/engineHealth.ts";
import type { Lane, Request } from "../model/request.ts";
import type { Plan } from "../model/thread.ts";
import { docked, PlaceLine, type Place } from "./Dock.tsx";
import { InlineMarkdown } from "./Markdown.tsx";
import { useActionKeys, WholePlan } from "./RequestPlan.tsx";
import { useStore } from "./useStore.ts";

export type PlanAnswer = { question: string; answer: string };

/** A long plan starts with this many steps, one line each. */
const FIRST = 5;
const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
/** Nothing to fold: all of it is read at a glance. */
const small = ({ changes, goals, notes, checks }: Plan) => changes.length <= FIRST && goals.length + notes.length + checks.length <= 4;
const sizeOf = ({ changes, questions }: Plan) => [
  changes.length && count(changes.length, "step"), count(new Set(changes.flatMap(({ files }) => files)).size, "file"), questions.length && count(questions.length, "question"),
].filter((part) => part && part !== "0 files").join(", ");

/** What the person wrote to the plan's questions; one left empty isn't an answer. */
export const answered = (questions: readonly string[], typed: readonly (string | undefined)[]): PlanAnswer[] =>
  questions.flatMap((question, index) => { const answer = typed[index]?.trim(); return answer ? [{ question, answer }] : []; });

/** What was typed to a plan, while its card gives way to the next one or moves to the agent's own conversation. */
const drafts = new Map<string, readonly string[]>();

/** An agent's own plan, before it changes anything: what it will do, what it asks, and the two answers. Only its middle
 *  scrolls, so Cancel and Approve are always there, and a long one starts short. */
export function PlanCard({ plan, title = "Plan", className, id, place, thread, keys = true, asks, off = false, stopping, blocked, onCancel, onApprove }: {
  plan: Plan | null | undefined; title?: string; className: string; id?: string; place?: Place;
  /** The agent whose plan it is, for the palette's Approve. */
  thread?: string;
  /** A answers this one, and no other that stands on screen with it. */
  keys?: boolean;
  /** Its questions take an answer here. */
  asks: boolean;
  off?: boolean; stopping: boolean;
  /** Why no agent can go on now. */
  blocked?: string | null;
  onCancel: () => void; onApprove: (answers: PlanAnswer[]) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [whole, setWhole] = useState(false);
  const draft = `${thread} ${plan?.id}`;
  const [typed, setTyped] = useState<readonly string[]>(() => drafts.get(draft) ?? []);
  const body = useId();
  const disabled = off || busy || stopping;
  // Beside the answer it is about, and never out of sight: no agent can go on, or why this plan didn't go on by itself.
  const waits = blocked ?? plan?.blocker;
  const actions = useActionKeys(keys && !disabled && !blocked && !!plan);
  return (
    <section id={id} tabIndex={-1} aria-label={title} className={`${className} flex max-h-[min(60vh,520px)] flex-col`}>
      <header className="flex shrink-0 gap-3 pt-3 pr-3 pb-2 pl-3.5">
        <StateGlyph kind="needs-you" className="mt-0.5 shrink-0" />
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
          <h2 className="max-w-full truncate font-semibold">{title}</h2>
          {plan && <span className="text-xs text-fg-secondary tabular-nums">{sizeOf(plan)}</span>}
        </div>
        {place && <PlaceLine {...place} className="ml-auto" />}
      </header>
      {/* Reached with the keyboard, as nothing in a plan without questions takes focus. */}
      <div id={body} tabIndex={0} role="group" aria-label="What it will do" className="min-h-0 flex-1 overflow-y-auto pt-1 pr-3 pb-3.5 pl-3.5 focus-visible:-outline-offset-2">
        {plan ? <PlanWords plan={plan} whole={whole || small(plan)} /> : <p className="pl-[26px] text-fg-secondary">Waiting for plan details…</p>}
        {plan && <Questions questions={plan.questions} asks={asks} typed={typed} disabled={disabled} write={(index, text) => {
          const next = Object.assign([...typed], { [index]: text });
          drafts.set(draft, next);
          setTyped(next);
        }} />}
      </div>
      <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-hairline py-2.5 pr-3 pl-3.5" ref={actions}>
        {waits && <p role="status" className="selectable basis-full text-xs text-fg-secondary">{waits}</p>}
        {plan && !small(plan) && <WholePlan open={whole} toggle={() => setWhole(!whole)} controls={body} />}
        <span className="ml-auto flex gap-2">
          {/* Also while the approval is on its way: until the agent goes on, that is the way back. */}
          <Button disabled={off || stopping} onClick={onCancel}>{stopping ? "Cancelling…" : "Cancel"}</Button>
          <Button variant="primary" data-key="a" data-command="approve-plan" data-thread={thread} disabled={!plan || disabled || !!blocked} title={blocked ?? undefined} onClick={() => {
            setBusy(true);
            void onApprove(answered(plan!.questions, typed)).finally(() => setBusy(false));
          }}>{busy ? "Approving…" : <>Approve plan{keys && <> <kbd>A</kbd></>}</>}</Button>
        </span>
      </footer>
    </section>
  );
}

/** The plan's own words: folded, its first goal and its first steps; whole, everything it says. */
export function PlanWords({ plan, whole }: { plan: Plan; whole: boolean }) {
  const { goals, changes, checks, notes } = plan;
  const more = changes.length - FIRST;
  return (
    <div className="selectable wrap-anywhere">
      {(whole ? goals : goals.slice(0, 1)).map((goal, index) => (
        <p key={index} className={`pl-[26px] ${whole ? "" : "line-clamp-2"} ${index ? "mt-1" : ""}`}><InlineMarkdown text={goal} /></p>
      ))}
      {changes.length > 0 && (
        <ol className={`flex flex-col ${whole ? "gap-2" : "gap-1"} ${goals.length ? "mt-2.5" : ""}`}>
          {(whole ? changes : changes.slice(0, FIRST)).map(({ description, files }, index) => (
            <li key={index} className="flex min-w-0 gap-3">
              <span aria-hidden className="w-3.5 shrink-0 text-center text-xs leading-5 text-fg-tertiary tabular-nums">{index + 1}</span>
              <span className={`min-w-0 flex-1 ${whole ? "" : "truncate"}`}>
                <InlineMarkdown text={description} />
                {whole && files.length > 0 && <span className="block font-mono text-[11px] leading-[18px] text-fg-tertiary">{files.join(", ")}</span>}
              </span>
            </li>
          ))}
        </ol>
      )}
      {!whole && more > 0 && <p className="mt-1 pl-[26px] text-xs text-fg-tertiary">{count(more, "more step")}</p>}
      {whole && <Lines title="It keeps to" lines={notes} />}
      {whole && <Lines title="It checks" lines={checks} />}
    </div>
  );
}

const HEADING = "mt-4 mb-1 text-xs font-medium text-fg-secondary";

function Lines({ title, lines }: { title: string; lines: readonly string[] }) {
  if (!lines.length) return null;
  return (
    <div className="pl-[26px]">
      <h3 className={HEADING}>{title}</h3>
      <ul className="flex flex-col gap-1">{lines.map((line, index) => <li key={index}><InlineMarkdown text={line} /></li>)}</ul>
    </div>
  );
}

/** What the plan asks before it starts. Each question ends with what happens when nobody answers. */
function Questions({ questions, asks, typed, disabled, write }: {
  questions: readonly string[]; asks: boolean; typed: readonly string[]; disabled: boolean; write: (index: number, text: string) => void;
}) {
  const hint = useId();
  if (!questions.length) return null;
  return (
    <div className="pl-[26px]">
      <h3 className={HEADING}>{questions.length === 1 ? "It asks" : `It asks ${questions.length} things`}</h3>
      {asks && <p id={hint} className="-mt-0.5 mb-2 text-xs text-fg-tertiary">Leave {questions.length === 1 ? "it" : "one"} empty to go with what it says.</p>}
      <ol className="flex flex-col gap-2.5">
        {questions.map((question, index) => {
          const [, ask, without] = /^(.*?)\s*(Without an answer:.*)?$/s.exec(question)!;
          const words = <><InlineMarkdown text={ask!} />{without && <span className="text-fg-secondary"> <InlineMarkdown text={without} /></span>}</>;
          return <li key={index} className="selectable wrap-anywhere">{asks ? (
            <label className="flex flex-col gap-1">
              <span>{words}</span>
              <input type="text" value={typed[index] ?? ""} maxLength={500} disabled={disabled} aria-describedby={hint} placeholder="Your answer"
                onChange={(event) => write(index, event.target.value)} className={`${FIELD} w-full`} />
            </label>
          ) : words}</li>;
        })}
      </ol>
    </div>
  );
}

/** A lane's plan, with what Approve and Cancel do about it. A plan it made anew is another card: what was typed went with
 *  the one it answered. */
export function LanePlan({ request, lane, ...card }: { request: Request; lane: Lane; className?: string; id?: string; place?: Place; keys?: boolean }) {
  const [{ engine }, store] = useStore();
  const { thread } = lane;
  if (!thread) return null;
  const plan = thread.task?.plan;
  return (
    <PlanCard key={plan?.id} plan={plan} title={oneAgent(request) ? "Plan" : `${lane.name}’s plan`} className={docked(true)} thread={thread.id} {...card}
      asks={!thread.cloud && laneFeature(engine, "plans2")} stopping={!!thread.stopping}
      // A lane on this computer can't go on while the engine's child reaper isn't running.
      blocked={thread.cloud ? null : newAgentsBlocked(engine)}
      onCancel={() => void store.stop(thread.id)} onApprove={(answers) => store.approvePlan(thread.id, answers)} />
  );
}
