import { BusyRing, Menu, MenuItem, PICKER, segmentStep, StateGlyph, type Tone } from "@vixentio/ui";
import { Check, ListFilter, Search, X, type LucideIcon } from "lucide-react";
import { useId, type KeyboardEvent, type ReactNode } from "react";

import { EmptyState } from "./EmptyState.tsx";

// The parts Tasks and Automations share, in the order a page reads: a header (its title, a picker beside it, its
// actions at the right), tabs with an underline and the page's Filters and search at their right, then a table whose
// rows open what they name, or an empty state in two lines.

export function PageHeader({ title, beside, actions }: { title: string; beside?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-3 px-6">
      <h1 className="title-pane shrink-0">{title}</h1>
      {beside}
      {actions && <span className="ml-auto flex items-center gap-2">{actions}</span>}
    </header>
  );
}

/** The page's tabs: words with a 2 px line under the chosen one; one Tab stop, the arrows move and choose. */
export function PageTabs<T extends string>({ tabs, value, onChange, label, children }: {
  tabs: readonly { value: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
  label: string;
  /** At the tabs' right: Filters and the search. */
  children?: ReactNode;
}) {
  const id = useId();
  const at = Math.max(0, tabs.findIndex((tab) => tab.value === value));
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const next = segmentStep(tabs.map(() => false), at, event.key);
    if (next === null) return;
    event.preventDefault();
    event.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[next]?.focus();
    onChange(tabs[next]!.value);
  }
  return (
    <div className="flex h-10 shrink-0 items-stretch gap-3 border-b border-hairline px-6">
      <div role="tablist" aria-label={label} onKeyDown={onKeyDown} className="flex items-stretch gap-5">
        {tabs.map((tab, index) => {
          const chosen = index === at;
          return (
            <button key={tab.value} type="button" role="tab" id={`${id}-${tab.value}`} aria-selected={chosen} tabIndex={chosen ? 0 : -1}
              onClick={() => onChange(tab.value)}
              className={`relative flex items-center text-[13px] outline-none focus-visible:text-fg focus-visible:underline ${chosen ? "font-medium text-fg" : "text-fg-secondary hover:text-fg"}`}>
              {tab.label}
              {chosen && <span aria-hidden className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-fg" />}
            </button>
          );
        })}
      </div>
      {children && <span className="ml-auto flex items-center gap-2">{children}</span>}
    </div>
  );
}

/** A search over the table's words, with its clear button while it holds any. */
export function SearchField({ value, onChange, label, placeholder }: { value: string; onChange: (next: string) => void; label: string; placeholder: string }) {
  return (
    <span className="flex h-7 w-60 items-center gap-1.5 rounded-control border border-hairline bg-surface-content pr-1 pl-2 text-fg-tertiary focus-within:border-control">
      <Search size={13} aria-hidden className="shrink-0" />
      <input type="search" value={value} aria-label={label} placeholder={placeholder} spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape" && value) { event.preventDefault(); onChange(""); } }}
        className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-tertiary [&::-webkit-search-cancel-button]:hidden" />
      {value && (
        <button type="button" aria-label="Clear the search" title="Clear the search" onClick={() => onChange("")}
          className="flex size-5 shrink-0 items-center justify-center rounded-control hover:bg-hover hover:text-fg"><X size={12} /></button>
      )}
    </span>
  );
}

export interface FilterGroup<T extends string> {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (next: T) => void;
}

/** Filters: one menu of groups, each a choice of one; the trigger counts the groups not at their first choice. */
export function FilterMenu({ groups }: { groups: FilterGroup<string>[] }) {
  const set = groups.filter((group) => group.value !== group.options[0]?.value).length;
  return (
    <Menu place="below-right" width="w-52" panelLabel="Filters" label={set ? `Filters, ${set} on` : "Filters"}
      triggerClassName={`${PICKER} border border-hairline px-2! text-[13px] ${set ? "text-fg" : "text-fg-secondary"} list-none [&::-webkit-details-marker]:hidden`}
      trigger={<><ListFilter size={13} aria-hidden />Filters{set > 0 && <span className="font-mono text-[11px] text-fg-tertiary tabular-nums">{set}</span>}</>}>
      {groups.map((group, index) => (
        <div key={group.label} role="group" aria-label={group.label} className={index ? "mt-1 border-t border-hairline pt-1" : ""}>
          <p aria-hidden className="px-2 pt-1 pb-0.5 text-xs text-fg-tertiary">{group.label}</p>
          {group.options.map((option) => (
            <MenuItem key={option.value} role="menuitemradio" aria-checked={group.value === option.value} onClick={() => group.onChange(option.value)}>
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              {group.value === option.value && <Check size={13} aria-hidden className="shrink-0 text-fg-secondary" />}
            </MenuItem>
          ))}
        </div>
      ))}
    </Menu>
  );
}

/** A column's heading: 12 px and muted, as the bot home's group headings. */
export function Th({ children, className = "", sr = false }: { children: ReactNode; className?: string; sr?: boolean }) {
  return <th scope="col" className={`h-8 px-2 text-left text-xs font-medium text-fg-tertiary first:pl-6 last:pr-6 ${className}`}>
    {sr ? <span className="sr-only">{children}</span> : children}
  </th>;
}

export const TD = "px-2 align-middle first:pl-6 last:pr-6";
/** A column only wide pages show (the page is the container): the project, which the search still finds. */
export const WIDE_ONLY = "@max-[999px]:hidden";
/** A row that opens what it names: the whole row takes the click, its title's button the keyboard. */
export const ROW = "h-12 cursor-pointer border-b border-hairline hover:bg-hover";
export const ROW_BUTTON = "block max-w-full truncate text-left text-[13px] text-fg outline-none focus-visible:underline focus-visible:decoration-fg-tertiary focus-visible:underline-offset-4";

/** What an empty table says, in its body, in the shared empty shape (EmptyState.tsx): what's missing, one sentence on
 *  how it fills, and at most one way on. */
export function EmptyTable({ colSpan, icon, title, children, action }: { colSpan: number; icon: LucideIcon; title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-6 pt-16 pb-8">
        <EmptyState icon={icon} title={title} action={action}>{children}</EmptyState>
      </td>
    </tr>
  );
}

/** A state's shape, or the turning ring while it works (as the sidebar's working rows). */
export function Glyph({ tone }: { tone: Tone }) {
  return tone === "running" ? <BusyRing className="size-3!" /> : <StateGlyph kind={tone} />;
}
