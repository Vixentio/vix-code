import { Checkbox } from "@vixentio/ui/affect/checkbox-clean";
import { Button, CardState, OBJECT, StatusDot } from "@vixentio/ui";
import { Fragment, useEffect, useId, useState } from "react";
import { AppWindow, ChevronRight, ExternalLink, Folder, MousePointerClick, RotateCw, X } from "lucide-react";

import type { TrustPrompt } from "../environmentStore.ts";
import { environmentLine, IDLE_MINUTES, serverControls, type Environment } from "../model/environment.ts";
import { previewRow } from "../model/pickedElement.ts";
import type { Request } from "../model/request.ts";
import { THIS_HOST } from "../model/words.ts";
import { dependencyWords } from "../model/workspaces.ts";
import { laneView } from "../terminal/laneView.ts";
import { useStore } from "./useStore.ts";
import { hasWorkspace, WorkspaceRows } from "./Workspace.tsx";

// One row of the environment's object: an icon, a name, its state and port, its actions at the right (the pane's
// language: 13 px name, a dot and a word, mono 11 px numbers, quiet buttons).
const ROW = "flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1 px-2.5 py-1";
const ROW_ICON = "shrink-0 text-fg-tertiary";
const NAME = "text-[13px] text-fg";
const MONO = "font-mono text-[11px] text-fg-tertiary";

export function TrustCard({ prompt, request }: { prompt: TrustPrompt; request: Request }) {
  const [, store] = useStore();
  const { file, thread } = prompt;
  const lane = request.lanes.find(lane => lane.threadId === thread);
  return (
    <div role="group" aria-label="Project file trust">
      <CardState context={lane?.name ?? request.projectName} />
      <h2 className="mt-2 font-semibold">Trust this project file?</h2>
      <p className="mt-0.5 text-fg-secondary">
        <code>.vixentio/project.json</code> can run code on {THIS_HOST.inSentence} and copy local files, including secrets, into the agent’s copy.
        Only trust projects you know.
      </p>
      <dl className="selectable my-3 grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5 border-y border-hairline py-3 text-xs">
        {file.include.length > 0 && <>
          <dt className="text-fg-secondary">Copy</dt>
          <dd>{file.include.map(path => <code key={path} className="block font-mono text-[11px] whitespace-pre-wrap">{JSON.stringify(path)}</code>)}</dd>
        </>}
        {file.setup && <><dt className="text-fg-secondary">Setup</dt><dd><code className="font-mono text-[11px]">{file.setup}</code></dd></>}
        {file.teardown && <><dt className="text-fg-secondary">Teardown</dt><dd><code className="font-mono text-[11px]">{file.teardown}</code><span className="text-fg-secondary"> · before a copy is removed</span></dd></>}
        {file.devCommand && <>
          <dt className="text-fg-secondary">Dev server</dt><dd><code className="font-mono text-[11px]">{file.devCommand}</code></dd>
          <dt className="text-fg-secondary">Project port</dt><dd><code className="font-mono text-[11px]">{file.devPort}</code><span className="text-fg-secondary"> · Vix Code assigns a separate port per agent.</span></dd>
        </>}
        {file.checks && <><dt className="text-fg-secondary">Checks</dt><dd><code className="font-mono text-[11px]">{file.checks.join(", ") || "None"}</code></dd></>}
        {prompt.runs?.actions.map((action) => <Fragment key={action.name}>
          <dt className="text-fg-secondary">{action.name}</dt>
          <dd><code className="font-mono text-[11px]">{action.command}</code><span className="text-fg-secondary"> · run from the agent’s copy</span></dd>
        </Fragment>)}
      </dl>
      <p className="text-xs text-fg-secondary">
        You’ll be asked again if the file changes. {thread ? "Not now leaves the server stopped." : "Not now skips setup and the listed files."}
      </p>
      {prompt.error && <p className="mt-2 text-danger" role="alert">{prompt.error}</p>}
      <div className="mt-3 flex justify-end gap-2">
        <Button disabled={prompt.busy} onClick={() => void store.environment.decide(prompt, false)}>Not now</Button>
        <Button variant="primary" disabled={prompt.busy} onClick={() => void store.environment.decide(prompt, true)}>Trust</Button>
      </div>
    </div>
  );
}

