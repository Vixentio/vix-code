import { useWindow } from "@vixentio/ui/window";
import { Button, DIALOG, OBJECT, SCRIM, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE, Select, StatusDot } from "@vixentio/ui";
import { Archive, Boxes, FileDiff, HardDrive, Play, RotateCw, ShieldCheck, Trash2, Wrench, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  archivedRequests, archiveSummary, creationWords, dependencyWords, removalPhrase, runModeWords, startFailed, startFailureHint, workingLanes,
} from "../model/workspaces.ts";
import { laneFeature } from "../model/engineFeatures.ts";
import { teardownWords } from "../model/teardown.ts";
import type { Thread } from "../model/thread.ts";
import { ago, THIS_HOST } from "../model/words.ts";
import { terminalSessions } from "../terminal/live.ts";
import { laneView } from "../terminal/laneView.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { DiskGroup } from "./Disk.tsx";
import { requestTitle } from "./selectors.ts";
import { Setting, SettingsGroup, SettingsPage, SettingSwitch } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

// A lane's copy as a place to work (model/workspaces.ts): the progress row while its copy is made, a failed start's
// Start again, the lane's run actions, setup and dependencies, the Archive sheet and Settings › Workspaces. Drawing only:
// what runs, where and what is deleted is the core's (src-tauri/src/workspaces.rs).

const ROW = "flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1 px-2.5 py-1";
const ROW_ICON = "shrink-0 text-fg-tertiary";
const NAME = "text-[13px] text-fg";
const MONO = "font-mono text-[11px] text-fg-tertiary";
/** A terminal's first size; the pane fits it to its room when it's shown. */
const FIRST_SIZE = { cols: 120, rows: 30 };

function useClock(running: boolean) {
  const win = useWindow();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => { if (!win.document.hidden) setNow(Date.now()); }, 1000);
    return () => window.clearInterval(timer);
  }, [running, win]);
  return now;
}

/** The lane's row while its copy is made: what's happening, how long, and Cancel. */
export function CreationRow({ thread }: { thread: string }) {
  const [state, store] = useStore();
  const creating = state.threads[thread]?.creating;
  const now = useClock(!!creating);
  if (!creating) return null;
  const words = creationWords(creating, now);
  return (
    <section aria-label="New agent" className={`${OBJECT} mt-2 text-xs text-fg-secondary`}>
      <div className={ROW}>
        <HardDrive size={13} aria-hidden className={ROW_ICON} />
        <span role="status"><StatusDot tone={creating.cancelling ? "waiting" : "running"} word={words.word} /></span>
        <span aria-hidden className={MONO}>{words.elapsed}</span>
        {/* A lane a coordinator is starting was started by the engine: Stop it once it runs. */}
        {!creating.coordinated && (
          <Button size="sm" variant="plain" className="ml-auto" disabled={creating.cancelling} onClick={() => void store.cancelCreation(thread)}>
            <X size={12} />Cancel
          </Button>
        )}
      </div>
      <p className="border-t border-hairline px-2.5 py-2">{words.detail}</p>
    </section>
  );
}

/** A lane whose copy, files or setup failed before its agent began: why, and Start again. */
export function StartFailedRow({ thread }: { thread: string }) {
  const [state, store] = useStore();
  const lane = Object.values(state.requests).flatMap((request) => request.lanes).find((each) => each.threadId === thread);
  const [busy, setBusy] = useState(false);
  if (!lane?.thread || !startFailed(lane)) return null;
  const hint = startFailureHint(lane.thread);
  return (
    <section aria-label="Agent didn’t start" className={`${OBJECT} mt-2 text-xs text-fg-secondary`}>
      <div className={ROW}>
        <HardDrive size={13} aria-hidden className={ROW_ICON} />
        <StatusDot tone="failed" word="Didn’t start" />
        <Button size="sm" className="ml-auto" disabled={busy} onClick={async () => { setBusy(true); await store.retryLane(thread); setBusy(false); }}>
          <RotateCw size={11} />Start again
        </Button>
      </div>
      {hint && <p className="border-t border-hairline px-2.5 py-2">{hint}</p>}
      {!!lane.thread.setupLog?.length && (
        <pre aria-label="Setup output" className="selectable max-h-32 overflow-auto border-t border-hairline px-2.5 py-2 font-mono text-[11px] leading-[18px] whitespace-pre-wrap wrap-anywhere text-fg-secondary">
          {lane.thread.setupLog.join("\n")}
        </pre>
      )}
    </section>
  );
}

