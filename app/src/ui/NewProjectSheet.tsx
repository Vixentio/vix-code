import { Button, DIALOG, FIELD, SCRIM, Segmented, Select, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE, SwitchTrack } from "@vixentio/ui";
import { useWindow } from "@vixentio/ui/window";
import { Folder, Globe, Lock, Search, X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

import { diskSize } from "../model/disk.ts";
import { updatedWords } from "../model/issues.ts";
import {
  cloneName, filesWords, ghSetup, joined, leftOutWords, looksLikeAddress, matching, progressWords, type Problem, type Way,
} from "../model/newProject.ts";
import { shownFolder } from "../model/terminalTabs.ts";
import { THIS_HOST } from "../model/words.ts";
import { cloneSource, repositoryOf, type NewProjectSheet as Sheet } from "../newProjectStore.ts";
import type { Store } from "../store.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { useStore } from "./useStore.ts";

const WAYS: readonly { value: Way; label: string }[] = [
  { value: "create", label: "Create new" }, { value: "clone", label: "Clone" }, { value: "open", label: "Open a folder" },
];
const LABEL = "mb-1 block text-xs text-fg-secondary";
const NOTE = "text-xs leading-4 text-fg-tertiary";
/** One line of what the button will make, beside it. */
const MAKES = "mr-auto min-w-0 text-xs wrap-anywhere text-fg-secondary";

/** New project, over whatever is on screen: make one, clone one or open a folder, then New request with it picked. */
export function NewProjectSheet() {
  const [{ newProject: sheet }, store] = useStore();
  return sheet ? <Body sheet={sheet} store={store} /> : null;
}

function Body({ sheet, store }: { sheet: Sheet; store: Store }) {
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const win = useWindow();
  const actions = store.newProject;

  // The next thing is saying what to build: the caret goes to New request's field, after the sheet gave focus back.
  useEffect(() => {
    const before = store.get().composerProject?.seq;
    return () => {
      win.requestAnimationFrame(() => {
        const { newProject, view, composerProject } = store.get();
        if (!newProject && view.kind === "new" && composerProject?.seq !== before) win.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Request"]')?.focus();
      });
    };
  }, [store, win]);

  // Back from Terminal after installing gh or signing in: ask again.
  const waitsForGitHub = !!sheet.githubProblem || !!ghSetup(sheet.problem?.reason);
  useEffect(() => {
    if (!waitsForGitHub) return;
    const again = () => void actions.checkGitHub();
    win.addEventListener("focus", again);
    return () => win.removeEventListener("focus", again);
  }, [waitsForGitHub, actions, win]);

  const locked = !!sheet.busy;
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="new-project-title"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); actions.close(); } else trap(event); }}
        className={`absolute top-[12vh] left-1/2 max-h-[80vh] w-[min(520px,calc(100vw-48px))]! -translate-x-1/2 overflow-y-auto ${DIALOG}`}>
        <div className="flex items-center justify-between gap-3">
          <h2 id="new-project-title" className={`min-w-0 truncate ${SHEET_TITLE}`}>{sheet.github ? `Create ${sheet.github.project.name} on GitHub` : "New project"}</h2>
          <Button variant="plain" aria-label="Close" disabled={locked} onClick={actions.close}><X size={15} /></Button>
        </div>
        {sheet.github ? <OnGitHub sheet={sheet} store={store} /> : <>
          <Segmented label="How to start" className="mt-3" value={sheet.way} onChange={actions.choose}
            options={WAYS.map((way) => ({ ...way, disabled: locked && way.value !== sheet.way }))} />
          {sheet.way === "create" ? <Create sheet={sheet} store={store} />
            : sheet.way === "clone" ? <Clone sheet={sheet} store={store} />
            : <Open sheet={sheet} store={store} />}
        </>}
      </div>
    </div>
  );
}

type Part = { sheet: Sheet; store: Store };

