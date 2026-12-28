// Settings (⌘,): a full page of its own. Its own column: Back to app (Esc too), a search over every
// setting's words, then its places in their groups (settingsNav.ts). The page: "Settings › page" with a close
// button at the top, then the page's title and its groups of rows (SettingsRows.tsx). Only what exists: appearance
// follows the system, the shortcuts are the registry's, projects are the core's list, hosting is HostingSettings.

import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { Checkbox } from "@vixentio/ui/affect/checkbox-clean";
import { Button, FIELD, ICON_TRIGGER, Menu, MenuItem, OBJECT, Select, StatusDot } from "@vixentio/ui";
import {
  ArrowLeft, ArrowUpRight, ChartNoAxesColumn, Check, CircleUserRound, UserRound, ChevronRight, Copy, Download, Ellipsis, FileText, Folder, FolderMinus, FolderOutput, FolderPlus, Folders, GitFork, GripVertical,
  HardDrive, Info, Keyboard, LibraryBig, Link, LogIn, LogOut, MessagesSquare, Minus, Pencil, Plug, Plus, ScrollText, Search, RefreshCw, Server, SlidersHorizontal, SquareTerminal, Trash2, Ungroup, Users, Volume2, X,
} from "lucide-react";
import { useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { effortLabel } from "../model/laneOptions.ts";
import { agentName, agentState, LEVELS, listedAgents, modelsForAgent, modelSupport, startModel, usableChoice, type AgentInfo } from "../model/agents.ts";
import { comfortStore, useComfort } from "../comfortStore.ts";
import { comfort } from "../ipc.ts";
import { CODE_SIZES, codeFontOptions, ZOOM_LEVELS, type CodeSize } from "../model/comfort.ts";
import { SYSTEM_SOUNDS, type SoundChoice } from "../model/sounds.ts";
import { checklistHidden } from "../model/onboarding.ts";
import { dropMove, groupName, groupOf, MAX_GROUP_NAME, projectSections, type ProjectGroup } from "../model/projectGroups.ts";
import { laneStage } from "../model/request.ts";
import { OVERRIDE_CHOICES, PROJECT_OVERRIDE_CHOICES, overrideOf, type OverrideChoice } from "../model/runWithoutAsking.ts";
import { shownFolder } from "../model/terminalTabs.ts";
import { THIS_HOST } from "../model/words.ts";
import type { SettingsSection } from "../store.ts";
import { newProjectTerminal } from "../terminal/actions.ts";
import { splitCommand } from "../terminal/presets.ts";
import { projectOfTerminal } from "./palette/items.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { CopyLinkItem } from "./CopyLink.tsx";
import { ModelPicker, useAgents } from "./AgentPicker.tsx";
import { AiAccounts } from "./AiAccounts.tsx";
import { CodeSample, ThemeRow } from "./Appearance.tsx";
import { ConnectorSettings } from "./ConnectorSettings.tsx";
import { HostingSettings } from "./HostingSettings.tsx";
import { TeamPeople } from "./TeamPeople.tsx";
import { TeamSettings } from "./TeamSettings.tsx";
import { LaunchAtLogin } from "./LaunchAtLogin.tsx";
import { SessionSearchSettings } from "./SessionIndex.tsx";
import { Licences, preloadLicences } from "./Licences.tsx";
import { SHORTCUT_ORDER, isTypingTarget, shortcutLabel, shortcutText } from "./shortcuts.ts";
import { PermissionCards, SandboxRow } from "./AgentRules.tsx";
import { AgentUpdateButton, AgentUpdatesGroup, AgentUpdateState, useAgentUpdate } from "./AgentUpdates.tsx";
import { ButtonAsksGroup } from "./ButtonAsks.tsx";
import { PresetsGroup } from "./PresetsSettings.tsx";
import { ProjectFolders } from "./ProjectFolders.tsx";
import { ProjectInstructions } from "./ProjectInstructions.tsx";
import { ProjectVariables } from "./ProjectVariables.tsx";
import { ShortcutsSettings } from "./ShortcutsSettings.tsx";
import { laneFeature } from "../model/engineFeatures.ts";
import { UpdatesGroup, useUpdateStatus } from "./Updates.tsx";
import { agentSections } from "./agentSettings.ts";
import { agentRowGroups, agentRows, signedOutNote, type AgentRow } from "./firstRun.ts";
import { useCopy } from "./Markdown.tsx";
import { AccountSettings, SignedOutAccount } from "./AccountSettings.tsx";
import { AgentRecords } from "./AgentRecord.tsx";
import { LessonsGroup } from "./Lessons.tsx";
import { ExportRow } from "./ExportRow.tsx";
import { META, SETTING, Setting, SettingsGroup, SettingsPage, SettingsQuery, SettingsTarget, SettingSwitch, useShown } from "./SettingsRows.tsx";
import { PROJECT_SETUP } from "./settingsIndex.ts";
import { findSettings, matchesQuery, matchParts, SETTINGS_NAV, searchSettings, settingsLabel, type ListedToday, type SettingFound, type SettingsPlace } from "./settingsNav.ts";
import { showSetting, stepResult } from "./settingsShow.ts";
import { SlackSettings } from "./SlackSettings.tsx";
import { useStore } from "./useStore.ts";
import { WorktreesSheet } from "./Worktrees.tsx";
import { WorkspacesSettings } from "./Workspace.tsx";

const ICONS: Record<SettingsPlace, ReactNode> = {
  general: <SlidersHorizontal size={14} />,
  shortcuts: <Keyboard size={14} />,
  agents: <SquareTerminal size={14} />,
  accounts: <CircleUserRound size={14} />,
  hosting: <Server size={14} />,
  connectors: <Plug size={14} />,
  slack: <MessagesSquare size={14} />,
  account: <Users size={14} />,
  profile: <UserRound size={14} />,
  projects: <Folder size={14} />,
  workspaces: <HardDrive size={14} />,
  team: <LibraryBig size={14} />,
  usage: <ChartNoAxesColumn size={14} />,
  licences: <ScrollText size={14} />,
  about: <Info size={14} />,
};

/** Settings' nav rows: the sidebar's row look (hover, the chosen one on the selection's wash), 30 px. */
const PLACE = "tree-row min-h-[30px]! gap-2.5! text-fg-secondary [&[aria-current=page]]:text-fg [&>svg]:shrink-0 [&>svg]:text-fg-tertiary";

export function Settings({ section, onClose }: { section: SettingsSection; onClose: () => void }) {
  const [{ engine, projects, projectGroups }, store] = useStore();
  const agents = useAgents();
  const [query, setQuery] = useState("");
  // The setting chosen in the search's list: its page shows whole, scrolled to it and marked, until the person types on.
  const [target, setTarget] = useState<SettingFound | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const show = (id: SettingsSection) => store.show({ kind: "settings", section: id });
  const label = settingsLabel(section);

  // The search also finds what each page lists today: the agents, the project folders, the shortcuts.
  const extra = useMemo((): ListedToday => {
    const keyEngine = { pause: laneFeature(engine, "pause") };
    return {
      agents: agentRows(agents).map((row) => row.name),
      accounts: agentRowGroups(agents)[0]?.rows.map((row) => row.name) ?? [],
      projects: [...projects.map((project) => [project.name, project.root] as const), ...projectGroups.map((group) => group.name)],
      shortcuts: SHORTCUT_ORDER.map((id) => shortcutLabel(id, keyEngine)),
    };
  }, [engine, agents, projects, projectGroups]);
  const searching = !!query.trim();
  const results = useMemo(() => findSettings(query, extra), [query, extra]);
  const pages = searchSettings(query, extra).filter((id): id is SettingsSection => id !== "usage");

  // While the person types, the page follows: when the open page has nothing that matches, the first page that does opens.
  useEffect(() => {
    if (searching && pages.length && !pages.includes(section)) show(pages[0]!);
  }, [query]);
  useEffect(() => (target?.name && page.current ? showSetting(page.current, [target.name, target.group]) : undefined), [target, section]);

  function choose(found: SettingFound) {
    if (found.place === "usage") return store.show({ kind: "usage" });
    // A copy, so choosing the same one again shows it again.
    setTarget({ ...found });
    show(found.place);
  }

  // Settings opens with the search ready, as its first stop; Back to app is a Shift-Tab away. The licences' text is read
  // now, while nothing else happens, so their page paints at once.
  useEffect(() => {
    search.current?.focus({ preventScroll: true });
    preloadLicences().catch(() => {});
  }, []);

  // Escape anywhere in Settings goes back to the app, unless a field, a menu, a picker or a sheet takes it first.
  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || isTypingTarget(event.target)) return;
      if (document.querySelector("[aria-modal='true']")) return;
      event.preventDefault();
      onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // The rows under the search: none hidden when the page's own name or its group's title matches, or nothing does.
  const group = SETTINGS_NAV.find((each) => each.items.some((item) => item.id === section));
  const whole = !searching || !!target || !pages.includes(section) || matchesQuery(query, label) || (!!group?.title && matchesQuery(query, group.title));

  function onNavKeys(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    if (searching) return stepResult(event);
    const order = SETTINGS_NAV.flatMap((each) => each.items.map((item) => item.id)).filter((id): id is SettingsSection => id !== "usage");
    if (!order.length) return;
    // From the place that has focus (a click gives it the page too), else from the open page.
    const focused = (event.target as HTMLElement).closest<HTMLElement>("[data-section]")?.dataset.section as SettingsSection | undefined;
    const at = order.indexOf(focused && order.includes(focused) ? focused : section);
    const next = order[(at + (event.key === "ArrowDown" ? 1 : -1) + order.length) % order.length]!;
    show(next);
    event.currentTarget.querySelector<HTMLElement>(`[data-section="${next}"]`)?.focus();
  }

  return (
    <div className="flex min-h-0 flex-1">
      <nav aria-label="Settings" className="flex w-44 shrink-0 flex-col border-r border-hairline bg-surface-chrome md:w-56">
        {/* The traffic lights' row: it drags the window. */}
        <div data-tauri-drag-region="deep" className="h-10 shrink-0" />
        <div className="flex shrink-0 flex-col gap-2 px-2.5 pb-1">
          <button type="button" className={PLACE} title="Back to app Esc" onClick={onClose}>
            <ArrowLeft size={14} />Back to app
          </button>
          <label className="relative block">
            <Search aria-hidden size={13} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-fg-tertiary" />
            <input ref={search} type="search" aria-label="Search settings" placeholder="Search settings" value={query}
              className={`${FIELD} h-8! w-full bg-surface-raised! pl-8`} spellCheck={false} autoComplete="off"
              onChange={(event) => { setQuery(event.target.value); setTarget(null); }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (searching && results.length && event.key === "ArrowDown") { event.preventDefault(); list.current?.querySelector("button")?.focus(); }
                if (searching && results.length && event.key === "Enter") { event.preventDefault(); choose(results[0]!); }
                if (event.key !== "Escape") return;
                // Escape clears what's typed, then goes back to the app.
                event.preventDefault();
                if (query) { setQuery(""); setTarget(null); }
                else onClose();
              }} />
          </label>
        </div>
        <div ref={list} className="min-h-0 flex-1 overflow-auto px-2.5 pt-2 pb-3" onKeyDown={onNavKeys}>
          {searching ? <Results query={query} results={results} chosen={target} choose={choose} /> : SETTINGS_NAV.map((each) => (
            <div key={each.title ?? "first"} role="group" aria-label={each.title ?? undefined} className="mt-4 flex flex-col gap-px first:mt-0">
              {each.title && <h2 aria-hidden className="px-2 pb-1 text-xs font-medium text-fg-tertiary">{each.title}</h2>}
              {each.items.map((item) => item.id === "usage" ? (
                // Usage is its own page in the app: the row goes there, and says so.
                <button key={item.id} type="button" className={PLACE} title="Open the Usage page" onClick={() => store.show({ kind: "usage" })}>
                  {ICONS.usage}{item.label}<ArrowUpRight aria-hidden size={13} className="ml-auto" />
                </button>
              ) : (
                <button key={item.id} type="button" data-section={item.id} className={PLACE}
                  aria-current={item.id === section ? "page" : undefined} onClick={() => show(item.id as SettingsSection)}>
                  {ICONS[item.id]}{item.label}
                </button>
              ))}
            </div>
          ))}
        </div>
      </nav>
      <div ref={page} className="flex min-w-0 flex-1 flex-col">
        <div data-tauri-drag-region="deep" className="flex h-10 shrink-0 items-center gap-1.5 pr-2 pl-5 text-[13px]">
          <span className="pointer-events-none text-fg-secondary">Settings</span>
          <ChevronRight aria-hidden size={13} className="pointer-events-none text-fg-tertiary" />
          <span className="pointer-events-none truncate text-fg">{label}</span>
          <Tooltip shortcut="Esc"><button type="button" className={`${ICON_TRIGGER} ml-auto`} aria-label="Close settings" onClick={onClose}>
            <X size={15} />
          </button></Tooltip>
        </div>
        <SettingsQuery.Provider value={whole ? "" : query}>
          <SettingsTarget.Provider value={target?.name ?? null}>
          {section === "general" ? <General openShortcuts={() => show("shortcuts")} /> : section === "shortcuts" ? <ShortcutsSettings /> : section === "agents" ? <Agents /> : section === "accounts" ? <AiAccounts /> : section === "projects" ? <Projects /> : section === "workspaces" ? <WorkspacesSettings /> :
            section === "hosting" ? <HostingSettings /> : section === "connectors" ? <ConnectorSettings /> : section === "slack" ? <SlackSettings /> : section === "account" ? <Account /> : section === "profile" ? <AccountSettings /> : section === "team" ? <TeamSettings /> : section === "licences" ? <Licences /> :
            <About openLicences={() => show("licences")} />}
          </SettingsTarget.Provider>
        </SettingsQuery.Provider>
      </div>
    </div>
  );
}

