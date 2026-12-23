import { Cloud, Laptop, Monitor, Server } from "lucide-react";
import { useId, type ReactNode } from "react";

import { teamInView, type TeamGlance } from "../glanceStore.ts";
import {
  computerState, computersWords, meterFill, meterWords, onlineComputers, OWN_COMPUTER, runPlace, type MonthMeter,
} from "../model/glance.ts";
import { CLOUD_HOST } from "./selectors.ts";
import { useStore } from "./useStore.ts";

/** "December ▬▬── 1,840 of 4,200 Vix": the team's month, a thin bar when there is a figure to count against. */
export function MonthMeterLine({ meter, className = "" }: { meter: MonthMeter; className?: string }) {
  const fill = meterFill(meter);
  const words = meterWords(meter);
  return (
    <span className={`flex min-w-0 items-center gap-2 whitespace-nowrap ${className}`} title={`The team’s Vix in ${meter.month}: ${words}`}>
      <span>{meter.month}</span>
      {fill !== null && <meter className="vix-meter" min={0} max={1} value={fill} aria-hidden="true" />}
      <span className="truncate tabular-nums">{words}</span>
    </span>
  );
}

/** "3 computers online", with the team's computers listed while it is hovered or focused. */
export function ComputersLine({ glance }: { glance: TeamGlance }) {
  const id = useId();
  const list = glance.computers;
  if (!list) return null;
  const online = onlineComputers(list).length;
  return (
    <span className="group relative flex shrink-0">
      <button type="button" aria-describedby={id} className="flex h-6 items-center gap-2 rounded-control px-2 hover:bg-hover">
        <Monitor size={14} />{online ? computersWords(online) : "No computers online"}
      </button>
      <span role="tooltip" id={id}
        className="absolute bottom-full left-0 z-20 mb-1 hidden w-72 rounded-card border border-edge bg-surface-raised p-3 text-[13px] text-fg shadow-raised group-focus-within:block group-hover:block">
        {list.length === 0 ? <span className="block text-fg-secondary">No one on the team shares a computer yet.</span> : (
          <span className="flex flex-col gap-3">
            {list.map((computer) => (
              <span key={`${computer.user}:${computer.device}`} className="block">
                <span className="flex items-center gap-2">
                  <Monitor size={14} className="text-fg-secondary" /><span className="min-w-0 truncate">{computer.label}</span>
                  <span className="ml-auto shrink-0 text-xs text-fg-secondary">{computerState(computer)}</span>
                </span>
                <span className="block pl-[22px] text-xs text-fg-secondary">{computer.whose}</span>
              </span>
            ))}
          </span>
        )}
      </span>
    </span>
  );
}

/** The glance of the team of what is on screen (none signed out, or with no team in view). */
export function useTeamGlance(): TeamGlance | null {
  const [state] = useStore();
  const share = state.account?.signedIn ? teamInView(state) : null;
  return (share && state.glance[share]) || null;
}

/** Where a team request's run is, named the way a lane names This Mac, with the host's icon; null for a place the app
 *  doesn't name. */
export function runPlaceOf(host: Parameters<typeof runPlace>[0], me: string | null): { icon: ReactNode; text: string } | null {
  const place = runPlace(host, me);
  if (!place) return null;
  const Icon = place === CLOUD_HOST ? Cloud : place === OWN_COMPUTER ? Laptop : host?.kind === "runner" ? Server : Monitor;
  return { icon: <Icon size={14} className="shrink-0" />, text: place };
}
