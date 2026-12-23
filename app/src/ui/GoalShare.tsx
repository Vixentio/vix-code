import { Button, FIELD, Select, SHEET_ACTIONS, SHEET_TEXT, useWindow } from "@vixentio/ui";
import { Check, ChevronDown, Copy, HardDrive, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { workOfRequest } from "../model/follow.ts";
import type { SharedGoal } from "../model/goalShare.ts";
import { noteKindLabel, type Goal } from "../model/goals.ts";
import { teamsOf } from "../model/teamSetup.ts";
import { ago, THIS_HOST } from "../model/words.ts";
import type { State } from "../store.ts";
import { Sheet } from "./GoalSheet.tsx";
import { goalPulls, goalRows } from "./goalRows.ts";
import { useCopy } from "./Markdown.tsx";
import { useStore } from "./useStore.ts";

// A goal shared with a team (docs/goals.md): sharing it, where it lives, and what became of a change.

const teamTitle = (state: Pick<State, "teamProjects" | "work">, share: string) =>
  state.teamProjects.find((each) => each.share === share)?.teamTitle || state.work.items.find((item) => item.share === share)?.teamTitle || "the team";

/** The teams a goal can be shared with: their server keeps goals and this person may write them. */
export function goalTeams(state: Pick<State, "teamProjects" | "work" | "goals">): { share: string; title: string }[] {
  const known = new Map(teamsOf(state.teamProjects).map((team) => [team.share, team.title]));
  return Object.entries(state.goals.team.shares).filter(([, team]) => team.canEdit).map(([share]) => ({ share, title: known.get(share) || teamTitle(state, share) }));
}

/** Reads a shared goal when its page opens, and again now and then while its team isn't live. */
export function useSharedGoal(goal: Goal) {
  const [{ teamLive, account }, store] = useStore();
  const win = useWindow();
  const live = !!goal.share && teamLive.live[goal.share] === true, signedIn = !!account?.signedIn;
  useEffect(() => { if (goal.share && signedIn) void store.goals.team.open(goal.id); }, [goal.share, goal.id, signedIn, store]);
  useEffect(() => {
    if (!goal.share || live || !signedIn) return;
    const timer = setInterval(() => { if (win.document.visibilityState !== "hidden") void store.goals.team.open(goal.id); }, 30_000);
    return () => clearInterval(timer);
  }, [goal.share, goal.id, live, signedIn, store, win]);
}

/** Where the goal lives and who sees it. */
export function SharedLine({ goal }: { goal: Goal }) {
  const [state, store] = useStore();
  const { requests, work, goals } = state;
  if (goal.share) {
    const read = goals.team.reads[goal.id];
    return (
      <p className="mt-2 flex items-start gap-1.5 text-xs text-fg-tertiary">
        <Users size={12} aria-hidden className="mt-0.5 shrink-0" />
        <span>Shared with {teamTitle(state, goal.share)}.{read && !read.canEdit && " Its owner and editors can change it."}
          {read?.updatedAt && ` Last changed ${ago(read.updatedAt)}.`}</span>
      </p>
    );
  }
  const teams = [...new Set(goal.tasks.flatMap(({ request, share }) => {
    const here = request ? requests[request] : undefined;
    if (here?.localTeam?.status === "shared") return [here.localTeam.teamTitle];
    if (here?.cloud) return here.cloud.teamTitle ? [here.cloud.teamTitle] : [];
    return share ? work.items.filter((item) => item.id === request).map((item) => item.teamTitle) : [];
  }))];
  return (
    <p className="mt-2 flex items-start gap-1.5 text-xs text-fg-tertiary">
      <HardDrive size={12} aria-hidden className="mt-0.5 shrink-0" />
      <span>This goal is only on {THIS_HOST.inSentence}.{teams.length > 0 && ` ${teams.join(" and ")} sees the shared requests, not the goal, its other tasks or its notes.`}
        {!goals.locked && goalTeams(state).length > 0 && <>{" "}<button type="button" onClick={() => store.goals.sheet({ kind: "share", id: goal.id })}
          className="rounded-control text-fg-secondary underline decoration-fg-tertiary underline-offset-2 hover:text-fg">Share with the team…</button></>}</span>
    </p>
  );
}

function CopyWords({ text }: { text: string }) {
  const { copied, copy } = useCopy(text);
  return <Button size="sm" onClick={copy}>{copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}{copied ? "Copied" : "Copy your words"}</Button>;
}

/** What became of the person's change to a shared goal, and why it can't be changed. */
export function TeamNotice({ goal }: { goal: Goal }) {
  const [state, store] = useStore();
  if (!goal.share) return null;
  const { reads, waiting, refused } = state.goals.team, { team } = store.goals;
  const read = reads[goal.id], no = refused[goal.id];
  return <>
    {waiting[goal.id] && (
      <p role="status" className="mt-2 flex flex-wrap items-center gap-2 text-xs text-warning">Your last change isn’t sent yet. {waiting[goal.id]}
        <Button size="sm" onClick={() => void team.retry(goal.id)}>Try again</Button>
        <Button size="sm" variant="plain" title="Goes back to what the team has" onClick={() => team.discard(goal.id)}>Discard it</Button></p>
    )}
    {no && (
      <p role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-xs text-warning">{no.words}
        {no.text && <CopyWords text={no.text} />}
        <Button size="sm" variant="plain" onClick={() => team.dismiss(goal.id)}>Got it</Button></p>
    )}
    {read?.archived && (
      <p role="status" className="mt-2 flex flex-wrap items-center gap-2 text-xs text-fg-secondary">This goal is archived. It can be read, not changed.
        {read.canEdit && <Button size="sm" onClick={() => team.archive(goal.id, false)}>Bring it back</Button>}</p>
    )}
    {!read && (
      <p role="status" className="mt-2 flex flex-wrap items-center gap-2 text-xs text-fg-secondary">
        {state.account?.signedIn ? "This is how it was last seen here. The team’s copy can’t be read right now." : "This is how it was last seen here. Sign in to read the team’s copy."}
        <Button size="sm" variant="plain" title="The team keeps its goal" onClick={() => { team.forget(goal.id); store.show({ kind: "new" }); }}>Remove from {THIS_HOST.inSentence}</Button></p>
    )}
  </>;
}

/** "Share with the team": what goes and what stays, before it's sent once. */
export function ShareSheet({ id }: { id: string }) {
  const [state, store] = useStore();
  const goal = state.goals.list.find((each) => each.id === id);
  const teams = goalTeams(state);
  const [share, setShare] = useState(() => goal?.tasks.find((task) => task.share && teams.some((team) => team.share === task.share))?.share ?? teams[0]?.share ?? "");
  // The person's own notes go unless they say no; an agent's words go only when they say so.
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(goal?.notes.filter((note) => !note.from).map((note) => note.id)));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const rows = useMemo(() => (goal ? goalRows(goal, state, goalPulls(goal, state, state.goals.pulls)) : []), [goal, state]);
  if (!goal || goal.share) return null;
  const title = teams.find((team) => team.share === share)?.title ?? "the team";
  const elsewhere = goal.tasks.filter(({ request, share: of }) => {
    const here = request ? state.requests[request] : undefined;
    return request && (here ? !workOfRequest(here) || (here.cloud?.share ?? here.localTeam?.share) !== share : of !== share);
  });
  const send = async () => {
    setBusy(true);
    setProblem(null);
    const done = new Set(rows.filter((row) => row.state === "done").map((row) => row.task.id));
    const why = await store.goals.team.share(goal.id, share, chosen, done);
    setBusy(false);
    if (why) setProblem(why);
    else store.goals.sheet(null);
  };
  const toggle = (note: string) => setChosen((now) => { const next = new Set(now); if (!next.delete(note)) next.add(note); return next; });
  return (
    <Sheet title="Share this goal with the team">
      <form onSubmit={(event) => { event.preventDefault(); if (!busy) void send(); }}>
        {teams.length > 1 && (
          <div className="mt-3"><span className="mb-1 block text-xs text-fg-secondary">Team</span>
            <Select label="Team" value={share} onChange={setShare} width="w-56" triggerClassName={`${FIELD} flex w-full min-w-0 items-center gap-1.5 text-left`}
              trigger={<><span className="min-w-0 flex-1 truncate">{title}</span><ChevronDown size={12} aria-hidden /></>} options={teams.map((team) => ({ value: team.share, label: team.title }))} /></div>
        )}
        <p className={`mt-2 ${SHEET_TEXT}`}>Everyone in {title} can read “{goal.name}”: its outcome{goal.due ? ", its date" : ""}{goal.tasks.length > 0 && ` and ${goal.tasks.length === 1 ? "its task" : `its ${goal.tasks.length} tasks`}`}. The team’s owner and editors can change it.</p>
        {elsewhere.length > 0 && (
          <p className={`mt-2 ${SHEET_TEXT}`}>{elsewhere.length === 1 ? "One task follows a request" : `${elsewhere.length} tasks follow requests`} that {elsewhere.length === 1 ? "isn’t" : "aren’t"} in {title}. The team reads the task’s words, not the request.</p>
        )}
        {goal.notes.length > 0 && (
          <fieldset className="mt-4">
            <legend className="mb-1 text-xs text-fg-secondary">Notes that go along. The others stay on {THIS_HOST.inSentence}.</legend>
            <ul className="max-h-[30vh] overflow-auto rounded-control border border-hairline py-1">{goal.notes.map((note) => (
              <li key={note.id}>
                <label className="flex min-w-0 items-start gap-2.5 px-2.5 py-1.5 hover:bg-hover">
                  <input type="checkbox" className="mt-0.5 size-3.5 shrink-0 accent-fg" checked={chosen.has(note.id)} onChange={() => toggle(note.id)} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-fg">{note.title}</span>
                    <span className="block truncate text-xs text-fg-tertiary">{noteKindLabel(note.kind)}{note.from ? ", an agent’s words" : ""}</span>
                  </span>
                </label>
              </li>
            ))}</ul>
          </fieldset>
        )}
        <p className="mt-3 text-xs text-fg-tertiary">From then on it’s the team’s goal: it can be archived for everyone, not taken back.{goal.limit ? " Your limit stays yours, and only here." : ""}</p>
        {problem && <p role="alert" className="mt-3 text-xs text-danger">{problem}</p>}
        <div className={SHEET_ACTIONS}>
          <Button onClick={() => store.goals.sheet(null)}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || !share}>{busy ? "Sharing…" : "Share goal"}</Button>
        </div>
      </form>
    </Sheet>
  );
}

