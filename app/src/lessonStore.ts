// The lessons the person kept (model/lessons.ts): in this window's storage on this computer, and, when they chose it, in
// the team's memory through its own proposal path (teamMemoryStore.ts). Nothing is kept until they press a button.

import { answer, keepLesson, lessonOffer, lessonProblem, lessonsBlock, LESSONS_KEPT, lessonText, NO_LESSONS, parseLessons, type Lesson, type LessonOffer, type Lessons } from "./model/lessons.ts";
import { matchedTeam } from "./model/request.ts";
import { mayWrite, type MemoryDecision, type MemoryDraft, type MemoryItem } from "./model/teamMemory.ts";
import { memoryKey } from "./teamMemoryStore.ts";
import type { State } from "./store.ts";

/** The items one read of a team's memory holds at most (model/teamMemory.ts). */
const MEMORY_LIST = 500;
export const LESSONS_KEY = "vix.lessons";

export interface LessonsState extends Lessons {
  /** The request whose offer, or the lesson whose Remove, is at work. */
  busy: string | null;
  problem: { id: string; words: string } | null;
}
export const EMPTY_LESSONS: LessonsState = { ...NO_LESSONS, busy: null, problem: null };

interface Memory {
  load(share: string, project: string, force?: boolean): Promise<void>;
  propose(share: string, project: string, draft: MemoryDraft, item?: string): Promise<boolean>;
  decide(share: string, project: string, item: string, decision: MemoryDecision): Promise<boolean>;
}

