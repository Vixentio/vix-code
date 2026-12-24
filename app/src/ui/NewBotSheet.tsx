import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { useWindow } from "@vixentio/ui/window";
import { BrandMark, Button, ICON_TRIGGER, OBJECT, SCRIM, Select, SHEET, SHEET_TITLE, sourceBrand, StatusDot, SwitchTrack } from "@vixentio/ui";
import {
  BookOpen, CalendarClock, GitBranch, GitPullRequest, ListTodo, Lock, Plus, Rocket, Search, X, type LucideIcon,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import {
  accountsPending, botCharacter, cadenceWord, capFor, CHECKING_HINT, CHECKING_WORD, LIMITS, scheduleWord, sourceName, sourcePurpose, sourceStateWord, TEMPLATE_CATEGORIES, templateGroups, templateLine, templateOf, toggleSource,
  WAITING_WORD, waitingHint, type Cadence, type Template, type TemplateCategory, type TemplateID, type ToolSourceKind, type WaitingTemplate,
} from "../model/localBots.ts";
import { accountsFor, needWords, toolkitBrand, toolkitName } from "../model/connectedAccounts.ts";
import { skipSwitchWords } from "../model/botMemory.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { agentName } from "../model/agents.ts";
import { BotAgentLine, BotAgentPicker, BotModelPicker, WIDE_SELECT } from "./BotAgent.tsx";
import { afterPaint, usePainted } from "./afterPaint.ts";
import { CATEGORY_ICONS, TOOLKIT_ICONS } from "./templateIcons.ts";
import { UPDATE_ENGINE } from "./BotHome.tsx";
import { SwitchLine } from "./BotMemory.tsx";
import { FigmaFiles } from "./FigmaFiles.tsx";
import { PlanLine } from "./PlanLine.tsx";
import { useDialogFocus } from "./dialogFocus.ts";
import { AvatarMenu } from "./AvatarPicker.tsx";
import { TemplateAvatar } from "./BotAvatar.tsx";
import { Markdown } from "./Markdown.tsx";
import { useStore } from "./useStore.ts";
import { WaitingPicture } from "./WaitingPicture.tsx";

type FixedKind = ToolSourceKind;
const KINDS: FixedKind[] = ["git", "github", "vercel", "vixentio"];
/** A generic picture per source, where its vendor has no mark here (BrandMark: `sourceBrand`; BotHome's set). */
const SOURCE_ICONS: Record<FixedKind, LucideIcon> = { git: GitBranch, github: GitPullRequest, vercel: Rocket, vixentio: ListTodo };
const CADENCE_WORDS: Record<Cadence, string> = { manual: "When I ask", hourly: "Every hour", daily: "Daily", weekdays: "Weekdays" };
const readOnly = (agent = "your agent") => `Runs on this computer with ${agent}. A run only reads: it can’t change a file, send, post, merge or deploy.`;
const caption = "text-xs font-medium text-fg-secondary";
const WELL = "rounded-card border border-edge bg-surface-content px-3 py-2.5 text-[13px] leading-5 text-fg outline-none placeholder:text-fg-tertiary focus:border-control";
const optionID = (base: string, id: TemplateID) => `${base}-${id}`;

/**
 * New bot, in two steps: the templates (grouped, searchable, a preview of the chosen one at the right, Blank bot at the
 * top) and the bot's form (its face and name, what it is for, its instructions, project, agent, schedule and what it
 * reads). Every template only reads; the sheet says so plainly. Back returns to the templates over which the form sits.
 */
export function NewBotSheet() {
  const [state] = useStore();
  return state.localBots.sheet ? <OpenSheet /> : null;
}

/** The sheet while it's open: the keyboard stays inside it, and focus goes back to what opened it (dialogFocus.ts). */
function OpenSheet() {
  const win = useWindow();
  const [state, store] = useStore();
  const sheet = state.localBots.sheet;
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  // The template shown at the right: the one used last, else the first.
  const [chosen, setChosen] = useState<TemplateID>(() => (sheet?.template && sheet.template !== "blank" ? sheet.template : "brief"));
  // Whether the list sits under the form (the form was reached from it); a form opened straight from the palette has
  // its own Back to the list.
  const [fromList, setFromList] = useState(!sheet?.form);
  const project = state.projects[0]?.id ?? null;
  const available = state.engine.features?.bots === "available";
  // Both reads update the entire window as they start and finish. Show the templates and focus search before that work.
  useEffect(() => {
    if (available) return afterPaint(() => void store.localBots.sources({ project }));
  }, [available, project, store]);
  // Templates that read a connected account are offered once one is connected (asked once a session; signed out, never).
  const listed = !!state.localBots.accounts.list;
  useEffect(() => {
    if (available && !listed) return afterPaint(() => void store.localBots.accounts());
  }, [available, listed, store]);
  // The list's choice follows the template the form was made from, whichever way it was chosen.
  const template = sheet?.template ?? null;
  useEffect(() => { if (template && template !== "blank") setChosen(template); }, [template]);
  if (!sheet) return null;
  const form = sheet.form;
  const close = () => store.localBots.closeSheet();
  const use = (id: TemplateID) => {
    if (sheet.saving || store.localBots.botsFull()) return;
    store.localBots.chooseTemplate(id, form?.project ?? project);
    setFromList(true);
  };
  const back = () => {
    if (sheet.saving) return;
    store.localBots.openSheet();
    setFromList(true);
    // The list was under the form all along: the search takes focus again once the form has gone.
    win.requestAnimationFrame(() => box.current?.querySelector<HTMLElement>("input[type=search]")?.focus());
  };
  return (
    <div ref={box} className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}
      onKeyDown={(e) => {
        // A menu inside (the face picker) closes itself on Escape first; the sheet takes the next one.
        if (e.key === "Escape" && !e.defaultPrevented) { e.stopPropagation(); if (form) back(); else close(); } else if (e.key !== "Escape") trap(e);
      }}>
      {!available ? <Unavailable close={close} />
        : <>
          {(!form || fromList) && <Templates inert={!!form} chosen={chosen} onChoose={setChosen} onUse={use} close={close} />}
          {form && <BotFormSheet layered={fromList} back={back} close={close} />}
        </>}
    </div>
  );
}

