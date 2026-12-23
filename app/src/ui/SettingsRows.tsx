// Settings' shapes: a page title with one line under it, then groups under small
// headings in ink, each group one object (`OBJECT`) of rows with hairlines between them. A row is its name in ink over
// one quiet 12 px line at the left, its control or value at the right. Settings.tsx and HostingSettings.tsx share them,
// so every page reads the same. The settings search reaches the rows through `SettingsQuery`: a group shows when its
// heading or one of its rows matches, and a row when it or its group's heading does.

import { OBJECT, segmentStep, SwitchTrack } from "@vixentio/ui";
import { Check, ChevronRight, Info } from "lucide-react";
import { createContext, useContext, useEffect, useId, useState, type KeyboardEvent, type ReactNode } from "react";

import { matchesQuery } from "./settingsNav.ts";

/** A setting's row inside a group: at least 56 px, its name and line at the left, its control at the right. */
export const SETTING = "flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3";
/** A version, a path, a command: mono 11 px, tertiary. */
export const META = "font-mono text-[11px] text-fg-tertiary";

/** What the settings search holds for the rows under it; empty shows every row (no query, or a heading matched). */
export const SettingsQuery = createContext("");

/** The setting chosen in the search's list, so a page can unfold what holds it; null when none is. */
export const SettingsTarget = createContext<string | null>(null);

/** Whether a row with these words shows under the search. */
export function useShown(text: string): boolean {
  return matchesQuery(useContext(SettingsQuery), text);
}

/** One page of Settings: its title and one line under it, then its groups in one centred column. */
export function SettingsPage({ title, label = title, description, aside, children }: {
  title: string; label?: string; description?: ReactNode; aside?: ReactNode; children: ReactNode;
}) {
  return (
    <section aria-label={label} className="min-h-0 min-w-0 flex-1 overflow-auto px-5 sm:px-8">
      <div className="mx-auto max-w-[720px] pt-4 pb-16">
        <header className="flex flex-wrap items-end gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1">
            <h1 className="title-pane">{title}</h1>
            {description && <p className="mt-1 text-fg-secondary">{description}</p>}
          </div>
          {aside}
        </header>
        <div className="[&>section:first-child]:mt-6">{children}</div>
      </div>
    </section>
  );
}

/** The info button beside a name: it unfolds what is worth knowing but not worth reading every time. */
function MoreButton({ about, controls, open, toggle }: { about: string; controls: string; open: boolean; toggle: () => void }) {
  return (
    <button type="button" aria-label={`More about ${about}`} title="More" aria-expanded={open} aria-controls={controls} onClick={toggle}
      className="-my-0.5 flex size-6 items-center justify-center self-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg aria-expanded:text-fg">
      <Info size={13} aria-hidden />
    </button>
  );
}

/** A group of rows: a small heading in ink (with an optional quiet note beside it and a line under it, and an optional
 *  action at its right, like Refresh), the rows in one object, and an optional line under the object
 *  for what the whole group needs said. `more` is folded behind an info button, as a setting's. `terms` are the rows'
 *  names, so the search can hide a group none of whose rows match. */
