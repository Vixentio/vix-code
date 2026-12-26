import { Button, StateGlyph } from "@vixentio/ui";
import { Globe } from "lucide-react";
import { useState, useSyncExternalStore, type ReactNode } from "react";

import type { TrustPrompt } from "../environmentStore.ts";
import type { CloudAnswer, CloudQuestion } from "../model/cloudWatch.ts";
import { REVIEW_ON_WEB } from "../model/cloudWords.ts";
import { oneAgent } from "../model/coordinator.ts";
import { needsYouItems, type NeedsYouItem, type Request } from "../model/request.ts";
import { laneView } from "../terminal/laneView.ts";
import { askTitle } from "./agentRow.ts";
import { CloudFilesHeld } from "./CloudFiles.tsx";
import { Dock, docked } from "./Dock.tsx";
import { TrustCard } from "./Environment.tsx";
import { InlineMarkdown } from "./Markdown.tsx";
import { useArrivals } from "./motion.ts";
import { LanePlan } from "./PlanCard.tsx";
import { useActionKeys } from "./RequestPlan.tsx";
import { rightPanel } from "./rightPanel.ts";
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
  useSyncExternalStore(rightPanel.subscribe, rightPanel.version, rightPanel.version);
  useSyncExternalStore(laneView.subscribe, laneView.version, laneView.version);
  // A plan stands over its agent's own message box while that conversation is open beside this one, and not here as well.
  const beside = !oneAgent(request) && rightPanel.isOpen(request.lanes) && laneView.talking(request.followed ?? "") ? request.followed : null;
  const asks = asksOf(request, environments.prompts).filter((ask) => ask.kind !== "lanePlanApproval" || ask.threadId !== beside);
  const [shown, setShown] = useState<string | null>(null);
  const arrived = useArrivals();
  const entering = asks.map((ask) => arrived(ask.id));
  if (!asks.length) return null;
  const at = Math.max(0, asks.findIndex((ask) => ask.id === shown));
  const ask = asks[at]!;
  const lane = "threadId" in ask && ask.threadId ? request.lanes.find((each) => each.threadId === ask.threadId) : undefined;
  const place = { at, count: asks.length, onNext: () => setShown(asks[(at + 1) % asks.length]!.id) };
  if (ask.kind === "lanePlanApproval") return lane ? <LanePlan key={ask.id} id="pending-question" request={request} lane={lane} place={place} className={docked(attached, entering[at])} /> : null;
  return (
    <Dock key={ask.id} label={ask.kind === "permission" ? "Permission question" : "Waiting for you"} attached={attached} entering={!!entering[at]} {...place}>
      {ask.kind === "permission" ? (
        <Question question={ask} name={oneAgent(request) ? "Vix Code" : ask.laneName} cloudQuestion={lane?.thread?.cloud?.questions.find((q) => q.id === ask.questionId) ?? null} shortcuts stopping={!!lane?.thread?.stopping} />
      ) : ask.kind === "baseConflict" ? <BaseConflict request={request} ask={ask} />
        : ask.kind === "reviewOnWeb" ? <ReviewOnWeb ask={ask} work={lane?.thread?.cloud?.work ?? null} />
        : ask.kind === "cloudFiles" ? <CloudFilesHeld /> : <TrustCard prompt={ask.prompt} request={request} />}
    </Dock>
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
