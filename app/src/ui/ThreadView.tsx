import { BusyRing, Button, OBJECT, StateGlyph, StatusDot } from "@vixentio/ui";
import { Clock, GitFork, GripVertical, Play, Users } from "lucide-react";
import { Fragment, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { cloudReviewState, heldGuidance } from "../model/cloudReview.ts";
import { agentLabel, agentText } from "../model/laneMessages.ts";
import { pullTitle } from "../model/mergeRequest.ts";
import { canRevisePlan, changedNothing, needsYouItems, resumable, teamVisibility, type Lane, type Request } from "../model/request.ts";
import { MODES, type ModeID } from "../model/words.ts";
import { firstLine, HOLD_WORDS, QUEUE_REFUSAL_WORDS, QUEUED_TEXT_LIMIT, type LaneQueue } from "../model/queue.ts";
import { canSteer, queueKey } from "../model/steering.ts";
import { offersSummary, summarising } from "../model/summarise.ts";
import { GoalLine } from "./GoalLinks.tsx";
import { IssueReply } from "./IssueReply.tsx";
import { LessonLine, LessonOffer } from "./Lessons.tsx";
import { LongMessage } from "./LongMessage.tsx";
import { AcrossPlanView } from "./AcrossPlan.tsx";
import { lastSaid } from "./ChangeLine.tsx";
import { planSaid, RequestPlan } from "./RequestPlan.tsx";
import { RequestTalk } from "./RequestTalk.tsx";
import { RunProgress } from "./RunProgress.tsx";
import { CoordinatorPlan } from "./CoordinatorPlan.tsx";
import { oneAgent } from "../model/coordinator.ts";
import { laneID } from "../model/team.ts";
import { rightPanel } from "./rightPanel.ts";
import { Suggestions, Typing } from "./Team.tsx";
import { TeamComposer, TeamNotes } from "./TeamNotes.tsx";
import { WaitingBase } from "./BaseSync.tsx";
import { CloudRunEnvironmentRow } from "./CloudEnvironment.tsx";
import { Composer, ComposerWhere } from "./Composer.tsx";
import { COPYABLE, CopyMessage } from "./CopyMessage.tsx";
import { PickedElements } from "./PickedElement.tsx";
import { pickedMessage, picksMessageLimit } from "../model/pickedElement.ts";
import { EarlierItems } from "./EarlierItems.tsx";
import { Asks } from "./Asks.tsx";
import { ChangeLine } from "./ChangeLine.tsx";
import { Events, Stream } from "./Events.tsx";
import { RequestComposer } from "./RequestComposer.tsx";
import { TALK, TALK_FOOT, TALK_WIDE, Voice } from "./Voice.tsx";
import { exchangeRow, LaneFindBar } from "./FindBar.tsx";
import { exchangeAt, exchangeNow, takesReply, turnsOf } from "../model/exchange.ts";
import { ExchangeView, ExchangeWords, loneItems } from "./ExchangeView.tsx";
import { useArrivals } from "./motion.ts";
import { GONE, laneBranch, laneFacts } from "./selectors.ts";
import { stuckAgent } from "./stuck.ts";
import { StuckButtons } from "./StuckAgent.tsx";
import { useStore } from "./useStore.ts";
import { useTeamOf, useTeamPrompts } from "./useTeamPrompts.ts";
import { slashConfig } from "./SlashPrompts.tsx";
import { followUpsHere, laneFeature } from "../model/engineFeatures.ts";
import { reviewable, takesFollowUp } from "../model/publication.ts";
import { attachOff, textOff, type Attachment } from "../model/attachments.ts";
import { GUIDANCE_PICTURES } from "../model/guidancePictures.ts";
import { SentAttachments } from "./Attachments.tsx";
import { PASS_RUNNING } from "../model/teamContext.ts";
import { forkLine } from "../model/laneControls.ts";
import { AcrossStrip } from "./Across.tsx";
import { AgentWork } from "./AgentWork.tsx";
import { TokenMeter } from "./TokenMeter.tsx";
import { laneMentions } from "./Mentions.tsx";
import { QuoteBar } from "./QuoteBar.tsx";
import { OverlapNotice } from "./OverlapNotice.tsx";
import { usePromptHistory } from "./PromptHistory.tsx";
import { LaneChoiceControls, SignInLine, UsageLimitLine } from "./LaneOptions.tsx";
import { useAgents } from "./AgentPicker.tsx";
import { canConfigure, DEFAULT_CHOICE, renewalFailed, signInMissing } from "../model/laneOptions.ts";
import { startFailed, takesWordsAgain } from "../model/workspaces.ts";
import { DEFAULT_AGENT } from "../model/agents.ts";

function isModeID(value: string | null | undefined): value is ModeID {
  return MODES.some((m) => m.id === value);
}

/** A request's conversation: its strip (`header`, the window's top row), then each of the person's messages with Vix Code's
 * words, what the agents did for it (with one agent, everything it says and does) and what came of it (ExchangeView). The agents themselves
 * are on the right (RequestPanel). What waits on the person stands right above the message box. */
export function ThreadView({ request, followed, header, review }: { request: Request; followed?: Lane; header?: ReactNode;
  /** Opens Review, where there's something to review. */
  review?: (() => void) | null }) {
  const [{ team, requests, drafts, startingCloud, engine }, store] = useStore();
  const forkSource = request.forkedFrom ? Object.values(requests).find((r) => r.lanes.some((l) => l.threadId === request.forkedFrom!.thread)) : undefined;
  const single = oneAgent(request);
  // Each message of the person's, with what came of it (model/exchange.ts).
  const now = exchangeNow(request);
  const views = Array.from({ length: now + 1 }, (_, index) => exchangeAt(request, index));
  const arrived = useArrivals();
  const thread = followed?.thread;
  const cloud = thread?.cloud;
  const { pullRequest, pushed } = request.publication ?? {};
  const publishing = request.publication?.status === "publishing";
  const running = (single ? [thread] : request.lanes.map((lane) => lane.thread)).filter((each) => !!each);
  const cloudPublished = running.length > 0 && running.every((each) => cloudReviewState(each).kind === "published");
  const visibility = teamVisibility(request);
  // Lane reads include the immediate result of each decision. The work read fills the gaps
  // for guidance without a running lane, including primary-run suggestions on a plan.
  const live = team ? request.lanes.flatMap(lane => {
    const run = lane.thread?.cloud;
    if (!run?.steering || run.ended) return [];
    return [{ id: lane.threadId, agent: run.agent, steering: run.steering }];
  }) : [];
  const otherSuggestions = team?.steering && {
    ...team.steering,
    instructions: team.steering.instructions.filter(item => item.status === "received" &&
      !live.some(lane => lane.agent === item.agent)),
  };
  // Published with all of its work. The conversation goes on from there, into the same pull request.
  const out = !!pullRequest || !!pushed, open = out && !!request.publication?.followUp;
  const closed = (cloudPublished && !pullRequest) || (out && !open) || publishing;
  const goesOn = !closed || (out && !request.cloud && takesReply(request) && followUpsHere(engine) && laneFeature(engine, "planFollowUps"));
  const writes = goesOn && (running.length > 0);
  return (
    <section className="@container flex h-full flex-col" aria-label="Thread">
      {header}
      <AcrossStrip request={request} />
      {/* The find bar floats over the conversation, under the strip. */}
      <div className="relative flex min-h-0 flex-1 flex-col" data-find-scope="">
      <LaneFindBar exchanges={views.map((view, index) => ({
        said: turnsOf(view).map(({ text }) => text), plan: view.phase === "active" ? view.herePlan?.words || planSaid(view) : "", items: loneItems(view), end: lastSaid(request, view, index),
      }))} />
      <Stream follow={request.phase === "active" || now > 0} end={now} place={request.id}>
        <ol className={`${TALK} pt-[26px] pb-5`} aria-live="polite" aria-relevant="additions">
          <li className={`message ${COPYABLE}`} data-key={exchangeRow(0)}>
            <Voice you={!request.cloud?.movedFromMac} name={request.cloud?.movedFromMac ? "Team request" : undefined} at={request.createdAt}>
              {visibility && visibility.tone !== "refused" && (
                <span className="flex min-w-0 items-center gap-1 text-fg-tertiary" title={`${request.localTeam?.teamTitle} · ${request.localTeam?.name}`}>
                  <Users aria-hidden size={12} className="shrink-0" /><span className="truncate">{visibility.text}</span>
                </span>
              )}
            </Voice>
            {request.forkedFrom && (
              <p className="mb-1 flex items-center gap-1.5 text-xs text-fg-secondary" data-find-skip="">
                <GitFork aria-hidden size={12} />
                {forkSource ? (
                  <button className="truncate text-left hover:text-fg hover:underline" onClick={() => rightPanel.goTo(store, forkSource.id, request.forkedFrom!.thread)}>
                    {forkLine(request.forkedFrom)}
                  </button>
                ) : <span className="truncate">{forkLine(request.forkedFrom)}</span>}
              </p>
            )}
            <GoalLine request={request} />
            <LessonLine request={request} />
            {/* What the person attached, over their words; each lane got its own copies (the first lane's are shown). */}
            {views[0]!.attachments && <SentAttachments items={views[0]!.attachments} thread={request.lanes[0]?.threadId ?? request.id} />}
            <LongMessage id={request.id}><p className="selectable talk-words whitespace-pre-wrap">{turnsOf(views[0]!)[0]!.text}</p></LongMessage>
            <CopyMessage text={turnsOf(views[0]!)[0]!.text} />
            {visibility?.tone === "refused" && <p role="status" data-find-skip="" className="mt-1.5 text-xs text-fg-secondary">{visibility.text}</p>}
          </li>
          {request.cloud && (
            <CloudRunEnvironmentRow
              share={request.cloud.share}
              project={request.projectId}
              projectName={request.projectName}
              runId={cloud?.run ?? null}
            />
          )}
          {views.map((view, index) => <Fragment key={index}>
            <ExchangeWords view={view} index={index} from={index ? 0 : 1} arrived={arrived(String(index))} />
            <ExchangeView request={request} index={index} review={closed ? undefined : review ?? null}>
              {index === now && <>
                {live.map(lane => (
                  <Suggestions key={lane.id} thread={lane.id} request={lane.id === thread?.id ? undefined : request}
                    steering={lane.id === thread?.id ? lane.steering : {
                      ...lane.steering, instructions: lane.steering.instructions.filter(item => item.status === "received"),
                    }} />
                ))}
                {otherSuggestions && <Suggestions steering={otherSuggestions} request={request} />}
                <TeamNotes work={request.cloud?.work ?? request.id} />
              </>}
            </ExchangeView>
          </Fragment>)}
          {request.issue && !pullRequest && !pushed && !reviewable(request) && <li className="message mt-2 empty:hidden"><IssueReply request={request} /></li>}
        </ol>
      </Stream>
      <LessonOffer id={request.id} />
      <div className={TALK_FOOT}><div className={TALK_WIDE}>
        {!goesOn && <Asks request={request} attached={false} />}
        {(closed || out) && (
          <div className={`flex flex-wrap items-center justify-between gap-2 ${goesOn ? "mb-2 px-3.5" : "border-t border-hairline pt-4"}`}>
            {publishing && !pullRequest && !pushed ? <StatusDot tone="running" word="Publishing…" />
              : <StatusDot tone={open ? "waiting" : "done"} word={open ? (pushed ? "Not in the pushed branch yet" : "Not in the pull request yet") : pushed ? "Pushed" : "Published"} />}
            <Button size={goesOn ? "sm" : undefined} onClick={() => void store.review(request.id)}>
              {pullRequest ? pullTitle(pullRequest) : pushed ? "Open review" : cloud?.pullRequest ? `Pull request #${cloud.pullRequest.number}` : "Review"}
            </Button>
          </div>
        )}
        {!goesOn ? null : canRevisePlan(request) ? <>
          <Asks request={request} attached />
          {/* Approve, above, is what waits: sending a change stays the quieter of the two. */}
          <Composer placeholder="Ask for a change to the plan" fieldLabel="Change to the plan" runOn={null} disabled={startingCloud?.request === request?.id} secondary
            draft={{ text: drafts[request.id]?.[request.id] ?? "", edit: (text) => store.editDraft(request.id, request.id, text) }}
            onSend={(text) => void store.revisePlan(request.id, text)} />
        </> : !writes ? <Asks request={request} attached={false} />
          : single ? <LaneComposer request={request} followed={followed!} conversation above={<Asks request={request} attached />} />
          : <><Asks request={request} attached /><RequestComposer request={request} /></>}
      </div></div>
      </div>
    </section>
  );
}

/** One agent's message box, with what goes with it: a cloud error, a gone or stopped lane's line, a picked element and
 * the queued follow-ups. `above`: what stands right on the box (a question that waits). `conversation`: it's the request's
 * own box, not the agent's: once everything is done, what's written there is the next thing the person asks for. */
export function LaneComposer({ request, followed, above, conversation = false }: { request: Request; followed: Lane; above?: ReactNode; conversation?: boolean }) {
  const [{ team, environments, drafts, engine, previewWindows, resumeAt }, store] = useStore();
  // Which agents the engine has, and what each takes: the lane's model and options control reads them.
  const agents = useAgents();
  const box = useRef<HTMLDivElement>(null);
  // The `/` offers the team's prompts: a cloud request's team, or the team that keeps this folder on this computer.
  const localTeam = useTeamOf(request.cloud ? null : request.projectId);
  const teamPrompts = useTeamPrompts(request.cloud?.share ?? localTeam);
  const promptHistory = usePromptHistory(request.projectId);
  const thread = followed.thread;
  if (!thread) return null;
  const facts = laneFacts(thread);
  const cloud = thread.cloud;
  // A lane stopped mid-turn takes a follow-up (it resumes); one no longer on this Mac takes nothing.
  const canResume = resumable(followed);
  const stuck = stuckAgent(request, followed, engine);
  const stoppedLine = `${stuck?.waits ? `${stuck.waits} ` : ""}${thread.task?.files ? "Its changes so far are kept." : "It changed nothing."} Resume, or send a follow-up.`;
  // Another try stands at its own reason already: a start that failed, a sign-in, a limit.
  const offered = startFailed(followed) || !!signInMissing(thread.task?.failure) || renewalFailed(thread.task) || ["noCredit", "usageLimited"].includes(thread.task?.failure?.code ?? "");
  const failed = stuck && !followed.gone && (thread.task?.status === "failed" || startFailed(followed));
  // A held cloud result takes guidance (the host refines it, then holds it again); once publishing, it takes none.
  const held = heldGuidance(thread);
  // A published lane takes a follow-up from an engine that adds it to the same pull request.
  const followUp = takesFollowUp(request, followed, followUpsHere(engine));
  // An agent's plan takes a change in words, while it waits and once it was cancelled.
  const plans = laneFeature(engine, "plans2");
  const atPlan = !cloud && thread.task?.attention === "planApproval", planOver = !canResume && resumable(followed, plans);
  const next = conversation && takesReply(request);
  const goesOn = takesWordsAgain(followed, laneFeature(engine, "collab1"));
  const canSend = next || goesOn || canSteer(followed, followUp, plans);
  // The lane's model and options change mid-chat on an engine that says what each agent takes (`laneOptionsV1`).
  const laneKind = facts.agentKind ?? thread.agent ?? DEFAULT_AGENT;
  const configurable = !cloud && !followed.gone && canConfigure(agents);
  // ⌥⏎ (design § 6.2): queue while the agent works; send at once when it waits for a follow-up anyway.
  const queueAction = next || goesOn ? "send" : queueKey(followed, followUp, plans);
  // The elements picked in this lane's preview window go with its next message, with their notes and pictures.
  const picks = (!cloud && previewWindows.picked[thread.id]) || [];
  // The conversation's own box, while its one agent works and waits for nothing: a question is answered from what is known of
  // the work, as it is with several agents. Words about picked elements are for the agent.
  const asks = conversation && !!facts.active && !thread.task?.attention && !picks.length;
  const send = async (text: string, attachments?: Attachment[]) => (next ? store.reply(request.id, text, attachments)
    : asks ? !(await store.askOrTell(request.id, text, [thread.id], attachments)).length : store.say(thread.id, text, attachments));
  // Their pictures go only where this lane takes attachments now (an engine that takes them; not a stopped lane, which
  // resumes with words only); elsewhere they go described.
  const picturesOff = !!attachOff({ cloud: false, engine: engine.features?.attachments, resumable: canResume || planOver || goesOn });
  const prompts = environments.prompts.filter(p => p.request === request.id);
  const pending = needsYouItems(request);
  const primaryPending = pending.some(item => item.kind === "permission" || item.kind === "lanePlanApproval" || item.kind === "baseConflict");
  const steering = cloud?.steering ?? null;
  const composerMode: ModeID | undefined = cloud
    ? (isModeID(cloud.mode) ? cloud.mode : undefined)
    : request.mode;
  const placeholder = cloud
    ? (canSend
      ? team && team.user !== (team.handoffs?.driver ?? steering?.driver)
        ? `Suggest guidance for ${followed.name ?? "the agent"}…`
        : held ?? (request.lanes.length > 1 ? `Guide ${followed.name}…` : "Guide the cloud agent…")
      : cloud.ended
        ? (facts.status.word ?? "Ended")
        : held && thread.task?.attention === "publishing" ? held
        : steering && !steering.canPropose
          ? "You can view guidance"
          : (facts.status.word ?? "Cloud"))
    : next ? "Reply, or ask for a change" : followed.gone ? GONE.word
      : canSend && (atPlan || planOver) ? "Ask for a change to the plan"
      // The line over the box says it failed; the box, how to write to it.
      : failed && stuck.again && !offered ? "Try again, then write here"
      : canResume || goesOn || (followUp && canSend && thread.task?.status === "complete") ? `Follow up with ${followed.name ?? "the agent"}…`
      : (canSend ? oneAgent(request) ? "Reply, or ask for a change" : `Steer ${followed.name ?? "agent"}…` : (facts.status.word ?? ""));
  return (
    <div ref={box} className="shrink-0">
      {thread.cloudError && (
        <p role="alert" className="mb-2 text-xs text-danger">{thread.cloudError}</p>
      )}
      {/* A gone or stopped lane says so in one quiet line over its composer: its glyph and word, why, and the one
          thing to do at the right (the line's left edge meets the composer's words). */}
      {followed.gone && (
        <div className="mb-2 flex min-h-8 min-w-0 items-center gap-2 pr-0.5 pl-3.5 text-xs">
          <StatusDot tone={GONE.tone} word={GONE.word} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate text-fg-tertiary">
            {followed.gone === "copy" ? "Its copy was removed." : "The engine no longer has it."} The chat stays.
          </span>
          {stuck && <StuckButtons request={request} lane={followed} stuck={stuck} again={false} />}
          <Button size="sm" className="shrink-0" onClick={() => store.askRemove(request.id)}>Remove…</Button>
        </div>
      )}
      {!cloud && (
        <UsageLimitLine kind={laneKind} task={thread.task} scheduled={resumeAt[thread.id] ?? null} now={Date.now()}
          resume={() => void store.resume(thread.id)} schedule={(at) => store.resumeAtReset(thread.id, at)} />
      )}
      {!cloud && <SignInLine kind={laneKind} task={thread.task} open={() => store.show({ kind: "settings", section: "accounts" })} resume={() => void store.resume(thread.id)} />}
      {canResume && (
        <div className={`mb-2 flex min-h-8 min-w-0 items-center gap-x-2 gap-y-1 pr-0.5 pl-3.5 text-xs ${stuck?.without ? "flex-wrap" : ""}`}>
          <StateGlyph kind="done" />
          <span className="shrink-0 text-fg-secondary">Stopped</span>
          <span className={`min-w-0 flex-1 text-fg-tertiary ${stuck?.without ? "basis-48" : "truncate"}`} title={stoppedLine}>{stoppedLine}</span>
          <span className="ml-auto flex shrink-0 gap-2">
            {stuck && <StuckButtons request={request} lane={followed} stuck={stuck} again={false} />}
            <Button size="sm" variant={primaryPending ? "quiet" : "primary"} disabled={thread.stopping} onClick={() => void store.resume(thread.id)}>
              <Play size={10} fill="currentColor" />Resume
            </Button>
          </span>
        </div>
      )}
      {failed && (stuck.without || (stuck.again && !offered)) && (
        <div className="mb-2 flex min-h-8 min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1 pr-0.5 pl-3.5 text-xs">
          <StateGlyph kind={followed.leftOut ? "draft" : "failed"} />
          <span className="shrink-0 text-fg-secondary">{followed.leftOut ? "Left out" : "Failed"}</span>
          <span className="min-w-0 flex-1 basis-32 text-fg-tertiary">{stuck.waits}</span>
          <StuckButtons request={request} lane={followed} stuck={stuck} again={!offered} />
        </div>
      )}
      {planOver && (
        <div className="mb-2 flex min-h-8 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pr-0.5 pl-3.5 text-xs">
          <StateGlyph kind="done" />
          <span className="shrink-0 text-fg-secondary">Plan cancelled</span>
          <span className="min-w-0 flex-1 basis-48 text-fg-tertiary">{stuck?.waits} Say what to change, and the agent makes a new one.</span>
          {stuck && <StuckButtons request={request} lane={followed} stuck={stuck} />}
        </div>
      )}
      <OverlapNotice request={request} lane={followed} />
      <WaitingBase request={request} />
      {!cloud && thread.memoryPass && (
        <p role="status" className="mb-2 flex min-h-8 items-center gap-2 px-3.5 text-xs text-fg-secondary">
          <BusyRing />{PASS_RUNNING}
        </p>
      )}
      {!cloud && thread.summarising && (
        <div className="mb-2 flex min-h-8 min-w-0 items-center gap-2 pr-0.5 pl-3.5 text-xs text-fg-secondary">
          <p role="status" className="flex min-w-0 flex-1 items-center gap-2"><BusyRing />{summarising(laneKind)}</p>
          <Button size="sm" className="shrink-0" onClick={() => void store.summaries.stop(thread.id)}>Stop</Button>
        </div>
      )}
      {!cloud && <AgentWork todos={thread.todos} work={thread.background} items={thread.items} working={!!facts.active}
        onStop={laneFeature(engine, "backgroundStop") ? (id) => store.stopBackground(thread.id, id) : undefined} />}
      {canSend && (
        <QuoteBar thread={thread.id} draft={drafts[request.id]?.[thread.id] ?? ""} setDraft={(text) => store.editDraft(request.id, thread.id, text)}
          limit={picksMessageLimit(picks)} composer={() => box.current?.querySelector("textarea")} />
      )}
      <Typing lane={followed} />
      {above}
      <TeamComposer
        key={thread.id}
        work={request.cloud?.work ?? request.id}
        onTyping={(typing) => store.typing(request.cloud?.work ?? request.id, typing, laneID(followed))}
        draft={{ text: drafts[request.id]?.[thread.id] ?? "", edit: (text) => store.editDraft(request.id, thread.id, text) }}
        runOn={{ host: cloud ? "cloud" : "local" }}
        where={<ComposerWhere folder={request.projectName} branch={laneBranch(request, followed)} />}
        meter={!cloud && thread.task && laneFeature(engine, "usage") ? <TokenMeter thread={thread.id} working={!!facts.active || !!thread.summarising} live={laneFeature(engine, "contextUsage")}
          summarise={laneFeature(engine, "summarise") && offersSummary(followed, laneKind, followUp) ? { agent: laneKind, start: () => void store.summaries.start(thread.id) } : undefined} /> : undefined}
        prompts={slashConfig(teamPrompts, !cloud && !followed.gone ? { kind: "lane", thread: thread.id } : null, !cloud && !followed.gone ? laneKind : null)}
        fileLane={cloud ? undefined : thread.id}
        history={promptHistory}
        mentions={!cloud && !followed.gone ? laneMentions(thread.id, thread.todos?.items) : undefined}
        secondary={!!prompts.length || primaryPending}
        placeholder={placeholder}
        agentControls={facts && (
          <>
            {/* In a narrow pane the model stands for the agent (screen readers keep the name). */}
            <span className="flex h-7 shrink-0 items-center gap-1.5 px-1.5 whitespace-nowrap text-fg" title={`This agent runs on ${facts.agent}`}>
              <span className="@max-[28rem]:sr-only">{facts.agent}</span>
            </span>
            {configurable && (
              <LaneChoiceControls kind={laneKind} thread={thread.id} choice={thread.choice ?? DEFAULT_CHOICE} agents={agents}
                change={(choice) => void store.configureLane(thread.id, choice)} />
            )}
          </>
        )}
        model={configurable ? undefined : facts.model}
        mode={composerMode}
        disabled={!canSend}
        maxLength={picks.length ? picksMessageLimit(picks) : undefined}
        // A cloud run (always the team's) takes pictures with its guidance, up to four; a lane here takes any attachment.
        attach={cloud
          ? { off: null, pictures: GUIDANCE_PICTURES }
          : { off: attachOff({ cloud: false, engine: engine.features?.attachments, resumable: canResume || planOver }), text: textOff(engine.features?.attachmentSecrets) }}
        onSend={async (text, attachments) => {
          // The elements' pictures go after the person's own attachments, as many as a message's ten leave room for.
          const message = pickedMessage(text, picks, picturesOff ? Infinity : attachments?.length ?? 0);
          const sent = await send(message.text, [...(attachments ?? []), ...message.attachments]);
          if (sent && picks.length) store.preview.sent(thread.id, picks, message.attached);
          return sent;
        }}
        onQueue={queueAction ? async (text) => {
          // A queued message is words only: the elements go described, without their pictures.
          const message = pickedMessage(text, picks, Infinity);
          if (queueAction === "queue") {
            const refused = store.queue.add(thread.id, message.text);
            if (!refused && picks.length) store.preview.sent(thread.id, picks, message.attached);
            return refused && QUEUE_REFUSAL_WORDS[refused];
          }
          const sent = await send(message.text);
          if (sent && picks.length) store.preview.sent(thread.id, picks, message.attached);
          return sent ? null : "It couldn’t be sent.";
        } : undefined}
        queueHint={queueAction === "queue" ? "Queue" : null}
        onSide={!cloud && !followed.gone && thread.task && laneFeature(engine, "sideChat") ? (question) => store.lanes.openSide(thread.id, question) : undefined}
      />
      {picks.length > 0 && (
        <PickedElements picks={picks} note={(key, note) => store.preview.note(thread.id, key, note)}
          remove={(key) => store.preview.removePick(thread.id, key)} />
      )}
      {followed.queued && <QueuedMessages thread={thread.id} name={followed.name} queue={followed.queued} working={!!facts.active} />}
    </div>
  );
}

/** The lane's queued follow-ups under its composer (design § 6.2): one quiet row each, in the order they'll go. */
function QueuedMessages({ thread, name, queue, working }: { thread: string; name: string; queue: LaneQueue; working: boolean }) {
  const [, store] = useStore();
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [said, setSaid] = useState<{ tone: "status" | "alert"; text: string } | null>(null);
  const [sending, setSending] = useState(false);
  // The row a keyboard move took keeps focus where it went.
  const moved = useRef<string | null>(null);
  const rows = useRef(new Map<string, HTMLLIElement>());
  useLayoutEffect(() => {
    if (!moved.current) return;
    rows.current.get(moved.current)?.focus();
    moved.current = null;
  });
  const waiting = working ? `Queued for when ${name} finishes` : `Queued for ${name}’s next turn`;
  const count = queue.items.length;

  const save = () => {
    if (editing) store.queue.edit(thread, editing.id, editing.text);
    setEditing(null);
  };
  const onEditKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") { event.preventDefault(); save(); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setEditing(null); }
  };
  const move = (id: string, to: number, byKey: boolean) => {
    const at = Math.max(0, Math.min(count - 1, to));
    store.queue.move(thread, id, at);
    if (byKey) moved.current = id;
    setSaid({ tone: "status", text: `Moved to ${at + 1} of ${count}` });
  };
  const onRowKey = (event: KeyboardEvent<HTMLLIElement>, id: string, index: number) => {
    if (event.target !== event.currentTarget || !event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    move(id, index + (event.key === "ArrowUp" ? -1 : 1), true);
  };
  const sendAll = async () => {
    setSending(true);
    const refused = await store.queue.sendAll(thread);
    setSending(false);
    setSaid(refused ? { tone: "alert", text: refused } : null);
  };

  return (
    <section aria-label="Queued messages" className={`${OBJECT} mt-2 px-1 py-1`}>
      <div className="flex min-h-7 items-center gap-2 px-2.5 text-xs text-fg-secondary">
        {queue.held ? <>
          <StatusDot tone="waiting" word={HOLD_WORDS[queue.held]} className="shrink-0" />
          <span className="min-w-0 truncate text-fg-tertiary">Nothing more is sent until you choose.</span>
        </> : <><Clock size={12} aria-hidden className="text-fg-tertiary" /><span className="min-w-0 truncate">{waiting}</span></>}
        {count > 1 && (
          <Button size="sm" variant="quiet" className="ml-auto shrink-0" disabled={sending} onClick={() => void sendAll()}
            title="Send every queued message now, as one message">
            {sending ? "Sending…" : "Send all now"}
          </Button>
        )}
      </div>
      <ol className="flex flex-col" aria-describedby={count > 1 ? `${thread}-queue-keys` : undefined}>
        {queue.items.map((item, index) => (
          <li key={item.id} ref={(node) => { if (node) rows.current.set(item.id, node); else rows.current.delete(item.id); }}
            tabIndex={count > 1 && editing?.id !== item.id ? 0 : undefined} aria-label={`Queued ${index + 1} of ${count}: ${firstLine(item.text)}`}
            draggable={count > 1 && editing?.id !== item.id}
            onKeyDown={(event) => onRowKey(event, item.id, index)}
            onDragStart={(event) => { setDragged(item.id); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", firstLine(item.text)); }}
            onDragEnd={() => setDragged(null)}
            onDragOver={(event) => { if (dragged && dragged !== item.id) { event.preventDefault(); event.dataTransfer.dropEffect = "move"; } }}
            onDrop={(event) => { if (!dragged) return; event.preventDefault(); move(dragged, index, false); setDragged(null); }}
            className={`group/queued flex min-h-8 items-center gap-2 rounded-row px-2.5 text-xs outline-none hover:bg-hover focus-visible:bg-selection ${dragged === item.id ? "opacity-50" : ""}`}>
            {count > 1 && <GripVertical size={12} aria-hidden className="-ml-1 shrink-0 cursor-grab text-fg-tertiary" />}
            <span aria-hidden className="w-3 shrink-0 text-right text-fg-tertiary">{index + 1}</span>
            {editing?.id === item.id ? (
              <>
                <input autoFocus type="text" aria-label="Queued message" value={editing.text} maxLength={QUEUED_TEXT_LIMIT}
                  onChange={(event) => setEditing({ id: item.id, text: event.target.value })} onKeyDown={onEditKey}
                  className="h-7 min-w-0 flex-1 rounded-control border border-hairline bg-surface-content px-2 text-fg outline-none focus:border-control" />
                <Button size="sm" variant="quiet" disabled={!editing.text.trim()} onClick={save}>Save</Button>
                <Button size="sm" variant="plain" onClick={() => setEditing(null)}>Cancel</Button>
              </>
            ) : (
              <>
                {item.from && <span className="flex shrink-0 items-center gap-1 text-fg-tertiary">{agentLabel(item.from)}:</span>}
                <span className="min-w-0 flex-1 truncate text-fg" title={item.text}>{firstLine(agentText(item.text, item.from))}</span>
                {queue.held ? (
                  <Button size="sm" variant={index === 0 ? "quiet" : "plain"} onClick={() => store.queue.sendNow(thread, item.id)}>Send now</Button>
                ) : (
                  <Button size="sm" variant="plain" onClick={() => setEditing({ id: item.id, text: item.text })}>Edit</Button>
                )}
                <Button size="sm" variant="plain" onClick={() => store.queue.remove(thread, item.id)}>Remove</Button>
              </>
            )}
          </li>
        ))}
      </ol>
      {count > 1 && <p id={`${thread}-queue-keys`} className="sr-only">Drag a message, or press Option and an arrow key, to change the order.</p>}
      {said && <p role={said.tone} className={`px-2.5 pb-1 text-xs ${said.tone === "alert" ? "text-warning" : "sr-only"}`}>{said.text}</p>}
    </section>
  );
}