/** The teams' archived goals, to read one or bring it back. */
export function ArchivedSheet() {
  const [state, store] = useStore();
  const [goals, setGoals] = useState<SharedGoal[] | null>(null);
  useEffect(() => { void store.goals.team.archived().then(setGoals); }, [store]);
  return (
    <Sheet title="Archived team goals">
      {goals === null ? <p role="status" className={`mt-3 ${SHEET_TEXT}`}>Reading the teams’ archived goals…</p> : !goals.length ? <p className={`mt-3 ${SHEET_TEXT}`}>No archived goals.</p> : (
        <ul className="mt-3 max-h-[50vh] overflow-auto">{goals.map((goal) => (
          <li key={goal.id} className="flex min-h-9 min-w-0 items-center gap-2 rounded-row px-1.5 hover:bg-hover">
            <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{goal.name}</span>
            <span className="max-w-32 shrink-0 truncate text-xs text-fg-tertiary">{teamTitle(state, goal.share)}</span>
            <Button size="sm" onClick={() => { store.goals.sheet(null); void store.goals.team.open(goal.id).then(() => store.show({ kind: "goal", id: goal.id })); }}>Open</Button>
          </li>
        ))}</ul>
      )}
      <div className={SHEET_ACTIONS}><Button onClick={() => store.goals.sheet(null)}>Close</Button></div>
    </Sheet>
  );
}
