import { useMemo, useSyncExternalStore } from "react";

import { remoteInbox } from "../remote/attention.ts";
import { remoteStore } from "../remote/live.ts";
import { machineHost, machineStore } from "../terminal/live.ts";
import type { InboxItem } from "./selectors.ts";

/** What waits on the person on their other Macs, for the lists `inboxItems` makes. */
export function useRemoteWaiting(): InboxItem[] {
  const machines = useSyncExternalStore(remoteStore.subscribe, remoteStore.all);
  const list = useSyncExternalStore(machineStore.subscribe, machineStore.version);
  return useMemo(() => remoteInbox(machines, machineHost), [machines, list]);
}
