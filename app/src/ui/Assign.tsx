import { Menu, MenuItem } from "@vixentio/ui";
import { Check, ChevronDown } from "lucide-react";

import { assignChoices, ownerLabel, type AssignRole } from "../model/assign.ts";
import type { WorkItem } from "../model/work.ts";
import { Face } from "./Team.tsx";
import { useStore } from "./useStore.ts";

const ROLES: { role: AssignRole; label: string; title: string }[] = [
  { role: "next", label: "Next step", title: "Who does the next step. They’re told it’s theirs." },
  { role: "outcome", label: "Outcome", title: "Who owns the result: that it lands and is right. They’re told it’s theirs." },
];

/**
 * Who does the next step and who owns the outcome of a team request, under its words. An editor or owner picks a
 * teammate or themselves ("Me") from the team, or nobody; the person picked is told in Vix Code (Needs you). Everyone
 * else reads who it is. Names and roles come only from the server's reads (the work list and the team's members).
 */
export function AssignRow({ item }: { item: WorkItem }) {
  const [{ team, account }, store] = useStore();
  const me = account?.userId ?? null;
  const members = team?.members ?? [];
  const myRole = members.find((member) => member.user === me)?.role;
  // The server lets an editor or owner assign; the controls show only once the team's members say so.
  const canAssign = !!team && !team.unavailable && (myRole === "owner" || myRole === "editor");
  const current: Record<AssignRole, { id: string | null; name: string | null }> = {
    next: { id: item.nextActionOwnerId ?? null, name: item.nextActionOwner ?? null },
    outcome: { id: item.outcomeOwnerId ?? null, name: item.outcomeOwner ?? null },
  };
  if (!canAssign && !current.next.id && !current.next.name && !current.outcome.id && !current.outcome.name) return null;
  return (
    <li className="message mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-fg-secondary" aria-label="Who does what">
      {ROLES.map(({ role, label, title }) => {
        const who = ownerLabel(current[role].id, current[role].name, me, members);
        const shown = who ?? "Nobody";
        if (!canAssign) {
          return (
            <span key={role} className="flex min-h-7 items-center gap-1.5" title={title}>
              {label}{who && <Face name={who === "You" ? members.find((m) => m.user === me)?.name ?? "You" : who} small />}
              <span className={who ? "text-fg" : "text-fg-tertiary"}>{shown}</span>
            </span>
          );
        }
        const choices = assignChoices(members, role, me);
        return (
          <span key={role} className="flex items-center gap-1" title={title}>
            <span>{label}</span>
            <Menu label={`${label}: ${shown}. Change`} place="below-left" width="w-60" trigger={<>
              {who && <Face name={who === "You" ? members.find((m) => m.user === me)?.name ?? "You" : who} small />}
              <span className={who ? "text-fg" : "text-fg-tertiary"}>{shown}</span>
              <ChevronDown size={12} aria-hidden />
            </>}>
              {choices.map((choice) => (
                <MenuItem key={choice.user} role="menuitemradio" aria-checked={current[role].id === choice.user} disabled={team?.busy}
                  onClick={() => void store.assign(role, choice.user)}>
                  <Face name={choice.name} small />
                  <span className="min-w-0 flex-1 truncate">{choice.you ? "Me" : choice.name}</span>
                  {current[role].id === choice.user && <Check size={13} className="shrink-0 text-accent" aria-hidden />}
                </MenuItem>
              ))}
              {current[role].id && (
                <div className="mt-0.5 border-t border-hairline pt-0.5">
                  <MenuItem disabled={team?.busy} onClick={() => void store.assign(role, null)}>
                    <span className="min-w-0 flex-1 truncate text-fg-secondary">Nobody</span>
                  </MenuItem>
                </div>
              )}
            </Menu>
          </span>
        );
      })}
    </li>
  );
}
