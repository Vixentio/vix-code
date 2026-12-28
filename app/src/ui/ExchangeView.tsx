import { StateGlyph } from "@vixentio/ui";
import { memo, type ReactNode } from "react";

import { changedNow, exchangeAt, exchangeNow, lastChange, lastDone, rests, takesReply, turnsOf } from "../model/exchange.ts";
import { conversationItems, rowKey } from "../model/findInLane.ts";
import { changedNothing, laneStage, type Lane, type Request } from "../model/request.ts";
import type { ChatItem } from "../model/thread.ts";
import { asidesOf } from "../model/asides.ts";
import { AcrossPlanView } from "./AcrossPlan.tsx";
import { Asides } from "./Asides.tsx";
import { SentAttachments } from "./Attachments.tsx";
import { ChangeLine } from "./ChangeLine.tsx";
import { CoordinatorPlan } from "./CoordinatorPlan.tsx";
import { COPYABLE, CopyMessage } from "./CopyMessage.tsx";
import { EarlierItems } from "./EarlierItems.tsx";
import { Events } from "./Events.tsx";
import { exchangeRow } from "./FindBar.tsx";
import { LongMessage } from "./LongMessage.tsx";
import { useArrivals } from "./motion.ts";
import { Markdown } from "./Markdown.tsx";
import { RequestPlan } from "./RequestPlan.tsx";
import { RequestTalk } from "./RequestTalk.tsx";
import { RunProgress } from "./RunProgress.tsx";
import { laneFacts } from "./selectors.ts";
import { useActions } from "./useStore.ts";
import { Voice } from "./Voice.tsx";

/** One agent worked on it: its own conversation is what is shown. */
export const loneLane = (view: Request): Lane | undefined => (view.lanes.length === 1 && !view.coordinator ? view.lanes[0] : undefined);
/** That conversation, for the list and for find. What Vix Code told the agent is said by the checks' own line. */
export const loneItems = (view: Request): ChatItem[] => {
  const thread = loneLane(view)?.thread;
  return thread ? conversationItems(thread).filter((item, index) => !index || !view.finish || item.kind !== "you" || item.from !== "app") : [];
};

/** The person's words of a message, and what was said before its agents began: each where it was said. The first message's
 *  own words have more over them (ThreadView), so there it is what came after (`from` 1). */
export const ExchangeWords = memo(function ExchangeWords({ view, index, from = 0, arrived }: { view: Request; index: number; from?: number; arrived: boolean }) {
  const news = useArrivals();
  return <>{turnsOf(view).map((turn, at) => at < from ? null : (
    <li key={at} className={`message ${COPYABLE} ${(at ? news(String(at)) : arrived) ? "animate-vx-enter" : ""}`} data-key={exchangeRow(index, at)}>
      <Voice you={turn.by === "you"} at={turn.at} />
      {!at && view.attachments && <SentAttachments items={view.attachments} thread={view.lanes[0]?.threadId ?? view.id} />}
      {turn.by === "app" ? <Markdown className="selectable md-talk" text={turn.text} />
        : <LongMessage id={`${view.id}:${index}:${at}`}><p className="selectable talk-words whitespace-pre-wrap">{turn.text}</p></LongMessage>}
      <CopyMessage text={turn.text} />
    </li>
  ))}</>;
});

/** What came of one message: the plan, what the agents said and did, how their work was put together and checked, and Vix
 *  Code's last words. A request with one message has one. An earlier one stays where it is, as it ended; Try it and Review stand under the last one that changed something, since they open the work as it is now.
 *  `review`: opens Review, where there's something to review; null while there is nothing to open yet. `children`: what the request's team adds before the end. */
export function ExchangeView({ request, index, review, children }: { request: Request; index: number; review?: (() => void) | null; children?: ReactNode }) {
  const view = exchangeAt(request, index), past = index < exchangeNow(request), last = index === lastDone(request);
  const changed = past ? !!request.exchanges![index]!.changed : changedNow(request);
  // An earlier one is drawn again only when something of it changes.
  return <Part request={past && !last ? view : request} view={view} index={index} said={past ? request.exchanges![index]!.said : undefined} past={past} changed={changed} review={last ? review : undefined}>{children}</Part>;
}

