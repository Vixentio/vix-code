import { Button, CardState, Menu, MenuItem, OBJECT, PICKER, Select, StatusDot } from "@vixentio/ui";
import { ChevronDown, CornerDownLeft, FileCode, GitPullRequest, ShieldCheck, UserRoundPlus } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

import { INBOUND_POLICIES, INBOUND_WORDS, messageRoute, type InboundPolicy } from "../model/agentMessages.ts";
import { CLOUD_CHANGE_WORDS, type CloudChange } from "../model/cloudReview.ts";
import { NEXT_STEP_LIMIT } from "../model/handovers.ts";
import type { Request } from "../model/request.ts";
import { isRunning } from "../model/thread.ts";
import { changeShareWords, sharedTotals, waitingWords, type ChangeShare, type ReviewWait, type SharedChange } from "../model/teamReview.ts";
import type { AgentChatState, ChangeShareState } from "../teamReviewWatch.ts";
import { EMPTY_AGENT_CHAT, EMPTY_CHANGE_SHARE } from "../teamReviewWatch.ts";
import { DiffPanel } from "./DiffPanel.tsx";
import { Markdown } from "./Markdown.tsx";
import { MessageTime } from "./Events.tsx";
import { Face, Suggestions } from "./Team.tsx";
import { useStore } from "./useStore.ts";

/** A section's heading in a request's column: small, muted, with an optional count. */
function Heading({ title, count }: { title: string; count?: number }) {
  return (
    <h2 className="flex h-7 items-center gap-1.5 text-xs font-medium text-fg-secondary">
      {title}{count !== undefined && <span className="font-mono text-[11px] font-normal text-fg-tertiary tabular-nums">{count}</span>}
    </h2>
  );
}

/**
 * Agents' messages to this request's runs, and what each run does with them. A held one waits for the request's owner or
 * the team's owner: Deliver hands it to the agent as guidance (its own mode and guard still decide everything), Discard
 * drops it. Whoever may manage a run sets its inbound policy here; everyone else reads it. Shows nothing until the server
 * answers, and nothing at all on a server without agents' messages.
 */
