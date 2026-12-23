// Lessons kept from the person's corrections (model/lessons.ts): one offer when a request ends, what goes with a new
// request, and the list in Settings › Projects, where each can be taken back. Nothing is kept until a button is pressed.

import { Button, FIELD } from "@vixentio/ui";
import { ChevronRight, NotebookPen } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { LESSON_LIMIT, lessonsFor, type Lesson, type LessonOffer as Offer } from "../model/lessons.ts";
import type { Request } from "../model/request.ts";
import { proposeOutcome } from "../model/teamMemory.ts";
import { THIS_HOST } from "../model/words.ts";
import { SettingsGroup } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

const ASKS: Record<Offer["because"], string> = {
  message: "From your correction. Shorten it if you like.",
  edited: "You took part of this change back. What should the agent do next time?",
  thrownAway: "You archived this without publishing it. What should the agent do next time?",
};

/** A request that ended with something to keep: the person's words in a field, and their three choices. After they kept
 *  it, where it went. */
export function LessonOffer({ id }: { id: string }) {
  const [state, store] = useStore();
  const offer = store.lessons.offerFor(id);
  const kept = state.lessons.kept.find((lesson) => lesson.request === id);
  if (offer) return <Ask key={id} id={id} offer={offer} />;
  return kept ? <div className="mx-6 border-t border-hairline py-2.5"><Kept lesson={kept} /></div> : null;
}

/** In New request, where archiving leaves the person: the offer of the request they just archived. */
export function LessonWaiting() {
  const [state, store] = useStore();
  const id = store.lessons.waiting();
  const offer = id ? store.lessons.offerFor(id) : null;
  return id && offer ? <div className="mb-2 rounded-card border border-hairline"><Ask key={id} id={id} offer={offer} of={state.requests[id]?.title} /></div> : null;
}

function Ask({ id, offer, of }: { id: string; offer: Offer; of?: string }) {
  const [{ lessons, requests }, store] = useStore();
  const [words, setWords] = useState(offer.words);
  const title = useId();
  const project = requests[id]!.projectId;
  useEffect(() => { store.lessons.ready(project); }, [project]);
  const team = store.lessons.teamOf(project);
  const busy = lessons.busy === id, off = !!lessons.busy || !words.trim();
  const problem = lessons.problem?.id === id ? lessons.problem.words : null;
  return (
    <section aria-labelledby={title} className={of === undefined ? "mx-6 border-t border-hairline py-3" : "p-3"}>
      <h2 id={title} className="flex min-w-0 items-center gap-1.5 font-medium text-fg">
        <NotebookPen size={13} aria-hidden className="shrink-0 text-fg-tertiary" /><span className="shrink-0">Keep a lesson for next time?</span>
        {of && <span className="min-w-0 truncate text-xs font-normal text-fg-tertiary">{of}</span>}
      </h2>
      <p id={`${title}-ask`} className="mt-0.5 text-xs text-fg-secondary">{ASKS[offer.because]}</p>
      <input aria-label="The lesson" aria-describedby={`${title}-ask`} aria-invalid={!!problem} className={`${FIELD} mt-2 w-full`} value={words} maxLength={LESSON_LIMIT}
        placeholder="For example: use the theme’s tokens, not hex colours" onChange={(event) => setWords(event.target.value)} />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={off} title={`Agents get it with your next requests in this project, on ${THIS_HOST.inSentence}`} onClick={() => store.lessons.keep(id, words)}>Only me, in this project</Button>
        {team && <Button size="sm" disabled={off} title={proposeOutcome(team.role ?? null)} onClick={() => void store.lessons.propose(id, words)}>{busy ? "Proposing…" : `Propose to ${team.teamTitle}`}</Button>}
        <Button size="sm" variant="plain" disabled={busy} onClick={() => store.lessons.dismiss(id)}>Don’t keep</Button>
      </div>
      {problem && <p role="alert" className="mt-2 text-xs text-warning">{problem}</p>}
    </section>
  );
}

/** Where a kept lesson is, in words. */
function where(lesson: Lesson, store: ReturnType<typeof useStore>[1]): string {
  if (!lesson.team) return "Only you, in this project";
  const item = store.lessons.itemOf(lesson.team);
  const state = item?.state === "asked" ? ", waits for an approver" : item?.state === "saved" ? ", saved in team memory" : item ? ", no longer in team memory" : "";
  return `Proposed to ${lesson.team.title}${state}`;
}

