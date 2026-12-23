// The other Macs' requests, bound to the Rust core's `remote_*` commands and `remote://event`.

import { remotes } from "../ipc.ts";
import type { AttentionPorts } from "../attentionLink.ts";
import { machineHost, machineStore } from "../terminal/live.ts";
import { machineAddress } from "../terminal/machines.ts";
import { remoteLooking, remoteSignals } from "./attention.ts";
import { createRemotes } from "./remotes.ts";

export const remoteStore = createRemotes({
  ...remotes,
  now: () => Date.now(),
  newId: () => crypto.randomUUID(),
  later: (run, ms) => void setTimeout(run, ms),
});

/** The page of the request a notice is about, by its machine and thread together. */
export function remotePage(notice: string) {
  const ref = remoteStore.named(notice);
  return ref && ({ kind: "remote", ...ref } as const);
}

export const remoteAttention: NonNullable<AttentionPorts["remote"]> = {
  signals: () => remoteSignals(remoteStore.all(), machineHost),
  looking: (view) => remoteLooking(remoteStore.all(), view),
  saw: (keys) => remoteStore.saw(new Set([...keys].flatMap((key) => (key.startsWith("remote:") ? [key.slice("remote:".length)] : [])))),
  page: remotePage,
};

let addresses = new Map<string, string>();
/** Follows the list of machines: one removed, or with another address, keeps nothing here; a new one's saved requests are read. */
function follow() {
  const now = new Map(machineStore.list().map((machine) => [machine.id, machineAddress(machine.address)]));
  for (const [id, address] of addresses) if (now.get(id) !== address) remoteStore.drop(id);
  const added = [...now].filter(([id, address]) => addresses.get(id) !== address);
  addresses = now;
  for (const [id] of added) void remoteStore.load(id);
}

let started = false;
/** Once, when the window opens. */
export function startRemotes() {
  if (started) return;
  started = true;
  void remotes.onEvent((event) => remoteStore.hear(event));
  machineStore.subscribe(follow);
  follow();
}
