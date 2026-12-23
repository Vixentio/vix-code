import { BusyRing, Button, Card, CardState, OBJECT, StateGlyph, StatusDot } from "@vixentio/ui";
import { Clock, GitFork, Globe, GripVertical, Play, Users } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import type { CloudAnswer, CloudQuestion } from "../model/cloudWatch.ts";
import { REVIEW_ON_WEB } from "../model/cloudWords.ts";
import { CloudFilesHeld } from "./CloudFiles.tsx";
import { cloudReviewState, heldGuidance } from "../model/cloudReview.ts";
import { agentLabel, agentText } from "../model/laneMessages.ts";
import { pullTitle } from "../model/mergeRequest.ts";
import { finishedWithoutChanges, type Thread } from "../model/thread.ts";
import { needsYouItems, teamVisibility, type Lane, type NeedsYouItem, type Request } from "../model/request.ts";
import { MODES, type ModeID } from "../model/words.ts";
import { resumable } from "../model/restore.ts";
import { firstLine, HOLD_WORDS, QUEUE_REFUSAL_WORDS, QUEUED_TEXT_LIMIT, type LaneQueue } from "../model/queue.ts";
import { canSteer, queueKey } from "../model/steering.ts";
import { offersSummary, summarising } from "../model/summarise.ts";
import { GoalLine } from "./GoalLinks.tsx";
import { IssueReply } from "./IssueReply.tsx";
import { LessonLine, LessonOffer } from "./Lessons.tsx";
import { AcrossPlanView } from "./AcrossPlan.tsx";
import { RequestPlan, useActionKeys } from "./RequestPlan.tsx";
import { CoordinatorPlan } from "./CoordinatorPlan.tsx";
import { oneAgent } from "../model/coordinator.ts";
import { laneID } from "../model/team.ts";
import { Suggestions, Typing } from "./Team.tsx";
import { TeamComposer, TeamNotes } from "./TeamNotes.tsx";
import { WaitingBase } from "./BaseSync.tsx";
import { useArrivals } from "./motion.ts";
import { CloudRunEnvironmentRow } from "./CloudEnvironment.tsx";
import { TrustCard } from "./Environment.tsx";
import { ComposerWhere } from "./Composer.tsx";
import { PickedElements } from "./PickedElement.tsx";
import { pickedMessage, picksMessageLimit } from "../model/pickedElement.ts";
import { AgentMark, ProductMark } from "./AgentMarks.tsx";
import { EarlierItems } from "./EarlierItems.tsx";
import { Events, MessageTime, Stream } from "./Events.tsx";
import { LaneFindBar, REQUEST_ROW } from "./FindBar.tsx";
import { conversationItems } from "../model/findInLane.ts";
import { InlineMarkdown, Markdown } from "./Markdown.tsx";
import { GONE, laneBranch, laneFacts } from "./selectors.ts";
import { useStore } from "./useStore.ts";
import { useTeamOf, useTeamPrompts } from "./useTeamPrompts.ts";
import { slashConfig } from "./SlashPrompts.tsx";
import { newAgentsBlocked } from "../model/engineHealth.ts";
import { followUpsHere, laneFeature } from "../model/engineFeatures.ts";
import { reviewable, takesFollowUp } from "../model/publication.ts";
import { attachOff, textOff } from "../model/attachments.ts";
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
import { canConfigure, DEFAULT_CHOICE } from "../model/laneOptions.ts";
import { DEFAULT_AGENT } from "../model/agents.ts";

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


function isModeID(value: string | null | undefined): value is ModeID {
  return MODES.some((m) => m.id === value);
}

/** A request's conversation pane: its strip (`header`, the window's top row), the request's words, the plan, its
 * questions, and with one agent that agent's whole conversation (the only copy: the right pane shows its work).
 * `composer`: the followed lane's composer is here (one agent, or Grid); with a plan in Split each worker pane has its
 * own instead. */
