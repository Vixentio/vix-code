import { Button, StateGlyph } from "@vixentio/ui";
import { ChevronRight, Globe } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { TrustPrompt } from "../environmentStore.ts";
import type { CloudAnswer, CloudQuestion } from "../model/cloudWatch.ts";
import { REVIEW_ON_WEB } from "../model/cloudWords.ts";
import { oneAgent } from "../model/coordinator.ts";
import { newAgentsBlocked } from "../model/engineHealth.ts";
import { needsYouItems, type NeedsYouItem, type Request } from "../model/request.ts";
import type { Thread } from "../model/thread.ts";
import { askTitle } from "./agentRow.ts";
import { CloudFilesHeld } from "./CloudFiles.tsx";
import { TrustCard } from "./Environment.tsx";
import { InlineMarkdown } from "./Markdown.tsx";
import { useArrivals } from "./motion.ts";
import { useActionKeys } from "./RequestPlan.tsx";
import { useStore } from "./useStore.ts";

export const CLOUD_ANSWER_LABELS: Record<CloudAnswer, string> = {
  allow_once: "Allow once",
  allow_always: "Always allow",
  deny: "Deny",
  approve: "Approve",
  decline: "Decline",
  accept: "Accept",
  revert: "Revert",
  refine: "Refine",
  publish: "Publish",
};

type Ask = Extract<NeedsYouItem, { kind: "permission" | "baseConflict" | "lanePlanApproval" | "reviewOnWeb" | "cloudFiles" }> | { kind: "trust"; id: string; prompt: TrustPrompt };

/** What a request waits on the person for, in the order it's shown: questions before the rest. */
export function asksOf(request: Request, prompts: readonly TrustPrompt[]): Ask[] {
  const items = needsYouItems(request).filter((item): item is Exclude<Ask, { kind: "trust" }> =>
    item.kind === "permission" || item.kind === "baseConflict" || item.kind === "lanePlanApproval" || item.kind === "reviewOnWeb" || item.kind === "cloudFiles");
  return [
    ...items.filter((item) => item.kind === "permission"), ...items.filter((item) => item.kind !== "permission"),
    ...prompts.filter((prompt) => prompt.request === request.id).map((prompt) => ({ kind: "trust" as const, id: `trust:${prompt.thread ?? request.id}`, prompt })),
  ];
}

/** What waits on the person, right above where they write: who asks, exactly what would run or change, why, and the
 *  answers the engine offers. One at a time; "1 of 3" says how many wait, and Next shows another without answering. */
export function Asks({ request, attached }: { request: Request;
  /** A message box stands right under it: they share an edge. */
  attached: boolean }) {
  const [{ environments }] = useStore();
  const asks = asksOf(request, environments.prompts);
  const [shown, setShown] = useState<string | null>(null);
  const arrived = useArrivals();
  const entering = asks.map((ask) => arrived(ask.id));
  if (!asks.length) return null;
  const at = Math.max(0, asks.findIndex((ask) => ask.id === shown));
  const ask = asks[at]!;
  const lane = "threadId" in ask && ask.threadId ? request.lanes.find((each) => each.threadId === ask.threadId) : undefined;
  return (
    <Dock key={ask.id} label={ask.kind === "permission" ? "Permission question" : "Waiting for you"} attached={attached} entering={!!entering[at]}
      at={at} count={asks.length} onNext={() => setShown(asks[(at + 1) % asks.length]!.id)}>
      {ask.kind === "permission" ? (
        <Question question={ask} name={oneAgent(request) ? "Vix Code" : ask.laneName} cloudQuestion={lane?.thread?.cloud?.questions.find((q) => q.id === ask.questionId) ?? null} shortcuts stopping={!!lane?.thread?.stopping} />
      ) : ask.kind === "lanePlanApproval" ? (lane?.thread && <Plan thread={lane.thread} name={lane.name} />)
        : ask.kind === "baseConflict" ? <BaseConflict request={request} ask={ask} />
        : ask.kind === "reviewOnWeb" ? <ReviewOnWeb ask={ask} work={lane?.thread?.cloud?.work ?? null} />
        : ask.kind === "cloudFiles" ? <CloudFilesHeld /> : <TrustCard prompt={ask.prompt} request={request} />}
    </Dock>
  );
}

