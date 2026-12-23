import { Menu, MenuItem } from "@vixentio/ui";
import { Bell, CalendarClock, ChartNoAxesColumn, Ellipsis, FileText, Inbox, Keyboard, Layers, ListChecks, ListTodo, Settings, TextSearch } from "lucide-react";
import { useMemo, type ReactNode } from "react";

import { railCurrent, type SidebarPlace } from "./rail.ts";
import { inboxItems } from "./selectors.ts";
import { shortcutText } from "./shortcuts.ts";
import { useRemoteWaiting } from "./remoteWaiting.ts";
import { useStore } from "./useStore.ts";

/** A rail button: 28 px, its icon in the tertiary ink; the current place on the selection's wash, in ink. */
const BUTTON = "relative flex size-7 shrink-0 items-center justify-center rounded-control";
const QUIET = "text-fg-tertiary hover:bg-hover hover:text-fg";
const CURRENT = "bg-selection text-fg";

/**
 * The window's left rail, under the traffic lights: Projects (the sidebar's tree), Activity (the
 * sidebar's list of what waits on you), Tasks, Automations and More (Needs you, Usage, Team work, keyboard shortcuts),
 * with Settings at the bottom. Projects and Activity swap the sidebar's content (`place`); the others open a page. The
 * current place is marked (rail.ts). Every button opens something that exists today.
 */
export function Rail({ edge, place, onProjects, onActivity, onShortcuts }: {
  edge: boolean; place: SidebarPlace; onProjects: () => void; onActivity: () => void; onShortcuts?: () => void;
}) {
  const [state, store] = useStore();
  const remote = useRemoteWaiting();
  const section = railCurrent(state.view, place);
  // The same list Activity and Needs you show, so the dot and the lists agree.
  const { order, requests, projects, environments, host, moves, inboxDone, work, account, assigned, teamInbox, hostGuidance, ships, follows } = state;
  const waiting = useMemo(() => inboxItems({ order, requests, projects, environments, host, moves, inboxDone, work, account, assigned, teamInbox, hostGuidance, ships, follows, remote }).length,
    [order, requests, projects, environments, host, moves, inboxDone, work, account, assigned, teamInbox, hostGuidance, ships, follows, remote]);
  const signedIn = !!state.account?.signedIn;
  return (
    <nav aria-label="Places" className={`flex w-10 shrink-0 flex-col items-center gap-1 bg-surface-chrome pt-1 pb-2 ${edge ? "border-r border-hairline" : ""}`}>
      <Place label="Projects" current={section === "projects"} onClick={onProjects}><Layers size={15} /></Place>
      <Place label={waiting > 0 ? `Activity, ${waiting} ${waiting === 1 ? "item" : "items"}` : "Activity"} title="Activity"
        current={section === "activity"} onClick={onActivity}>
        <Bell size={15} />
        {/* What waits on you: the state's colour, its count in the button's name. */}
        {waiting > 0 && <span aria-hidden className="absolute top-1 right-1 size-1.5 rounded-full bg-warning" />}
      </Place>
      <Place label="Tasks" current={section === "tasks"} onClick={() => store.show({ kind: "tasks" })}><ListChecks size={15} /></Place>
      <Place label="Automations" current={section === "automations"} onClick={() => store.show({ kind: "automations" })}><CalendarClock size={15} /></Place>
      <Menu label="More" width="w-52" triggerClassName={`${BUTTON} ${section === "more" ? CURRENT : QUIET}`}
        panelClassName="top-0! left-full! mt-0! ml-1.5!" trigger={<Ellipsis size={15} />}>
        {/* Everything that waits on you as a page, answered from the keyboard (J K A D R E). */}
        <MenuItem aria-current={state.view.kind === "asks" ? "page" : undefined} onClick={() => store.show({ kind: "asks" })}>
          <Inbox size={14} />Needs you<kbd className="ml-auto">{shortcutText("goNeedsYou")}</kbd>
        </MenuItem>
        <MenuItem aria-current={state.view.kind === "search" ? "page" : undefined} onClick={() => store.show({ kind: "search" })}>
          <TextSearch size={14} />Search sessions<kbd className="ml-auto">{shortcutText("searchSessions")}</kbd>
        </MenuItem>
        <MenuItem aria-current={state.view.kind === "usage" ? "page" : undefined} onClick={() => store.show({ kind: "usage" })}>
          <ChartNoAxesColumn size={14} />Usage
        </MenuItem>
        {signedIn && (
          <MenuItem aria-current={state.view.kind === "work" ? "page" : undefined} onClick={() => store.show({ kind: "work" })}>
            <ListTodo size={14} />Team work<kbd className="ml-auto">{shortcutText("goTeamWork")}</kbd>
          </MenuItem>
        )}
        {signedIn && Object.keys(state.teamPages.teams).length > 0 && (
          <MenuItem aria-current={state.view.kind === "pages" ? "page" : undefined} onClick={() => store.show({ kind: "pages" })}>
            <FileText size={14} />Team pages
          </MenuItem>
        )}
        {onShortcuts && (
          <MenuItem onClick={onShortcuts}>
            <Keyboard size={14} />Keyboard shortcuts<kbd className="ml-auto">{shortcutText("shortcuts")}</kbd>
          </MenuItem>
        )}
      </Menu>
      <Place className="mt-auto" label="Settings" title={`Settings ${shortcutText("settings")}`} current={section === "settings"}
        onClick={() => store.show({ kind: "settings", section: "general" })}><Settings size={15} /></Place>
    </nav>
  );
}

function Place({ label, title, current, onClick, className = "", children }: {
  label: string; title?: string; current: boolean; onClick: () => void; className?: string; children: ReactNode;
}) {
  return (
    <button type="button" aria-label={label} title={title ?? label} aria-current={current ? "page" : undefined}
      className={`${BUTTON} ${current ? CURRENT : QUIET} ${className}`} onClick={onClick}>
      {children}
    </button>
  );
}