export function createLessons(ports: { preferences?: Pick<Storage, "getItem" | "setItem">; newID(): string; now(): number }, read: () => State,
  set: (change: Partial<LessonsState>) => void, hooks: { memory: Memory; tookBack(thread: string): boolean }) {
  let started = 0;
  /** False: this computer's storage is full or missing, so nothing was kept. */
  function put(next: Lessons): boolean {
    try {
      ports.preferences?.setItem(LESSONS_KEY, JSON.stringify({ kept: next.kept, answered: next.answered }));
    } catch {
      return false;
    }
    set({ kept: next.kept, answered: next.answered, problem: null });
    return true;
  }
  const refuse = (id: string, words: string) => { set({ busy: null, problem: { id, words } }); return false; };

  const offerFor = (id: string): LessonOffer | null => {
    const { requests, lessons } = read();
    const request = requests[id];
    return !request || lessons.answered.includes(id) ? null : lessonOffer(request, hooks);
  };

  /** The team this folder is, when the person may write to its memory now; the reason isn't said, the choice is just not there. */
  function teamOf(project: string) {
    const { account, teamProjects, teamMemory } = read();
    const link = account?.signedIn ? matchedTeam(project, teamProjects) : undefined;
    return link && mayWrite(teamMemory.pages[memoryKey(link.share, link.project)]?.memory ?? null, link.role, teamMemory.feature) ? link : null;
  }

  const itemOf = (team: NonNullable<Lesson["team"]>): MemoryItem | undefined =>
    read().teamMemory.pages[memoryKey(team.share, team.project)]?.memory?.items.find((each) => each.id === team.item);

  return {
    /** Reads what was kept; requests that ended before this launch are never offered in New request. */
    load() {
      started = ports.now();
      const { kept, answered } = parseLessons(ports.preferences?.getItem(LESSONS_KEY));
      set({ kept, answered });
    },
    offerFor,
    teamOf,
    /** Archiving leaves the request's page, so its offer waits in New request: the newest archived in this window. */
    waiting(): string | null {
      const requests = Object.values(read().requests).filter((request) => (request.archived?.at ?? 0) >= started && started > 0)
        .sort((a, b) => b.archived!.at - a.archived!.at);
      return requests[0] && offerFor(requests[0].id) ? requests[0].id : null;
    },
    /** The team's memory has to be read before the person may write to it. */
    ready(project: string) {
      const { account, teamProjects } = read();
      const link = account?.signedIn ? matchedTeam(project, teamProjects) : undefined;
      if (link) void hooks.memory.load(link.share, link.project);
    },
    block: (project: string) => lessonsBlock(read().lessons.kept, project),
    /** Keep it for the person's own requests in this project. */
    keep(id: string, words: string): boolean {
      const { requests, lessons } = read();
      const request = requests[id];
      if (!request || lessons.busy) return false;
      const problem = lessonProblem(words);
      if (problem) return refuse(id, problem);
      const next = keepLesson(lessons, { id: ports.newID(), project: request.projectId, request: id, text: lessonText(words), at: ports.now() });
      if (next === lessons) return refuse(id, `Vix Code keeps up to ${LESSONS_KEPT} lessons a project. Remove one in Settings › Projects.`);
      return put(answer(next, id)) || refuse(id, "Vix Code couldn’t save this on this computer.");
    },
    /** Propose it to the team as a rule: an owner's is saved, an editor's waits for an approver. */
    async propose(id: string, words: string): Promise<boolean> {
      const { requests, lessons } = read();
      const request = requests[id];
      const link = request && teamOf(request.projectId);
      if (!request || !link || lessons.busy) return false;
      const problem = lessonProblem(words);
      if (problem) return refuse(id, problem);
      const text = lessonText(words);
      const item = ports.newID();
      set({ busy: id, problem: null });
      const done = await hooks.memory.propose(link.share, link.project, { kind: "rule", topic: null, text, rationale: "", supersedes: null }, item);
      if (!done) return refuse(id, read().teamMemory.pages[memoryKey(link.share, link.project)]?.problem?.words ?? "The team’s memory couldn’t take it. Try again.");
      set({ busy: null });
      const lesson = { id: ports.newID(), project: request.projectId, request: id, text, at: ports.now(), team: { share: link.share, project: link.project, item, title: link.teamTitle } };
      // The team has it either way; a full list or storage only means this computer doesn't list it.
      const now = read().lessons;
      if (!put(answer(keepLesson(now, lesson), id))) set({ answered: answer(now, id).answered });
      return true;
    },
    /** Don't keep: never offered again for this request. */
    dismiss(id: string) {
      const next = answer(read().lessons, id);
      if (!put(next)) set({ answered: next.answered, problem: null });
    },
    /** A project's data was deleted: what was kept here for it goes. What the team has stays the team's. */
    forgetProject(project: string) {
      const now = read().lessons;
      if (now.kept.some((each) => each.project === project)) put({ kept: now.kept.filter((each) => each.project !== project), answered: now.answered });
    },
    /** Take one back. The team's is withdrawn while it waits, or retired by who may; else it stays and says why. */
    async remove(id: string): Promise<boolean> {
      const { kept, busy } = read().lessons;
      const lesson = kept.find((each) => each.id === id);
      if (!lesson || busy) return false;
      if (lesson.team) {
        const { share, project, item } = lesson.team;
        if (!read().account?.signedIn) return refuse(id, `Sign in to take it back from ${lesson.team.title}.`);
        set({ busy: id, problem: null });
        await hooks.memory.load(share, project, true);
        const page = read().teamMemory.pages[memoryKey(share, project)];
        if (!page?.memory || page.failure) return refuse(id, page?.failure ?? "The team’s memory couldn’t be read. Try again.");
        const entry = itemOf(lesson.team);
        // The list is cut at its limit: one that isn't in a full list may still be there.
        if (!entry && page.memory.items.length >= MEMORY_LIST) return refuse(id, "The team’s memory is too long to find it here. Look for it on the Team memory page.");
        const live = entry && (entry.state === "asked" || entry.state === "saved");
        const decision = !live ? null : entry.state === "asked" && entry.mayWithdraw ? "withdraw" : entry.state === "saved" && entry.mayDecide ? "undo" : undefined;
        if (decision === undefined) return refuse(id, `${lesson.team.title} saved it, so one of its approvers has to retire it in team memory.`);
        if (decision && !await hooks.memory.decide(share, project, item, decision)) {
          return refuse(id, read().teamMemory.pages[memoryKey(share, project)]?.problem?.words ?? "The team’s memory couldn’t take it back. Try again.");
        }
        set({ busy: null });
      }
      const now = read().lessons;
      return put({ kept: now.kept.filter((each) => each.id !== id), answered: now.answered }) || refuse(id, "Vix Code couldn’t save this on this computer.");
    },
    itemOf,
  };
}
