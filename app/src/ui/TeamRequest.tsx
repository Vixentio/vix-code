import { Button, CardState, OBJECT, StatusDot } from "@vixentio/ui";
import { Check, Copy, GitPullRequest, Globe, Laptop, Lock, Users } from "lucide-react";
import { useEffect, useRef } from "react";

import type { CloudPullRequest } from "../model/cloudReview.ts";
import { pageResult } from "../model/continueHere.ts";
import { GUIDANCE_PICTURES } from "../model/guidancePictures.ts";
import { moveText } from "../model/move.ts";
import { hostedHere, teamRequestPage, type TeamRequestNeed, type TeamRequestRun } from "../model/teamRequest.ts";
import type { WorkItem } from "../model/work.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { AssignRow } from "./Assign.tsx";
import { ComputerRequestRow, useComputerRequest } from "./Computers.tsx";
import { ContinueHere } from "./ContinueHere.tsx";
import { Elapsed } from "./Elapsed.tsx";
import { MessageTime, Stream } from "./Events.tsx";
import { runPlaceOf } from "./Glance.tsx";
import { InlineMarkdown, Markdown, useCopy } from "./Markdown.tsx";
import { useArrivals } from "./motion.ts";
import { PlanHeading, PlanRow, PlanRows } from "./RequestPlan.tsx";
import { OfferControl, Suggestions, Typing } from "./Team.tsx";
import { TeamComposer, TeamNotes } from "./TeamNotes.tsx";
import { AgentChat, HandOver, TeamChanges } from "./TeamReview.tsx";
import { CLOUD_ANSWER_LABELS } from "./ThreadView.tsx";
import { SlackOriginLine } from "./SlackOrigin.tsx";
import { SlackResultRow } from "./SlackResult.tsx";
import { useStore } from "./useStore.ts";
import { THIS_HOST } from "../model/words.ts";

const time = (iso?: string) => (iso && Number.isFinite(Date.parse(iso)) ? Date.parse(iso) : undefined);

/**
 * A teammate's request, opened from Team work, with the anatomy of a request on this computer: who asked and their
 * words, its runs as plan rows, what waits on someone as quiet cards, guidance as a thread, and the composer. It reads
 * only what the app already has (model/teamRequest.ts); where Vix Code can't take the next step, it opens the web.
 */
