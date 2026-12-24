import { useMemo } from "react";

import { useRemoteWaiting } from "./remoteWaiting.ts";
import { inboxItems, type InboxItem } from "./selectors.ts";
import { useStore } from "./useStore.ts";

/** Everything Needs you lists (selectors.ts), for the page and the sidebar's count, so the two agree. */
export function useInbox(): InboxItem[] {
  const [{ order, requests, projects, environments, host, moves, inboxDone, work, account, assigned, teamInbox, hostGuidance, ships, follows, night }] = useStore();
  const remote = useRemoteWaiting();
  return useMemo(() => inboxItems({ order, requests, projects, environments, host, moves, inboxDone, work, account, assigned, teamInbox, hostGuidance, ships, follows, night, remote }),
    [order, requests, projects, environments, host, moves, inboxDone, work, account, assigned, teamInbox, hostGuidance, ships, follows, night, remote]);
}
