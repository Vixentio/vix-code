import { Button, DIALOG, SCRIM, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE } from "@vixentio/ui";
import { CircleStop, FolderCheck, MessagesSquare, Trash2, Users, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { terminals } from "../ipc.ts";
import { named } from "../model/across.ts";
import { shownFolder } from "../model/terminalTabs.ts";
import { THIS_HOST } from "../model/words.ts";
import { comfortStore } from "../comfortStore.ts";
import { leaving, ofProject, toStopFirst, withRemoved, type Leaving } from "../removeProject.ts";
import type { State } from "../store.ts";
import { savedCommands, terminalSessions } from "../terminal/live.ts";
import { programList } from "../terminal/sessions.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { useStore } from "./useStore.ts";

/** Remove Project's confirmation, from the sidebar and from Settings: the folder isn't touched, and all that's kept for it
 *  is back with it (store.ts › confirmRemoveProject, and commands.rs › projects_remove). With `forever` it asks for
 *  Permanently Remove Project Data: what is deleted, and what isn't (erase_project.rs). Cancel has the focus. */
export function RemoveProject() {
  const [state] = useStore();
  // Mounted only while asked, so the focus it gives back is the one from this opening.
  return state.removingProject ? <Confirm /> : null;
}

/** The most lines of what has to stop first; the others are counted. */
const MOST_LINES = 4;

function Confirm() {
  const [state, store] = useStore();
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const removing = state.removingProject;
  const shells = useShells(removing?.id ?? "", state);
  const project = [...state.projects, ...state.removedProjects].find((each) => each.id === removing?.id);
  if (!removing || !project) return null;
  const { forever } = removing;
  const first = removing.busy ? [] : toStopFirst(project.id, state, forever);
  const goes = leaving(project.id, state);
  const ends = endsWords({ ...goes, terminals: goes.terminals || shells.open }, shells.programs);
  const remove = async () => {
    const lanes = lanesOf(project.id, state);
    const done = await store.confirmRemoveProject();
    // Its programs ended with its place in the list, also when not all of its data could be deleted.
    if (!store.get().projects.some(({ id }) => id === project.id)) terminalSessions.dropProject(project.id, lanes);
    if (!done || !forever) return;
    savedCommands.forgetProject(project.id);
    comfortStore.setProjectPreset(project.id, null);
  };
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) store.cancelRemoveProject(); }}>
      <div ref={box} role="alertdialog" aria-modal="true" aria-labelledby="remove-project-title" aria-describedby="remove-project-body"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); store.cancelRemoveProject(); } else trap(event); }}
        className={`absolute top-[18vh] left-1/2 -translate-x-1/2 ${DIALOG}`}>
        <p className="truncate text-xs text-fg-tertiary">{project.name}</p>
        <h2 id="remove-project-title" className={`mt-1 ${SHEET_TITLE}`}>
          {forever ? "Permanently remove this project’s data?" : "Remove this project from Vix Code?"}
        </h2>
        <div id="remove-project-body" className="mt-5 space-y-4">
          {forever && <Row icon={Trash2} title={`Deleted from ${THIS_HOST.inSentence} for good`}><Words>{deletedWords(goes)}</Words></Row>}
          <Row icon={FolderCheck} title={forever ? "Your project folder isn’t touched." : "Your project files will remain on your computer."}>
            <p className="selectable mt-0.5 font-mono text-[11px] wrap-anywhere text-fg-secondary">{shownFolder(project.root)}</p>
            {forever && <Words>Its files, its Git history and its remote repository stay as they are.</Words>}
            {!forever && goes.tried && <Words>{goes.tried} is being tried in this folder. Its changes stay there until you take them out.</Words>}
          </Row>
          {!forever && <Row icon={MessagesSquare} title="Everything is back if you add the folder again"><Words>{staysWords(goes)}</Words></Row>}
          {goes.team && (
            <Row icon={Users} title={`${goes.team.title} keeps the project`}>
              <Words>{forever ? `Only what’s on ${THIS_HOST.inSentence} goes.` : "Only your folder leaves."} {goes.team.name} stays with the team, with its requests and its people.</Words>
            </Row>
          )}
          {ends && <Row icon={CircleStop} title="Ends now"><Words>{ends}</Words></Row>}
        </div>
        {first.length > 0 && (
          <div role="status" className="mt-4 text-warning">
            <p>Before you can remove it:</p>
            <ul className="mt-1 space-y-0.5">
              {first.slice(0, MOST_LINES).map((line) => <li key={line} className="wrap-anywhere">{line}</li>)}
              {first.length > MOST_LINES && <li>{first.length - MOST_LINES} more.</li>}
            </ul>
          </div>
        )}
        {removing.error && !first.length && <p role="alert" className="mt-4 text-danger">{removing.error}</p>}
        <div className={SHEET_ACTIONS}>
          <Button autoFocus disabled={removing.busy} onClick={() => store.cancelRemoveProject()}>Cancel</Button>
          <Button variant={forever ? "danger" : "primary"} disabled={removing.busy || first.length > 0} onClick={() => void remove()}>
            {removing.busy ? "Removing…" : forever ? "Permanently Remove Data" : "Remove Project"}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** The project's agents on this computer: their terminals are under its conversations. */
