// What needs the person on another Mac, for the places a local request's news goes: the bell and Needs you, the
// notifications, the Dock's count (attention.ts, selectors.ts). Pure. An item there is named by its `notice` alone, an id
// this window made: those lists, the core's report and a notification never hold a thread's id from another machine, and
// only `remoteStore.named` turns a notice back into its machine and thread.

import { keyOf, type Signal } from "../attention.ts";
import { isRunning, openQuestions } from "../model/thread.ts";
import type { View } from "../store.ts";
import type { InboxItem } from "../ui/selectors.ts";
import { remoteEvent, remoteTitle, type RemoteMachine } from "./remotes.ts";

export type Machines = Readonly<Record<string, RemoteMachine>>;
type HostOf = (machine: string) => string;

/** Text from another machine on one line: no control or invisible characters, and no longer than `most`. */
export function plain(text: string, most: number): string {
  const line = Array.from(text.replace(/[\p{C}\s]+/gu, " ").trim());
  return line.length <= most ? line.join("") : line.slice(0, most - 1).join("").trimEnd() + "…";
}

/** "acme on studio": short enough that the machine's name is never what the core cuts off (tray.rs `SHOWN_TITLE`). */
export const placeName = (project: string, host: string) => `${plain(project, 20) || "A request"} on ${plain(host, 20)}`;

const requestsOf = (machines: Machines) =>
  Object.entries(machines).flatMap(([id, machine]) => machine.order.flatMap((thread) => (machine.requests[thread] ? [{ id, machine, request: machine.requests[thread]! }] : [])));

export function remoteSignals(machines: Machines, hostOf: HostOf): Signal[] {
  return requestsOf(machines).map(({ id, machine, request }) => {
    const event = remoteEvent(machine, request);
    const on = machine.phase === "on" && !request.gone;
    // A question can be answered only while the machine is connected, so only then does it count.
    const needsYou = on && event?.kind === "needsYou";
    return {
      kind: "remote", id: request.notice, title: placeName(request.thread.projectName, hostOf(id)), needsYou,
      running: on && !needsYou && isRunning(request.thread),
      // Quit asks about agents there by itself (tray.rs `agents_there`), and the engine here doesn't wait for them.
      localAgents: 0, event: event?.kind ?? null, signature: event?.signature ?? "",
    };
  });
}

/** The rows of the bell and Needs you. What finished stays until the person has looked at it: there's no Publish to end it. */
export function remoteInbox(machines: Machines, hostOf: HostOf): InboxItem[] {
  return requestsOf(machines).flatMap(({ id, machine, request }): InboxItem[] => {
    const event = remoteEvent(machine, request);
    if (!event) return [];
    const { thread, notice } = request;
    const on = `On ${plain(hostOf(id), 40)}: `;
    const row = (group: InboxItem["group"], asked: string, action: InboxItem["action"] = "Open"): InboxItem[] => [{
      id: `remote:${notice}:${event.kind === "needsYou" ? event.kind : event.signature}`, group, title: plain(remoteTitle(thread), 120), project: plain(thread.projectName, 60),
      asked: on + plain(asked, 300), action, target: { kind: "remote", notice }, at: event.kind === "away" ? machine.lost!.at : thread.updatedAt,
    }];
    switch (event.kind) {
      case "away": return machine.lost!.read ? [] : row("stopped", "the connection ended while an agent worked there");
      case "needsYou": {
        if (machine.phase !== "on") return [];
        const question = openQuestions(thread)[0];
        return question ? row("questions", question.summary) : row("plans", "Plan ready", "Open plan");
      }
      case "failed": return request.read === event.signature ? [] : row("stopped", thread.task?.failure?.message || "The agent stopped with an error.");
      case "needsReview": {
        const files = thread.task?.files ?? 0;
        return request.read === event.signature ? [] : row("reviews", `Finished: ${files} ${files === 1 ? "file" : "files"} to review`);
      }
    }
  });
}

/** What a page shows, as attention keys: a request's own, and on any page of a machine that its connection ended. */
export function remoteLooking(machines: Machines, view: View): string[] {
  const machine = view.kind === "remote" ? machines[view.machine] : view.kind === "machine" ? machines[view.id] : undefined;
  const shown = view.kind === "remote" ? machine?.requests[view.thread]?.notice : undefined;
  return [shown, machine?.lost?.notice].filter((id) => id !== undefined).map((id) => keyOf({ kind: "remote", id }));
}