/** Only a lane the engine made a copy for has a workspace: its task began, or a fork waits for its first message. */
export function hasWorkspace(thread: Thread | undefined): boolean {
  return !!thread && !thread.cloud && !thread.creating && (!!thread.task || !!thread.forkWaiting);
}

/** The lane's setup, run actions and dependencies, each in one row of the environment's card (Environment.tsx). Nothing
 *  shows for a project with none of them. */
export function WorkspaceRows({ thread }: { thread: string }) {
  const [state, store] = useStore();
  const info = state.threads[thread];
  const project = info?.projectId ?? "";
  const runs = state.workspaces.runs[project];
  const dependencies = state.workspaces.dependencies[thread];
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (!hasWorkspace(info)) return null;
  const words = dependencies ? dependencyWords(dependencies) : null;
  const actions = runs?.file?.actions ?? [];
  if (!runs?.setup && !runs?.teardown && !actions.length && !words && !runs?.error) return null;
  async function run(action: string | null) {
    setBusy(action ?? "");
    setProblem(null);
    const opened = await store.workspaces.run(thread, project, action, FIRST_SIZE.cols, FIRST_SIZE.rows);
    setBusy(null);
    if ("error" in opened) { setProblem(opened.error); return; }
    await terminalSessions.adopt(thread, opened);
    laneView.setTab(thread, "Terminal");
  }
  return (
    <div className="border-t border-hairline py-0.5">
      {runs?.setup && (
        <div className={ROW}>
          <Wrench size={13} aria-hidden className={ROW_ICON} />
          <span className={NAME}>Setup</span>
          <code className={`min-w-0 flex-1 truncate ${MONO}`} title={runs.setup}>{runs.setup}</code>
          <Button size="sm" variant="plain" disabled={busy !== null} title="Run setup again in a terminal; its output is kept with the agent’s tabs"
            onClick={() => void run(null)}><RotateCw size={11} /><span className="@max-[460px]:sr-only">Run again</span></Button>
        </div>
      )}
      {runs?.teardown && (
        <div className={`${ROW} border-t border-hairline first:border-t-0`}>
          <Trash2 size={13} aria-hidden className={ROW_ICON} />
          <span className={NAME}>Teardown</span>
          <code className={`min-w-0 flex-1 truncate ${MONO}`} title={runs.teardown}>{runs.teardown}</code>
          <span className="text-fg-tertiary @max-[460px]:sr-only">Runs before this copy is removed</span>
        </div>
      )}
      {actions.map((action) => (
        <div key={action.name} className={`${ROW} border-t border-hairline first:border-t-0`}>
          <Play size={12} aria-hidden className={ROW_ICON} />
          <span className={NAME}>{action.name}</span>
          <code className={`min-w-0 flex-1 truncate ${MONO}`} title={`${action.command} · ${runModeWords(action.mode)}`}>{action.command}</code>
          <Button size="sm" variant="plain" disabled={busy !== null || !runs?.trusted} aria-label={`Run ${action.name}`}
            title={runs?.trusted ? runModeWords(action.mode) : "Review the run actions first"} onClick={() => void run(action.name)}>
            <Play size={11} /><span className="@max-[460px]:sr-only">Run</span>
          </Button>
        </div>
      ))}
      {actions.length > 0 && runs && !runs.trusted && (
        <div className={`${ROW} border-t border-hairline`}>
          <ShieldCheck size={13} aria-hidden className={ROW_ICON} />
          <span className="min-w-0 flex-1">These commands run on {THIS_HOST.inSentence} once you trust them.</span>
          <Button size="sm" disabled={runs.busy} onClick={() => void store.workspaces.trustRuns(project)}>Review…</Button>
        </div>
      )}
      {words && (
        <div className={`${ROW} border-t border-hairline first:border-t-0`}>
          <Boxes size={13} aria-hidden className={ROW_ICON} />
          <span className={NAME}>Dependencies</span>
          <StatusDot {...words.status} />
          <p className="w-full pb-1 pl-[21px] text-fg-tertiary">{words.line}</p>
        </div>
      )}
      {(problem || runs?.error) && <p role="alert" className="border-t border-hairline px-2.5 py-2 text-danger">{problem ?? runs?.error}</p>}
    </div>
  );
}

/** Archive's sheet: keep the copies (removed after the set days) or free the disk now with the changes saved. */
export function ArchiveSheet() {
  const [state] = useStore();
  return state.workspaces.archiving ? <ArchiveConfirm /> : null;
}

