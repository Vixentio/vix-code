import { Button, CardState, Menu, MenuItem, OBJECT, PICKER, StatusDot } from "@vixentio/ui";
import { Check, ChevronDown } from "lucide-react";
import { useState } from "react";

import { moveText } from "../model/move.ts";
import type { CloudSteering } from "../model/cloudWatch.ts";
import type { Lane, Request } from "../model/request.ts";
import { laneID, typingLine, viewers } from "../model/team.ts";
import { inTimeOrder, type TeamNote } from "../model/teamNotes.ts";
import { useArrivals } from "./motion.ts";
import { NoteRow } from "./TeamNotes.tsx";
import { HandOver } from "./TeamReview.tsx";
import { useStore } from "./useStore.ts";

const tabs = { grid: "Grid", diff: "Diff", terminal: "Activity", thread: "Thread" };

export function Face({ name, small }: { name: string; small?: boolean }) {
  const words = name.split(/\s+/);
  const initials = [words[0], ...(words.length > 1 ? [words.at(-1)] : [])].map(w => Array.from(w ?? "")[0]).join("");
  return <span aria-hidden className={`inline-flex shrink-0 items-center justify-center rounded-full border border-edge bg-surface-raised text-[11px] font-medium text-fg-secondary ${small ? "size-[22px]" : "size-[26px]"}`}>
    {initials.toLocaleUpperCase()}
  </span>;
}

function Faces({ people, small }: { people: ReturnType<typeof viewers>; small?: boolean }) {
  const limit = small ? 2 : 5;
  if (!people.length) return null;
  const names = people.map(p => p.name).join(", ");
  return <span className="inline-flex shrink-0 items-center gap-0.5" role="img" aria-label={names} title={names}>
    {people.slice(0, limit).map(p => <Face key={p.user} name={p.name} small={small} />)}
    {people.length > limit && <span className="pl-2 text-xs text-fg-secondary">+{people.length - limit}</span>}
  </span>;
}

export function LaneFaces({ lane }: { lane: Lane }) {
  const [{ team }] = useStore();
  return team && <Faces people={viewers(team, lane)} small />;
}

/** Who else is writing to this request, above its message box. Its line is kept while others are here, so nothing jumps. */
export function Typing({ lane }: { lane?: Lane }) {
  const [{ team }] = useStore();
  if (!team?.people.some((look) => look.user !== team.user)) return null;
  return <p className="h-5 truncate px-1 text-xs text-fg-secondary">{typingLine(team, lane)}</p>;
}

export function People({ request }: { request?: Request }) {
  const [{ team }] = useStore();
  if (!team?.people.length) return null;
  const people = viewers(team);
  return (
    <Menu popover label="People here" place="below-right" width="w-72" panelClassName="max-h-[70vh] overflow-auto"
      triggerClassName="flex h-7 items-center gap-1 rounded-control px-1.5 hover:bg-hover"
      trigger={<><Faces people={people} /><ChevronDown size={13} className="text-fg-secondary" /></>}>
        <h2 className="mb-2 text-xs font-medium text-fg-secondary">Here now</h2>
        {people.map(person => {
          const lane = person.lane && request?.lanes.find(l => laneID(l) === person.lane);
          const location = [lane ? lane.name : person.lane && person.lane !== team.work && `Agent ${person.lane.slice(0, 8)}`, person.tab && tabs[person.tab]].filter(Boolean).join(" · ");
          return <div key={person.user} className="flex items-center gap-2.5 py-1.5">
            <Face name={person.name} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{person.name}{person.user === team.user && person.name !== "You" && " (you)"}</p>
              <p className="truncate text-xs text-fg-secondary">{person.typing ? "Typing…" : location || "Request"}</p>
            </div>
            {person.user === team.handoffs?.driver && <span className="text-xs text-fg-secondary">Driver</span>}
          </div>;
        })}
    </Menu>
  );
}

/** Offer control of the request to a teammate who may drive it, or hand it back to whoever drove before. Each choice
 *  sends the offer at once; the teammate takes it or declines it. */
export function OfferControl({ place = "below-left" }: { place?: "below-left" | "above-left" }) {
  const [{ team }, store] = useStore();
  const control = team?.handoffs;
  if (!team || !control?.canTransfer) return null;
  const candidates = team.members.filter(m => m.eligible && m.user !== team.user && m.user !== control.driver);
  const previous = candidates.find(m => m.user === control.previous);
  if (!candidates.length) return null;
  return <>
    {previous && <button type="button" className={PICKER} disabled={team.busy} title={`Offer control back to ${previous.name}`}
      onClick={() => void store.offerDriver(previous.user)}>Hand back</button>}
    {(!previous || candidates.length > 1) && (
      <Menu label="Offer control" place={place} width="w-60" trigger={<>Offer control<ChevronDown size={12} /></>}>
        {candidates.map(m => (
          <MenuItem key={m.user} disabled={team.busy} onClick={() => void store.offerDriver(m.user)}>
            <Face name={m.name} small /><span className="min-w-0 truncate">{m.name}</span>
          </MenuItem>
        ))}
      </Menu>
    )}
  </>;
}

