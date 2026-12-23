import { useEffect } from "react";

import type { TeamPrompt } from "../model/teamSetup.ts";
import { useStore } from "./useStore.ts";

/** The team that keeps a local project (matched by its repository), when the person is signed in; null otherwise. */
export function useTeamOf(projectId: string | null | undefined): string | null {
  const [state] = useStore();
  if (!projectId || !state.account?.signedIn) return null;
  return state.teamProjects.find((link) => link.localProjectIds?.includes(projectId))?.share ?? null;
}

/** A team's saved prompts for the composer's `/`, read when a composer for one of its projects shows; none for no team,
 *  while they load, or when the server has none. */
export function useTeamPrompts(share: string | null): readonly TeamPrompt[] | null {
  const [state, store] = useStore();
  useEffect(() => {
    if (share && state.account?.signedIn) void store.teamSetup.loadPrompts(share);
  }, [share, state.account?.signedIn, store]);
  return share ? state.teamSetup.prompts[share]?.prompts?.prompts ?? null : null;
}