function ArchiveConfirm() {
  const [state, store] = useStore();
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const asked = state.workspaces.archiving;
  const request = asked ? state.requests[asked.id] : undefined;
  if (!asked || !request) return null;
  const days = state.workspaces.settings?.archiveDays ?? 7;
  const working = workingLanes(request);
  const teardown = state.workspaces.runs[request.projectId]?.teardown;
  const cancel = () => store.workspaces.cancelAsk();
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) cancel(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="archive-title" aria-describedby="archive-body"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); cancel(); } else trap(event); }}
        className={`absolute top-[18vh] left-1/2 -translate-x-1/2 ${DIALOG}`}>
        <p className="truncate text-xs text-fg-tertiary">{requestTitle(request)}</p>
        <h2 id="archive-title" className={`mt-1 ${SHEET_TITLE}`}>Archive this request?</h2>
        <div id="archive-body" className="mt-5 space-y-4">
          <div className="flex gap-3">
            <Archive size={15} className="mt-0.5 shrink-0 text-fg-tertiary" aria-hidden />
            <div className="min-w-0">
              <p className="font-medium">Keep the copies</p>
              <p className={`mt-0.5 ${SHEET_TEXT}`}>
                It leaves the sidebar with its agents’ copies as they are. Restore it from Settings, Workspaces. After {days} {days === 1 ? "day" : "days"} the
                copies are removed, each one’s uncommitted changes saved as a patch first.
              </p>
            </div>
          </div>
          <div className="flex gap-3">
            <FileDiff size={15} className="mt-0.5 shrink-0 text-fg-tertiary" aria-hidden />
            <div className="min-w-0">
              <p className="font-medium">Save the changes and free the disk now</p>
              <p className={`mt-0.5 ${SHEET_TEXT}`}>
                Each copy’s uncommitted changes are saved as a patch on {THIS_HOST.inSentence}, then the copy is removed. A copy whose changes can’t be
                saved is kept. Your project folder isn’t touched.
                {teardown && <> The project’s teardown command runs in each copy before it goes: <code className="font-mono text-[11px]">{teardown}</code></>}
              </p>
            </div>
          </div>
        </div>
        {working.length > 0 && <p role="status" className="mt-4 text-warning">Stop {working.join(", ")} first: an agent is still working.</p>}
        {asked.error && <p role="alert" className="mt-4 text-danger">{asked.error}</p>}
        <div className={SHEET_ACTIONS}>
          <Button disabled={asked.busy} onClick={cancel}>Cancel</Button>
          <Button disabled={asked.busy || working.length > 0} onClick={() => void store.workspaces.confirm("free")}>Save and free disk</Button>
          <Button autoFocus variant="primary" disabled={asked.busy || working.length > 0} onClick={() => void store.workspaces.confirm("keep")}>
            {asked.busy ? "Archiving…" : "Archive"}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** What the project's teardown said in copies that are gone: a row each, its log on demand. */
function TeardownLogs() {
  const [state, store] = useStore();
  const logs = state.workspaces.teardowns;
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => { void store.workspaces.loadTeardowns(); }, [store]);
  if (!logs.length) return null;
  const titleOf = (thread: string) => {
    const request = Object.values(state.requests).find((each) => each.lanes.some((lane) => lane.threadId === thread));
    return request ? requestTitle(request) : "A removed request";
  };
  return (
    <SettingsGroup title="Teardown" terms={["Teardown", "Log"]} description="What ran before each copy was removed, newest first.">
      {logs.map((log, index) => (
        <div key={`${log.thread}-${log.at}`}>
          <Setting label={titleOf(log.thread)} search={titleOf(log.thread)}
            detail={<>{log.project ? `${log.project} · ` : ""}{ago(log.at)} · <span className={log.state === "done" ? undefined : "text-danger"}>{teardownWords(log.state)}</span></>}>
            {log.lines.length > 0 && (
              <Button size="sm" variant="plain" aria-expanded={open === index} onClick={() => setOpen(open === index ? null : index)}>
                {open === index ? "Hide log" : "Show log"}
              </Button>
            )}
          </Setting>
          {open === index && (
            <pre aria-label="Teardown output" className="selectable max-h-48 overflow-auto border-t border-hairline px-4 py-2 font-mono text-[11px] leading-[18px] whitespace-pre-wrap wrap-anywhere text-fg-secondary">
              {log.lines.join("\n")}
            </pre>
          )}
        </div>
      ))}
    </SettingsGroup>
  );
}

const DAY_CHOICES = [1, 3, 7, 14, 30, 90].map((value) => ({ value, label: value === 1 ? "1 day" : `${value} days` }));