/** What the search found: each setting with its page under it, the part that matched in a stronger weight. Down from the
 *  field and the arrows walk it, Return opens one. */
function Results({ query, results, chosen, choose }: { query: string; results: readonly SettingFound[]; chosen: SettingFound | null; choose: (found: SettingFound) => void }) {
  return <>
    <p role="status" className={results.length ? "sr-only" : "px-2 py-1 text-xs text-fg-tertiary"}>
      {results.length ? `${results.length} ${results.length === 1 ? "match" : "matches"}` : `No settings match “${query.trim()}”.`}
    </p>
    <ul aria-label="Matching settings" className="flex flex-col gap-px">
      {results.map((found) => {
        const parts = matchParts(query, found.label);
        const open = chosen?.place === found.place && chosen.label === found.label;
        return (
          <li key={`${found.place} ${found.label}`}>
            <button type="button" aria-current={open || undefined} onClick={() => choose(found)}
              className={`flex w-full items-center gap-2.5 rounded-row px-2 py-1.5 text-left [&>svg]:shrink-0 [&>svg]:text-fg-tertiary ${open ? "bg-selection" : "hover:bg-hover"}`}>
              {ICONS[found.place]}
              <span className="min-w-0 flex-1">
                <span title={found.label} className="line-clamp-2 text-fg-secondary">
                  {parts ? <>{parts[0]}<mark className="bg-transparent font-medium text-fg">{parts[1]}</mark>{parts[2]}</> : found.label}
                </span>
                <span className="block truncate text-xs text-fg-tertiary">{found.under}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  </>;
}

/** About: the version this computer runs, support (Send feedback and Export diagnostics), the licence, and notices. */
function About({ openLicences }: { openLicences: () => void }) {
  const [, store] = useStore();
  const status = useUpdateStatus();
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [diagText, setDiagText] = useState<string | null>(null);
  const [diagBusy, setDiagBusy] = useState<"preview" | "export" | null>(null);
  const [diagNote, setDiagNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const { copied, copy } = useCopy(diagText ?? "");

  async function onSendFeedback() {
    setFeedbackError(null);
    const problem = await store.openFeedback();
    if (problem) setFeedbackError(problem);
  }

  async function onPreviewDiagnostics() {
    if (diagText !== null) {
      setDiagText(null);
      return;
    }
    setDiagBusy("preview");
    setDiagNote(null);
    const result = await store.previewDiagnostics();
    setDiagBusy(null);
    if (result.ok) setDiagText(result.text);
    else setDiagNote({ tone: "error", text: result.message });
  }

  async function onExportDiagnostics() {
    setDiagBusy("export");
    setDiagNote(null);
    const result = await store.exportDiagnostics();
    setDiagBusy(null);
    if (result.ok) {
      if (result.saved) setDiagNote({ tone: "ok", text: "Diagnostics saved. Read the file before sharing it." });
    } else {
      setDiagNote({ tone: "error", text: result.message });
    }
  }

  return (
    <SettingsPage title="About" description="Its version, its licence and support.">
      <SettingsGroup title="Vix Code" terms={["Version", "Licence", "AGPL", "Open-source licences"]}>
        {status && (
          <Setting label="Version" detail="Updates are in General.">
            <code className={`selectable ${META} text-fg-secondary`}>{status.installed}</code>
          </Setting>
        )}
        <Setting label="Licence" detail="Free and open source."
          more="GNU Affero General Public License, version 3. If you share a changed version, share its source under the same licence.">
          <span className="text-xs text-fg-secondary">AGPL-3.0</span>
        </Setting>
        <LicencesRow open={openLicences} />
      </SettingsGroup>
      <SettingsGroup title="Support" terms={["Send feedback", "Export diagnostics", "GitHub", "Report"]}>
        <Setting label="Send feedback" search="Send feedback GitHub issue"
          detail={feedbackError ? <span role="alert" className="text-danger">{feedbackError}</span>
            : "Opens a GitHub issue. You choose what to send."}
          more="In your browser, with your app, engine and macOS versions filled in.">
          <Button size="sm" onClick={() => void onSendFeedback()}>
            Send feedback<ArrowUpRight size={13} aria-hidden />
          </Button>
        </Setting>
        <div className="divide-y divide-hairline">
          <Setting label="Export diagnostics" search="Export diagnostics report"
            detail={diagNote ? <span role={diagNote.tone === "error" ? "alert" : "status"} className={diagNote.tone === "error" ? "text-danger" : "text-fg-secondary"}>{diagNote.text}</span>
              : "Versions and error codes. Never code, prompts, paths or project names."}
            more="A plain-text report you can read before sharing: versions, macOS, agent names and versions, engine state and recent error codes. Never project names, paths, prompts, messages, code, emails, tokens or addresses.">
            <div className="flex shrink-0 items-center gap-2">
              <Button size="sm" variant="plain" disabled={diagBusy !== null} onClick={() => void onPreviewDiagnostics()}>
                {diagBusy === "preview" ? "Reading…" : diagText !== null ? "Hide" : "Read"}
              </Button>
              <Button size="sm" disabled={diagBusy !== null} onClick={() => void onExportDiagnostics()}>
                <Download size={13} aria-hidden />{diagBusy === "export" ? "Saving…" : "Export…"}
              </Button>
            </div>
          </Setting>
          {diagText !== null && (
            <div className="px-4 py-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs text-fg-secondary">What will be saved</span>
                <Button size="sm" variant="plain" onClick={copy}>
                  {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                  {copied ? "Copied" : "Copy"}
                </Button>
              </div>
              <pre className="selectable max-h-64 overflow-auto rounded-control border border-hairline bg-surface-content p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-fg-secondary">
                {diagText}
              </pre>
            </div>
          )}
        </div>
      </SettingsGroup>
    </SettingsPage>
  );
}

function LicencesRow({ open }: { open: () => void }) {
  if (!useShown("Open-source licences")) return null;
  return (
    <button type="button" data-setting="Open-source licences" className={`${SETTING} w-full rounded-b-card text-left hover:bg-hover`} onClick={open}>
      <span className="min-w-48 flex-1">
        <span className="block font-medium text-fg">Open-source licences</span>
        <span className="mt-0.5 block text-xs text-fg-secondary">The packages Vix Code is built with.</span>
      </span>
      <ChevronRight size={16} className="text-fg-tertiary" aria-hidden />
    </button>
  );
}

/** Agents: what new requests start with, then the agents the engine found on this computer
 *  (`agents.list`), the ones Vix Code runs that aren't installed, and the rest folded. No "open as" choice: every lane
 *  shows its agent as a conversation, and a lane's Terminal is a shell in its copy, not the agent's own command line.
 *  The install lines are text the person runs; Vix Code never installs an agent or signs in to one. It does update the
 *  ones that are here (AgentUpdates.tsx). */
function Agents() {
  const agents = useAgents();
  const query = useContext(SettingsQuery);
  const { installed, found, missing, more } = agentSections(agents);
  const moreRows = more.map((entry) => <AgentSetting key={entry.row.kind} row={entry.row} />);
  const moreNote = "Agents marked “Listed” open in a terminal tab only, or not at all.";
  return (
    <SettingsPage title="Agents" description={`The coding agents on ${THIS_HOST.inSentence}, and how new requests start.`}>
      <NewRequestsGroup agents={agents} />
      <PresetsGroup agents={agents} />
      <ButtonAsksGroup />
      <TeamRequestsGroup />
      <AgentUpdatesGroup />
      <SettingsGroup title="Installed" note={found === null ? `Checking ${THIS_HOST.inSentence}…` : `${found} found`}
        action={<RefreshAgents />} terms={["sandbox", "What a sandboxed agent can do", ...installed.map((entry) => entry.row.name)]}
        more="Vix Code never installs an agent or signs in to one for you.">
        {installed.length ? installed.map((entry) => <AgentSetting key={entry.row.kind} row={entry.row} runs={entry.runs} mode={entry.runs && found !== null} />)
          : <p className="px-4 py-4 text-fg-secondary">No coding agent found on {THIS_HOST.inSentence}. Install one, then refresh.</p>}
        <SandboxRow />
      </SettingsGroup>
      {missing.length > 0 && (
        <SettingsGroup title="Not installed" note={missing.length} terms={missing.map((entry) => entry.row.name)}>
          {missing.map((entry) => <AgentSetting key={entry.row.kind} row={entry.row} runs />)}
        </SettingsGroup>
      )}
      {more.length > 0 && (query ? (
        // Under a search the matching ones show unfolded, under their own heading.
        <SettingsGroup title="All agents" note={more.length} terms={more.map((entry) => entry.row.name)} footer={moreNote}>{moreRows}</SettingsGroup>
      ) : (
        // Folded; `&others=1` in the preview opens it by its summary's words.
        <details className="group mt-9">
          <summary className="flex w-fit items-center gap-1.5 rounded-control px-0.5 font-medium text-fg-secondary hover:text-fg">
            <ChevronRight aria-hidden size={13} className="group-open:rotate-90" />
            Show all <span className="text-xs font-normal text-fg-tertiary">{more.length}</span>
          </summary>
          <div className={`${OBJECT} mt-2.5 divide-y divide-hairline`}>{moreRows}</div>
          <p className="mt-2 px-0.5 text-xs text-fg-tertiary">{moreNote}</p>
        </details>
      ))}
      {!!agents?.length && <AddAgent />}
    </SettingsPage>
  );
}

/** "Add an agent": any program that speaks the Agent Client Protocol, by a name and the command that starts it. It always
 *  runs sandboxed; the engine checks the words and keeps them, and nothing starts until a request uses it. */
function AddAgent() {
  const [, store] = useStore();
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const words = splitCommand(command);
  return (
    <SettingsGroup title="Add an agent" terms={["Add an agent", "Agent Client Protocol", "ACP"]} more="Any program that speaks the Agent Client Protocol (ACP)."
      footer={problem ? <span role="alert" className="text-danger">{problem}</span>
        : "Always sandboxed. Add only a program you trust."}>
      <form className="flex flex-wrap items-center gap-2 px-4 py-3" onSubmit={async (event) => {
        event.preventDefault();
        if ("error" in words) return setProblem(words.error);
        setBusy(true);
        const refused = await store.changeOwnAgents({ name: name.trim(), argv: words.argv });
        setBusy(false);
        setProblem(refused);
        if (!refused) { setName(""); setCommand(""); }
      }}>
        <input aria-label="Name" placeholder="Name" value={name} maxLength={40} onChange={(event) => setName(event.target.value)} className={`${FIELD} w-40`} />
        <input aria-label="Command that starts it" placeholder="Command, such as my-agent acp" value={command} spellCheck={false} autoComplete="off"
          autoCapitalize="off" onChange={(event) => setCommand(event.target.value)} className={`${FIELD} min-w-56 flex-1 font-mono text-xs`} />
        <Button type="submit" size="sm" disabled={busy || !name.trim() || !command.trim()} aria-busy={busy}>Add agent</Button>
      </form>
    </SettingsGroup>
  );
}

/** Asks the engine again which agents this computer has (after installing one in a terminal, say). */
function RefreshAgents() {
  const [{ engine }, store] = useStore();
  const [busy, setBusy] = useState(false);
  return (
    <Button variant="plain" size="sm" disabled={busy || engine.state !== "ready"} aria-busy={busy}
      title={`Ask ${THIS_HOST.inSentence} again which agents it has`}
      onClick={async () => {
        setBusy(true);
        await store.refreshAgents(true);
        setBusy(false);
      }}>
      <RefreshCw aria-hidden size={13} />Refresh
    </Button>
  );
}

/** New requests: the agent New request starts with (the one chosen, or the first that can run here), and whether they ask. */
function NewRequestsGroup({ agents }: { agents: readonly AgentInfo[] | null }) {
  const { settings } = useComfort();
  const first = usableChoice(settings.defaultAgent, agents);
  const usable = listedAgents(agents).filter((kind) => agentState(kind, agents).usable);
  const firstName = agentName(first, agents);
  return (
    <SettingsGroup title="New requests" terms={["Default agent", firstName, "Default model", "Effort", "Permissions", "Never ask", "Run without asking", "Auto"]}
      more="You can pick another agent or mode for one request. A project, or an agent below, can keep its own mode. Requests from your teams, bots and cloud runs keep their own rules.">
      <Setting label="Default agent" search={`Default agent ${firstName}`}>
        <span className="flex items-center gap-2 text-fg-secondary">
          <span className="flex h-5 w-4 items-center justify-center"><ProductMark kind={first} /></span>
          {usable.length > 1
            ? <Select<string> label="Default agent" size="sm" width="w-48" className="w-36 justify-between" value={first}
                options={usable.map((kind) => ({ value: kind, label: agentName(kind, agents) }))} onChange={(next) => comfortStore.setDefaultAgent(next)} />
            : firstName}
        </span>
      </Setting>
      <DefaultModel kind={first} agents={agents} />
      <PermissionCards />
    </SettingsGroup>
  );
}

/** What new requests with the default agent start with; setup asks the same. */
function DefaultModel({ kind, agents }: { kind: string; agents: readonly AgentInfo[] | null }) {
  const { settings } = useComfort();
  const kept = settings.agentDefaults[kind];
  const model = startModel(kind, kept?.model, agents) ?? "";
  const { efforts } = modelSupport(kind, agents, model || null);
  const effort = kept?.effort && efforts.includes(kept.effort) ? kept.effort : "";
  return (
    <Setting label="Default model" search={`Default model effort ${agentName(kind, agents)}`}>
      <span className="flex items-center gap-1">
        <ModelPicker options={modelsForAgent(kind, agents)} value={model} agent={kind} choose={(next) => comfortStore.setAgentDefault(kind, { model: next, effort: kept?.effort ?? null })} />
        {efforts.length > 0 && <Select<string> label="Default effort" size="sm" width="w-40" value={effort}
          options={[{ value: "", label: "Default effort" }, ...efforts.map((word) => ({ value: word, label: effortLabel(word) }))]}
          onChange={(next) => comfortStore.setAgentDefault(kind, { model, effort: next || null })} />}
      </span>
    </Setting>
  );
}

/** Whether a finished team request may be read once more for what the team should remember (engine `teamContextV1`):
 *  another run of the person's own Claude Code, so theirs to turn off. Rust keeps it. */
function TeamRequestsGroup() {
  const [{ host, account, localOnly }, store] = useStore();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!account?.signedIn || localOnly || !host.memoryPassSupported) return null;
  const on = host.memoryPass;
  return (
    <SettingsGroup title="Team requests" terms={["Learn from finished requests", "Memory", "Claude limit"]}
      footer={problem ? <span role="alert" className="text-danger">{problem}</span> : undefined}>
      <Setting label="Learn from finished requests" search="Learn from finished requests memory Claude limit"
        detail="Sends what’s worth remembering to the team’s memory. Uses your own Claude limit."
        more="When an agent finishes a team request, your Claude Code reads the work once more. It never runs when the agent was given memories of your own.">
        <SettingSwitch label="Learn from finished requests" on={on} disabled={busy} onChange={async (next) => {
          setBusy(true);
          setProblem(await store.hosting.memoryPass(next));
          setBusy(false);
        }} />
      </Setting>
    </SettingsGroup>
  );
}

/** A project's or an agent's own mode for new requests, which wins over the switch: follow it, Always ask, Auto, or for a
 *  project Never ask. Never ask, and following the switch again, ask natively first. */
function ModeOverride({ target, name }: { target: { project: string } | { agent: string }; name: string }) {
  const [{ runWithoutAsking }, store] = useStore();
  const [problem, setProblem] = useState<string | null>(null);
  const value = "project" in target ? overrideOf(runWithoutAsking, "project", target.project) : overrideOf(runWithoutAsking, "agent", target.agent);
  return (
    <span className="flex shrink-0 flex-col items-end gap-1">
      <Select<OverrideChoice> label={`New requests ${"project" in target ? "in" : "with"} ${name}`} size="sm" width="w-36" className="w-28 justify-between"
        title="The mode a new request starts in. Default: as chosen in Agents, New requests." value={value} options={"project" in target ? PROJECT_OVERRIDE_CHOICES : OVERRIDE_CHOICES}
        onChange={async (next) => setProblem(await store.setRunOverride(target, next))} />
      {problem && <span role="alert" className="text-xs text-danger">{problem}</span>}
    </span>
  );
}

/** What the heading over the rows already says, so no row says it again. */
const SAID = ["Found", "Not installed"];

/** One agent in one row: its mark, name, version, level and update, then Update and its own mode for new requests at the
 *  right. Under it only what this one needs: what it can't do, or the step that comes next (the install or update line,
 *  where to get it, how to sign in), to copy. One the person added says its command and can be removed. */
function AgentSetting({ row, runs = false, mode = false }: { row: AgentRow; runs?: boolean; mode?: boolean }) {
  const [{ profiles }, store] = useStore();
  const [problem, setProblem] = useState<string | null>(null);
  // What the core found about a newer version (AgentUpdates.tsx) says more than the picker's update line.
  const found = useAgentUpdate(row.kind);
  const update = row.version !== null ? found : null;
  const command = row.installHint ?? (update ? null : row.updateHint) ?? row.website;
  const signedIn = profiles?.find((list) => list.agent === row.kind)?.profiles.some((profile) => profile.signedIn);
  if (!useShown(row.name)) return null;
  return (
    <div className="flex min-h-12 items-center gap-3 px-4 py-2.5">
      {/* The mark sits beside the name's line; the state and the mode centre on the row. */}
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className={`flex h-5 w-4 shrink-0 items-center justify-center ${runs ? "" : "opacity-70"}`}><ProductMark kind={row.kind} /></span>
        <div className="min-w-0 flex-1">
          <div className="flex min-h-5 min-w-0 flex-wrap items-center gap-x-2">
            <h3 className={`truncate font-medium ${runs ? "text-fg" : "text-fg-secondary"}`}>{row.name}</h3>
            {row.version && <code className={`shrink-0 ${META}`}>{row.version}</code>}
            {row.level && <span className="shrink-0 text-xs text-fg-tertiary" title={row.level.detail}>{row.level.word}</span>}
            {update && <AgentUpdateState words={update.words} />}
          </div>
          {/* What a level means is said once, in the group's last row. */}
          {row.note && !(row.tone === "review" && row.level === LEVELS.sandboxed) && <p className={`mt-0.5 text-xs ${runs ? "text-fg-secondary" : "text-fg-tertiary"}`}>{row.note}</p>}
          {update?.words.line && <p role="status" className="mt-0.5 text-xs text-fg-secondary">{update.words.line}</p>}
          {update?.words.command && <CommandLine command={update.words.command} terminal />}
          {update?.refused && <p role="alert" className="mt-1 text-xs text-warning">{update.refused}</p>}
          {row.command && <CommandLine command={row.command} before="Starts with" />}
          {command && <CommandLine command={command} terminal={command !== row.website} />}
          {!command && row.signIn && !signedIn && (row.signIn.command ? <CommandLine command={row.signIn.command} before={row.signIn.words} terminal />
            : <p className="mt-0.5 text-xs text-fg-tertiary">{row.signIn.words}</p>)}
          {problem && <p role="alert" className="mt-1 text-xs text-danger">{problem}</p>}
        </div>
      </div>
      {!(runs && SAID.includes(row.word)) && <StatusDot tone={row.tone} word={row.word} className={`shrink-0 text-xs ${runs ? "text-fg-secondary" : "text-fg-tertiary"}`} />}
      {update && <AgentUpdateButton {...update} name={row.name} />}
      {mode && <ModeOverride target={{ agent: row.kind }} name={row.name} />}
      {row.command && (
        <Button variant="plain" size="sm" aria-label={`Remove ${row.name}`}
          onClick={async () => setProblem(await store.changeOwnAgents({ remove: row.kind }))}>Remove</Button>
      )}
    </div>
  );
}

/** An install, update or sign-in line, as text the person runs themselves: they copy it, or have it put at the prompt of
 *  a new terminal and press Return there. Vix Code never runs it. */
function CommandLine({ command, before, terminal = false }: { command: string; before?: string; terminal?: boolean }) {
  const [state, store] = useStore();
  const { copied, copy } = useCopy(command);
  const project = projectOfTerminal(state);
  return (
    <p className="mt-1.5 flex min-w-0 items-center gap-1">
      {before && <span className="shrink-0 text-xs text-fg-tertiary">{before}</span>}
      <code className={`selectable min-w-0 truncate ${META} text-fg-secondary`} title={command}>{command}</code>
      <button type="button" onClick={copy} title={copied ? "Copied" : "Copy"} aria-label={copied ? "Copied" : `Copy ${command}`}
        className="flex size-6 shrink-0 items-center justify-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg">
        {copied ? <Check aria-hidden size={12} /> : <Copy aria-hidden size={12} />}
      </button>
      {terminal && project && (
        <button type="button" onClick={() => void newProjectTerminal(store, project, command)} title="Put it in a new terminal. It runs when you press Return." aria-label={`Put ${command} in a new terminal`}
          className="flex size-6 shrink-0 items-center justify-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg">
          <SquareTerminal aria-hidden size={12} />
        </button>
      )}
    </p>
  );
}

function General({ openShortcuts }: { openShortcuts: () => void }) {
  const [{ engine, notifications, checklistPreference }, store] = useStore();
  const { settings } = useComfort();
  const showChecklist = !checklistHidden(checklistPreference);
  const [fonts, setFonts] = useState<string[]>([]);
  useEffect(() => { void comfort.fonts().then(setFonts, () => undefined); }, []);
  const ready = engine.state === "ready";
  const starting = engine.state === "starting" || engine.state === "restarting";
  const soundOptions: { value: SoundChoice; label: string }[] = [
    { value: "none", label: "Off" },
    ...SYSTEM_SOUNDS.map((name) => ({ value: name as SoundChoice, label: name })),
  ];
  const codeSizeOptions = CODE_SIZES.map((size) => ({ value: size, label: `${size} px` }));
  const codeShown = useShown("Appearance Code and terminal size font mono");
  const customShortcuts = Object.keys(settings.shortcuts).length;

  return (
    <SettingsPage title="General">
      <UpdatesGroup />
      <SettingsGroup
        title="Appearance"
        terms={["Theme", "Paper", "Graphite", "Warm dark", "High contrast", "Window zoom", "Text size", "Code and terminal size", "Code and terminal font"]}
      >
        <ThemeRow />
        <Setting
          label="Window zoom"
          search="Window zoom Text size scale"
          detail={<span aria-hidden className="flex gap-1">{(["zoomOut", "zoomIn", "zoomReset"] as const).map((id) => <kbd key={id}>{shortcutText(id)}</kbd>)}</span>}
        >
          <div className="flex shrink-0 items-center gap-1.5">
            <Tooltip shortcut={shortcutText("zoomOut")}><Button
              size="sm"
              aria-label="Zoom out"
             
              disabled={settings.zoom <= ZOOM_LEVELS[0]}
              onClick={() => comfortStore.zoomOut()}
            >
              <Minus size={13} aria-hidden />
            </Button></Tooltip>
            <span className="min-w-11 text-center font-mono text-xs text-fg tabular-nums">{settings.zoom}%</span>
            <Tooltip shortcut={shortcutText("zoomIn")}><Button
              size="sm"
              aria-label="Zoom in"
             
              disabled={settings.zoom >= ZOOM_LEVELS[ZOOM_LEVELS.length - 1]!}
              onClick={() => comfortStore.zoomIn()}
            >
              <Plus size={13} aria-hidden />
            </Button></Tooltip>
            {settings.zoom !== 100 && (
              <Button size="sm" variant="plain" title={`Actual size (${shortcutText("zoomReset")})`} onClick={() => comfortStore.zoomReset()}>
                Reset
              </Button>
            )}
          </div>
        </Setting>
        {fonts.length > 0 && (
          <Setting
            label="Code and terminal font"
            search="Code and terminal font mono typeface"
          >
            <Select<string>
              label="Code and terminal font"
              size="sm"
              width="w-64"
              className="w-40 justify-between"
              value={settings.codeFont ?? ""}
              options={codeFontOptions(fonts, settings.codeFont)}
              onChange={(next) => comfortStore.setCodeFont(next || null)}
            />
          </Setting>
        )}
        {/* One entry, so no hairline comes between the size and its sample. */}
        {codeShown && (
          <div>
            <Setting
              label="Code and terminal size"
              search="Code and terminal size font mono"
              detail="Code, diffs, files and terminals."
            >
              <Select<CodeSize>
                label="Code and terminal size"
                size="sm"
                width="w-32"
                className="w-24 justify-between"
                value={settings.codeSize}
                options={codeSizeOptions}
                onChange={(next) => comfortStore.setCodeSize(next)}
              />
            </Setting>
            <CodeSample />
          </div>
        )}
      </SettingsGroup>
      <SettingsGroup
        title="Sounds"
        terms={["Sounds", "Play sounds", "An agent needs you", "Finished"]}
      >
        <Setting
          label="Play sounds"
          search="Sounds Play sounds alert"
          detail="When an agent needs you or finishes."
          more="A short system sound, silent while you’re looking at that agent. It plays during Focus too: macOS shares Focus only with an extra permission."
        >
          <SettingSwitch label="Play sounds" on={settings.sounds.enabled} onChange={(enabled) => comfortStore.setSounds({ enabled })} />
        </Setting>
        <Setting label="An agent needs you" search="An agent needs you sound">
          <div className="flex shrink-0 items-center gap-1.5">
            <Select<SoundChoice>
              label="Sound when an agent needs you"
              size="sm"
              width="w-40"
              className="w-32 justify-between"
              value={settings.sounds.needsYou}
              options={soundOptions}
              onChange={(needsYou) => comfortStore.setSounds({ needsYou })}
            />
            {settings.sounds.needsYou !== "none" && (
              <Button
                size="sm"
                variant="plain"
                aria-label={`Play ${settings.sounds.needsYou}`}
                title={`Play ${settings.sounds.needsYou}`}
                onClick={() => void comfortStore.playSound(settings.sounds.needsYou as (typeof SYSTEM_SOUNDS)[number])}
              >
                <Volume2 size={14} aria-hidden />
              </Button>
            )}
          </div>
        </Setting>
        <Setting label="Finished" search="Finished sound">
          <div className="flex shrink-0 items-center gap-1.5">
            <Select<SoundChoice>
              label="Sound when a request finishes"
              size="sm"
              width="w-40"
              className="w-32 justify-between"
              value={settings.sounds.finished}
              options={soundOptions}
              onChange={(finished) => comfortStore.setSounds({ finished })}
            />
            {settings.sounds.finished !== "none" && (
              <Button
                size="sm"
                variant="plain"
                aria-label={`Play ${settings.sounds.finished}`}
                title={`Play ${settings.sounds.finished}`}
                onClick={() => void comfortStore.playSound(settings.sounds.finished as (typeof SYSTEM_SOUNDS)[number])}
              >
                <Volume2 size={14} aria-hidden />
              </Button>
            )}
          </div>
        </Setting>
      </SettingsGroup>
      <SessionSearchSettings />
      <SettingsGroup title="App" terms={["Launch at login", "Setup", "Show Getting started", "Notifications", "Engine", "Keyboard shortcuts", "Export your data", "Backup", "Markdown"]}>
        <LaunchAtLogin />
        <Setting label="Setup" detail="Your agents, default model and sign-in, as on the first open.">
          <Button size="sm" onClick={() => store.openSetup()}>Open setup</Button>
        </Setting>
        <Setting label="Show Getting started" detail="Setup steps in the Projects sidebar.">
          <SettingSwitch label="Show Getting started" on={showChecklist} onChange={(on) => store.setChecklistShown(on)} />
        </Setting>
        <Setting label="Notifications" detail={notifications.available
          ? "When your request needs you or finishes. Its title only, never code."
          : "This build of Vix Code can’t show notifications. Your choice is kept for when it can."}>
          <SettingSwitch label="Notifications" on={notifications.on} onChange={(on) => store.setNotifications(on)} />
        </Setting>
        <Setting label="Engine" detail="Runs your agents, each in its own copy of the project.">
          <StatusDot className="text-xs text-fg-secondary" tone={ready ? "review" : starting ? "waiting" : "failed"}
            word={ready ? "Ready" : engine.message ?? (starting ? "Starting…" : "Unavailable")} />
        </Setting>
        <ShortcutsLinkRow count={customShortcuts} open={openShortcuts} />
        <ExportRow />
      </SettingsGroup>
    </SettingsPage>
  );
}

function ShortcutsLinkRow({ count, open }: { count: number; open: () => void }) {
  if (!useShown("Keyboard shortcuts")) return null;
  return (
    <button type="button" data-setting="Keyboard shortcuts" className={`${SETTING} w-full text-left last:rounded-b-card hover:bg-hover`} onClick={open}>
      <span className="min-w-0 flex-1 basis-44">
        <span className="block font-medium text-fg">Keyboard shortcuts</span>
      </span>
      {count > 0 && <span className="text-xs text-fg-secondary">{count} changed</span>}
      <ChevronRight size={16} className="text-fg-tertiary" aria-hidden />
    </button>
  );
}

type ProjectInfo = { id: string; name: string; root: string };

/** "Not in a group" as a drop target (`data-drop-group` holds a group's id otherwise). */
const LOOSE = "loose";

/**
 * Dragging a project by its handle onto a group, or onto "Not in a group" (the pointer's way; the row's Move to group
 * menu is the keyboard's). The target under the pointer is found from `data-drop-group`; Escape or letting go elsewhere
 * changes nothing.
 */
function useProjectDrag(onDrop: (project: string, over: string | null | undefined) => void) {
  const [drag, setDrag] = useState<{ project: string; over: string | null | undefined } | null>(null);
  const latest = useRef(drag);
  latest.current = drag;
  useEffect(() => {
    if (!drag) return;
    const cancel = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") setDrag(null); };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [drag]);
  const handle = (project: string) => ({
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      setDrag({ project, over: undefined });
    },
    onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
      if (!latest.current) return;
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-drop-group]")?.dataset.dropGroup;
      const over = target === undefined ? undefined : target === LOOSE ? null : target;
      if (over !== latest.current.over) setDrag({ ...latest.current, over });
    },
    onPointerUp: () => {
      const done = latest.current;
      setDrag(null);
      if (done) onDrop(done.project, done.over);
    },
    onPointerCancel: () => setDrag(null),
  });
  return { drag, handle };
}

function Projects() {
  const [{ projects, projectGroups, requests }, store] = useStore();
  const running = (id: string) => Object.values(requests).some((request) => !request.cloud && request.projectId === id &&
    request.lanes.some((lane) => ["running", "needs-you"].includes(laneStage(lane, request.lanes))));
  const sections = projectSections(projects, projectGroups);
  const loose = sections.filter((section) => !section.group).flatMap((section) => section.projects);
  // New group's form, open with the projects it starts with (none from the page's button, one from a row's menu).
  const [creating, setCreating] = useState<string[] | null>(null);
  // Whose results the table shows: the project of the newest request, until the person picks another.
  const [picked, setLooked] = useState<string | null>(null);
  const newest = Object.values(requests).filter((request) => !request.cloud).sort((a, b) => b.createdAt - a.createdAt)[0]?.projectId;
  const looked = [picked, newest].find((id) => projects.some((project) => project.id === id)) ?? projects[0]?.id;
  const { drag, handle } = useProjectDrag((project, over) => {
    const move = dropMove(projectGroups, project, over);
    if (move) void store.moveProjectToGroup(move.project, move.group);
  });
  const rows = (list: readonly ProjectInfo[]) => (
    <ul className="divide-y divide-hairline">
      {list.map((project) => <ProjectRow key={project.id} project={project} busy={running(project.id)} dragging={drag?.project === project.id}
        handle={handle(project.id)} onNewGroup={() => setCreating([project.id])} unfolds={project === sections[0]?.projects[0]} />)}
    </ul>
  );
  const grouped = sections.flatMap(({ group, projects: members }) => group ? [{ group, members }] : []);
  return (
    <SettingsPage title="Projects" description="The folders agents may work in."
      aside={<div className="flex gap-2">
        {projects.length > 0 && <Button size="sm" onClick={() => setCreating([])} disabled={creating !== null}><Folders size={14} />New group</Button>}
        <AddProject />
      </div>}>
      {creating && <NewGroup key={creating.join()} projects={projects} groups={projectGroups} chosen={creating} onDone={() => setCreating(null)} />}
      {grouped.map(({ group, members }) => (
        <GroupSection key={group.id} group={group} members={members} target={drag ? drag.over === group.id : null}>{rows(members)}</GroupSection>
      ))}
      <SettingsGroup title={grouped.length ? "Not in a group" : "Project folders"} note={loose.length || undefined}
        terms={loose.flatMap((project) => [project.name, project.root])}
        description={grouped.length && !loose.length ? "Drag a project here, or use its menu, to take it out of its group." : undefined}
        objectProps={{ "data-drop-group": LOOSE, className: drag ? dropLook(drag.over === null) : "" }}>
        {loose.length ? rows(loose)
          : <p className="px-4 py-4 text-fg-secondary">{projects.length ? "Every project is in a group." : "No project folders yet."}</p>}
      </SettingsGroup>
      <RemovedProjects />
      {looked && <AgentRecords project={looked} projects={projects} choose={setLooked} />}
      {looked && <ProjectVariables project={looked} projects={projects} choose={setLooked} />}
      <LessonsGroup />
    </SettingsPage>
  );
}

/** A drop target's look while a project is dragged: the target under the pointer in the selection's wash with the focus
 *  colour's edge; the others as they are. */
function dropLook(over: boolean): string {
  return over ? "border-focus! bg-selection!" : "";
}

/** A group: its name (renamed in place) and how many projects it holds, Rename and Ungroup at its right, its projects as
 *  rows. The settings search shows it when its name or one of its projects matches. */
function GroupSection({ group, members, target, children }: { group: ProjectGroup; members: readonly ProjectInfo[]; target: boolean | null; children: ReactNode }) {
  const [, store] = useStore();
  const [renaming, setRenaming] = useState(false);
  const query = useContext(SettingsQuery);
  const heading = matchesQuery(query, group.name);
  if (!heading && !members.some((project) => matchesQuery(query, project.name) || matchesQuery(query, project.root))) return null;
  return (
    <section data-setting={group.name} aria-label={`${group.name}, a group of ${members.length} ${members.length === 1 ? "project" : "projects"}`} className="mt-9">
      <div className="mb-2.5 flex min-h-7 items-center gap-3 px-0.5">
        {renaming ? <RenameGroup group={group} onDone={() => setRenaming(false)} /> : <>
          <h2 className="flex min-w-0 flex-1 items-baseline gap-x-2 font-medium text-fg">
            <Folders size={14} aria-hidden className="shrink-0 self-center text-fg-tertiary" />
            <span className="truncate">{group.name}</span>
            <span className="text-xs font-normal text-fg-tertiary">{members.length}</span>
          </h2>
          <Button size="sm" variant="plain" onClick={() => setRenaming(true)} aria-label={`Rename ${group.name}`}><Pencil size={13} />Rename</Button>
          <Button size="sm" variant="plain" title="Its projects stay in Vix Code, in no group" aria-label={`Ungroup ${group.name}`}
            onClick={() => void store.ungroupProjects(group.id)}><Ungroup size={13} />Ungroup</Button>
        </>}
      </div>
      <SettingsQuery.Provider value={heading ? "" : query}>
        <div data-drop-group={group.id} className={`${OBJECT} ${target === null ? "" : dropLook(target)}`}>{children}</div>
      </SettingsQuery.Provider>
    </section>
  );
}

/** A group's name, edited in place: Return or leaving the field keeps it (when Rust accepts it), Escape doesn't. */
function RenameGroup({ group, onDone }: { group: ProjectGroup; onDone: () => void }) {
  const [, store] = useStore();
  const [name, setName] = useState(group.name);
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => { field.current?.select(); }, []);
  const save = async () => {
    if (done.current) return;
    done.current = true;
    const next = groupName(name);
    if (next && next !== group.name) await store.renameProjectGroup(group.id, next);
    onDone();
  };
  return (
    <input ref={field} autoFocus aria-label={`Rename ${group.name}`} value={name} maxLength={MAX_GROUP_NAME * 2} className={`${FIELD} min-w-0 flex-1 font-medium`}
      onChange={(event) => setName(event.target.value)} onBlur={() => void save()}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); void save(); }
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); done.current = true; onDone(); }
      }} />
  );
}