export function SettingsGroup({ title, note, description, more, action, footer, headingId, terms, objectProps, children }: {
  title: string; note?: ReactNode; description?: ReactNode; more?: ReactNode; action?: ReactNode; footer?: ReactNode; headingId?: string;
  terms?: readonly string[];
  /** For the object holding the rows: a class beside its own and data attributes (a drop target's). */
  objectProps?: { className?: string } & { [data: `data-${string}`]: string };
  children: ReactNode;
}) {
  const own = useId();
  const id = headingId ?? own;
  const [open, setOpen] = useState(false);
  const query = useContext(SettingsQuery);
  const heading = matchesQuery(query, title);
  if (!heading && terms && !terms.some((term) => matchesQuery(query, term))) return null;
  // A group whose rows are all hidden by the search, or not there today, goes with them.
  return (
    <section aria-labelledby={id} data-setting={title} className="mt-9 has-[>div:empty]:hidden">
      <div className="mb-2.5 flex items-end gap-3 px-0.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <h2 id={id} className="flex min-w-0 flex-wrap items-baseline gap-x-2 font-medium text-fg">
              {title}
              {note !== undefined && note !== null && <span className="text-xs font-normal text-fg-tertiary">{note}</span>}
            </h2>
            {more && <MoreButton about={title} controls={`${id}-more`} open={open} toggle={() => setOpen(!open)} />}
          </div>
          {description && <p className="mt-0.5 text-xs text-fg-secondary">{description}</p>}
          {more && <div id={`${id}-more`} hidden={!open} className="mt-1 text-xs text-fg-tertiary">{more}</div>}
        </div>
        {action}
      </div>
      <SettingsQuery.Provider value={heading ? "" : query}>
        <div {...objectProps} className={`${OBJECT} divide-y divide-hairline ${objectProps?.className ?? ""}`}>{children}</div>
      </SettingsQuery.Provider>
      {footer && <div className="mt-2 px-0.5 text-xs text-fg-tertiary">{footer}</div>}
    </section>
  );
}

/** The ids of a row's hint and its longer line, so the row's switch can be described by both, folded or not. */
const SettingAbout = createContext<string | undefined>(undefined);

/** A setting: its name in ink, one quiet line under it, and its control or value at the right. `more` is what is worth
 *  knowing but not worth reading every time: an info button beside the name unfolds it. What a person must see before
 *  choosing (a permission, privacy, cost or lost data) goes in `detail`, never in `more`. `search` names the row for the
 *  settings search when its label isn't plain text. */
export function Setting({ label, detail, more, search, children, className = "" }: {
  label: ReactNode; detail?: ReactNode; more?: string; search?: string; children?: ReactNode; className?: string;
}) {
  const name = typeof label === "string" ? label : search ?? "";
  const shown = useShown(search ?? name);
  const id = useId();
  const [open, setOpen] = useState(false);
  if (!shown) return null;
  const about = [detail && `${id}-detail`, more && `${id}-more`].filter(Boolean).join(" ") || undefined;
  return (
    <div data-setting={name} className={`${SETTING} ${className}`}>
      <div className="min-w-0 flex-1 basis-44">
        <div className="flex items-center gap-1">
          <h3 className="font-medium text-fg">{label}</h3>
          {more && <MoreButton about={name} controls={`${id}-more`} open={open} toggle={() => setOpen(!open)} />}
        </div>
        {detail && <p id={`${id}-detail`} className="mt-0.5 text-xs text-fg-secondary">{detail}</p>}
        {more && <p id={`${id}-more`} hidden={!open} className="mt-1 text-xs text-fg-tertiary">{more}</p>}
      </div>
      <SettingAbout.Provider value={about}>{children}</SettingAbout.Provider>
    </div>
  );
}

/** A row that unfolds in place, for what isn't needed every time: its name, one line and where it stands. `holds` names
 *  the settings inside: the search finds them, and choosing one there unfolds the row. */
export function SettingFold({ label, icon, detail, value, search = label, holds = [], children }: {
  label: string; icon?: ReactNode; detail?: ReactNode; value?: ReactNode; search?: string; holds?: readonly string[]; children: ReactNode;
}) {
  const query = useContext(SettingsQuery);
  const target = useContext(SettingsTarget);
  const id = useId();
  const [open, setOpen] = useState(false);
  const within = target !== null && holds.includes(target);
  useEffect(() => { if (within) setOpen(true); }, [within]);
  const own = matchesQuery(query, search);
  if (!own && !holds.some((name) => matchesQuery(query, name))) return null;
  const unfolded = open || !own;
  return (
    <div data-setting={label} className="group/fold">
      <h3>
        <button type="button" aria-expanded={unfolded} aria-controls={id} onClick={() => setOpen(!unfolded)}
          className={`${SETTING} gap-x-3! w-full text-left outline-offset-[-2px] hover:bg-hover group-first/fold:rounded-t-card group-last/fold:rounded-b-card aria-expanded:rounded-b-none`}>
          {icon && <span className="flex h-5 w-4 shrink-0 items-center justify-center">{icon}</span>}
          <span className="min-w-0 flex-1 basis-44">
            <span className="block font-medium text-fg">{label}</span>
            {detail && <span className="mt-0.5 block text-xs text-fg-secondary">{detail}</span>}
          </span>
          {value}
          <ChevronRight aria-hidden size={16} className={`shrink-0 text-fg-tertiary ${unfolded ? "rotate-90" : ""}`} />
        </button>
      </h3>
      <div id={id} hidden={!unfolded}>
        {unfolded && <SettingsQuery.Provider value={own ? "" : query}>{children}</SettingsQuery.Provider>}
      </div>
    </div>
  );
}