function Unavailable({ close }: { close: () => void }) {
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="new-bot-title" className={`absolute top-[18vh] left-1/2 w-[min(440px,calc(100vw-48px))] -translate-x-1/2 p-6 ${SHEET}`}>
      <h2 id="new-bot-title" className={SHEET_TITLE}>New bot</h2>
      <p className="mt-2 text-fg-secondary">{UPDATE_ENGINE} Your team’s routines and team agents still show under Bots.</p>
      <div className="mt-6 flex justify-end"><Button onClick={close}>Close</Button></div>
    </div>
  );
}

// ---- The templates --------------------------------------------------------------------------------------------------

function Templates({ inert, chosen, onChoose, onUse, close }: {
  inert: boolean; chosen: TemplateID; onChoose: (id: TemplateID) => void; onUse: (id: TemplateID) => void; close: () => void;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<TemplateCategory | "all">("all");
  const listID = useId();
  const [state, store] = useStore();
  const full = store.localBots.botsFull();
  const { list: accounts, offered } = state.localBots.accounts;
  const groups = useMemo(() => templateGroups(query, category, accounts, offered), [query, category, accounts, offered]);
  // Until the connected accounts are first read, their templates say so neutrally: nothing waits yet.
  const checking = accountsPending(state.localBots.accounts, !!state.account?.signedIn && !state.localOnly, state.engine.features?.connectors === "available");
  const shown = groups.flatMap((g) => g.templates);
  const active = shown.find((t) => t.id === chosen) ?? shown[0] ?? null;
  // The first two groups fill even the tallest list (10 rows plus headings). An early End, search or restored
  // choice must still mount its option immediately so aria-activedescendant and scrollIntoView always have a target.
  const painted = usePainted();
  const drawn = painted || query || category !== "all" || active?.id !== "brief" ? groups : groups.slice(0, 2);
  const preview = active ?? templateOf(chosen) ?? templateOf("brief")!;
  const win = useWindow();
  const list = useRef<HTMLDivElement>(null);
  // The chosen row stays in view while the arrows move it.
  useEffect(() => {
    if (active) win.document.getElementById(optionID(listID, active.id))?.scrollIntoView({ block: "nearest" });
  }, [active?.id, listID, win]);
  const keys = (event: KeyboardEvent) => {
    if (!shown.length) return;
    const at = Math.max(0, shown.findIndex((t) => t.id === active?.id));
    const inList = event.currentTarget === list.current;
    const next = event.key === "ArrowDown" ? Math.min(shown.length - 1, at + 1) : event.key === "ArrowUp" ? Math.max(0, at - 1)
      : event.key === "Home" && inList ? 0 : event.key === "End" && inList ? shown.length - 1 : null;
    if (next !== null) {
      event.preventDefault();
      onChoose(shown[next]!.id);
    } else if (event.key === "Enter" && active && !event.nativeEvent.isComposing) {
      event.preventDefault();
      onUse(active.id);
    }
  };
  return (
    <div role="dialog" aria-modal={inert ? undefined : true} aria-labelledby="new-bot-title" inert={inert} aria-hidden={inert || undefined}
      className={`absolute top-[9vh] left-1/2 flex h-[min(660px,84vh)] w-[min(920px,calc(100vw-48px))] -translate-x-1/2 flex-col overflow-hidden ${SHEET}`}>
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-hairline pr-3 pl-5">
        <h2 id="new-bot-title" className={`${SHEET_TITLE} mr-auto`}>New bot</h2>
        <Button onClick={() => onUse("blank")} disabled={!!full} title="Start from nothing: you write its instructions"><Plus size={13} aria-hidden />Blank bot</Button>
        <Tooltip><button type="button" className={ICON_TRIGGER} aria-label="Close" onClick={close}><X size={15} aria-hidden /></button></Tooltip>
      </header>
      {full && <PlanLine line={full} className="shrink-0 border-b border-hairline px-5 py-2.5" />}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-2 px-4 pt-3 pb-2">
            <label className={`${OBJECT} flex h-8 min-w-0 flex-1 items-center gap-2 bg-surface-content px-2.5 focus-within:border-control`}>
              <Search size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
              <input type="search" autoFocus={!inert} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={keys}
                aria-label="Search templates" aria-controls={listID} aria-activedescendant={active ? optionID(listID, active.id) : undefined}
                placeholder="Search templates" className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-tertiary" />
            </label>
            <Select label="Show" value={category} onChange={setCategory} width="min-w-28"
              options={[{ value: "all" as const, label: "All" }, ...TEMPLATE_CATEGORIES.map((c) => ({ value: c.id, label: c.title }))]} />
          </div>
          {/* One Tab stop: the arrows move the choice (here or in the search field), Return uses it. */}
          <div ref={list} id={listID} role="listbox" aria-label="Templates" tabIndex={0} onKeyDown={keys}
            aria-activedescendant={active ? optionID(listID, active.id) : undefined}
            className="min-h-0 flex-1 overflow-auto px-2 pb-3 outline-offset-[-2px]">
            {groups.length === 0 && <p className="px-3 py-6 text-fg-tertiary">No template matches. Blank bot starts from nothing.</p>}
            {drawn.map((group) => (
              <div key={group.category} role="group" aria-label={group.title} className="pt-2">
                <GroupHeading category={group.category} title={group.title} />
                {group.templates.map((t) => (
                  <TemplateRow key={t.id} template={t} id={optionID(listID, t.id)} selected={t.id === active?.id} full={!!full} onChoose={() => onChoose(t.id)} onUse={() => onUse(t.id)} />
                ))}
                {group.waiting.map((idea) => <WaitingRow key={idea.id} idea={idea} checking={checking} />)}
              </div>
            ))}
          </div>
        </div>
        <Preview template={preview} full={!!full} onUse={() => onUse(preview.id)} />
      </div>
    </div>
  );
}

function TemplateRow({ template, id, selected, full, onChoose, onUse }: { template: Template; id: string; selected: boolean; full: boolean; onChoose: () => void; onUse: () => void }) {
  return (
    <div id={id} role="option" aria-selected={selected} onClick={onChoose} onDoubleClick={onUse}
      className={`group flex min-h-13 cursor-default items-center gap-3 rounded-row px-2.5 py-2 ${selected ? "bg-selection" : "hover:bg-hover"}`}>
      <TemplateAvatar id={template.id} size={28} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-[13px] font-medium text-fg">{template.title}</span>
          <span className="ml-auto shrink-0 font-mono text-[11px] text-fg-tertiary">{cadenceWord(template.schedule)}</span>
        </span>
        <span className="block truncate text-xs text-fg-secondary">{templateLine(template)}</span>
      </span>
      {/* The pointer's shortcut; the keyboard's is Return, and the preview's Use template is the named button. */}
      {!full && <span aria-hidden onClick={(e) => { e.stopPropagation(); onUse(); }}
        className={`shrink-0 rounded-control border border-edge px-2 py-0.5 text-xs font-medium text-fg hover:bg-fill-hover ${selected ? "" : "invisible group-hover:visible"}`}>
        Use
      </span>}
    </div>
  );
}

function GroupHeading({ category, title }: { category: TemplateCategory; title: string }) {
  const Icon = CATEGORY_ICONS[category];
  return (
    <p aria-hidden className="flex h-7 items-center gap-1.5 px-2.5 text-xs font-medium text-fg-tertiary">
      <Icon size={12} className="shrink-0" />{title}
    </p>
  );
}

/**
 * A template that needs an account nobody connected yet: in its group, quiet and never chosen (the arrows pass it, a
 * click does nothing), with its line and what to connect. Screen readers hear it as an unavailable option.
 */
function WaitingRow({ idea, checking }: { idea: WaitingTemplate; checking: boolean }) {
  return (
    <div role="option" aria-selected={false} aria-disabled title={checking ? CHECKING_HINT : waitingHint(idea)}
      className="flex min-h-13 cursor-default items-center gap-3 rounded-row px-2.5 py-2">
      <WaitingPicture needs={idea.needs} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px] font-medium text-fg-secondary">{idea.title}</span>
          <span className="shrink-0 rounded-full border border-edge px-1.5 text-[11px] leading-4 text-fg-tertiary">{checking ? CHECKING_WORD : WAITING_WORD}</span>
        </span>
        <span className="block truncate text-xs text-fg-tertiary">{idea.reads}</span>
      </span>
    </div>
  );
}