/** New group, in place at the top of the page: a name and the projects it holds (one in another group leaves it).
 *  Create waits for both; nothing is made until then, as a group never holds nothing. */
function NewGroup({ projects, groups, chosen, onDone }: { projects: readonly ProjectInfo[]; groups: readonly ProjectGroup[]; chosen: readonly string[]; onDone: () => void }) {
  const [, store] = useStore();
  const [name, setName] = useState("");
  const [members, setMembers] = useState<readonly string[]>(chosen);
  const [busy, setBusy] = useState(false);
  const ready = !!groupName(name) && members.length > 0 && !busy;
  const toggle = (id: string) => setMembers((now) => (now.includes(id) ? now.filter((m) => m !== id) : [...now, id]));
  const create = async () => {
    if (!ready) return;
    setBusy(true);
    const made = await store.createProjectGroup(name, projects.filter((p) => members.includes(p.id)).map((p) => p.id));
    setBusy(false);
    if (made) onDone();
  };
  return (
    <section aria-label="New group" className={`${OBJECT} mt-6 p-4`}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onDone(); } }}>
      <form onSubmit={(event) => { event.preventDefault(); void create(); }}>
        <label className="block font-medium text-fg" htmlFor="new-group-name">New group</label>
        <p className="mt-0.5 text-xs text-fg-secondary">One name for projects that belong together. It only arranges lists.</p>
        <input id="new-group-name" autoFocus value={name} placeholder="Group name" maxLength={MAX_GROUP_NAME * 2}
          className={`${FIELD} mt-3 w-full`} onChange={(event) => setName(event.target.value)} />
        <fieldset className="mt-3 min-w-0">
          <legend className="text-xs text-fg-secondary">Projects in it</legend>
          <ul className="mt-1.5 max-h-56 overflow-auto">
            {projects.map((project) => {
              const now = groupOf(groups, project.id);
              return (
                <li key={project.id}>
                  <Checkbox className="rounded-row px-1.5 py-1.5 hover:bg-hover" checked={members.includes(project.id)} onChange={() => toggle(project.id)} label={
                    <span className="flex min-w-0 items-center gap-2.5">
                      <span className="min-w-0 truncate text-fg">{project.name}</span>
                      {now && <span className="shrink-0 text-xs text-fg-tertiary">in {now.name}</span>}
                      <span className={`ml-auto min-w-0 truncate ${META}`}>{shownFolder(project.root)}</span>
                    </span>
                  } />
                </li>
              );
            })}
          </ul>
        </fieldset>
        <div className="mt-4 flex justify-end gap-2">
          <Button size="sm" type="button" onClick={onDone}>Cancel</Button>
          <Button size="sm" variant="primary" type="submit" disabled={!ready}>Create group</Button>
        </div>
      </form>
    </section>
  );
}