/** One kept lesson: its words, where it went, and Remove. */
function Kept({ lesson, project }: { lesson: Lesson; project?: string }) {
  const [{ lessons }, store] = useStore();
  const problem = lessons.problem?.id === lesson.id ? lessons.problem.words : null;
  const { team } = lesson;
  return (
    <div className="flex min-w-0 items-start gap-3">
      <div className="min-w-0 flex-1">
        <p className="selectable wrap-anywhere text-fg">{lesson.text}</p>
        <p className="mt-0.5 text-xs text-fg-tertiary">{project ?? "Lesson kept"} · {where(lesson, store)}</p>
        {problem && <p role="alert" className="mt-1 text-xs text-warning">{problem}</p>}
      </div>
      {team && <Button size="sm" variant="plain" onClick={() => store.show({ kind: "memory", share: team.share, project: team.project })}>Team memory</Button>}
      <Button size="sm" variant="plain" disabled={!!lessons.busy} aria-label={`Remove the lesson: ${lesson.text}`} onClick={() => void store.lessons.remove(lesson.id)}>
        {lessons.busy === lesson.id ? "Removing…" : "Remove"}
      </Button>
    </div>
  );
}

const count = (n: number) => `${n} ${n === 1 ? "lesson" : "lessons"} you kept`;

/** Over New request's box: the lessons its agents also get, readable before it's sent. */
export function LessonsBlock({ project }: { project: string }) {
  const [{ lessons }, store] = useStore();
  const [open, setOpen] = useState(false);
  const mine = lessonsFor(lessons.kept, project);
  return (
    <div role="group" aria-label="Lessons for this project" className="mb-2 rounded-card border border-hairline text-xs">
      <div className="flex min-h-9 items-center gap-2 pr-1.5 pl-3">
        <NotebookPen size={13} aria-hidden className="shrink-0 text-fg-tertiary" />
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex h-7 min-w-0 flex-1 items-center gap-1 rounded-control text-left text-fg-secondary hover:text-fg">
          <ChevronRight size={12} aria-hidden className={`shrink-0 transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
          <span className="truncate">The agent also gets {count(mine.length)}</span>
        </button>
        <Button size="sm" variant="plain" onClick={() => store.show({ kind: "settings", section: "projects" })}>Change</Button>
      </div>
      {open && <ul className="max-h-40 list-disc overflow-auto border-t border-hairline py-2 pr-3 pl-8 text-fg-secondary">{mine.map((lesson) => <li key={lesson.id} className="selectable py-0.5 wrap-anywhere">{lesson.text}</li>)}</ul>}
    </div>
  );
}

/** Over a request's own words: the lessons its agents started with, exactly as they got them. */
export function LessonLine({ request }: { request: Request }) {
  if (!request.lessons) return null;
  return (
    <details className="mb-1.5 max-w-[80%] text-right text-xs" data-find-skip="">
      <summary className="cursor-default rounded-row py-0.5 text-fg-tertiary hover:text-fg">Started with {count(request.lessons.split("\n").length - 1)}</summary>
      <pre className="selectable mt-1 max-h-64 overflow-auto rounded-control border border-hairline px-3 py-2 text-left font-mono text-[11px] leading-4 whitespace-pre-wrap wrap-anywhere">{request.lessons}</pre>
    </details>
  );
}

/** Settings › Projects: every lesson kept from this computer, and where each one went. */
export function LessonsGroup() {
  const [{ lessons, projects }, store] = useStore();
  const teams = [...new Set(lessons.kept.flatMap((lesson) => (lesson.team ? [lesson.project] : [])))].join();
  useEffect(() => { for (const project of teams.split(",").filter(Boolean)) store.lessons.ready(project); }, [teams]);
  return (
    <SettingsGroup title="Lessons" note={lessons.kept.length || undefined} terms={["Lessons", "Corrections", "Next time", ...lessons.kept.map((lesson) => lesson.text)]}
      description={`From your corrections. Kept on ${THIS_HOST.inSentence}, and sent with your new requests in that project.`}
      more="A lesson you proposed to a team is in its memory, for every agent run of the team.">
      {lessons.kept.length
        ? <ul className="divide-y divide-hairline">{lessons.kept.map((lesson) => (
          <li key={lesson.id} className="px-4 py-3"><Kept lesson={lesson} project={projects.find((each) => each.id === lesson.project)?.name ?? "A removed project"} /></li>
        ))}</ul>
        : <p className="px-4 py-4 text-fg-secondary">None yet. Vix Code asks once when a request you corrected ends.</p>}
    </SettingsGroup>
  );
}
