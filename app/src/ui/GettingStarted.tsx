import { OBJECT } from "@vixentio/ui";
import { Circle, CircleCheck } from "lucide-react";
import { useEffect, useId, useState } from "react";

import {
  checklistShown, type Checklist, type OnboardingAction, type OnboardingStep, type Preferences,
} from "../model/onboarding.ts";
import type { Store } from "../store.ts";
import { useStore } from "./useStore.ts";

/** The app's preferences, as the store keeps them (main.tsx's `preferences` port is the webview's storage). */
export function uiPreferences(): Preferences | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

function run(store: Store, action: OnboardingAction) {
  switch (action.kind) {
    case "openSettings": return store.show({ kind: "settings", section: action.section });
    case "githubRecover": return void store.recoverGitHub(action.action);
    case "addProject": return store.newProject.open();
    case "newRequest": return store.show({ kind: "new" });
    case "review": return void store.review(action.request);
    case "newBot": return store.localBots.openSheet();
    case "signIn": return store.showSignIn();
  }
}

/** Hiding the list also closes its disclosure, so a restored list starts as one row. */
export function GettingStarted() {
  const [{ checklist: list, checklistPreference }, store] = useStore();
  if (!list || !checklistShown(list, checklistPreference)) return null;
  return <ChecklistRow list={list} store={store} />;
}

function ChecklistRow({ list, store }: { list: Checklist; store: Store }) {
  const [{ engine, account, teamPeople }] = useStore();
  const [open, setOpen] = useState(false);
  const listID = useId();
  const ready = engine.state === "ready";
  const publishAvailable = engine.features?.publish !== "platform";
  const signedIn = !!account?.signedIn;
  const needsAgent = list.steps.some((step) => step.id === "agent" && !step.done);
  const needsGitHub = list.steps.some((step) => step.id === "github" && !step.done);

  // Read what Settings › Agents, AI accounts and GitHub CLI already report (no token-spending probes).
  useEffect(() => {
    if (ready) {
      void store.refreshAgents();
      void store.refreshProfiles();
    }
    if (publishAvailable) void store.refreshGitHubReady();
  }, [ready, publishAvailable, store]);

  useEffect(() => {
    if (signedIn && teamPeople.teams.list === null && !teamPeople.teams.loading) {
      void store.teamPeople.loadTeams();
    }
  }, [signedIn, teamPeople.teams.list, teamPeople.teams.loading, store]);

  // When returning from Terminal or Settings after installing/signing in, re-check unfinished prerequisites.
  useEffect(() => {
    if (!needsAgent && !needsGitHub) return;
    const onFocus = () => {
      if (needsAgent && ready) {
        void store.refreshAgents(true);
        void store.refreshProfiles();
      }
      if (needsGitHub && publishAvailable) void store.refreshGitHubReady();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [needsAgent, needsGitHub, ready, publishAvailable, store]);

  const words = list.complete ? "Getting started, complete" : `Getting started, ${list.done} of ${list.total} done`;
  return (
    <div className={`mb-0.5 flex flex-col-reverse ${open ? `${OBJECT} p-0.5` : ""}`}>
      <div className="flex items-center gap-1">
        <button type="button" data-getting-started aria-expanded={open} aria-controls={listID} aria-label={words} title={words}
          className="tree-row min-w-0 flex-1 pr-1.5! text-fg-secondary hover:text-fg" onClick={() => setOpen(!open)}>
          {list.complete ? <CircleCheck aria-hidden size={14} className="shrink-0" /> : <Progress done={list.done} total={list.total} />}
          <span className="min-w-0 truncate">Getting started</span>
          {list.complete
            ? <span aria-hidden className="text-xs text-fg-tertiary">Done</span>
            : <span aria-hidden className="font-mono text-[11px] text-fg-tertiary tabular-nums">{list.done}/{list.total}</span>}
        </button>
        <button type="button" title="Hide Getting started" aria-label="Hide Getting started"
          className="h-6 shrink-0 rounded-control px-2 text-xs text-fg-tertiary hover:bg-hover hover:text-fg"
          onClick={() => store.setChecklistShown(false)}>
          Hide
        </button>
      </div>
      <ol id={listID} hidden={!open} aria-label="Getting started" className="max-h-[50vh] overflow-y-auto pb-0.5">
        {list.steps.map((step) => <Step key={step.id} step={step} store={store} />)}
      </ol>
    </div>
  );
}

/** A step: its state's shape, its title and one line, and "Optional" where it isn't counted. Open with an action, the
 *  whole row is its button. */
function Step({ step, store }: { step: OnboardingStep; store: Store }) {
  const body = <>
    <span className="flex h-5 w-4 shrink-0 items-center justify-center">
      {step.done
        ? <CircleCheck aria-hidden size={14} className="text-fg-secondary" />
        : <Circle aria-hidden size={14} className="text-fg-tertiary" />}
    </span>
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="flex h-5 min-w-0 items-center gap-2">
        <span className={`min-w-0 truncate ${step.done ? "text-fg-tertiary" : "text-fg"}`}>{step.title}</span>
        {step.optional && <span className="shrink-0 text-xs text-fg-tertiary">Optional</span>}
        {step.done && <span className="sr-only">, done</span>}
      </span>
      {!step.done && <span className="text-xs leading-4 whitespace-normal text-fg-tertiary">{step.detail}</span>}
    </span>
  </>;
  const row = "tree-row min-h-8! items-start! gap-2! py-1.5! pr-2!";
  return (
    <li>
      {step.action
        ? <button type="button" className={row} onClick={() => run(store, step.action!)}>{body}</button>
        : <div className={`${row} cursor-default`}>{body}</div>}
    </li>
  );
}

/** How far along, as a small ring: its arc is the counted steps done. */
function Progress({ done, total }: { done: number; total: number }) {
  const r = 5.5;
  const length = 2 * Math.PI * r;
  const arc = total ? (length * done) / total : 0;
  return (
    <svg aria-hidden viewBox="0 0 14 14" className="size-3.5 shrink-0 -rotate-90 text-fg-secondary" fill="none" strokeWidth="1.6">
      <circle cx="7" cy="7" r={r} stroke="currentColor" className="opacity-30" />
      {arc > 0 && <circle cx="7" cy="7" r={r} stroke="currentColor" strokeLinecap="round" strokeDasharray={`${arc} ${length}`} />}
    </svg>
  );
}