/** The chosen template at the right: who it is, what it does first, an example of what it writes, and what it comes with. */
function Preview({ template, full, onUse }: { template: Template; full: boolean; onUse: () => void }) {
  const [state] = useStore();
  const project = state.projects[0]?.id ?? null;
  const checked = state.localBots.sources[project ? `project:${project}` : "none"];
  const category = TEMPLATE_CATEGORIES.find((c) => c.id === template.category)?.title;
  const chosen = template.accounts ? accountsFor(template.accounts, state.localBots.accounts.list) : null;
  return (
    <aside aria-label={`${template.title}, preview`} className="flex w-[360px] shrink-0 flex-col border-l border-hairline">
      <div className="min-h-0 flex-1 overflow-auto px-5 pt-5 pb-4">
        <div className="flex items-center gap-3">
          <TemplateAvatar id={template.id} size={44} />
          <div className="min-w-0">
            <h3 className="title-section truncate">{template.title}</h3>
            {category && <p className="text-xs text-fg-secondary">{category} · reads only</p>}
          </div>
        </div>
        <p className="mt-4 text-[13px] leading-5 text-fg">{template.summary}</p>
        <figure className={`${OBJECT} mt-4 px-3.5 py-3`}>
          <figcaption className="mb-1.5 text-xs text-fg-tertiary">Example of what it writes</figcaption>
          <Markdown text={template.example} className="text-[13px] leading-5" />
        </figure>
        <h4 className={`${caption} mt-5`}>What it does first</h4>
        <p className="mt-1 text-[13px] leading-5 text-fg">{template.firstRun}</p>
        <h4 className={`${caption} mt-5`}>Comes with</h4>
        <ul className="mt-1">
          <li className="flex min-h-9 items-center gap-2.5 text-[13px]">
            <CalendarClock size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
            <span className="min-w-0 flex-1">{scheduleWord(template.schedule)}</span>
            <span className="shrink-0 font-mono text-[11px] text-fg-tertiary">at most {template.dailyCap} a day</span>
          </li>
          {template.sources.map((kind) => {
            const Icon = SOURCE_ICONS[kind];
            const brand = sourceBrand(kind);
            const found = checked?.items.find((s) => s.kind === kind);
            const word = found ? sourceStateWord(found.state, kind, found.detail) : null;
            return (
              <li key={kind} className="flex min-h-9 items-center gap-2.5 text-[13px]" title={sourcePurpose(kind, !!project)}>
                {brand ? <BrandMark kind={brand} size={14} className="text-fg-secondary" /> : <Icon size={14} aria-hidden className="shrink-0 text-fg-tertiary" />}
                <span className="min-w-0 flex-1 truncate">{sourceName({ kind })}</span>
                {word && <StatusDot tone={word.tone} word={word.word} className="shrink-0 text-xs text-fg-secondary" />}
              </li>
            );
          })}
          {(template.accounts ?? []).map((need, index) => {
            // The account a bot made from it reads: the first active one of the need (connectedAccounts.ts).
            const account = chosen?.[index];
            const toolkit = account?.toolkit ?? need[0] ?? "gmail";
            const Icon = TOOLKIT_ICONS[toolkit];
            const brand = toolkitBrand(toolkit);
            return (
              <li key={`need-${index}`} className="flex min-h-9 items-center gap-2.5 text-[13px]" title={account ? "Read through Vixentio before each run." : `Connect ${needWords(need)} first.`}>
                {brand ? <BrandMark kind={brand} size={14} className="text-fg-secondary" /> : <Icon size={14} aria-hidden className="shrink-0 text-fg-tertiary" />}
                <span className="min-w-0 flex-1 truncate">
                  {account ? toolkitName(account.toolkit) : needWords(need)}
                  {account?.label && <span className="text-fg-tertiary"> · {account.label}</span>}
                </span>
                <StatusDot tone={account ? "review" : "waiting"} word={account ? "Connected" : "Not connected"} className="shrink-0 text-xs text-fg-secondary" />
              </li>
            );
          })}
        </ul>
        <p className="mt-4 flex gap-2 text-xs leading-4 text-fg-tertiary"><Lock size={12} aria-hidden className="mt-0.5 shrink-0" />{readOnly()}</p>
      </div>
      <div className="shrink-0 border-t border-hairline px-5 py-3">
        <Button variant="primary" className="w-full" disabled={full} onClick={onUse}>Use template</Button>
      </div>
    </aside>
  );
}