/** Settings › Workspaces: the archive and its settings, and which projects share dependencies. */
export function WorkspacesSettings() {
  const [state, store] = useStore();
  const { settings, notes, freeing } = state.workspaces;
  const [problem, setProblem] = useState<string | null>(null);
  const [revealProblem, setRevealProblem] = useState<string | null>(null);
  useEffect(() => { if (!settings) void store.workspaces.loadSettings(); }, [settings, store]);
  const archived = archivedRequests(state.requests);
  const now = Date.now();
  const days = settings?.archiveDays ?? 7;
  return (
    <SettingsPage title="Workspaces" description={`Each agent works in its own copy of the project, on ${THIS_HOST.inSentence}.`}>
      <SettingsGroup title="Archived requests" note={archived.length || undefined} terms={archived.map(requestTitle)}
        more={laneFeature(state.engine, "restorePatch")
          ? "Archiving never touches your project folder. Restore brings a request back to the sidebar; an agent whose changes were saved gets a new copy with them, and one whose copy was removed keeps its chat."
          : "Archiving never touches your project folder. Restore brings a request back to the sidebar; an agent whose copy was removed keeps its chat."}>
        {archived.length ? archived.map((request) => {
          const record = request.archived!;
          const patches = request.lanes.filter((lane) => record.lanes[lane.threadId] === "patch");
          const removal = removalPhrase(record, now, days);
          return (
            <Setting key={request.id} label={requestTitle(request)} search={requestTitle(request)}
              detail={<>{request.projectName} · {archiveSummary(record)}{removal ? ` · ${removal}` : ""}{record.merged ? " · Archived when its pull request merged" : ""}
                {notes[request.id] && <span role="alert" className="block text-danger">{notes[request.id]}</span>}</>}>
              <div className="flex flex-wrap gap-1.5">
                {patches.map((lane) => (
                  <Button key={lane.threadId} size="sm" variant="plain" title={`Show ${lane.name}’s saved patch in Finder`}
                    onClick={async () => setRevealProblem(await store.workspaces.revealPatch(lane.threadId))}>
                    <FileDiff size={12} />{patches.length > 1 ? lane.name : "Show patch"}
                  </Button>
                ))}
                {Object.values(record.lanes).includes("kept") && (
                  <Button size="sm" variant="plain" disabled={freeing[request.id]} title="Saves uncommitted changes as a patch, then removes the copies" onClick={() => void store.workspaces.free(request.id)}>
                    {freeing[request.id] ? "Freeing…" : "Free disk now"}
                  </Button>
                )}
                <Button size="sm" onClick={() => store.workspaces.restore(request.id)}>Restore</Button>
              </div>
            </Setting>
          );
        }) : <p className="px-4 py-4 text-fg-secondary">No archived requests.</p>}
        {revealProblem && <p role="alert" className="px-4 py-2 text-xs text-danger">{revealProblem}</p>}
      </SettingsGroup>
      <DiskGroup />
      <TeardownLogs />
      <SettingsGroup title="Archive" terms={["Keep archived copies", "Archive after merge"]}>
        <Setting label="Keep archived copies" detail="Then removed. Uncommitted changes are saved as a patch first.">
          {settings && <Select<number> label="Keep archived copies for" size="sm" width="w-32" className="w-28 justify-between" value={settings.archiveDays}
            options={DAY_CHOICES} onChange={async (value) => setProblem(await store.workspaces.setArchiveDays(value))} />}
        </Setting>
        <Setting label="Archive after merge" detail="When its pull request merges. The copies are kept."
          more="Not on Bitbucket or Azure DevOps, where Vix Code can’t see it merge.">
          {settings && <SettingSwitch label="Archive after merge" on={settings.archiveOnMerge}
            onChange={async (on) => setProblem(await store.workspaces.setArchiveOnMerge(on))} />}
        </Setting>
        {problem && <p role="alert" className="px-4 py-2 text-xs text-danger">{problem}</p>}
      </SettingsGroup>
      <SettingsGroup title="Shared dependencies" terms={["Share node_modules", ...state.projects.map((project) => project.name)]}
        description="Copies reuse node_modules when the lockfiles match."
        more="A new copy gets your project folder’s node_modules as a copy-on-write clone. Installing in a copy never changes your folder.">
        {state.projects.length ? state.projects.map((project) => {
          const on = !settings?.dependenciesOff.includes(project.id);
          return (
            <Setting key={project.id} label={project.name} search={project.name} detail={<code className="font-mono text-[11px]">{project.root}</code>}>
              {settings && <SettingSwitch label={`Share node_modules in ${project.name}`} on={on}
                onChange={async (next) => setProblem(await store.workspaces.setDependencies(project.id, next))} />}
            </Setting>
          );
        }) : <p className="px-4 py-4 text-fg-secondary">No project folders yet.</p>}
      </SettingsGroup>
    </SettingsPage>
  );
}