type Store = ReturnType<typeof useStore>[1];

/** An agent's dev server, started if it isn't running: in its own Browser view on the right where Vix Code has a browser,
 *  else in the person's. One that doesn't start opens nothing: it says why where its state is. */
export async function openDevServer(store: Store, thread: string): Promise<void> {
  const port = await serving(store, thread);
  if (port === null) return;
  // Asking for the view opens the panel.
  laneView.setTab(thread, "Browser");
  await store.browser.openDevServer(thread, port);
}

/** Try it, for one agent's work: its app at full size, in a tab of its own as a request of several agents has it. */
export async function tryAgentsApp(store: Store, thread: string): Promise<void> {
  const port = await serving(store, thread);
  if (port !== null) await store.browser.openAgentApp(thread, port);
}

/** The port of the agent's dev server once it runs; null when it doesn't, or the person's own browser has it. */
async function serving(store: Store, thread: string): Promise<number | null> {
  const env = () => store.get().environments.lanes[thread];
  if (env() && !env()!.configured) store.environment.known(thread);
  if (env() && !serverControls(env()!).open) await store.environment.start(thread);
  // It may ask about the project file first.
  while (env()?.state === "starting" || env()?.busy || store.get().environments.prompts.some((prompt) => prompt.thread === thread)) {
    await new Promise<void>((resolve) => { const stop = store.subscribe(() => { stop(); resolve(); }); });
  }
  // Theirs from now on: it stays when the agent that started it is stopped.
  if (env()?.state === "running") await store.environment.takeOver(thread);
  if (env()?.state !== "running") return null;
  if (store.get().browser.support?.available === true) return env()!.port;
  await store.environment.open(thread);
  return null;
}

/**
 * The lane's dev server, preview, setup and dependencies: one quiet line over its conversation ("Dev server · Running
 * :41070 · Open · Stop") that opens to the whole card. It opens by itself only when something in it needs the person
 * (model/environment.ts, `environmentLine`), and closes again once that is settled; the person's own choice holds in
 * between. The card is part of the notices above the conversation, never drawn over it.
 */