/** A setting's on/off switch, without an On / Off word: the track says it, and a screen reader hears the switch's name,
 *  its state and the row's hint and longer line. */
export function SettingSwitch({ label, on, onChange, disabled }: { label: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  const about = useContext(SettingAbout);
  return (
    <button type="button" role="switch" aria-label={label} aria-checked={on} aria-describedby={about} disabled={disabled}
      className="flex shrink-0 items-center rounded-full disabled:opacity-50" onClick={() => onChange(!on)}>
      <SwitchTrack on={on} />
    </button>
  );
}

/** One of several that may be on together (a mode allowed, a person chosen): filled with a check when it's on. */
export function Chip({ label, title, on, disabled, onChange }: { label: string; title?: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="checkbox" aria-checked={on} title={title} disabled={disabled} onClick={() => onChange(!on)}
      className={`flex h-7 min-w-0 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors duration-150 disabled:opacity-50 ${on ? "border-control bg-selection text-fg" : "border-edge text-fg-secondary hover:bg-hover hover:text-fg"}`}>
      {on && <Check size={12} aria-hidden className="shrink-0" />}<span className="truncate">{label}</span>
    </button>
  );
}

export interface Choice<T extends string> {
  value: T;
  label: string;
  /** One line under its name, for a choice whose picture can't say enough (a permission). */
  detail?: string;
  /** Said by the picture for those who see it: the card's tooltip and its description for a screen reader. */
  description: string;
  picture: ReactNode;
}

/** A choice shown as pictures, three to a row (two when there are two): a radio group with one Tab stop, the arrows moving and choosing as in
 *  `Segmented`. The chosen card has a stronger edge and a check, never colour alone. */
export function ChoiceCards<T extends string>({ label, value, choices, onChange }: {
  label: string; value: T; choices: readonly Choice<T>[]; onChange: (value: T) => void;
}) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const next = segmentStep(choices.map(() => false), choices.findIndex((choice) => choice.value === value), event.key);
    if (next === null || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    event.currentTarget.querySelectorAll<HTMLElement>("[role=radio]")[next]?.focus();
    if (choices[next]!.value !== value) onChange(choices[next]!.value);
  }
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={onKeyDown} className={`grid grid-cols-2 gap-3 ${choices.length > 2 ? "sm:grid-cols-3" : ""}`}>
      {choices.map((choice) => {
        const chosen = choice.value === value;
        return (
          <button key={choice.value} type="button" role="radio" aria-checked={chosen} aria-label={choice.label} title={choice.description}
            tabIndex={chosen ? 0 : -1} onClick={() => onChange(choice.value)}
            className="group min-w-0 rounded-panel text-left text-xs text-fg-secondary hover:text-fg aria-checked:text-fg">
            <span aria-hidden className="block overflow-hidden rounded-panel border border-edge group-hover:border-control group-aria-checked:border-fg group-aria-checked:shadow-[0_0_0_1px_var(--vx-text-primary)]">
              {choice.picture}
            </span>
            <span className="mt-1.5 flex items-center gap-1.5 px-0.5">
              <span className="truncate">{choice.label}</span>
              {chosen && <Check size={13} aria-hidden className="shrink-0" />}
            </span>
            {choice.detail && <span className="mt-0.5 block px-0.5 text-fg-secondary">{choice.detail}</span>}
          </button>
        );
      })}
    </div>
  );
}