// ---- The bot's form ------------------------------------------------------------------------------------------------

function BotFormSheet({ layered, back, close }: { layered: boolean; back: () => void; close: () => void }) {
  const scheduleHint = useId();
  const formId = useId();
  const readsHint = useId();
  const [state, store] = useStore();
  const sheet = state.localBots.sheet!;
  const form = sheet.form!;
  const edit = store.localBots.editSheet;
  const save = async () => {
    const id = await store.localBots.saveSheet();
    if (id) store.show({ kind: "bot", id });
  };
  const chooses = state.engine.features?.botAgents === "available";
  const full = store.localBots.botsFull();
  const figma = form.sources.find((s) => s.toolkit === "figma");
  const timed = form.schedule.cadence === "daily" || form.schedule.cadence === "weekdays";
  return (
    <>
      {layered && <div aria-hidden className={`absolute inset-0 ${SCRIM}`} onMouseDown={back} />}
      <div role="dialog" aria-modal="true" aria-labelledby="new-bot-form-title"
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); } }}
        className={`absolute top-[12vh] left-1/2 flex max-h-[80vh] w-[min(540px,calc(100vw-48px))] -translate-x-1/2 flex-col overflow-hidden ${SHEET}`}>
        <header className="flex h-12 shrink-0 items-center pr-3 pl-5">
          <h2 id="new-bot-form-title" className={`${SHEET_TITLE} mr-auto`}>New bot</h2>
          <Tooltip><button type="button" className={ICON_TRIGGER} aria-label="Close" onClick={close}><X size={15} aria-hidden /></button></Tooltip>
        </header>
        <form id={formId} className="min-h-0 flex-1 overflow-auto px-5 pb-5" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <div className="flex items-start gap-3">
            <AvatarMenu character={botCharacter(form.face)} size={48} onChoose={(face) => edit({ face })} />
            <div className="flex min-w-0 flex-1 flex-col pt-0.5">
              <input aria-label="Name" autoFocus value={form.name} maxLength={LIMITS.name} placeholder="Name" onChange={(e) => edit({ name: e.target.value })}
                className="h-7 rounded-control bg-transparent text-[17px] font-semibold tracking-[-0.2px] text-fg outline-none placeholder:text-fg-tertiary" />
              <input aria-label="What it is for" value={form.purpose} maxLength={LIMITS.purpose} placeholder="What it is for, in one line" onChange={(e) => edit({ purpose: e.target.value })}
                className="h-6 rounded-control bg-transparent text-[13px] text-fg-secondary outline-none placeholder:text-fg-tertiary" />
            </div>
          </div>
          <textarea aria-label="Instructions" className={`${WELL} mt-4 min-h-36 w-full resize-y`} value={form.instructions} maxLength={LIMITS.instructions}
            placeholder="What it should look for and how to tell you" onChange={(e) => edit({ instructions: e.target.value })} />
          <div className={`mt-3 grid gap-3 ${chooses ? "grid-cols-3" : "grid-cols-2"}`}>
            <Labelled label="Project">
              <Select label="Project" mono className={chooses ? WIDE_SELECT : ""} value={form.project ?? ""} onChange={(project) => edit({ project: project || null })}
                options={[{ value: "", label: "None" }, ...state.projects.map((p) => ({ value: p.id, label: p.name }))]} />
            </Labelled>
            <Labelled label="Agent">
              {chooses ? <BotAgentPicker value={form} sources={form.sources} choose={edit} />
                // An engine that can't choose runs Claude Code: shown, not offered as a choice.
                : <span className="flex h-7 items-center gap-2 rounded-control border border-hairline px-2 text-[13px] text-fg-secondary" title="Update the engine to choose another agent">
                    <ProductMark kind="claudeCode" size={14} />Claude Code
                  </span>}
            </Labelled>
            {chooses && <Labelled label="Model"><BotModelPicker value={form} choose={edit} /></Labelled>}
          </div>
          {chooses && <div className="mt-1.5"><BotAgentLine value={form} sources={form.sources} /></div>}
          <Labelled label="Runs" className="mt-4">
            <div className="flex flex-wrap items-center gap-2">
              <Select label="Runs" value={form.schedule.cadence}
                onChange={(cadence) => edit({ dailyCap: capFor(cadence, form.dailyCap), schedule: { ...form.schedule, cadence, hour: form.schedule.hour ?? 9, minute: form.schedule.minute ?? 0 } })}
                options={(Object.keys(CADENCE_WORDS) as Cadence[]).map((c) => ({ value: c, label: CADENCE_WORDS[c] }))} />
              {timed && (
                <Select label="Hour" width="min-w-20" className="tabular-nums" value={form.schedule.hour ?? 9}
                  onChange={(hour) => edit({ schedule: { ...form.schedule, hour } })}
                  options={Array.from({ length: 24 }, (_, h) => ({ value: h, label: `${String(h).padStart(2, "0")}:${String(form.schedule.minute ?? 0).padStart(2, "0")}` }))} />
              )}
              <span className="text-xs text-fg-tertiary">Never 22:00 to 08:00, at most {form.dailyCap} a day</span>
            </div>
          </Labelled>
          <fieldset className="mt-4" aria-describedby={readsHint}>
            <legend className={`${caption} mb-1.5`}>Reads</legend>
            <div className="flex flex-wrap gap-1.5">
              {KINDS.map((kind) => {
                const on = form.sources.some((s) => s.kind === kind);
                const Icon = SOURCE_ICONS[kind];
                const brand = sourceBrand(kind);
                return (
                  // Named for its source, as the Sources tab's switches are; what it reads is its title.
                  <button key={kind} type="button" role="switch" aria-checked={on} aria-label={`Read ${sourceName({ kind })}`}
                    title={sourcePurpose(kind, !!form.project)} onClick={() => edit({ sources: toggleSource(form.sources, kind, !on) })}
                    className={`flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors duration-150 ${on ? "border-control bg-selection text-fg" : "border-edge text-fg-secondary hover:bg-hover hover:text-fg"}`}>
                    {brand ? <BrandMark kind={brand} size={12} /> : <Icon size={12} aria-hidden className="shrink-0" />}{sourceName({ kind })}
                  </button>
                );
              })}
              {form.sources.filter((s) => s.kind === "account" && s.toolkit).map((source) => {
                const Icon = TOOLKIT_ICONS[source.toolkit!];
                const brand = toolkitBrand(source.toolkit!);
                // An account from its template: on until the person takes it off (adding one is the Connectors tab's).
                return (
                  <button key={source.account} type="button" role="switch" aria-checked aria-label={`Read ${sourceName(source)}`}
                    title="Read through Vixentio before each run. Choose others on its Connectors tab once it’s made."
                    onClick={() => edit({ sources: form.sources.filter((s) => s !== source) })}
                    className="flex h-7 items-center gap-1.5 rounded-full border border-control bg-selection px-2.5 text-xs text-fg transition-colors duration-150">
                    {brand ? <BrandMark kind={brand} size={12} /> : <Icon size={12} aria-hidden className="shrink-0" />}{sourceName(source)}
                  </button>
                );
              })}
            </div>
            {figma && <FigmaFiles files={figma.files ?? []} disabled={sheet.saving}
              onChange={(files) => edit({ sources: form.sources.map((s) => (s === figma ? { ...s, files } : s)) })} />}
            <p id={readsHint} className="mt-1.5 text-xs text-fg-tertiary">With your own sign-ins on this computer; Vix Code stores no token. Connected accounts and connectors are chosen on its Connectors tab once it’s made.</p>
          </fieldset>
          {/* One name for the switch, whatever its state (aria-checked says that); the sentence beside it describes it. A bot
              that runs when asked has no schedule to turn on. */}
          {(form.schedule.cadence !== "manual" || !form.enabled) && <button type="button" role="switch" aria-checked={form.enabled} aria-label="Runs on its schedule" aria-describedby={scheduleHint}
            onClick={() => edit({ enabled: !form.enabled })} className="mt-4 flex items-center gap-3 text-left">
            <SwitchTrack on={form.enabled} />
            <span id={scheduleHint} className="text-[13px]">{form.enabled ? "On: runs on its schedule once made" : "Off: runs only when you press Run now"}</span>
          </button>}
          {state.engine.features?.botMemory === "available" && (
            <div className="mt-3 flex flex-col items-start gap-3">
              {form.schedule.cadence !== "manual" && (
                <SwitchLine name="Skip when nothing changed" on={!!form.skipUnchanged} words={skipSwitchWords(form)} onToggle={(skipUnchanged) => edit({ skipUnchanged })} />
              )}
              <SwitchLine name="Keep a memory" on={!!form.memory} words={form.memory ? "On: it may keep short notes for its next runs, on this computer only" : "Off: it keeps no notes"}
                onToggle={(memory) => edit({ memory })} />
            </div>
          )}
          <p className="mt-4 flex gap-2 text-xs leading-4 text-fg-tertiary"><BookOpen size={12} aria-hidden className="mt-0.5 shrink-0" />{readOnly(agentName(form.agent, state.agents))}</p>
          {sheet.problem && <p role="alert" className="mt-3 text-danger">{sheet.problem}</p>}
        </form>
        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-hairline px-5 py-3">
          {full && <PlanLine line={full} className="mr-auto" />}
          <Button variant="plain" onClick={back} disabled={sheet.saving} title="Back to the templates">Back</Button>
          <Button type="submit" form={formId} variant="primary" disabled={sheet.saving || !!full} title="Create (⌘↩)">{sheet.saving ? "Creating…" : "Create"}</Button>
        </footer>
      </div>
    </>
  );
}

function Labelled({ label, className = "", children }: { label: string; className?: string; children: ReactNode }) {
  return <div className={`flex min-w-0 flex-col gap-1.5 ${className}`}><span className={caption}>{label}</span>{children}</div>;
}