/** The place right above the message box: one thing that waits, and how many do. */
export function Dock({ label, attached, entering = false, at, count, onNext, children }: {
  label: string; attached: boolean; entering?: boolean; at: number; count: number; onNext: () => void; children: ReactNode;
}) {
  return (
    <section id="pending-question" tabIndex={-1} aria-label={label}
      className={`relative mx-2.5 max-h-[min(50vh,420px)] overflow-y-auto border border-edge bg-surface-raised py-3 pr-3 pl-3.5 outline-none ${attached ? "rounded-t-card border-b-0" : "mb-[18px] rounded-card shadow-object"} ${entering ? "animate-vx-enter" : ""}`}>
      {count > 1 && (
        <p className="mb-2 flex items-center gap-1 text-xs text-fg-secondary">
          <span role="status" className="tabular-nums">{at + 1} of {count}</span>
          <button type="button" onClick={onNext} className="flex h-6 items-center gap-0.5 rounded-control px-1.5 hover:bg-hover hover:text-fg">Next<ChevronRight size={12} aria-hidden /></button>
        </p>
      )}
      {children}
    </section>
  );
}

/** One thing asked: the yellow Cube, what in bold, why under it, and its answers at the right (under it when narrow).
 *  `page`: at a reading size, for the Needs you page, which has the Cube over it. */
export function AskRow({ title, reason, children, below, actions, page = false }: {
  title: ReactNode; reason?: ReactNode; children?: ReactNode; below?: ReactNode; actions?: React.Ref<HTMLDivElement>; page?: boolean;
}) {
  if (page) return <>
    <h2 className="selectable text-[18px] leading-[27px] font-semibold tracking-[-0.01em] whitespace-pre-wrap wrap-anywhere">{title}</h2>
    {reason && <div className="selectable mt-2 text-[14px] leading-[22px] text-fg-secondary wrap-anywhere">{reason}</div>}
    <div className="mt-6 flex flex-wrap items-center gap-2" ref={actions}>{children}</div>
    {below}
  </>;
  return <>
    <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2.5">
      <div className="flex min-w-0 flex-1 basis-72 gap-3">
        <StateGlyph kind="needs-you" className="mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1 wrap-anywhere">
          <p className="selectable max-h-60 overflow-y-auto font-semibold whitespace-pre-wrap">{title}</p>
          {reason && <div className="selectable text-fg-secondary">{reason}</div>}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2" ref={actions}>{children}</div>
    </div>
    {below}
  </>;
}

type PermissionItem = Extract<NeedsYouItem, { kind: "permission" }>;

export function Question({ question, name, cloudQuestion, shortcuts, stopping, page }: {
  question: PermissionItem;
  /** Who asks. */
  name: string; cloudQuestion: CloudQuestion | null; shortcuts: boolean; stopping: boolean; page?: boolean;
}) {
  const [, store] = useStore();
  const [busy, setBusy] = useState(false);
  const [refining, setRefining] = useState(false);
  const [note, setNote] = useState("");
  const disabled = busy || stopping;
  const actions = useActionKeys(shortcuts && !disabled);
  const answer = (sent: Promise<unknown>) => {
    setBusy(true);
    void sent.finally(() => setBusy(false));
  };
  const local = (value: "allowOnce" | "deny" | "alwaysAllow") => answer(store.answer(question.questionId, value));
  const cloud = (value: CloudAnswer, text?: string) => answer(store.answerCloud(question.threadId, question.questionId, value, text));
  const title = <InlineMarkdown text={askTitle(question.summary, name)} />;
  const reason = question.reason && <InlineMarkdown text={question.reason} />;
  if (!cloudQuestion) return (
    <AskRow page={page} title={title} reason={reason} actions={actions}>
      {question.offersAlwaysAllow && <Button variant="plain" disabled={disabled} onClick={() => local("alwaysAllow")}>Always allow</Button>}
      <Button data-key="d" disabled={disabled} onClick={() => local("deny")}>Deny {shortcuts && <kbd>D</kbd>}</Button>
      <Button data-key="a" variant={shortcuts ? "primary" : "quiet"} disabled={disabled} onClick={() => local("allowOnce")}>Allow once {shortcuts && <kbd>A</kbd>}</Button>
    </AskRow>
  );
  // The answers this run's server offers, its first the primary one: drawn last, where the hand ends up.
  const no = (choice: CloudAnswer) => choice === "deny" || choice === "decline" || choice === "revert";
  const first = cloudQuestion.answers[0];
  return (
    <AskRow page={page} title={title} reason={reason} actions={actions} below={refining && (
      <div className="mt-3 flex gap-2">
        <input type="text" value={note} maxLength={4000} placeholder="Describe what to change…" aria-label="Refinement note" onChange={(e) => setNote(e.target.value)}
          className="h-7 min-w-0 flex-1 rounded-control border border-hairline bg-surface-content px-2.5 text-xs text-fg outline-none focus:border-control" />
        <Button variant="primary" disabled={disabled || !note.trim()} onClick={() => cloud("refine", note)}>Send</Button>
      </div>
    )}>
      {[...cloudQuestion.answers].reverse().map((choice) => (
        <Button key={choice} variant={choice === first && shortcuts ? "primary" : choice === "allow_always" ? "plain" : "quiet"} disabled={disabled}
          aria-expanded={choice === "refine" ? refining : undefined} data-key={choice === "refine" ? undefined : choice === first ? "a" : no(choice) ? "d" : undefined}
          onClick={() => (choice === "refine" ? setRefining((open) => !open) : cloud(choice))}>
          {CLOUD_ANSWER_LABELS[choice]}{shortcuts && choice !== "refine" && (choice === first ? <> <kbd>A</kbd></> : no(choice) && <> <kbd>D</kbd></>)}
        </Button>
      ))}
    </AskRow>
  );
}