function Create({ sheet, store }: Part) {
  const actions = store.newProject;
  const name = sheet.name.trim();
  const ready = !!name && (!sheet.onGitHub || !sheet.owner || !!repositoryOf(sheet));
  return (
    <form className="mt-4" onSubmit={(event) => { event.preventDefault(); if (ready) void actions.create(); }}>
      <label className="block"><span className={LABEL}>Name</span>
        <input autoFocus value={sheet.name} maxLength={100} placeholder="My app" disabled={!!sheet.busy} spellCheck={false}
          onChange={(event) => actions.edit({ name: event.target.value })} className={`${FIELD} w-full`} /></label>
      <Place sheet={sheet} store={store} name={name || null} />
      <button type="button" role="switch" aria-checked={sheet.onGitHub} disabled={!!sheet.busy} onClick={() => actions.edit({ onGitHub: !sheet.onGitHub })}
        className="mt-4 flex w-full items-center justify-between gap-3 border-t border-hairline pt-4 text-left disabled:opacity-50">
        <span className="min-w-0"><span className="block text-[13px] text-fg">Also create it on GitHub</span>
          <span className={`block ${NOTE}`}>With your own GitHub CLI. You can do it later, when you publish.</span></span>
        <SwitchTrack on={sheet.onGitHub} />
      </button>
      {sheet.onGitHub && <GitHubFields sheet={sheet} store={store} />}
      <ProblemWords problem={sheet.problem} />
      <div className={SHEET_ACTIONS}>
        <Makes sheet={sheet} />
        <Button disabled={!!sheet.busy} onClick={actions.close}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={!ready || !!sheet.busy}>{sheet.busy === "creating" ? "Creating…" : sheet.busy === "github" ? "Creating on GitHub…" : "Create project"}</Button>
      </div>
    </form>
  );
}

/** Where it goes, and the native dialog to change that. */
function Place({ sheet, store, name }: Part & { name: string | null }) {
  const folder = sheet.place && shownFolder(name ? joined(sheet.place, name) : sheet.place);
  return (
    <div className="mt-3 flex items-center gap-2">
      <Folder size={13} aria-hidden className="shrink-0 text-fg-tertiary" />
      <p className="min-w-0 flex-1 truncate font-mono text-xs text-fg-secondary" title={folder ?? undefined}><span className="sr-only">Goes in </span>{folder}</p>
      <Button size="sm" variant="plain" disabled={!!sheet.busy} aria-label="Change where new projects go" onClick={() => void store.newProject.choosePlace()}>Change…</Button>
    </div>
  );
}

function GitHubFields({ sheet, store }: Part) {
  const actions = store.newProject;
  const owners = sheet.owners;
  if (!owners) {
    return sheet.githubProblem
      ? <SetUpGitHub problem={sheet.githubProblem} store={store} note={sheet.github ? undefined : `The project is still made on ${THIS_HOST.inSentence}.`} />
      : <p role="status" className="mt-3 text-xs text-fg-secondary">Reading your GitHub accounts…</p>;
  }
  return (
    <div className="mt-3 flex flex-wrap items-end gap-3">
      <div><span className={LABEL}>Owner</span>
        <Select label="Owner" value={sheet.owner ?? ""} disabled={!!sheet.busy} onChange={(owner) => actions.edit({ owner })}
          options={owners.map((owner) => ({ value: owner, label: owner }))} /></div>
      <label className="block min-w-40 flex-1"><span className={LABEL}>Repository</span>
        <input value={repositoryOf(sheet)} maxLength={100} disabled={!!sheet.busy} spellCheck={false} autoCapitalize="off"
          onChange={(event) => actions.edit({ repository: event.target.value })} className={`${FIELD} w-full font-mono text-xs!`} /></label>
      <Segmented label="Who can see it" value={sheet.isPrivate ? "private" : "public"} onChange={(value) => actions.edit({ isPrivate: value === "private" })}
        options={[{ value: "private" as const, label: "Private", icon: <Lock size={12} aria-hidden />, disabled: !!sheet.busy && !sheet.isPrivate },
          { value: "public" as const, label: "Public", icon: <Globe size={12} aria-hidden />, disabled: !!sheet.busy && sheet.isPrivate }]} />
    </div>
  );
}

/** What the press makes on GitHub: whose, called what, and who sees it. */
function Makes({ sheet }: { sheet: Sheet }) {
  const name = repositoryOf(sheet);
  if (!(sheet.onGitHub || sheet.github) || !sheet.owner || !name) return <span className="mr-auto" />;
  return <p className={MAKES}>Creates <code className="font-mono text-fg">{sheet.owner}/{name}</code> on GitHub, {sheet.isPrivate ? "private" : "public: anyone can read it"}</p>;
}