export function ThreadView({ request, followed, header, composer = true }: { request: Request; followed?: Lane; header?: ReactNode; composer?: boolean }) {
  const [{ team, environments, requests }, store] = useStore();
  const forkSource = request.forkedFrom ? Object.values(requests).find((r) => r.lanes.some((l) => l.threadId === request.forkedFrom!.thread)) : undefined;
  const thread = followed?.thread;
  const facts = thread && laneFacts(thread);
  const cloud = thread?.cloud;
  const { pullRequest, pushed } = request.publication ?? {};
  const publishing = request.publication?.status === "publishing";
  const cloudPublished = !!thread && cloudReviewState(thread).kind === "published";
  const prompts = environments.prompts.filter(p => p.request === request.id);
  const visibility = teamVisibility(request);
  const pending = needsYouItems(request);
  const arrived = useArrivals();
  const firstQuestion = pending.find((item) => item.kind === "permission");
  const primaryPending = !!firstQuestion || pending.some(item => item.kind === "lanePlanApproval" || item.kind === "baseConflict");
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
  return (
    <section className="@container flex h-full flex-col" aria-label="Thread">
      {header}
      <AcrossStrip request={request} />
      {/* The find bar floats over the conversation, under the strip. */}
      <div className="relative flex min-h-0 flex-1 flex-col" data-find-scope="">
      {/* The one copy of a single agent's conversation: find reads the rows Events draws below (the lane's rows after
          the request's own words), with the request's words as its first row. */}
      {oneAgent(request) && thread && <LaneFindBar items={conversationItems(thread)} lane request={request.instruction} />}
      <Stream follow={request.phase === "active"}>
        {/* A wide column (the agent's work hidden, a big window) keeps a reading width, centred. */}
        <ol className="mx-auto w-full max-w-[820px] py-5 leading-5 wrap-anywhere" aria-live="polite" aria-relevant="additions">
          <li className="message flex flex-col items-end" data-key={REQUEST_ROW}>
            <div className="mb-1.5 flex items-center gap-2 text-xs text-fg-secondary empty:hidden" data-find-skip="">
              <span className={request.cloud?.movedFromMac ? "" : "sr-only"}>{request.cloud?.movedFromMac ? "Team request" : "You"}</span>
              <span className="sr-only"><MessageTime at={request.createdAt} /></span>
              {visibility && visibility.tone !== "refused" && (
                <span className="flex items-center gap-1 text-xs text-fg-tertiary" title={`${request.localTeam?.teamTitle} · ${request.localTeam?.name}`}>
                  <Users aria-hidden size={12} />{visibility.text}
                </span>
              )}
            </div>
            {request.forkedFrom && (
              <p className="mb-1.5 flex items-center gap-1.5 text-xs text-fg-secondary" data-find-skip="">
                <GitFork aria-hidden size={12} />
                {forkSource ? (
                  <button className="truncate text-left hover:text-fg hover:underline" onClick={() => store.follow(forkSource.id, request.forkedFrom!.thread)}>
                    {forkLine(request.forkedFrom)}
                  </button>
                ) : <span className="truncate">{forkLine(request.forkedFrom)}</span>}
              </p>
            )}
            <GoalLine request={request} />
            <LessonLine request={request} />
            {/* What the person attached, over their words; each lane got its own copies (the first lane's are shown). */}
            {request.attachments && <SentAttachments items={request.attachments} thread={request.lanes[0]?.threadId ?? request.id} />}
            <p className={`${OBJECT} selectable max-w-[80%] px-3.5 py-2 text-[14px] leading-[22px] whitespace-pre-wrap`}
              title={request.cloud?.movedFromMac ? "Team request" : "You"}>{request.instruction}</p>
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
          {request.coordinator ? <CoordinatorPlan request={request} /> : request.acrossPlan ? <AcrossPlanView request={request} plan={request.acrossPlan} /> : <RequestPlan request={request} />}
          {request.handoffs.map(({ from, to, summary }) => (
            <li key={from + ":" + to} className="mt-2 text-xs text-fg-secondary">
              <details>
                <summary className="rounded-row py-1 hover:bg-hover">{from} → {to} · handoff</summary>
                <Markdown className="selectable" text={summary || "No summary provided."} />
              </details>
            </li>
          ))}
          {oneAgent(request) && thread && facts && <>
            <EarlierItems thread={thread.id} />
            <Events items={conversationItems(thread)} active={facts.active} lane agent={facts.agentKind ?? undefined} />
          </>}
          {live.map(lane => (
            <Suggestions key={lane.id} thread={lane.id} request={lane.id === thread?.id ? undefined : request}
              steering={lane.id === thread?.id ? lane.steering : {
                ...lane.steering, instructions: lane.steering.instructions.filter(item => item.status === "received"),
              }} />
          ))}
          {otherSuggestions && <Suggestions steering={otherSuggestions} request={request} />}
          <TeamNotes work={request.cloud?.work ?? request.id} />
          {pending.map((item) => {
            if (item.kind === "cloudFiles") return <CloudFilesHeld key={item.id} />;
            if (!item.threadId) return null;
            const lane = request.lanes.find((candidate) => candidate.threadId === item.threadId);
            if (item.kind === "baseConflict") {
              return (
                <Card as="li" key={item.id} className="mt-5">
                  <CardState context={item.laneName} />
                  <p className="mt-2.5 text-[15px] leading-[22px] font-medium">{item.summary}. This lane hasn’t started.</p>
                  <ul className="selectable mt-1.5 max-h-36 overflow-auto font-mono text-xs text-fg-secondary">
                    {item.files.map((file, index) => <li key={index}>{file}</li>)}
                  </ul>
                  <p className="mt-2 text-fg-secondary">Starting from the last commit keeps the summaries and leaves out the earlier changes.</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button variant={!firstQuestion && item === pending[0] ? "primary" : "quiet"}
                      onClick={() => void store.resolveBaseConflict(request.id, item.threadId, "committed")}>
                      Start from the committed state
                    </Button>
                    <Button variant="quiet" onClick={() => void store.resolveBaseConflict(request.id, item.threadId, "cancel")}>
                      Cancel lane
                    </Button>
                  </div>
                </Card>
              );
            }
            if (!lane?.thread) return null;
            switch (item.kind) {
              case "permission": {
                const cloudQuestion = lane.thread.cloud?.questions.find((q) => q.id === item.questionId) ?? null;
                return (
                  <QuestionCard
                    key={item.id}
                    question={item}
                    cloudQuestion={cloudQuestion}
                    shortcuts={item === firstQuestion}
                    stopping={lane.thread.stopping}
                    entering={arrived(item.id)}
                  />
                );
              }
              case "lanePlanApproval":
                return <PlanCard key={item.id} thread={lane.thread} name={lane.name} primary={!firstQuestion && item === pending[0]} />;
              case "reviewOnWeb":
                return (
                  <Card as="li" key={item.id} className="mt-5" aria-label="Review on the web">
                    <CardState context={item.laneName} />
                    <p className="mt-2 title-section">{REVIEW_ON_WEB.asked}.</p>
                    <p className="mt-1.5 text-fg-secondary">{REVIEW_ON_WEB.detail}</p>
                    {lane.thread.cloud && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button variant={!firstQuestion && item === pending[0] ? "primary" : "quiet"}
                          onClick={() => void store.openOnWeb(lane.thread!.cloud!.work)}>
                          <Globe size={14} />Open on the web
                        </Button>
                      </div>
                    )}
                  </Card>
                );
              case "failed":
                // One quiet line, as a stopped lane's: the failed glyph and word, then why (its code is the tooltip).
                return (
                  <li key={item.id} role="alert" className="message flex min-w-0 items-baseline gap-2 text-[13px]">
                    <StateGlyph kind="failed" className="translate-y-px self-center" />
                    <span className="min-w-0" title={item.code ?? undefined}>
                      <span className="text-danger">Failed</span>
                      <span className="text-fg-secondary">
                        {request.lanes.length > 1 && <> · {lane.name}</>} · {item.summary}
                      </span>
                    </span>
                  </li>
                );
              case "review":
                // With a plan above, each agent's row already says its state and opens it: no second line per agent.
                if (request.lanes.length > 1) return null;
                return (
                  <li key={item.id} className="message text-xs text-fg-secondary">
                    <button className="text-left hover:text-fg" onClick={() => {
                      store.follow(request.id, item.threadId);
                      if (lane.thread?.cloud) void store.review(request.id);
                    }}>
                      {lane.name} · {item.files === 0 ? "Finished without changing a file." :
                        lane.thread.cloud
                          ? `Needs review · ${item.files} ${item.files === 1 ? "file" : "files"}`
                          : `Needs review · ${item.files} ${item.files === 1 ? "file" : "files"} (+${item.added} −${item.removed})`}
                    </button>
                  </li>
                );
            }
          })}
          {request.lanes.map(({ thread, gone, name }) => !gone && thread && finishedWithoutChanges(thread) && (
            <li key={thread.id} className="message text-xs text-fg-secondary">
              <button className="text-left hover:text-fg" onClick={() => store.follow(request.id, thread.id)}>
                {name} · Finished without changing a file.
              </button>
            </li>
          ))}
          {request.issue && !pullRequest && !pushed && !reviewable(request) && <li className="message mt-2 empty:hidden"><IssueReply request={request} /></li>}
          {prompts.map((prompt, index) => (
            <TrustCard key={prompt.thread ?? request.id} prompt={prompt} request={request} primary={!primaryPending && index === 0} />
          ))}
        </ol>
      </Stream>
      <LessonOffer id={request.id} />
      {cloudPublished && !pullRequest ? (
        <div className="mx-6 flex flex-wrap items-center justify-between gap-2 border-t border-hairline py-5">
          <StatusDot tone="done" word="Published" />
          <Button onClick={() => void store.review(request.id)}>
            {thread.cloud?.pullRequest ? `Pull request #${thread.cloud.pullRequest.number}` : "Review"}
          </Button>
        </div>
      ) : pullRequest || pushed || publishing ? (
        <div className="mx-6 flex flex-wrap items-center justify-between gap-2 border-t border-hairline py-5">
          {pullRequest || pushed ? <StatusDot tone="done" word={pushed ? "Pushed" : "Published"} /> : <StatusDot tone="running" word="Publishing…" />}
          <Button onClick={() => void store.review(request.id)}>
            {pullRequest ? pullTitle(pullRequest) : pushed ? "Open review" : "Review"}
          </Button>
        </div>
      ) : composer && followed && thread && <LaneComposer request={request} followed={followed} />}
      </div>
    </section>
  );
}