/** An agent's own plan, before it changes anything. */
function Plan({ thread, name }: { thread: Thread; name: string }) {
  const [state, store] = useStore();
  const [busy, setBusy] = useState(false);
  const plan = thread.task?.plan;
  // A lane on this computer can't go on while the engine's child reaper isn't running.
  const blocked = thread.cloud ? null : newAgentsBlocked(state.engine);
  const off = busy || thread.stopping;
  const actions = useActionKeys(!off && !blocked && !!plan);
  return (
    <AskRow title={`${name} has a plan`} actions={actions}
      reason={<>
        {!plan && <p>Waiting for plan details…</p>}
        {plan && plan.goals.length > 0 && <ul className="mt-1.5 list-disc pl-5 text-fg">{plan.goals.map((goal, index) => <li key={index}><InlineMarkdown text={goal} /></li>)}</ul>}
        {plan && plan.changes.length > 0 && (
          <ol className="mt-2 flex flex-col gap-1.5">
            {plan.changes.map((change, index) => (
              <li key={index}>
                <span className="text-fg"><InlineMarkdown text={change.description} /></span>
                {change.files.length > 0 && <span className="ml-1 font-mono text-xs text-fg-tertiary">{change.files.join(", ")}</span>}
              </li>
            ))}
          </ol>
        )}
        {blocked && <p role="status" className="mt-2 text-xs">{blocked}</p>}
      </>}>
      <Button disabled={off} onClick={() => void store.stop(thread.id)}>Cancel</Button>
      <Button variant="primary" data-key="a" disabled={!plan || off || !!blocked} title={blocked ?? undefined} onClick={() => {
        setBusy(true);
        void store.approvePlan(thread.id).finally(() => setBusy(false));
      }}>Approve plan <kbd>A</kbd></Button>
    </AskRow>
  );
}

function BaseConflict({ request, ask }: { request: Request; ask: Extract<NeedsYouItem, { kind: "baseConflict" }> }) {
  const [, store] = useStore();
  return (
    <AskRow title={`${ask.laneName} can’t start yet: ${ask.summary}`}
      reason={<>
        <p>Starting from the last commit keeps the summaries and leaves out the earlier changes.</p>
        <ul className="mt-1.5 font-mono text-xs">{ask.files.map((file, index) => <li key={index}>{file}</li>)}</ul>
      </>}>
      <Button onClick={() => void store.resolveBaseConflict(request.id, ask.threadId, "cancel")}>Cancel this agent</Button>
      <Button variant="primary" onClick={() => void store.resolveBaseConflict(request.id, ask.threadId, "committed")}>Start from the committed state</Button>
    </AskRow>
  );
}

function ReviewOnWeb({ ask, work }: { ask: Extract<NeedsYouItem, { kind: "reviewOnWeb" }>; work: string | null }) {
  const [, store] = useStore();
  return (
    <AskRow title={`${ask.laneName}: ${REVIEW_ON_WEB.asked}`} reason={REVIEW_ON_WEB.detail}>
      {work && <Button variant="primary" onClick={() => void store.openOnWeb(work)}><Globe size={14} />Open on the web</Button>}
    </AskRow>
  );
}