export function TeamRequest({ item }: { item: WorkItem }) {
  const [{ team: watch, account, host }, store] = useStore();
  // Its menu offers Follow and Mute once this person's level is read.
  useEffect(() => { void store.follows.look(item.id); }, [item.id, store]);
  // The store creates a watch synchronously. Without a matching watch there is no read in flight.
  const team = watch?.work === item.id ? watch : undefined;
  const hosted = hostedHere(host.live.tasks, item.id);
  const page = teamRequestPage(item, team, hosted);
  const asked = useComputerRequest(item, page.reading ? 1 : page.runs.length);
  const steering = team?.steering ?? null;
  const me = account?.userId ?? null;
  const arrived = useArrivals();
  // The rows move in once when the first run starts while the page is open; never when the page opens (its first
  // read always goes from nothing to its runs).
  const hadNoRuns = useRef(false);
  if (!page.reading && page.runs.length === 0) hadNoRuns.current = true;
  const runArrived = hadNoRuns.current && page.runs.length > 0;
  const columns = { clock: page.runs.some((run) => run.clock), spend: page.runs.some((run) => run.cost) };
  const web = () => void store.openOnWeb(item.id);
  const moves = steering?.canPropose && !steering.canDecide ? team?.moveTargets ?? [] : [];

  return (
    <section className="flex h-full flex-col" aria-label="Team request">
      {/* The column scrolls above the composer, which stays in place. While something waits on someone, it opens at
          the bottom (and follows, as the local thread does) so the cards' buttons are never under the composer. */}
      <Stream follow={page.needs.length > 0}>
        <ol className="py-5 leading-5 wrap-anywhere" aria-live="polite" aria-relevant="additions">
          {/* The request as a bubble: the person's own at the right, a teammate's at the left with their name above. */}
          <li className={`message flex flex-col ${page.asker?.you ? "items-end" : "items-start"}`}>
            <div className="mb-1.5 flex w-full min-w-0 items-center gap-2 text-xs text-fg-secondary">
              <strong className={`min-w-0 truncate font-medium ${page.asker?.you ? "sr-only" : "text-fg"}`}>{page.asker ? (page.asker.you ? "You" : page.asker.name) : "Team request"}</strong>
              <span className="sr-only"><MessageTime at={time(item.createdAt)} /></span>
              <span className="flex shrink-0 items-center gap-1 text-fg-tertiary"
                title={item.restricted ? "Only the people it names can see this request" : `Everyone in ${item.teamTitle || "the team"} can see this request`}>
                {item.restricted ? <><Lock aria-hidden size={12} />Restricted</> : item.teamTitle && <><Users aria-hidden size={12} />{item.teamTitle}</>}
              </span>
              {page.chip && <StatusDot {...page.chip} shape className="ml-auto shrink-0" />}
            </div>
            <div className={`${OBJECT} max-w-[80%] px-3.5 py-2`} title={page.asker ? (page.asker.you ? "You" : page.asker.name) : "Team request"}>
              <Markdown className="selectable md-talk" text={page.words} />
            </div>
          </li>

          <li className="message mt-2 empty:hidden"><SlackOriginLine work={item.id} /></li>
          <AssignRow item={item} />
          <li className="message mt-1 flex min-h-8 flex-wrap items-center gap-2 text-xs text-fg-secondary empty:hidden"><HandOver /></li>

          <li className="message">
            <PlanHeading title={page.runs.length > 1 ? "Runs" : "Run"} count={page.runs.length > 1 ? String(page.runs.length) : undefined} />
            {page.runs.length > 0 && (
              <PlanRows columns={columns} entering={runArrived} cards>
                {page.runs.map((run) => <RunRow key={run.id} run={run} driver={page.driver} me={me} columns={columns} />)}
              </PlanRows>
            )}
            {asked && <ComputerRequestRow item={item} shown={asked} />}
            {/* A request that waits on a computer says so above: no second line that nobody works on it. */}
            {asked && !page.idle?.web ? null : page.idle ? (
              <div className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 py-2">
                <p role="status" className="mr-auto text-fg-secondary">{page.idle.sentence}</p>
                {page.idle.web && <Button onClick={web}><Globe size={14} />Open on the web</Button>}
              </div>
            ) : page.reading && (
              <p role="status" className="flex min-h-12 items-center text-fg-secondary">Reading its runs…</p>
            )}
            {page.pullRequest && <PullRequestRow pullRequest={page.pullRequest} />}
            <ContinueHere className="mt-2" result={pageResult(item, team?.runs, page.pullRequest, !!hosted)} />
          </li>

          {page.needs.map((need) => (
            <NeedCard key={needKey(need)} need={need} entering={arrived(needKey(need))} onWeb={web} />
          ))}

          <SlackResultRow item={item} />
          <TeamChanges work={item.id} />
          <AgentChat work={item.id} />

          {steering && steering.instructions.length > 0 ? <Suggestions steering={steering} notes={team?.notes?.list} /> : null}
          <TeamNotes work={item.id} unsentOnly={!!steering?.instructions.length} />

          {moves.map((target) => {
            const asked = steering!.instructions.some(i => i.run === target.run && i.author === team?.user && i.body === moveText && i.status === "received");
            return (
              <li key={target.run} className="message flex flex-wrap items-center gap-2 text-xs text-fg-secondary">
                <span className="mr-auto">{target.host || "A teammate"} · Mac{target.agent && <> · Agent <code className="font-mono">{target.agent.slice(0, 8)}</code></>}</span>
                <Button disabled={asked || team?.busy} onClick={() => void store.askMove(target.run)}>{asked ? "Move requested" : "Ask to move to cloud"}</Button>
              </li>
            );
          })}
        </ol>
      </Stream>

      <div className="shrink-0 px-5 pb-5">
        {team?.error && <p role="alert" className="mb-2 text-xs text-danger">{team.error}</p>}
        {!team?.error && team?.notice && <p role="status" className="mb-2 text-xs text-fg-secondary">{team.notice}</p>}
        <Typing />
        {page.guidance.mode === "compose" ? (
          <TeamComposer
            key={item.id}
            work={item.id}
            onTyping={(typing) => store.typing(item.id, typing)}
            runOn={null}
            placeholder={page.guidance.placeholder}
            disabled={!!team?.busy}
            agentControls={<>
              <span className="flex h-7 items-center gap-1.5 px-1.5 whitespace-nowrap" title="The driver decides guidance for this request">
                <Users size={13} />{page.guidance.driver}
              </span>
              <OfferControl place="above-left" />
            </>}
            attach={{ off: null, pictures: GUIDANCE_PICTURES }}
            onSend={async (text, attachments) => (await store.suggest(text, attachments)) === true}
          />
        ) : (
          <div className="mx-1 flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-t border-hairline pt-4 text-xs text-fg-secondary">
            {page.guidance.driver && <span className="flex items-center gap-1.5"><Users size={13} />{page.guidance.driver}</span>}
            <span role="status" className="mr-auto">
              {page.guidance.mode === "read" ? page.guidance.line
                : page.guidance.mode === "unavailable"
                  ? (page.guidance.line ? `Guidance is unavailable. ${page.guidance.line}` : "Guidance is unavailable right now.")
                  : "Reading guidance…"}
            </span>
          </div>
        )}
      </div>
    </section>
  );
}

function needKey(need: TeamRequestNeed) {
  return need.kind === "offer" ? `offer:${need.id}:${need.revision}` : need.kind === "state" ? `state:${need.word}`
    : need.kind === "hosted" ? `hosted:${need.task}` : `next:${need.text}`;
}

