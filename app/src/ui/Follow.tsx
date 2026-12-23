import { MenuItem } from "@vixentio/ui";
import { Bell, BellOff } from "lucide-react";
import { useEffect } from "react";

import { followChoices } from "../model/follow.ts";
import { useStore } from "./useStore.ts";

/** Follow and Mute in a team request's menu. Nothing until its level was read, or where the server has no such choice. */
export function FollowItems({ work }: { work: string | null }) {
  const [{ follows }, store] = useStore();
  const id = work?.toLowerCase() ?? null;
  useEffect(() => { if (id) void store.follows.look(id); }, [id, store]);
  const level = id ? follows.levels[id] : undefined;
  if (!id || !level || follows.unavailable) return null;
  return followChoices(level).map((choice) => (
    <MenuItem key={choice.label} title={choice.title} disabled={follows.pending.includes(id)} onClick={() => void store.follows.set(id, choice.level)}>{choice.label}</MenuItem>
  ));
}

/** A row's mark for a request the person follows or muted. */
export function FollowMark({ work }: { work: string }) {
  const [{ follows }] = useStore();
  const level = follows.levels[work.toLowerCase()];
  if (level === "follow") return <Bell size={11} className="shrink-0 text-fg-tertiary" aria-label="Following" />;
  if (level === "mute") return <BellOff size={11} className="shrink-0 text-fg-tertiary" aria-label="Muted" />;
  return null;
}