export function LaneEnvironment({ thread }: { thread: string }) {
  const [{ environments, threads, browser: browserState, previewWindows, workspaces, engine }, store] = useStore();
  const { environment } = store;
  // Setup, run actions and dependencies are a lane's the engine made a copy for (its task began, or a fork waits for
  // its first message): read when it's shown, open or not, and only once the engine can answer.
  const info = threads[thread];
  const project = info?.projectId ?? "";
  const copied = hasWorkspace(info), ready = engine.state === "ready";
  useEffect(() => {
    if (!ready || !copied || !project) return;
    void store.workspaces.loadRuns(project);
    void store.workspaces.dependencies(thread);
  }, [ready, copied, project, thread, store]);
  const env = environments.lanes[thread];
  const pending = environments.prompts.some(p => p.thread === thread);
  const dependencies = workspaces.dependencies[thread];
  const line = environmentLine({
    env, pending, runs: copied ? workspaces.runs[project] : undefined,
    dependencies: copied && dependencies ? dependencyWords(dependencies)?.status.word : null, previewError: previewWindows.lanes[thread]?.error,
  });
  const needs = line?.needs ?? false;
  const [seen, setSeen] = useState(needs);
  const [choice, setChoice] = useState<boolean | null>(null);
  const card = useId();
  // Something new needs the person, or it's settled: the card follows that again, whatever was chosen before.
  if (seen !== needs) { setSeen(needs); setChoice(null); }
  const open = choice ?? needs;
  const controls = line?.server && env ? serverControls(env) : null;
  // The lane's own browser is on macOS; its view is the lane's Browser tab. Elsewhere Open uses the person's browser.
  const browserHere = browserState.support?.available === true;
  const openServer = () => void openDevServer(store, thread);
  if (!line) return null;
  return (
    <section aria-label="Environment" className={`mt-2 text-xs text-fg-secondary ${open ? OBJECT : ""}`}>
      <div className={`flex min-h-7 min-w-0 items-center gap-1 ${open ? "px-1 py-0.5" : "-mx-1.5"}`}>
        <button type="button" aria-expanded={open} aria-controls={card} title={open ? "Hide the environment’s details" : "Show the environment’s details"}
          onClick={() => setChoice(!open)} className="flex h-6 min-w-0 items-center gap-1.5 rounded-control px-1.5 hover:bg-hover hover:text-fg">
          <ChevronRight size={12} aria-hidden className={`shrink-0 text-fg-tertiary ${open ? "rotate-90" : ""}`} />
          <span className="truncate">{line.name}</span>
        </button>
        {env && controls?.action && <>
          <span role="status" className="shrink-0"><StatusDot {...controls.status} /></span>
          <code className={MONO}>:{env.port}</code>
        </>}
        {line.detail && <span className={`min-w-0 truncate ${pending ? "text-warning" : "text-fg-tertiary"}`} title={line.detail}>{line.detail}</span>}
        {env && controls && !pending && <span className="flex shrink-0 items-center">
          {controls.open && <><Dot /><Button size="sm" variant="plain" className="px-1.5!" disabled={env.busy} aria-label="Open the dev server"
            title={browserHere ? "Open the dev server in this agent’s browser" : env.preview} onClick={openServer}>Open</Button></>}
          {controls.action && <><Dot /><Button size="sm" variant="plain" className="px-1.5!" disabled={env.busy} aria-label={controls.action + " dev server"} title={controls.action + " dev server"}
            onClick={() => void (controls.action === "Start" ? environment.start(thread) : environment.stop(thread))}>{controls.action}</Button></>}
        </span>}
      </div>
      {/* Kept while it's folded, so what a run action answered is still there when it opens again. */}
      <div id={card} hidden={!open}>
        {env && line.server && <EnvironmentCard thread={thread} env={env} pending={pending} />}
        <WorkspaceRows thread={thread} />
      </div>
    </section>
  );
}

const Dot = () => <span aria-hidden className="text-fg-tertiary">·</span>;

/** The rest of the dev server's environment under its line: why it failed first (what opened the card), then the preview
 *  window's row, the copy and its address in mono with the idle switch, and what else is off, each on its own line. */
function EnvironmentCard({ thread, env, pending }: { thread: string; env: Environment; pending: boolean }) {
  const [{ threads }, { environment }] = useStore();
  const { action, open, fallback } = serverControls(env);
  const ended = ["complete", "stopped", "failed"].includes(threads[thread]?.task?.status ?? "");
  const copy = env.copy?.split(/[/\\]/).filter(Boolean).at(-1);
  return (
    <div>
      {!!env.lines?.length && <pre role="alert" className="selectable max-h-24 overflow-auto border-t border-hairline px-2.5 py-2 font-mono text-[11px] leading-[18px] whitespace-pre-wrap wrap-anywhere text-fg-secondary">{env.lines.join("\n")}</pre>}
      {env.error && <p className="border-t border-hairline px-2.5 py-2 text-danger" role="alert">{env.error}</p>}
      <PreviewWindowRow thread={thread} env={env} />
      {(env.copy || action || (ended && !pending)) && (
        <div className="flex min-h-8 items-center gap-2 border-t border-hairline px-2.5">
          {/* The preview's address leads while there is one; the copy's folder (a lane id) gives way to it. */}
          {open && <code className={`selectable min-w-0 shrink truncate ${MONO}`} title={env.preview ?? undefined}>{env.preview}</code>}
          {open && <Button size="sm" variant="plain" className="shrink-0 whitespace-nowrap" disabled={env.busy} title="Open the preview in your own browser" onClick={() => void environment.open(thread)}>
            <ExternalLink size={12} /><span className="@max-[460px]:sr-only">Open preview</span>
          </Button>}
          {open && env.copy && <span aria-hidden className="text-fg-tertiary @max-[460px]:hidden">·</span>}
          {env.copy && <span className={`flex min-w-0 items-center gap-1.5 ${open ? "max-w-[30%] shrink-[2] @max-[460px]:hidden" : ""}`} title={env.copy}>
            <Folder size={12} aria-hidden className={ROW_ICON} /><span className="sr-only">Copy</span>
            <code className={`selectable min-w-0 truncate ${MONO}`}>{copy}</code>
          </span>}
          <span className="ml-auto flex shrink-0 items-center gap-2">
            {ended && !pending && action !== "Stop" && <Button size="sm" variant="plain" disabled={env.busy}
              title="Release this agent’s ports and preview address" onClick={() => void environment.archive(thread)}>
              Archive environment
            </Button>}
            {action && <span title={`Stop after ${IDLE_MINUTES} minutes without activity. Return to this agent to restart.`}>
              <Checkbox className="whitespace-nowrap hover:text-fg" checked={!!env.stopOnIdle} onChange={e => environment.setIdle(thread, e.target.checked)}
                label={<>Stop on idle <span className="font-mono text-[11px] text-fg-tertiary">{IDLE_MINUTES} min</span></>} />
            </span>}
          </span>
        </div>
      )}
      {fallback && <p className="border-t border-hairline px-2.5 py-2 text-fg-secondary">The default preview port was busy. Using port <code className="font-mono text-[11px]">{env.preview?.split(":").at(-1)}</code>.</p>}
      {env.state === "running" && !env.preview && <p className="border-t border-hairline px-2.5 py-2 text-warning">Preview is unavailable.</p>}
    </div>
  );
}