/** Projects taken out of Vix Code whose data is still here: adding the folder brings one back, and only this deletes it. */
function RemovedProjects() {
  const [{ removedProjects }, store] = useStore();
  if (!removedProjects.length) return null;
  return (
    <SettingsGroup title="Removed projects" note={removedProjects.length} terms={removedProjects.flatMap((project) => [project.name, project.root])}
      description={`${THIS_HOST.name} still has their conversations, variables, drafts and settings. Add a folder again to get them back.`}>
      <ul className="divide-y divide-hairline">
        {removedProjects.map((project) => (
          <li key={project.id} className={SETTING}>
            <Folder size={16} className="shrink-0 text-fg-tertiary" aria-hidden />
            <div className="min-w-0 flex-1 basis-36">
              <p className="truncate font-medium text-fg">{project.name}</p>
              <p className={`selectable mt-0.5 truncate ${META}`} title={project.root}>{shownFolder(project.root)}</p>
            </div>
            <Button size="sm" aria-haspopup="dialog" aria-label={`Permanently remove the data of ${project.name}`} onClick={() => store.askRemoveProject(project.id, true)}>
              Permanently Remove Data…
            </Button>
          </li>
        ))}
      </ul>
    </SettingsGroup>
  );
}

function AddProject() {
  const [, store] = useStore();
  return <Button size="sm" onClick={() => store.newProject.open()}><FolderPlus size={14} />New project…</Button>;
}