function NeedCard({ need, entering, onWeb }: { need: TeamRequestNeed; entering: boolean; onWeb: () => void }) {
  const [{ team }, store] = useStore();
  const className = entering ? "mt-5 animate-vx-enter" : "mt-5";
  if (need.kind === "offer") {
    return (
      <li className={`${OBJECT} p-4 ${className}`} aria-label="Control offered">
        <CardState context="Driver" />
        <p className="mt-2.5 text-[15px] leading-[22px] font-medium">{need.from} offers you control of this request.</p>
        <p className="mt-1.5 text-fg-secondary">The driver decides which guidance reaches the agent.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="primary" disabled={team?.busy} onClick={() => void store.answerOffer(need.id, need.revision, true)}>Take control</Button>
          <Button variant="quiet" disabled={team?.busy} onClick={() => void store.answerOffer(need.id, need.revision, false)}>Decline</Button>
        </div>
      </li>
    );
  }
  if (need.kind === "hosted") {
    // This Mac hosts the request's run: its result, its question and teammates' guidance are decided on its run page.
    return (
      <li className={`${OBJECT} p-4 ${className}`} aria-label="Hosted on this Mac">
        <CardState tone={need.tone} word={need.word} context={THIS_HOST.name} />
        <p className="mt-2.5 text-[15px] leading-[22px] font-medium">{need.title}</p>
        <p className="mt-1.5 text-fg-secondary">{need.detail}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => store.show({ kind: "hosted", id: need.task })}><Laptop size={14} />Open the run</Button>
        </div>
      </li>
    );
  }
  if (need.kind === "state") {
    const question = need.question;
    const answers = question?.answers ?? [];
    return (
      <li className={`${OBJECT} p-4 ${className}`} aria-label={need.word}>
        <CardState tone={need.tone} word={need.word} />
        {question ? <>
          <p className="selectable mt-2.5 max-h-96 overflow-y-auto text-[15px] leading-[22px] font-medium whitespace-pre-wrap"><InlineMarkdown text={question.summary} /></p>
          {question.reason && <p className="selectable mt-1.5 text-fg-secondary"><InlineMarkdown text={question.reason} /></p>}
        </> : <>
          <p className="mt-2.5 text-[15px] leading-[22px] font-medium">{need.title}</p>
          <p className="mt-1.5 text-fg-secondary">{need.detail}</p>
        </>}
        {!need.answered && <div className="mt-3 flex flex-wrap gap-2">
          {question && answers.length ? answers.map((choice, index) => (
            <Button key={choice} variant={index === 0 ? "primary" : "quiet"} disabled={team?.busy}
              onClick={() => void store.answerTeamQuestion(question.id, choice)}>
              {CLOUD_ANSWER_LABELS[choice]}
            </Button>
          )) : <Button onClick={onWeb}><Globe size={14} />Open on the web</Button>}
        </div>}
      </li>
    );
  }
  return (
    <li className={`${OBJECT} p-4 ${className}`} aria-label="Next step">
      <CardState tone="waiting" word="Next" context={need.owner || undefined} />
      <p className="selectable mt-2.5 whitespace-pre-wrap"><InlineMarkdown text={need.text} /></p>
    </li>
  );
}

/** One run of the request: its agent and model, where it runs, its state, its clock and what it cost. Under its name,
 *  only who drives it, for the request's own run: never the run's own words. */
function RunRow({ run, driver, me, columns }: { run: TeamRequestRun; driver: string; me: string | null; columns: { clock: boolean; spend: boolean } }) {
  const place = runPlaceOf(run.host, me);
  const line = run.primary ? driver : "";
  return (
    <PlanRow
      // The card centres a run's one line; a mark beside a single line drops to sit on it (the plan's cells start at the top).
      mark={<span className={line ? "block" : "mt-2 block"}><ProductMark kind={run.agent} size={16} /></span>}
      name={run.name}
      nameAfter={run.model && <span className="min-w-0 truncate font-mono text-xs text-fg-tertiary">{run.model}</span>}
      step={line && <span className="block truncate">{line}</span>}
      host={place}
      status={run.status}
      clock={run.clock && <Elapsed facts={run.clock} />}
      spend={run.cost}
      columns={columns}
      title={[run.name, run.model, place?.text, line, run.status.word, run.cost].filter(Boolean).join(" · ")}
      card
    />
  );
}

/** The pull request it was published as: its number and its address to copy. Vix Code never opens an address read
 *  from an answer; the web is one press away in the title bar. */
function PullRequestRow({ pullRequest }: { pullRequest: CloudPullRequest }) {
  const { copied, copy } = useCopy(pullRequest.url);
  return (
    <div className="mt-2 flex min-h-9 min-w-0 items-center gap-2 text-xs text-fg-secondary" aria-label="Pull request">
      <GitPullRequest aria-hidden size={14} className="shrink-0" />
      <span className="shrink-0 text-fg">Pull request #{pullRequest.number}</span>
      <code className="selectable min-w-0 truncate font-mono" title={pullRequest.url}>{pullRequest.url}</code>
      <Button variant="quiet" className="ml-auto shrink-0" onClick={copy} aria-label={copied ? "Address copied" : "Copy address"}>
        {copied ? <Check aria-hidden size={14} /> : <Copy aria-hidden size={14} />}{copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}