/** The lane's preview in its own window (macOS): Open, then Reload · Pick an element · Close. The window has no
 * controls of its own the page could reach; these are the main window's, and each names only the lane. */
function PreviewWindowRow({ thread, env }: { thread: string; env: Environment }) {
  const [{ previewWindows, requests }, { preview }] = useStore();
  const lane = previewWindows.lanes[thread];
  const row = previewRow(env, previewWindows.support, lane, previewWindows.picked[thread]?.length ?? 0);
  if (row.kind === "hidden") return null;
  const name = Object.values(requests).flatMap(request => request.lanes).find(item => item.threadId === thread)?.name ?? "Lane";
  return (
    <div aria-label="Preview window" className={`${ROW} border-t border-hairline`}>
      <AppWindow size={13} aria-hidden className={ROW_ICON} />
      <span className={NAME}>Preview window</span>
      {row.kind === "open" && <span role="status"><StatusDot tone="review" word="Open" /></span>}
      {(row.kind === "unsupported" || row.kind === "stopped") && <span className="min-w-0 truncate text-fg-tertiary" title={row.line}>{row.line}</span>}
      {row.kind === "closed" && (
        <Button size="sm" className="ml-auto" title="Open preview window" disabled={lane?.busy} onClick={() => void preview.open(thread, name)}><AppWindow size={12} /><span className="@max-[460px]:sr-only">Open preview window</span></Button>
      )}
      {row.kind === "open" && (
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          <Button size="sm" variant="plain" title="Reload" onClick={() => void preview.reload(thread)}><RotateCw size={11} /><span className="@max-[460px]:sr-only">Reload</span></Button>
          <Button size="sm" variant="plain" disabled={!row.pick.available || row.picking} title={row.pick.available ? "Pick an element" : row.pick.line ?? undefined}
            onClick={() => void preview.pick(thread)}><MousePointerClick size={12} /><span className="@max-[460px]:sr-only">{row.picking ? "Picking…" : "Pick an element"}</span></Button>
          <Button size="sm" variant="plain" title="Close" onClick={() => void preview.close(thread)}><X size={12} /><span className="@max-[460px]:sr-only">Close</span></Button>
        </span>
      )}
      {row.kind === "open" && row.pick.line && <p role="status" className={`w-full pb-1 pl-[21px] ${row.picking ? "text-fg-secondary" : "text-fg-tertiary"}`}>{row.pick.line}</p>}
      {lane?.notice && <p role="status" className="w-full pb-1 pl-[21px] text-fg-secondary">{lane.notice}</p>}
      {lane?.error && <p role="alert" className="w-full pb-1 pl-[21px] text-danger">{lane.error}</p>}
    </div>
  );
}