export function AgentChat({ work }: { work: string }) {
  const [, store] = useStore();
  const [chat, setChat] = useState<AgentChatState>(EMPTY_AGENT_CHAT);
  const [controls, setControls] = useState<ReturnType<typeof store.watchAgentChat>>(null);
  useEffect(() => {
    const watch = store.watchAgentChat(work, setChat);
    setControls(watch);
    return () => watch?.dispose();
  }, [store, work]);
  const handles = chat.settings?.handles ?? [];
  if (!chat.loaded || (!chat.messages.length && !handles.length)) return null;
  const held = chat.messages.filter((m) => m.status === "held");
  const settled = chat.messages.filter((m) => m.status !== "held").slice(0, 5);
  return (
    <li className="message mt-6" aria-label="Messages from agents">
      <Heading title="Messages from agents" count={held.length || undefined} />
      {held.map((m) => (
        <div key={m.id} className={`${OBJECT} mt-2 p-4`}>
          <CardState word="Held for you" context={<>{messageRoute(m)}{m.at !== null && <> · <MessageTime at={m.at} /></>}</>} />
          <Markdown className="selectable mt-2.5 md-talk" text={m.body} />
          {chat.canDecide ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button variant="primary" disabled={chat.busy} onClick={() => void controls?.decide(m.id, true)}>Deliver</Button>
              <Button variant="quiet" disabled={chat.busy} onClick={() => void controls?.decide(m.id, false)}>Discard</Button>
              <span className="text-xs text-fg-tertiary">Delivered, it reaches the agent as guidance.</span>
            </div>
          ) : <p className="mt-3 text-xs text-fg-secondary">The request’s owner or the team’s owner decides this.</p>}
        </div>
      ))}
      {settled.length > 0 && (
        <ul className="mt-2">
          {settled.map((m) => (
            <li key={m.id} className="flex min-h-8 min-w-0 items-center gap-2 text-xs text-fg-secondary">
              <StatusDot tone={m.status === "delivered" ? "done" : "draft"} word={m.status === "delivered" ? "Delivered" : m.status === "refused" ? "Refused" : "Discarded"} />
              <span className="min-w-0 flex-1 truncate">{messageRoute(m)}</span>
              {m.at !== null && <span className="shrink-0 font-mono text-[11px] text-fg-tertiary"><MessageTime at={m.at} /></span>}
            </li>
          ))}
        </ul>
      )}
      {handles.length > 0 && (
        <div className="mt-3">
          {handles.map((h) => (
            <div key={h.id} className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-secondary">
              <code className="min-w-0 truncate font-mono text-[11px] text-fg" title={h.name}>{h.label || h.name}</code>
              <span className="mr-auto">From other agents</span>
              {chat.settings?.canManage ? (
                <Select<InboundPolicy> size="sm" label={`Messages from other agents to ${h.label || h.name}`} value={h.inbound}
                  disabled={chat.busy} width="min-w-44"
                  options={INBOUND_POLICIES.map((policy) => ({ value: policy, label: INBOUND_WORDS[policy].label }))}
                  onChange={(policy) => void controls?.setPolicy(h.id, policy)} />
              ) : <span className="text-fg">{INBOUND_WORDS[h.inbound].label}</span>}
            </div>
          ))}
          {handles[0] && <p className="text-xs text-fg-tertiary">{INBOUND_WORDS[handles.length === 1 ? handles[0].inbound : "hold"].detail}
            {handles.some((h) => h.source !== "own") && " Until it’s set here, the project’s default applies."}</p>}
        </div>
      )}
      {chat.error && <p role="alert" className="mt-2 text-xs text-danger">{chat.error}</p>}
    </li>
  );
}

/**
 * Hands the open team request's next step to a teammate who may take it (a commenter or above, never oneself): pick the
 * person, write the step in one line, send. They accept or decline it in their Needs you; until then it reads "Waiting
 * for …" here and in the sender's Needs you. Who may hand it over is the server's to decide again.
 */
export function HandOver({ place = "below-left" }: { place?: "below-left" | "above-left" }) {
  const [{ team }, store] = useStore();
  const [to, setTo] = useState<{ user: string; name: string } | null>(null);
  const [words, setWords] = useState("");
  if (!team?.handoffs) return null;
  const waiting = team.handoffs.nextStep;
  if (waiting) {
    return <span role="status" className="text-xs text-fg-tertiary">Next step handed to {waiting.recipientName || "a teammate"} · Waiting</span>;
  }
  const me = team.members.find((m) => m.user === team.user);
  if (!me || (me.role !== "owner" && me.role !== "editor")) return null;
  const candidates = team.members.filter((m) => m.user !== team.user && m.role && m.role !== "viewer");
  if (!candidates.length) return null;
  async function send(event: FormEvent) {
    event.preventDefault();
    if (!to) return;
    if (await store.handOver(to.user, words)) { setTo(null); setWords(""); }
  }
  if (to) {
    return (
      <form onSubmit={(event) => void send(event)} className="flex min-w-0 flex-1 basis-full items-center gap-2" aria-label={`Hand the next step to ${to.name}`}>
        <Face name={to.name} small />
        <input autoFocus type="text" value={words} maxLength={NEXT_STEP_LIMIT} disabled={team.busy}
          aria-label={`The next step for ${to.name}`} placeholder={`What ${to.name} does next`}
          onChange={(event) => setWords(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setTo(null); } }}
          className="h-8 min-w-0 flex-1 rounded-control bg-fill px-2.5 text-[13px] text-fg outline-none placeholder:text-fg-tertiary" />
        <Button size="sm" variant="primary" type="submit" disabled={team.busy || !words.trim()}><CornerDownLeft size={12} />Hand over</Button>
        <Button size="sm" variant="plain" type="button" onClick={() => setTo(null)}>Cancel</Button>
      </form>
    );
  }
  return (
    <Menu label="Hand over the next step" place={place} width="w-60" triggerClassName={PICKER}
      trigger={<><UserRoundPlus size={12} aria-hidden />Hand over<ChevronDown size={12} aria-hidden /></>}>
      {candidates.map((m) => (
        <MenuItem key={m.user} disabled={team.busy} onClick={() => setTo({ user: m.user, name: m.name })}>
          <Face name={m.name} small /><span className="min-w-0 truncate">{m.name}</span>
        </MenuItem>
      ))}
    </Menu>
  );
}