function OnGitHub({ sheet, store }: Part) {
  const actions = store.newProject;
  const { request, branch } = sheet.github!;
  const ready = !!sheet.owner && !!repositoryOf(sheet);
  return (
    <form onSubmit={(event) => { event.preventDefault(); if (ready) void actions.putOnGitHub(); }}>
      <p className={`mt-1 ${SHEET_TEXT}`}>
        {request ? <>This project has no remote yet. {branch ? <>Its branch <code className="font-mono text-xs text-fg">{branch}</code> goes up with all of its commits</> : "Its branch goes up with all of its commits"}, and then you can publish.</>
          : `The project is on ${THIS_HOST.inSentence} and ready to use. GitHub is what’s left.`}
      </p>
      <GitHubFields sheet={sheet} store={store} />
      <ProblemWords problem={sheet.problem} store={store} />
      <div className={SHEET_ACTIONS}>
        <Makes sheet={sheet} />
        <Button autoFocus disabled={!!sheet.busy} onClick={actions.close}>{request ? "Cancel" : "Not now"}</Button>
        <Button type="submit" variant="primary" disabled={!ready || !!sheet.busy}>{sheet.busy === "github" ? "Creating…" : sheet.problem ? "Try again" : "Create on GitHub"}</Button>
      </div>
    </form>
  );
}

function Clone({ sheet, store }: Part) {
  const actions = store.newProject;
  const source = cloneSource(sheet);
  const busy = sheet.busy === "cloning";
  const address = looksLikeAddress(sheet.source);
  return (
    <form className="mt-4" onSubmit={(event) => { event.preventDefault(); if (source) void actions.clone(); }}>
      <label className={`${FIELD} flex h-9! items-center gap-2 text-fg-secondary! focus-within:border-control`}>
        <Search size={14} aria-hidden className="shrink-0" />
        <input autoFocus aria-label="Address, or a search of your GitHub repositories" placeholder="Paste an address, or search your GitHub repositories" value={sheet.source}
          disabled={!!sheet.busy} spellCheck={false} autoCapitalize="off" maxLength={2048}
          onChange={(event) => actions.edit({ source: event.target.value, picked: null })} className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-tertiary" />
      </label>
      {address ? <p className={`mt-2 ${NOTE}`}>Git gets it with your own sign-in. Nothing in it is run.</p> : <Repositories sheet={sheet} store={store} />}
      <Place sheet={sheet} store={store} name={source && cloneName(source)} />
      {busy && (
        <div className="mt-4 flex items-center gap-3">
          <svg aria-hidden className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-fill"><rect width={`${sheet.progress?.percent ?? 0}%`} height="100%" className="fill-accent-fill" /></svg>
          <span role="status" className="shrink-0 text-xs tabular-nums text-fg-secondary">{progressWords(sheet.progress)}</span>
        </div>
      )}
      <ProblemWords problem={sheet.problem} />
      <div className={SHEET_ACTIONS}>
        {busy ? <Button key="stop" autoFocus onClick={() => void actions.stopClone()}>Stop</Button> : <Button disabled={!!sheet.busy} onClick={actions.close}>Cancel</Button>}
        <Button type="submit" variant="primary" disabled={!source || !!sheet.busy}>{busy ? "Cloning…" : "Clone"}</Button>
      </div>
    </form>
  );
}

function Repositories({ sheet, store }: Part) {
  const { repositories, githubProblem } = sheet;
  if (!repositories) {
    return githubProblem ? <SetUpGitHub problem={githubProblem} store={store} note="Pasting an address works without it." />
      : <p role="status" className="flex h-52 items-start p-2.5 text-xs text-fg-secondary">Reading your GitHub repositories…</p>;
  }
  const shown = matching(repositories.list, sheet.source);
  return (
    <div role="group" aria-label="Your GitHub repositories" className="mt-1 h-52 overflow-y-auto">
      {shown.slice(0, 100).map((each) => {
        const when = each.pushedAt && updatedWords(each.pushedAt, Date.now());
        return (
          <button key={each.name} type="button" aria-pressed={sheet.picked === each.name} disabled={!!sheet.busy}
            onClick={() => store.newProject.edit({ picked: each.name })} onDoubleClick={() => void store.newProject.clone()}
            className="flex w-full items-center gap-2.5 rounded-row px-2.5 py-1.5 text-left text-[13px] hover:bg-hover aria-pressed:bg-selection">
            {each.private ? <Lock size={13} aria-hidden className="shrink-0 text-fg-tertiary" /> : <Globe size={13} aria-hidden className="shrink-0 text-fg-tertiary" />}
            <span className="min-w-0 flex-1 truncate text-fg">{each.name}</span>
            <span className="sr-only">{each.private ? "private" : "public"}</span>
            {when && <span className="shrink-0 text-xs text-fg-tertiary">{when}</span>}
          </button>
        );
      })}
      {!shown.length && <p role="status" className="p-2.5 text-xs text-fg-secondary">{repositories.list.length ? "None of your repositories match. Paste an address to clone another." : "Your GitHub account has no repositories yet."}</p>}
      {(repositories.more || shown.length > 100) && shown.length > 0 && <p className="px-2.5 py-1.5 text-xs text-fg-tertiary">The ones changed last. Search, or paste an address for another.</p>}
    </div>
  );
}

