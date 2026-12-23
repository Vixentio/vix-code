// Development only: the team's goals as the `sharing` function answers them, for the preview in a browser and for the
// tests. In the preview they're there only with one of the scenes in ./goals.ts that starts with "team"; any other
// answers as a server without goals.
//   &goal=team           a goal of the team, with a task that can't be seen and a note only on this computer
//   &goal=teamshare      sharing a goal of this computer: what goes, and which notes
//   &goal=teamrefused    a teammate changed the task the person was changing
//   &goal=teamunsent     a change that couldn't be sent
//   &goal=teamviewer     a viewer's page
//   &goal=teamarchived   an archived goal; &goal=teamarchive the list of them

type Row = Record<string, unknown> & { id: string; revision: number };
interface Kept { goal: Row; tasks: Row[]; notes: Row[]; removed: { id: string; by: string; byName: string; at: string }[]; changes: number }

const fail = (reason: string) => { throw { reason }; };
const day = (changes: number) => new Date(Date.UTC(2026, 11, 22, 9, 0, changes)).toISOString();

/** The server's rules, small: revisions, operation ids, order, and nothing of a hidden task but its id. */
export function teamGoalServer(share: string) {
  const goals = new Map<string, Kept>();
  const operations = new Map<string, string>();
  const state = { me: { id: "aaaa0000-aaaa-4aaa-8aaa-000000000001", name: "Ada Park" }, canEdit: true, on: true };
  const answer = ({ goal, tasks, notes, removed, changes }: Kept) => structuredClone({
    goal: { ...goal, updatedAt: goal.updatedAt ?? day(changes) }, notes, removed, canEdit: state.canEdit,
    tasks: tasks.map((task) => (task.hidden ? { id: task.id, hidden: true, revision: task.revision } : { ...task, hidden: false })),
  });
  const by = () => ({ changedBy: state.me.id, changedByName: state.me.name });
  const row = (list: Row[], id: unknown, expected: unknown, missing: string) => {
    const found = list.find((each) => each.id === id) ?? fail(missing);
    if (found!.revision !== expected) fail("stale_revision");
    found!.revision += 1;
    return Object.assign(found!, by());
  };
  function write(action: string, body: Record<string, unknown>): Kept {
    if (action === "goalSave" && body.expected === 0) {
      const made: Kept = {
        goal: { id: String(body.goal), share, project: body.project ?? null, projectName: "acme-web", name: body.name, outcome: body.outcome ?? "", due: body.due ?? null, revision: 1, archived: false, ...by() },
        tasks: (body.tasks as Row[]).map((task) => ({ state: null, work: null, ...task, revision: 1, ...by() })),
        notes: (body.notes as Row[]).map((note) => ({ work: null, ...note, revision: 1, ...by(), createdAt: day(0) })), removed: [], changes: 0,
      };
      goals.set(made.goal.id, made);
      return made;
    }
    const kept = goals.get(String(body.goal)) ?? fail("goal_not_found")!;
    const { goal, tasks, notes, removed } = kept;
    if (goal.archived && action !== "goalArchive") fail("goal_archived");
    const gone = (list: Row[], id: unknown) => {
      list.splice(list.findIndex((each) => each.id === id), 1);
      removed.unshift({ id: String(id), by: state.me.id, byName: state.me.name, at: day(kept.changes) });
    };
    switch (action) {
      case "goalSave": Object.assign(row([goal], body.goal, body.expected, ""), { name: body.name, outcome: body.outcome ?? "", due: body.due ?? null, project: body.project ?? null }); break;
      case "goalArchive": row([goal], body.goal, body.expected, "").archived = body.archived; break;
      case "goalTaskSave":
        if (body.expected === 0) tasks.push({ id: String(body.task), words: body.words, state: body.state ?? null, work: body.work ?? null, revision: 1, ...by() });
        else Object.assign(row(tasks, body.task, body.expected, "goal_task_not_found"), { words: body.words, state: body.state ?? null, work: body.work ?? null });
        break;
      case "goalTaskMove": {
        const task = row(tasks, body.task, body.expected, "goal_task_not_found");
        tasks.splice(tasks.indexOf(task), 1);
        tasks.splice(body.after ? tasks.findIndex((each) => each.id === body.after) + 1 : 0, 0, task);
        break;
      }
      case "goalTaskRemove": row(tasks, body.task, body.expected, "goal_task_not_found"); gone(tasks, body.task); break;
      case "goalNoteSave":
        if (body.expected === 0) notes.unshift({ id: String(body.note), title: body.title, body: body.body, kind: body.kind, include: body.include, work: body.work ?? null, revision: 1, ...by(), createdAt: day(kept.changes) });
        else Object.assign(row(notes, body.note, body.expected, "goal_note_not_found"), { title: body.title, body: body.body, kind: body.kind, include: body.include });
        break;
      case "goalNoteRemove": row(notes, body.note, body.expected, "goal_note_not_found"); gone(notes, body.note); break;
      default: fail("invalid_action");
    }
    kept.changes += 1;
    return kept;
  }
  return {
    goals, state,
    call(action: string, body: Record<string, unknown>): unknown {
      if (!state.on) fail("goals_unavailable");
      if (action === "goalList") {
        return { canEdit: state.canEdit, goals: [...goals.values()].filter(({ goal }) => (goal.archived === true) === (body.archived === true)).map((kept) => {
          const { goal, tasks } = answer(kept);
          return { ...goal, outcome: undefined, tasks: tasks.map((task) => (task.hidden ? task : { ...task, words: undefined })) };
        }) };
      }
      if (action === "goalRead") return answer(goals.get(String(body.goal)) ?? fail("goal_not_found")!);
      if (!state.canEdit) fail("team_role_not_allowed");
      const said = JSON.stringify(body), before = operations.get(String(body.operation));
      if (before !== undefined && before !== said) fail("operation_conflict");
      const kept = before === undefined ? write(action, body) : goals.get(String(body.goal))!;
      operations.set(String(body.operation), said);
      return answer(kept);
    },
  };
}

const ACME = "11111111-1111-4111-8111-111111111111";
export const previewGoalServer = teamGoalServer(ACME);
export const previewUnsent = { on: false };

export const teamScene = () => { const scene = new URLSearchParams(globalThis.location?.search ?? "").get("goal"); return scene?.startsWith("team") && scene !== "teammate" ? scene : null; };

export function previewTeamGoals(action: string, body: Record<string, unknown>): unknown {
  if (!teamScene() || (action === "goalList" && body.share !== ACME)) fail("invalid_action");
  if (previewUnsent.on && action !== "goalList" && action !== "goalRead") throw { reason: "offline", message: "You’re offline. Check your connection." };
  return previewGoalServer.call(action, body);
}