/** The counts of what reached reviewers, in mono: "3 files +12 −4". */
function Totals({ share }: { share: ChangeShare }) {
  const totals = sharedTotals(share);
  if (!totals) return null;
  return (
    <span className="font-mono text-[11px] text-fg-secondary">
      {totals.files} {totals.files === 1 ? "file" : "files"} <span className="text-success">+{totals.added}</span> <span className="text-danger">−{totals.removed}</span>
    </span>
  );
}

/**
 * Review's team block for a request on this computer in a team project: whether its change reaches the team's reviewers
 * (the project's switch, what the server has), the project's review rule, and what teammates suggested. The team's owner
 * may turn the switch on here; the core asks natively first. A Publish from this computer doesn't wait for the team: it
 * says so rather than pretend.
 */
export function LocalTeamReview({ request, followed = false }: { request: Request; followed?: boolean }) {
  const [{ team }, store] = useStore();
  const local = request.localTeam?.status === "shared" ? request.localTeam : null;
  const [state, setState] = useState<ChangeShareState>(EMPTY_CHANGE_SHARE);
  const [controls, setControls] = useState<ReturnType<typeof store.watchChangeShare>>(null);
  useEffect(() => {
    if (!local) return;
    const watch = store.watchChangeShare({ work: request.id, share: local.share, project: local.project }, setState);
    setControls(watch);
    return () => watch?.dispose();
  }, [store, request.id, local?.share, local?.project]);
  if (!local || !state.loaded) return null;
  const finished = request.lanes.every((lane) => !lane.thread || !isRunning(lane.thread));
  const share = state.share;
  const fromTeam = team?.work === request.id && team.steering
    ? { ...team.steering, instructions: team.steering.instructions.filter((item) => item.author !== team.user) } : null;
  return (
    <section aria-label="Team review" className="mt-6 px-1">
      <h2 className="flex min-h-8 items-center gap-2 text-[13px] text-fg">
        <ShieldCheck size={14} aria-hidden className="shrink-0 text-fg-tertiary" />Team review
        {share && <span className="ml-auto"><Totals share={share} /></span>}
      </h2>
      {share && <p className="text-xs leading-[18px] text-fg-secondary">{changeShareWords(share, finished, local.teamTitle)}</p>}
      {share?.kind === "off" && share.canSet && (
        <Button className="mt-2.5" disabled={state.busy} onClick={() => void controls?.turnOn()}>Show changes to reviewers</Button>
      )}
      {state.notice && <p role="status" className="mt-2 text-xs text-fg-secondary">{state.notice}</p>}
      {state.error && <p role="alert" className="mt-2 text-xs text-danger">{state.error}</p>}
      {state.reviewRequired && !followed && (
        <p className="mt-2 text-xs leading-[18px] text-fg-secondary">
          {local.teamTitle} asks for a teammate’s review before publishing. Publishing from this computer doesn’t wait for it,
          so ask a teammate to look at this change first.
        </p>
      )}
      {fromTeam && fromTeam.instructions.length > 0 && (
        <div className="mt-4">
          <Heading title="From the team" count={fromTeam.instructions.length} />
          <ol className="leading-5 wrap-anywhere"><Suggestions steering={fromTeam} request={request} /></ol>
        </div>
      )}
    </section>
  );
}

