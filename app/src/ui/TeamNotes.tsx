import { Button, OBJECT, Segmented } from "@vixentio/ui";
import { StickyNote } from "lucide-react";
import { useState, type ComponentProps } from "react";

import { NOTE_MAX, type TeamNote } from "../model/teamNotes.ts";
import { Composer } from "./Composer.tsx";
import { MessageTime } from "./Events.tsx";
import { useArrivals } from "./motion.ts";
import { useStore } from "./useStore.ts";

const LABEL = <span className="inline-flex shrink-0 items-center gap-1"><StickyNote aria-hidden size={12} />Note to the team</span>;
const BUBBLE = `${OBJECT} selectable max-w-[80%] border-dashed! px-3.5 py-2 text-[14px] leading-[22px] whitespace-pre-wrap wrap-anywhere`;

/** One note in the thread: who wrote it, that it's a note, and when. Its author and the team's owner may delete it. */
export function NoteRow({ note, entering }: { note: TeamNote; entering: boolean }) {
  const [{ team }, store] = useStore();
  const [asking, setAsking] = useState(false);
  const you = note.author === team?.user;
  const problem = team?.notes?.problem?.note === note.id ? team.notes.problem.words : null;
  return (
    <li className={`message group flex flex-col ${you ? "items-end" : "items-start"}${entering ? " animate-vx-enter" : ""}`} aria-label="Note to the team">
      <div className={`mb-1.5 flex max-w-full min-w-0 items-center gap-1.5 text-xs text-fg-secondary ${you ? "flex-row-reverse" : ""}`}>
        <strong className="min-w-0 truncate font-medium text-fg">{you ? "You" : note.authorName || "Someone"}</strong>
        {LABEL}
        <MessageTime at={note.at} />
        {note.canRemove && !asking && (
          <button type="button" className="shrink-0 rounded-control px-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 hover:text-fg focus-visible:opacity-100"
            onClick={() => setAsking(true)}>Delete…</button>
        )}
      </div>
      <p className={BUBBLE}>{note.body}</p>
      {asking && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-fg-secondary">
          <span>Delete this note for everyone? This can’t be undone.</span>
          <Button size="sm" autoFocus onClick={() => setAsking(false)}>Keep</Button>
          <Button size="sm" variant="danger" disabled={!!team?.notes?.removing} onClick={() => void store.teamNotes.remove(note.id)}>Delete</Button>
        </div>
      )}
      {problem && <p role="alert" className="mt-1.5 text-xs text-danger">{problem}</p>}
    </li>
  );
}

/** A request's notes to the team, the oldest first, then the ones written here that haven't gone. `unsentOnly`: the
 *  others are already in the thread, between its guidance. */
export function TeamNotes({ work, unsentOnly = false }: { work: string; unsentOnly?: boolean }) {
  const [{ team }, store] = useStore();
  const arrived = useArrivals();
  const notes = team?.work === work ? team.notes : null;
  if (!notes) return null;
  return <>
    {!unsentOnly && notes.list.map((note) => <NoteRow key={note.id} note={note} entering={arrived(note.id)} />)}
    {notes.unsent.map((note) => (
      <li key={note.id} className="message flex flex-col items-end" aria-label="Note to the team, not sent yet">
        <div className="mb-1.5 flex flex-row-reverse items-center gap-1.5 text-xs text-fg-secondary">
          <strong className="font-medium text-fg">You</strong>{LABEL}<span>{note.problem ? "Not sent" : "Sending…"}</span>
        </div>
        <p className={`${BUBBLE} text-fg-secondary`}>{note.body}</p>
        {note.problem && (
          <div className="mt-2 flex flex-wrap items-center justify-end gap-2 text-xs">
            <span role="alert" className="text-danger">{note.problem}</span>
            <Button size="sm" onClick={() => store.teamNotes.retry(note.id)}>Retry</Button>
            <Button size="sm" variant="plain" onClick={() => store.teamNotes.discard(note.id)}>Delete</Button>
          </div>
        )}
      </li>
    ))}
  </>;
}

const TO = [{ value: "agent", label: "To the agent" }, { value: "note", label: "Note to the team" }] as const;

/**
 * A team request's composer. Where the team has notes, a switch says whom the words are for: the agent, as ever, or the
 * team. It starts at the agent each time (its key is the request's or the lane's), and the send button repeats it. A
 * note's words are kept apart from the agent's message, so leaving never turns one into the other, and nothing that
 * belongs to a message to an agent (attachments, prompts, its queue, earlier messages) is offered for a note.
 */
export function TeamComposer({ work, ...agent }: ComponentProps<typeof Composer> & { work: string }) {
  const [{ team }, store] = useStore();
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState("");
  const [own, setOwn] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const message = agent.draft ?? { text: own, edit: setOwn };
  // Once chosen it stays chosen, also when the team's notes go off meanwhile: the words must not go to the agent instead.
  const offered = noting || (team?.work === work && !!team.notes?.canWrite);

  /** The words go along to the other side of the switch. */
  function choose(to: "agent" | "note") {
    const next = to === "note";
    if (next === noting) return;
    const words = [message.text, note].filter((text) => text.trim()).join("\n\n");
    message.edit(next ? "" : words);
    setNote(next ? words : "");
    setNoting(next);
    setProblem(null);
  }

  // Both sides are one Composer, so pictures attached for the agent wait, out of sight, while a note is written.
  return <>
    {offered && (
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <Segmented<"agent" | "note"> label="Who this is for" value={noting ? "note" : "agent"} options={TO} onChange={choose} />
        {noting && <p className="text-xs text-fg-secondary">Everyone who can see this request can read it. Agents don’t.</p>}
      </div>
    )}
    {problem && <p role="alert" className="mb-2 text-xs text-danger">{problem}</p>}
    {noting ? (
      <Composer runOn={null} placeholder="Write a note to the team…" fieldLabel="Note to the team" sendLabel="Send note" disabled={false} maxLength={NOTE_MAX}
        onTyping={agent.onTyping} draft={{ text: note, edit: (text) => { setNote(text); setProblem(null); } }}
        onSend={(text) => {
          const refused = store.teamNotes.add(text);
          setProblem(refused);
          return refused === null;
        }} />
    ) : <Composer {...agent} draft={message} sendLabel={offered ? "Send to the agent" : undefined} />}
  </>;
}