const Part = memo(function Part({ request, view, index, said, past, changed, review, children }: {
  request: Request; view: Request; index: number; said?: { lead: string; words: string }; past: boolean; changed: boolean; review?: (() => void) | null; children?: ReactNode;
}) {
  const store = useActions();
  const lane = loneLane(view), thread = lane?.thread, facts = thread && laneFacts(thread);
  const failure = lane && failureOf(lane, view, past);
  const spoken = !!view.proposal || !!(view.race && !view.race.winner);
  return <>
    {view.coordinator ? <CoordinatorPlan request={view} /> : view.acrossPlan ? <AcrossPlanView request={view} plan={view.acrossPlan} /> : <RequestPlan request={view} past={past} later={index > 0} row={exchangeRow(index, "plan")} />}
    {/* Several agents: what was said and what happened, whoever it concerns. A coordinator's own words have it among them. */}
    {!lane && !view.coordinator && view.lanes.length > 0 && <>
      {view.race && !view.race.winner && <li className="message"><Voice at={view.createdAt} /><p className="selectable">{view.lanes.length} agents do the same work, each in its own copy. Compare them when they finish, and keep one.</p></li>}
      <RequestTalk request={view} continued={spoken} asides={asidesOf(view, index, false)} />
    </>}
    {thread && facts && <>
      {!lane.wentOn && <EarlierItems thread={thread.id} />}
      <Events items={loneItems(view).filter((item) => item !== failure?.notice)} active={!past && !!facts.active} lane agent={facts.agentKind ?? undefined} continued={!!view.proposal} writing={past ? undefined : thread.id} folds earlier={past} numbered={false} asides={asidesOf(view, index, false)}
        question={turnsOf(view).findLast(({ by }) => by === "you")?.text} changed={changed} over={thread.task?.status === "validating"}
        stop={past || request.lanes.length < 2 ? undefined : () => void store.stopAll(request.id)} />
    </>}
    {((lane && !thread) || view.coordinator) && <Asides asides={asidesOf(view, index, false)} />}
    {/* How it gets on: one block that changes in place, after what was said. */}
    <RunProgress request={view} past={past} />
    {children}
    {/* One agent's failure is said here; several agents' are in their progress (RunProgress). */}
    {lane && thread && <Ended lane={lane} view={view} failure={failure} past={past} changed={changed} among={request.lanes.length > 1} />}
    {!lane && !past && view.phase === "active" && halted(view) && takesReply(request) && <li className="selectable message text-xs text-fg-secondary">Stopped before it was done. Say what’s next, or “continue”.</li>}
    <ChangeLine request={request} view={view} past={past} said={said} row={exchangeRow(index, "end")} waits={past && review !== undefined && (!rests(request) || index < lastChange(request))} onReview={review} />
    <Asides asides={asidesOf(view, index, true)} />
  </>;
});

/** Everybody was stopped, and nobody got to the end. */
const halted = (view: Request): boolean => view.lanes.length > 1 && view.lanes.every((lane) => laneStage(lane, view.lanes) === "stopped" || lane.leftOut === "stopped");

const stageNow = (lane: Lane, view: Request, past: boolean) => (lane.gone && !past ? null : laneStage(lane, view.lanes));

/** Why one agent's turn failed, and the `notice` among its items that says the same: it is said once, where the turn ends
 *  (Ended), and find goes there for it. */
interface Failure { words: string; code?: string; notice?: ChatItem }
function failureOf(lane: Lane, view: Request, past: boolean): Failure | undefined {
  if (!lane.thread || stageNow(lane, view, past) !== "failed") return undefined;
  const { failure } = lane.thread.task ?? {};
  const notice = lane.thread.items.findLast((item) => item.kind === "notice" && item.tone === "failed");
  const words = failure?.message || (notice?.kind === "notice" && notice.text) || "The agent stopped with an error.";
  return { words, code: failure?.code, ...(notice?.kind === "notice" && notice.text === words ? { notice } : {}) };
}

/** How one agent's turn ended, where its own words don't say it. `among`: it isn't the conversation's only agent. */
function Ended({ lane, view, failure, past, changed, among }: { lane: Lane; view: Request; failure?: Failure; past: boolean; changed: boolean; among: boolean }) {
  const stage = stageNow(lane, view, past);
  if (failure) return (
    <li role={past ? undefined : "alert"} data-key={failure.notice && rowKey(failure.notice)} className="message flex min-w-0 items-baseline gap-2">
      <StateGlyph kind="failed" className="translate-y-px self-center" />
      <span className="selectable min-w-0" title={failure.code}><span className="text-danger">Failed</span><span className="text-fg-secondary">: {failure.words}</span></span>
    </li>
  );
  // The message box of the only agent says it, with Resume.
  if (stage === "stopped" && (past || among)) return <li className="selectable message text-xs text-fg-secondary">Stopped before it was done.{past ? "" : " Say what’s next, or “continue”."}</li>;
  const asked = view.proposal?.status === "one_agent" && view.proposal.readOnly;
  const nothing = lane.wentOn || past ? !changed && lane.writes && !asked && (stage === "review" || stage === "done") : changedNothing(lane);
  return nothing ? <li className="selectable message text-xs text-fg-secondary">Finished without changing a file.</li> : null;
}