export function Driver({ steering }: { steering?: CloudSteering | null }) {
  const [{ team }, store] = useStore();
  if (!team) return null;
  const control = team.handoffs;
  const offer = control?.offer;
  const driver = control ? control.driver : steering?.driver;
  const name = control?.name || (driver === steering?.driver && steering?.driverName) || team.members.find(m => m.user === driver)?.name;
  if (!driver && !offer && !control?.canTransfer && !team.error && !team.unavailable) return null;
  return <>
    {/* Who drives a cloud run, as one quiet row under the strip: their face and words, then an offer's answers at the
        right in small buttons. */}
    <div className="mt-2 flex min-h-8 flex-wrap items-center gap-2 text-xs text-fg-secondary">
      {driver && name && <Face name={name} small />}
      {driver && <span title="The driver decides guidance for this request">{name ? <><span className="text-fg">{name}</span> drives</> : driver === team.user ? "You drive" : "Driver assigned"}</span>}
      {!driver && control && <span>No driver</span>}
      {offer?.waitingForHost ? <StatusDot tone="needs-you" word="Waiting for host" /> :
        offer?.recipient === team.user ? <span className="ml-auto flex shrink-0 items-center gap-1">
          <Button size="sm" disabled={team.busy} onClick={() => void store.answerOffer(offer.id, offer.revision, true)}>Take control</Button>
          <Button size="sm" variant="plain" disabled={team.busy} onClick={() => void store.answerOffer(offer.id, offer.revision, false)}>Decline</Button>
        </span> : offer ? <span className="text-fg-tertiary">· Waiting for {offer.name || "recipient"}</span> : <OfferControl />}
      <HandOver />
      {team.unavailable && <span role="status">Can’t refresh driver</span>}
    </div>
    {team.error && <p role="alert" className="mt-1 text-xs text-danger">{team.error}</p>}
  </>;
}

const statusWords: Record<string, string> = {
  received: "Waiting for driver", accepted: "Accepted", queued: "Queued for agent", applied: "Applied",
  rejected: "Dismissed", declined: "Dismissed", withdrawn: "Withdrawn", expired: "Expired",
};

/** Guidance as a thread: who suggested what and what became of it. A teammate's words are a bubble at the left with
 *  their name and its outcome above it, the person's own at the right, as the conversation draws messages. One waiting
 *  for the driver is a card, its state line first, with Accept and Dismiss for whoever may decide; one that arrives
 *  while the request is open moves in once. `notes`: people's notes to each other, each where its time puts it. */
export function Suggestions({ steering, thread, request, notes = [] }: { steering: CloudSteering; thread?: string; request?: Request; notes?: readonly TeamNote[] }) {
  const [{ team }, store] = useStore();
  const [busy, setBusy] = useState(false);
  const arrived = useArrivals();
  async function decide(id: string, revision: number, accept: boolean) {
    setBusy(true);
    try {
      if (thread) await store.decide(thread, id, accept, revision);
      else await store.decideShared(id, accept, revision);
    } finally { setBusy(false); }
  }
  return inTimeOrder(steering.instructions, notes).map(row => {
    if ("note" in row) return <NoteRow key={row.note.id} note={row.note} entering={arrived(row.note.id)} />;
    const item = row.guidance;
    const lane = item.agent && request?.lanes.find(l => laneID(l) === item.agent);
    const open = item.status === "received";
    const enter = arrived(item.id) ? " animate-vx-enter" : "";
    const you = item.author === team?.user;
    const author = you ? "You" : item.authorName;
    const agent = lane ? lane.name : !thread && item.agent ? <code className="font-mono text-[11px]">Agent {item.agent.slice(0, 8)}</code> : null;
    const who = <>{author || "Someone"} suggested{agent && <> · {agent}</>}</>;
    if (open) {
      return <li key={item.id} className={`mt-5 ${OBJECT} p-4${enter}`} aria-label="Suggested guidance">
        <CardState word={statusWords.received} context={who} />
        <p className="selectable mt-2.5 text-[14px] leading-[22px] whitespace-pre-wrap wrap-anywhere">{item.body}</p>
        {steering.canDecide && <div className="mt-3 flex flex-wrap items-center gap-2">
          {item.body === moveText ? <span className="text-xs text-fg-secondary">Only the person hosting this lane can move it.</span> :
            <Button variant="primary" disabled={busy || team?.busy} onClick={() => void decide(item.id, item.revision, true)}>Accept</Button>}
          <Button variant="quiet" disabled={busy || team?.busy} onClick={() => void decide(item.id, item.revision, false)}>Dismiss</Button>
        </div>}
      </li>;
    }
    const done = item.status === "accepted" || item.status === "applied";
    return <li key={item.id} className={`message flex flex-col ${you ? "items-end" : "items-start"}${enter}`}>
      <div className={`mb-1.5 flex max-w-full min-w-0 items-center gap-1.5 text-xs text-fg-secondary ${you ? "flex-row-reverse" : ""}`}>
        <span className="min-w-0 truncate"><strong className="font-medium text-fg">{author || "Someone"}</strong> suggested{agent && <> · {agent}</>}</span>
        <span className="inline-flex shrink-0 items-center gap-1 text-fg-tertiary">
          {done && <Check aria-hidden size={12} className="text-success" />}
          {statusWords[item.status] ?? item.status}
        </span>
      </div>
      <p className={`${OBJECT} selectable max-w-[80%] px-3.5 py-2 text-[14px] leading-[22px] whitespace-pre-wrap wrap-anywhere`}>{item.body}</p>
    </li>;
  });
}