/** One project: its name and folder, its own mode for new requests, and everything else in one menu: Set up, Worktrees,
 *  Copy link, moving it to a group and Remove, which asks first. The handle to drag it into a group shows under the
 *  pointer and while the row has the focus; the menu does the same from the keyboard. */
function ProjectRow({ project, busy, dragging, handle, onNewGroup, unfolds }: {
  project: ProjectInfo; busy: boolean; dragging: boolean; handle: ReturnType<ReturnType<typeof useProjectDrag>["handle"]>; onNewGroup: () => void;
  /** The search's list opens this one's Set up for a setting that's in there. */
  unfolds: boolean;
}) {
  const [{ projectGroups, engine }, store] = useStore();
  const { settings } = useComfort();
  const [showSetup, setShowSetup] = useState(false);
  const [sheet, setSheet] = useState<"worktrees" | null>(null);
  const query = useContext(SettingsQuery);
  const target = useContext(SettingsTarget);
  const within = unfolds && PROJECT_SETUP.some((name) => name === target);
  useEffect(() => { if (within) setShowSetup(true); }, [within]);
  if (!matchesQuery(query, project.name) && !matchesQuery(query, project.root) && !matchesQuery(query, "Set up Instructions CLAUDE.md AGENTS.md GEMINI.md Default preset Folders agents get Big repository")) return null;
  const current = groupOf(projectGroups, project.id);
  const defaultPresetId = settings.projectPresets[project.id] ?? "";
  const icon = "shrink-0 text-fg-tertiary";
  return (
    <li className={dragging ? "opacity-60" : ""}>
      <div data-setting={project.name} className={`${SETTING} group/row relative`}>
        <span aria-hidden title="Drag into a group" {...handle}
          className={`absolute inset-y-0 left-0 flex w-4 touch-none items-center justify-center text-fg-tertiary hover:text-fg ${dragging ? "cursor-grabbing" : "cursor-grab opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100"}`}>
          <GripVertical size={14} />
        </span>
        <Folder size={16} className={icon} aria-hidden />
        <div className="min-w-0 flex-1 basis-36">
          <p className="truncate font-medium text-fg">{project.name}</p>
          <p className={`selectable mt-0.5 truncate ${META}`} title={project.root}>{shownFolder(project.root)}</p>
        </div>
        {busy && <span className="text-xs text-fg-tertiary">Agents running</span>}
        <div className="flex items-center gap-1.5">
          <ModeOverride target={{ project: project.id }} name={project.name} />
          <Menu label={`More for ${project.name}`} trigger={<span className="flex" title="More"><Ellipsis size={15} aria-hidden /></span>} triggerClassName={ICON_TRIGGER} place="below-right" width="w-72">
            <MenuItem aria-expanded={showSetup} title="Instruction files, the default preset and the folders agents get" onClick={() => setShowSetup(!showSetup)}>
              <FileText size={14} aria-hidden className={icon} />{showSetup ? "Close set up" : "Set up"}
            </MenuItem>
            <MenuItem aria-haspopup="dialog" aria-label={`Worktrees of ${project.name}`} onClick={() => setSheet("worktrees")}><GitFork size={14} aria-hidden className={icon} />Worktrees…</MenuItem>
            <CopyLinkItem place={{ kind: "project", id: project.id }} icon={<Link size={14} aria-hidden className={icon} />} />
            <div role="separator" className="mx-2 my-1 h-px bg-hairline" />
            {projectGroups.filter((group) => group.id !== current?.id).map((group) => (
              <MenuItem key={group.id} onClick={() => void store.moveProjectToGroup(project.id, group.id)}>
                <Folders size={14} aria-hidden className={icon} /><span className="min-w-0 truncate">Move to {group.name}</span>
              </MenuItem>
            ))}
            {current && (
              <MenuItem onClick={() => void store.moveProjectToGroup(project.id, null)}>
                <FolderOutput size={14} aria-hidden className={icon} /><span className="min-w-0 truncate">Take out of {current.name}</span>
              </MenuItem>
            )}
            <MenuItem onClick={onNewGroup}><Plus size={14} aria-hidden className={icon} />New group with this project…</MenuItem>
            <div role="separator" className="mx-2 my-1 h-px bg-hairline" />
            <MenuItem aria-haspopup="dialog" aria-label={`Remove ${project.name}`} onClick={() => store.askRemoveProject(project.id)}>
              <FolderMinus size={14} aria-hidden className={icon} />Remove Project…
            </MenuItem>
            <MenuItem aria-haspopup="dialog" aria-label={`Permanently remove the data of ${project.name}`} onClick={() => store.askRemoveProject(project.id, true)}>
              <Trash2 size={14} aria-hidden className={icon} />Permanently Remove Project Data…
            </MenuItem>
          </Menu>
        </div>
      </div>
      {sheet === "worktrees" && <WorktreesSheet project={project} close={() => setSheet(null)} />}
      {showSetup && (
        <>
          {settings.presets.length > 0 && (
            <Setting label="Default preset" detail="New requests here start with it.">
              <Select
                label={`Default preset for ${project.name}`}
                size="sm"
                width="w-60"
                className="w-44 justify-between"
                value={defaultPresetId}
                options={[{ value: "", label: "No preset" }, ...settings.presets.map((p) => ({ value: p.id, label: p.name }))]}
                onChange={(next) => comfortStore.setProjectPreset(project.id, next || null)}
              />
            </Setting>
          )}
          <ProjectFolders project={project.id} name={project.name} available={laneFeature(engine, "laneFolders")} />
          <ProjectInstructions projectId={project.id} projectName={project.name} />
        </>
      )}
    </li>
  );
}

/** Teams: the Vixentio account this Mac is signed in with, the invitations addressed to it and its teams' people. */
function Account() {
  const [{ account, localOnly }] = useStore();
  return (
    <SettingsPage title="Teams" description="Your teams and who’s in them.">
      {account?.signedIn && !localOnly ? <TeamPeople /> : <SignedOutAccount />}
    </SettingsPage>
  );
}