function Open({ sheet, store }: Part) {
  const actions = store.newProject;
  const { setup } = sheet;
  const choosing = sheet.busy === "choosing";
  if (!setup) {
    return (
      <div className="mt-4">
        <p className={SHEET_TEXT}>A git repository joins as it is. For any other folder, you see what git would take in before anything changes.</p>
        <ProblemWords problem={sheet.problem} />
        <div className={SHEET_ACTIONS}>
          <Button disabled={choosing} onClick={actions.close}>Cancel</Button>
          <Button autoFocus variant="primary" disabled={choosing} onClick={() => void actions.openFolder()}>{choosing ? "Choosing…" : "Choose folder…"}</Button>
        </div>
      </div>
    );
  }
  const out = leftOutWords(setup);
  return (
    <div className="mt-4">
      <h3 className="text-[13px] font-medium text-fg wrap-anywhere">{setup.name} isn’t a git repository yet</h3>
      <p className="selectable mt-0.5 truncate font-mono text-xs text-fg-tertiary" title={setup.folder}>{shownFolder(setup.folder)}</p>
      <p className={`mt-3 ${SHEET_TEXT}`}>Agents work in copies that git makes, so the folder needs it. Your files stay as they are.</p>
      <dl className="mt-4 divide-y divide-hairline border-y border-hairline text-[13px]">
        <Fact name="Goes in"><span className="text-fg tabular-nums">{filesWords(setup.files)}</span>, {diskSize(setup.bytes)}, in one commit on <code className="font-mono text-xs">main</code></Fact>
        <Fact name="Stays out">
          {out.names.length ? <>
            <span className="font-mono text-xs text-fg wrap-anywhere">{out.names.join(", ")}</span>{out.more > 0 && ` and ${out.more.toLocaleString("en-US")} more`}
          </> : "Nothing found that shouldn’t go in"}
          <span className={`block ${NOTE} pt-0.5`}>Through .gitignore: keys, .env files, packages and build output.</span>
        </Fact>
      </dl>
      <ProblemWords problem={sheet.problem} />
      <div className={SHEET_ACTIONS}>
        <Button className="mr-auto" disabled={!!sheet.busy} onClick={() => void actions.openFolder()}>Choose another…</Button>
        <Button disabled={!!sheet.busy} onClick={actions.close}>Cancel</Button>
        <Button autoFocus variant="primary" disabled={!!sheet.busy} onClick={() => void actions.setUp()}>{sheet.busy === "settingUp" ? "Setting up…" : "Set up git"}</Button>
      </div>
    </div>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return <div className="flex gap-3 py-2"><dt className="w-16 shrink-0 text-fg-tertiary">{name}</dt><dd className="min-w-0 flex-1 text-fg-secondary">{children}</dd></div>;
}

/** gh isn't here or isn't signed in: what that means now, and the app's own way to put it right. */
function SetUpGitHub({ problem, store, note }: { problem: Problem; store: Store; note?: string }) {
  const setup = ghSetup(problem.reason);
  return (
    <div role="status" className="mt-3 text-xs leading-4 text-fg-secondary">
      <p>{problem.message}{note && ` ${note}`}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {setup && <Button size="sm" onClick={() => void store.newProject.setUpGitHub(setup.action)}>{setup.label}</Button>}
        <Button size="sm" variant="plain" onClick={() => void store.newProject.checkGitHub()}>Check again</Button>
      </div>
    </div>
  );
}

function ProblemWords({ problem, store }: { problem: Problem | null; store?: Store }) {
  if (!problem) return null;
  const setup = store && ghSetup(problem.reason);
  return (
    <div role="alert" className="mt-4 text-xs leading-4">
      <p className="text-danger wrap-anywhere">{problem.message}</p>
      {problem.commands.length > 0 && <pre className="selectable mt-2 overflow-x-auto rounded-row border border-hairline bg-surface-content px-2.5 py-2 font-mono text-xs text-fg">{problem.commands.join("\n")}</pre>}
      {setup && <Button size="sm" className="mt-2" onClick={() => void store.newProject.setUpGitHub(setup.action)}>{setup.label}</Button>}
    </div>
  );
}