/**
 * A teammate's request opened as a page: its agents' changes as reviewers read them, one at a time, with their diffs.
 * Comments go to the request's driver through the page's composer, as suggestions. Viewers, and a project with the switch
 * off, get the server's reason instead.
 */
export function TeamChanges({ work }: { work: string }) {
  const [, store] = useStore();
  const [share, setShare] = useState<ChangeShare | null>(null);
  const [open, setOpen] = useState<SharedChange | null>(null);
  const [change, setChange] = useState<CloudChange | null>(null);
  useEffect(() => {
    let live = true;
    void store.teamChanges.list(work).then((answer) => { if (live) setShare(answer); });
    return () => { live = false; };
  }, [store, work]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setChange({ kind: "loading" });
    void store.teamChanges.read(work, open).then((answer) => { if (live) setChange(answer); });
    return () => { live = false; };
  }, [store, work, open?.run, open?.agent]);
  if (!share || share.kind === "notReader") return null;
  const available = share.kind === "on" ? share.changes.filter((c) => c.state === "available") : [];
  return (
    <li className="message mt-6" aria-label="Changes for review">
      <Heading title="Changes for review" count={available.length || undefined} />
      {share.kind === "off" && <p className="text-xs text-fg-secondary">{CLOUD_CHANGE_WORDS.switchedOff}</p>}
      {share.kind === "on" && !available.length && (
        <p className="text-xs text-fg-secondary">{share.changes.some((c) => c.state === "updating")
          ? CLOUD_CHANGE_WORDS.updating : "No change has reached reviewers yet. It arrives when an agent finishes."}</p>
      )}
      {available.map((c, index) => (
        <button key={c.run} type="button" aria-expanded={open?.run === c.run}
          className="flex min-h-9 w-full min-w-0 items-center gap-2 rounded-row px-2 text-left text-xs text-fg-secondary hover:bg-hover"
          onClick={() => { setOpen(open?.run === c.run ? null : c); setChange(null); }}>
          <FileCode size={13} aria-hidden className="shrink-0 text-fg-tertiary" />
          <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{available.length > 1 ? `Agent ${index + 1}` : "This request’s change"}</span>
          <span className="font-mono text-[11px]">{c.files ?? 0} {c.files === 1 ? "file" : "files"} <span className="text-success">+{c.added ?? 0}</span> <span className="text-danger">−{c.removed ?? 0}</span></span>
        </button>
      ))}
      {open && change && (change.kind === "shown" ? (
        <div className={`${OBJECT} mt-2 h-[420px] overflow-hidden`}><DiffPanel key={open.run} cloud={change} /></div>
      ) : (
        <p role="status" className="mt-2 text-xs text-fg-secondary">
          {change.kind === "loading" ? "Reading the change…" : change.kind === "failed" ? CLOUD_CHANGE_WORDS.failed : CLOUD_CHANGE_WORDS[change.reason]}
        </p>
      ))}
      {open && change?.kind === "shown" && (
        <p className="mt-2 text-xs text-fg-tertiary">Your comments go to whoever drives this request, as suggestions. Write them below.</p>
      )}
    </li>
  );
}

/** A cloud run's Publish while the team's review holds it: the button stays, disabled, and says whom it waits for. */
export function WaitingForReview({ work, team: teamTitle }: { work: string; team?: string }) {
  const [{ team, account }, store] = useStore();
  const [wait, setWait] = useState<ReviewWait | null>(null);
  useEffect(() => {
    const watch = store.watchReviewWait(work, setWait);
    return () => watch?.dispose();
  }, [store, work]);
  const members = team?.work === work ? team.members : [];
  const words = waitingWords(wait, members, account?.userId ?? null, teamTitle || "the team") ?? "Waiting for the team’s review";
  return (
    <Button variant="quiet" disabled title="Publish waits on the server until the team approves">
      <GitPullRequest size={14} />{words}
    </Button>
  );
}