/** The followed lane's composer, with what goes with it: a cloud error, a gone or stopped lane's line, a picked
 * element and the queued follow-ups. In Split a plan's worker panes mount one each; two on screen need different
 * accessible names, so `label` renames the one that isn't the followed lane's ("Message to Refund API"). */
export function LaneComposer({ request, followed, label }: { request: Request; followed: Lane; label?: string }) {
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
  const stoppedLine = `${thread.task?.files ? "Its changes so far are kept." : "It changed nothing."} Resume, or send a follow-up.`;
  // A held cloud result takes guidance (the host refines it, then holds it again); once publishing, it takes none.
  const held = heldGuidance(thread);
  // A published lane takes a follow-up from an engine that adds it to the same pull request.
  const followUp = takesFollowUp(request, followed, followUpsHere(engine));
  const canSend = canSteer(followed, followUp);
  // The lane's model and options change mid-chat on an engine that says what each agent takes (`laneOptionsV1`).
  const laneKind = facts.agentKind ?? thread.agent ?? DEFAULT_AGENT;
  const configurable = !cloud && !followed.gone && canConfigure(agents);
  // ⌥⏎ (design § 6.2): queue while the agent works; send at once when it waits for a follow-up anyway.
  const queueAction = queueKey(followed, followUp);
  // The elements picked in this lane's preview window go with its next message, with their notes and pictures.
  const picks = (!cloud && previewWindows.picked[thread.id]) || [];
  // Their pictures go only where this lane takes attachments now (an engine that takes them; not a stopped lane, which
  // resumes with words only); elsewhere they go described.
  const picturesOff = !!attachOff({ cloud: false, engine: engine.features?.attachments, resumable: canResume });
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
    : followed.gone ? GONE.word
      : canResume || (followUp && canSend && thread.task?.status === "complete") ? `Follow up with ${followed.name ?? "the agent"}…`
      : (canSend ? `Steer ${followed.name ?? "agent"}…` : (facts.status.word ?? ""));
  return (
    <div ref={box} className="shrink-0">
    <div className="mx-auto w-full max-w-[868px] shrink-0 px-5 pb-5">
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
          <Button size="sm" className="shrink-0" onClick={() => store.askRemove(request.id)}>Remove…</Button>
        </div>
      )}
      {!cloud && (
        <UsageLimitLine kind={laneKind} task={thread.task} scheduled={resumeAt[thread.id] ?? null} now={Date.now()}
          resume={() => void store.resume(thread.id)} schedule={(at) => store.resumeAtReset(thread.id, at)} />
      )}
      {!cloud && <SignInLine kind={laneKind} task={thread.task} open={() => store.show({ kind: "settings", section: "accounts" })} resume={() => void store.resume(thread.id)} />}
      {canResume && (
        <div className="mb-2 flex min-h-8 min-w-0 items-center gap-2 pr-0.5 pl-3.5 text-xs">
          <StateGlyph kind="done" />
          <span className="shrink-0 text-fg-secondary">Stopped</span>
          <span className="min-w-0 flex-1 truncate text-fg-tertiary" title={stoppedLine}>{stoppedLine}</span>
          <Button size="sm" className="shrink-0" variant={primaryPending ? "quiet" : "primary"} disabled={thread.stopping} onClick={() => void store.resume(thread.id)}>
            <Play size={10} fill="currentColor" />Resume
          </Button>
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
      <TeamComposer
        key={thread.id}
        work={request.cloud?.work ?? request.id}
        fieldLabel={label}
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
            {/* In a narrow pane the mark alone names the agent (the title and screen readers keep the name), so the
                model, effort and send button keep their room. */}
            <span className="flex h-7 shrink-0 items-center gap-1.5 px-1.5 whitespace-nowrap text-fg" title={`This lane runs on ${facts.agent}`}>
              {facts.agentKind && <span className="flex scale-90"><ProductMark kind={facts.agentKind} /></span>}
              <span className={facts.agentKind ? "@max-[28rem]:sr-only" : undefined}>{facts.agent}</span>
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
          : { off: attachOff({ cloud: false, engine: engine.features?.attachments, resumable: canResume }), text: textOff(engine.features?.attachmentSecrets) }}
        onSend={async (text, attachments) => {
          // The elements' pictures go after the person's own attachments, as many as a message's ten leave room for.
          const message = pickedMessage(text, picks, picturesOff ? Infinity : attachments?.length ?? 0);
          const sent = await store.steer(thread.id, message.text, [...(attachments ?? []), ...message.attachments]);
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
          const sent = await store.steer(thread.id, message.text);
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
    </div>
  );
}

type Question = Extract<NeedsYouItem, { kind: "permission" }>;

export function QuestionCard({
  question, cloudQuestion, shortcuts, stopping, entering = false,
}: {
  /** It arrived while the thread was open: it moves in once. */
  entering?: boolean;
  question: Question;
  cloudQuestion: CloudQuestion | null;
  shortcuts: boolean;
  stopping: boolean;
}) {
  const [, store] = useStore();
  const [busy, setBusy] = useState(false);
  const [refining, setRefining] = useState(false);
  const [note, setNote] = useState("");
  const disabled = busy || stopping;

  const answerLocal = (value: "allowOnce" | "deny" | "alwaysAllow") => {
    setBusy(true);
    void store.answer(question.questionId, value).finally(() => setBusy(false));
  };

  const answerCloud = (value: CloudAnswer, text?: string) => {
    setBusy(true);
    void store.answerCloud(question.threadId, question.questionId, value, text).finally(() => setBusy(false));
  };

  const actions = useActionKeys(shortcuts && !disabled);

  return (
    <li className={`${OBJECT} p-4 ${entering ? "mt-5 animate-vx-enter" : "mt-5"}`} aria-label="Permission question"
      id={shortcuts ? "pending-question" : undefined} tabIndex={-1}>
      <CardState context={question.laneName} />
      <p className="selectable mt-2.5 max-h-96 overflow-y-auto text-[15px] leading-[22px] font-medium whitespace-pre-wrap">
        <InlineMarkdown text={question.summary} />
      </p>
      {question.reason && <p className="selectable mt-1.5 text-fg-secondary"><InlineMarkdown text={question.reason} /></p>}
      {cloudQuestion ? (
        <>
          <div className="mt-3 flex flex-wrap gap-2" ref={actions}>
            {cloudQuestion.answers.map((choice, index) => {
              const isPrimary = index === 0;
              const isNegative = choice === "deny" || choice === "decline" || choice === "revert";
              if (choice === "refine") {
                return (
                  <Button key={choice} disabled={disabled}
                    onClick={() => setRefining((open) => !open)}>
                    {CLOUD_ANSWER_LABELS[choice]}
                  </Button>
                );
              }
              return (
                <Button
                  key={choice}
                  variant={isPrimary && shortcuts ? "primary" : "quiet"}
                  data-key={isPrimary ? "a" : isNegative ? "d" : undefined}
                  disabled={disabled}
                  onClick={() => answerCloud(choice)}
                >
                  {CLOUD_ANSWER_LABELS[choice]}
                  {shortcuts && isPrimary && <> <kbd>A</kbd></>}
                  {shortcuts && isNegative && <> <kbd>D</kbd></>}
                </Button>
              );
            })}
          </div>
          {refining && (
            <div className="mt-3 flex gap-2">
              <input
                type="text"
                value={note}
                maxLength={4000}
                placeholder="Describe what to change…"
                aria-label="Refinement note"
                onChange={(e) => setNote(e.target.value)}
                className="min-w-0 flex-1 rounded-control border border-hairline bg-surface-content px-2.5 py-1.5 text-xs text-fg outline-none focus:border-control"
              />
              <Button variant="primary" disabled={disabled || !note.trim()} onClick={() => answerCloud("refine", note)}>
                Send
              </Button>
            </div>
          )}
        </>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2" ref={actions}>
          <Button variant={shortcuts ? "primary" : "quiet"} data-key="a" disabled={disabled} onClick={() => answerLocal("allowOnce")}>
            Allow once {shortcuts && <kbd>A</kbd>}
          </Button>
          <Button data-key="d" disabled={disabled} onClick={() => answerLocal("deny")}>
            Deny {shortcuts && <kbd>D</kbd>}
          </Button>
          {question.offersAlwaysAllow && <Button disabled={disabled} onClick={() => answerLocal("alwaysAllow")}>Always allow</Button>}
        </div>
      )}
    </li>
  );
}

function PlanCard({ thread, name, primary }: { thread: Thread; name: string; primary: boolean }) {
  const [state, store] = useStore();
  const [busy, setBusy] = useState(false);
  const plan = thread.task?.plan;
  // A lane on this computer can't go on while the engine's child reaper isn't running.
  const engineBlocked = thread.cloud ? null : newAgentsBlocked(state.engine);

  return (
    <li className={`${OBJECT} mt-5 p-4`} aria-label="Plan">
      <p className="flex items-center gap-1.5 text-xs text-fg-secondary"><AgentMark />Claude · plans and follows
        <span className="sr-only"><MessageTime at={thread.task?.at} /></span></p>
      <h2 className="mt-2 title-section">{name} · Plan</h2>
      {!plan && <p>Waiting for plan details…</p>}
      {plan && plan.goals.length > 0 && (
        <ul className="mt-1.5 list-disc pl-5 text-fg">
          {plan.goals.map((goal, index) => <li key={index}><InlineMarkdown text={goal} /></li>)}
        </ul>
      )}
      {plan && plan.changes.length > 0 && (
        <ol className="mt-2 flex flex-col gap-1.5">
          {plan.changes.map((change, index) => (
            <li key={index} className="text-fg-secondary">
              <span className="text-fg"><InlineMarkdown text={change.description} /></span>
              {change.files.length > 0 && <span className="ml-1 font-mono text-xs text-fg-tertiary">{change.files.join(", ")}</span>}
            </li>
          ))}
        </ol>
      )}
      {engineBlocked && <p role="status" className="mt-3 text-xs text-fg-secondary">{engineBlocked}</p>}
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="quiet" disabled={busy || thread.stopping} onClick={() => void store.stop(thread.id)}>Cancel</Button>
        <Button variant={primary ? "primary" : "quiet"} disabled={!plan || busy || thread.stopping || !!engineBlocked} title={engineBlocked ?? undefined} onClick={() => {
          setBusy(true);
          void store.approvePlan(thread.id).finally(() => setBusy(false));
        }}>Approve plan</Button>
      </div>
    </li>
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
                {item.from && <span className="flex shrink-0 items-center gap-1 text-fg-tertiary"><AgentMark size={11} />{agentLabel(item.from)} ·</span>}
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
