import { Button, ICON_TRIGGER, Menu, MenuItem, StatusDot } from "@vixentio/ui";
import { CircleCheck, Ellipsis, GitPullRequest, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { laneFeature } from "../model/engineFeatures.ts";
import { goalDay, type Goal } from "../model/goals.ts";
import { goalLocked } from "../goalStore.ts";
import { CopyLinkItem } from "./CopyLink.tsx";
import { GoalLimitLine } from "./GoalLimit.tsx";
import { GoalNotes } from "./GoalNotes.tsx";
import { goalTeams, SharedLine, TeamNotice, useSharedGoal } from "./GoalShare.tsx";
import { GoalTasks } from "./GoalTasks.tsx";
import { goalOverlaps, goalProgress, goalPulls, goalRows, goalWaits, type GoalWait } from "./goalRows.ts";
import { InlineMarkdown } from "./Markdown.tsx";
import { answerInbox, openInboxTarget } from "./NeedsYou.tsx";
import { hostList } from "../model/codeHost.ts";
import { rightPanel } from "./rightPanel.ts";
import { usePullStatus } from "./TasksPage.tsx";
import { useStore } from "./useStore.ts";

/** "20 January", with the year when it isn't this one. */
export function dayWords(day: string, now = new Date()): string {
  const at = new Date(`${day}T00:00:00`);
  return at.toLocaleDateString(undefined, { day: "numeric", month: "long", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

/** A part of the page: a 12 px heading with its count, its actions at the right, then rows. */
export function GoalSection({ title, count, actions, children }: { title: string; count?: number; actions?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="mt-7">
      <header className="flex h-7 items-center gap-1.5 px-2.5">
        <h2 className="text-xs font-medium text-fg-secondary">{title}</h2>
        {!!count && <span className="font-mono text-[11px] text-fg-tertiary tabular-nums">{count}</span>}
        {actions && <span className="ml-auto flex items-center gap-1">{actions}</span>}
      </header>
      {children}
    </section>
  );
}

/** One goal: what waits on whom first, then its tasks, notes and pull requests. */
export function GoalPage({ goal }: { goal: Goal }) {
  const [state, store] = useStore();
  const { requests, computers, goals } = state;
  const signedIn = !!state.account?.signedIn;
  useSharedGoal(goal);
  const locked = goalLocked(goals, goal);
  // A team's goal is known by its name before it's read whole.
  const read = !goal.share || goals.team.reads[goal.id]?.whole || goal.tasks.every((task) => task.text);
  useEffect(() => {
    if (signedIn) void store.loadWork();
  }, [signedIn, store]);

  const targets = useMemo(() => goalPulls(goal, state, {}).flatMap((row) => row.url ?? []).sort().join("\n"), [goal, requests]);
  const { statuses, signedOut, hosts } = usePullStatus(targets);
  // The sidebar and the start block read what was last seen here.
  useEffect(() => store.goals.saw(statuses), [statuses, store]);
  const pulls = goalPulls(goal, state, statuses);
  const rows = goalRows(goal, state, pulls);
  const waits = goalWaits(goal, state, rows, pulls);
  const overlaps = goalOverlaps(goal, requests);
  // Who a teammate's request was sent to is read when its page opens; here once for each that hasn't started.
  const asked = rows.flatMap((row) => (row.item?.state === "ready" && !computers.requests[row.item.id]?.list ? [`${row.item.share} ${row.item.id}`] : [])).sort().join("\n");
  useEffect(() => {
    for (const each of asked.split("\n").filter(Boolean)) {
      const [share, id] = each.split(" ");
      void store.computers.look({ share: share!, id: id! });
    }
  }, [asked, store]);

  const { done, hidden, words: progress } = goalProgress(rows);
  const project = state.projects.find((each) => each.id === goal.project);
  const late = !done && goal.due && goalDay(goal.due)! < new Date().toLocaleDateString("sv");
  const canCoordinate = laneFeature(state.engine, "coordinate") && !locked;
  const open = rows.filter((row) => !row.task.request && !row.task.hidden && row.state !== "done").length;
  return (
    <section aria-label={goal.name} className="@container h-full overflow-auto px-6">
      <div className="mx-auto w-full max-w-[920px] pt-6 pb-24">
        <header className="px-2.5">
          <div className="flex min-h-7 items-start gap-2">
            <h1 className="title-pane min-w-0 flex-1 wrap-anywhere">{goal.name}</h1>
            {canCoordinate && open > 0 && (
              <Button title="Hand the tasks that haven’t started to a coordinator, which starts and follows an agent for each part"
                onClick={() => store.goals.begin(goal.id, null, true)}>Coordinate {open === 1 ? "1 task" : `${open} tasks`}</Button>
            )}
            <Button variant={rows.length ? "primary" : "quiet"} disabled={locked} onClick={() => store.goals.begin(goal.id)}>New request</Button>
            <Menu label="Goal actions" triggerClassName={ICON_TRIGGER} trigger={<Ellipsis size={16} />} place="below-right" width="w-44">
              <MenuItem disabled={locked} onClick={() => store.goals.sheet({ kind: "edit", id: goal.id })}>Edit goal…</MenuItem>
              {!goal.share && goalTeams(state).length > 0 && <MenuItem disabled={locked} onClick={() => store.goals.sheet({ kind: "share", id: goal.id })}>Share with the team…</MenuItem>}
              <CopyLinkItem place={{ kind: "goal", id: goal.id }} />
              <MenuItem disabled={goals.locked || !goal.tasks.length || !read} title="Keeps its outcome and its tasks’ words, nothing else" onClick={() => store.goals.sheet({ kind: "template", id: goal.id })}>Save as template…</MenuItem>
              {Object.keys(goals.team.shares).length > 0 && <MenuItem onClick={() => store.goals.sheet({ kind: "archived" })}>Archived team goals…</MenuItem>}
              <MenuItem disabled={locked} onClick={() => store.goals.sheet({ kind: "remove", id: goal.id })}>{goal.share ? "Archive for the team…" : "Remove goal…"}</MenuItem>
            </Menu>
          </div>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-fg-secondary">
            <span className="tabular-nums">{progress}{hidden > 0 && `${progress ? ", " : ""}${hidden} you can’t see`}</span>
            {goal.due && <><Dot /><span className={late ? "text-warning" : ""}>{late ? "Was due" : "Due"} {dayWords(goal.due)}</span></>}
            {project && <><Dot /><span className="truncate">{project.name}</span></>}
          </p>
          {goal.outcome && <p className="selectable mt-3 max-w-[78ch] text-[13px] leading-5 whitespace-pre-wrap text-fg wrap-anywhere">{goal.outcome}</p>}
          <GoalLimitLine goal={goal} />
          <SharedLine goal={goal} />
          <TeamNotice goal={goal} />
          {goals.problem && (
            <p role="alert" className="mt-2 flex items-center gap-2 text-xs text-danger">{goals.problem}
              {!goals.locked && <Button size="sm" onClick={() => void store.goals.save()}>Try again</Button>}</p>
          )}
        </header>

        <GoalSection title="Waiting on" count={waits.length}>
          {waits.length ? <ul>{waits.map((wait) => <WaitRow key={wait.key} wait={wait} />)}</ul> : (
            <p className="flex min-h-9 items-center gap-2 px-2.5 text-[13px] text-fg-secondary">
              {done && <CircleCheck size={14} aria-hidden className="text-success" />}
              {done ? "Every task is done. Nothing waits on anyone." : "Nothing waits on anyone."}
            </p>
          )}
        </GoalSection>
        {read ? <><GoalTasks goal={goal} rows={rows} /><GoalNotes goal={goal} /></> : <p role="status" className="mt-7 px-2.5 text-[13px] text-fg-tertiary">Reading the goal’s tasks and notes from the team…</p>}
        <GoalSection title="Pull requests" count={pulls.length}>
          {overlaps.map((line) => (
            <p key={line.key} className="flex min-h-8 min-w-0 items-center gap-2 px-2.5 text-xs text-fg-secondary">
              <TriangleAlert size={13} aria-hidden className="shrink-0 text-warning" />
              <span className="min-w-0 truncate">{line.words}</span>
              <span className="min-w-0 truncate font-mono text-[11px] text-fg-tertiary">{line.paths}</span>
              <Button size="sm" className="ml-auto shrink-0" title="Opens the other agent’s work"
                onClick={() => line.open.kind === "lane" && rightPanel.goTo(store, line.open.request, line.open.thread)}>Open</Button>
            </p>
          ))}
          {pulls.length ? <ul>{pulls.map((pull) => (
            <li key={pull.key} className="relative flex min-h-9 min-w-0 items-center gap-2.5 rounded-row px-2.5 focus-ring-within hover:bg-hover">
              <GitPullRequest size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
              <span className="shrink-0 font-mono text-[11px] text-fg-secondary tabular-nums">#{pull.number}</span>
              <button type="button" className="min-w-0 flex-1 truncate text-left text-[13px] text-fg outline-none after:absolute after:inset-0 after:rounded-row"
                onClick={() => (pull.open.kind === "pull" ? store.show({ kind: "pull", url: pull.open.url, request: pull.open.request }) : pull.open.kind === "request" && store.show({ kind: "thread", id: pull.open.id }))}>{pull.title}</button>
              {pull.words && !["merged", "closed"].includes(pull.live?.state ?? "") && <span className="shrink-0 text-xs @max-[620px]:hidden"><StatusDot {...pull.words.checks[0]!} /></span>}
              <span className="w-28 shrink-0 text-xs"><StatusDot {...(pull.words?.conflict ?? pull.state)} /></span>
            </li>
          ))}</ul> : <p className="flex min-h-9 items-center px-2.5 text-[13px] text-fg-tertiary">A published request’s pull request shows here.</p>}
          {signedOut && pulls.length > 0 && <p className="px-2.5 pt-1 text-xs text-fg-tertiary">Sign in to {hostList(hosts ?? [])} with gh to see checks and reviews.</p>}
        </GoalSection>
      </div>
    </section>
  );
}

const Dot = () => <span aria-hidden className="text-fg-tertiary">·</span>;

function WaitRow({ wait }: { wait: GoalWait }) {
  const [state, store] = useStore();
  const [busy, setBusy] = useState(false);
  const { target } = wait;
  const inbox = target.kind === "inbox" ? target.item : null;
  const deny = inbox?.question ? "Deny" : inbox?.deny;
  const held = inbox && "id" in inbox.target ? inbox.target.id : null;
  const failed = held ? state.teamInbox.errors[held] : undefined;
  const press = (answer: "allowOnce" | "deny" = "allowOnce") => {
    if (inbox) {
      const answering = answerInbox(store, inbox, answer);
      if (!answering) return void openInboxTarget(store, inbox.target);
      setBusy(true);
      void answering.finally(() => setBusy(false));
    } else if (target.kind === "work") store.openWork(target.item);
    else if (target.kind === "pull") store.show({ kind: "pull", url: target.url, request: target.request });
  };
  const mine = wait.who === "You";
  return (
    <li>
      <div className="flex min-h-12 min-w-0 items-center gap-3 rounded-row px-2.5 py-1.5 hover:bg-hover">
        <span className={`w-24 shrink-0 truncate text-[13px] ${mine ? "font-medium text-fg" : wait.who ? "text-fg" : "text-fg-tertiary"}`} title={wait.who ?? undefined}>
          {wait.who ?? "Nobody yet"}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] text-fg">{wait.title}</span>
          <span className="block truncate text-xs text-fg-secondary"><InlineMarkdown compact text={wait.asked} /></span>
        </span>
        <span aria-hidden className="max-w-72 shrink-0 text-right text-xs text-balance text-fg-tertiary @max-[760px]:hidden">{wait.does}</span>
        {deny && <Button variant="plain" disabled={busy} onClick={() => press("deny")}>{deny}</Button>}
        <Button disabled={busy || inbox?.blocked} title={wait.does} aria-label={`${wait.action}: ${wait.title}. ${wait.does}`} className="min-w-16" onClick={() => press()}>{wait.action}</Button>
      </div>
      {failed && <p role="alert" className="px-2.5 pb-1.5 text-xs text-danger">{failed}</p>}
    </li>
  );
}