const lanesOf = (project: string, state: Pick<State, "requests" | "removedRequests">) =>
  ofProject(Object.values(withRemoved(state)), project).flatMap(({ lanes }) => lanes.filter(({ cloud }) => !cloud).map(({ threadId }) => threadId));

/** The shells open under the project's conversations and in its own terminals, which end with it, and what still runs in
 *  them. */
function useShells(project: string, state: State): { open: boolean; programs: string[] } {
  useSyncExternalStore(terminalSessions.subscribe, terminalSessions.version);
  const [programs, setPrograms] = useState<string[]>([]);
  // One that's out already has none open.
  const places = !state.projects.some(({ id }) => id === project) ? []
    : [...lanesOf(project, state), ...state.terminalPages.filter((page) => page.project === project).map(({ id }) => id)];
  // One opened in another window is known here once it was asked for.
  useEffect(() => { for (const place of places) void terminalSessions.load(place); }, [project]);
  const open = places.flatMap((place) => terminalSessions.lane(place).tabs).filter((tab) => tab.state === "open").map(({ id }) => id).join();
  useEffect(() => {
    let over = false;
    void Promise.all(open.split(",").filter(Boolean).map((id) => terminals.running(id).catch(() => null)))
      .then((names) => { if (!over) setPrograms(names.filter((name): name is string => !!name)); });
    return () => { over = true; };
  }, [open]);
  return { open: !!open, programs };
}

function Row({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <Icon size={15} className="mt-0.5 shrink-0 text-fg-tertiary" aria-hidden />
      <div className="min-w-0">
        <p className="font-medium wrap-anywhere">{title}</p>
        {children}
      </div>
    </div>
  );
}

const Words = ({ children }: { children: ReactNode }) => <p className={`mt-0.5 wrap-anywhere ${SHEET_TEXT}`}>{children}</p>;

/** "Its 3 conversations, variables, drafts and settings stay on this Mac. 2 have changes you haven’t published, and those stay
 *  too. Permissions you gave it are asked for again." (projects.rs › revoke) */
function staysWords({ conversations, unpublished, resumes }: Leaving): string {
  const waits = !resumes.length ? "" : resumes.length === 1 ? ` ${resumes[0]} won’t resume by itself when its usage limit resets.`
    : ` ${named(resumes)} won’t resume by themselves when their usage limits reset.`;
  const stay = `Its ${conversations ? `${conversations === 1 ? "conversation" : `${conversations} conversations`}, ` : ""}variables, drafts and settings stay on ${THIS_HOST.inSentence}`;
  const asks = " Permissions you gave it are asked for again.";
  if (!unpublished) return `${stay}.${asks}${waits}`;
  if (unpublished === conversations) return `${stay}, with the changes you haven’t published.${asks}${waits}`;
  return `${stay}. ${unpublished === 1 ? "One has" : `${unpublished} have`} changes you haven’t published, and those stay too.${asks}${waits}`;
}

/** "Its 3 conversations with the agents’ copies of the project, its variables with their values, …. 2 have changes you haven’t
 *  published. None of it can be brought back." */
function deletedWords({ conversations, unpublished }: Leaving): string {
  const talks = conversations ? `${conversations === 1 ? "conversation" : `${conversations} conversations`} with the agents’ copies of the project, its ` : "";
  const lost = !unpublished ? "" : unpublished === conversations ? " That includes changes you haven’t published."
    : ` ${unpublished === 1 ? "One conversation has" : `${unpublished} conversations have`} changes you haven’t published.`;
  return `Its ${talks}variables with their values, drafts, review notes, automations, terminals and settings.${lost} None of it can be brought back. Databases or containers its setup made for the copies stay.`;
}

/** What stops with the project; "" when nothing does. `programs`: what still runs in its terminals. */
export function endsWords({ servers, terminals: shells, bots }: Pick<Leaving, "servers" | "terminals" | "bots">, programs: readonly string[]): string {
  const ends = named([...(servers ? ["its dev servers stop"] : []), ...(shells ? ["its terminals close"] : [])]);
  return [
    ...(ends ? [`${ends.replace(/^./, (letter) => letter.toUpperCase())}.`] : []),
    ...(programs.length ? [`${programList(programs)} ${new Set(programs).size === 1 ? "is" : "are"} still running in a terminal and will end.`] : []),
    ...(bots.length ? [`${named(bots)} no longer ${bots.length === 1 ? "reads" : "read"} it.`] : []),
  ].join(" ");
}
