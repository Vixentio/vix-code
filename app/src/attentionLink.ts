// Keeps the core's menu-bar item, Dock badge and notifications in step with the store (attention.ts decides), and
// turns what the person chose there back into the store's views. Ports are injected so tests and the preview need no
// Tauri.

import { attention, decideNotices, keyOf, trayReport, type Notice, type Seen, type Signal, type TrayReport } from "./attention.ts";
import { decideSounds, DEFAULT_SOUNDS, type SoundSettings, type SystemSound } from "./model/sounds.ts";
import type { State, Store, View } from "./store.ts";

export interface AttentionPorts {
  report(report: TrayReport & { notices: Notice[] }): Promise<void>;
  /** Whether the main window has the person's attention now (focused and visible). */
  focused(): boolean;
  /** The page of the extra window that has it instead (windowStore.ts). */
  extra?(): View | null;
  /** The agents' reported limits in words (model/limits.ts). */
  limits?(): string[];
  /** Whether a file edited here isn't saved (fileStore.ts). */
  unsaved?(): boolean;
  /** Requests on other Macs over ssh (remote/live.ts): their signals, the keys a page shows, and back to a page. */
  remote?: { signals(): Signal[]; looking(view: View): string[]; saw(keys: ReadonlySet<string>): void; page(notice: string): View | null };
  /** Optional sound preferences and player (comfortStore). */
  sounds?(): SoundSettings;
  playSound?(sound: SystemSound): Promise<void>;
}

/** What the focused window shows, as attention keys: those items never get a notice. */
export function looking(state: Pick<State, "view" | "host">, focused: boolean): Set<string> {
  const keys = new Set<string>();
  if (!focused) return keys;
  const { view } = state;
  if (view.kind === "thread") keys.add(keyOf({ kind: "request", id: view.id }));
  if (view.kind === "hosted") keys.add(keyOf({ kind: "hosted", id: view.id }));
  if (view.kind === "bot") keys.add(keyOf({ kind: "bot", id: view.id }));
  if (view.kind === "shared") keys.add(keyOf({ kind: "work", id: view.item.id }));
  if (view.kind === "asks") for (const ask of state.host.live.incoming) keys.add(keyOf({ kind: "ask", id: ask.id }));
  return keys;
}

export function attentionOf(state: State, remote?: readonly Signal[]) {
  const signedIn = !!state.account?.signedIn && !state.localOnly;
  return attention({
    order: state.order,
    requests: state.requests,
    ships: state.ships,
    rewindBlocked: (thread) => !!state.checkpoints[thread]?.error,
    host: signedIn ? state.host.live : null,
    bots: state.localBots?.list ?? [],
    work: signedIn ? state.work?.items : undefined,
    levels: state.follows?.levels,
    remote,
  });
}

export function linkAttention(store: Pick<Store, "get" | "subscribe" | "show" | "hosting" | "openWork">, ports: AttentionPorts) {
  let seen: Seen | null = null;
  let soundSeen: Seen | null = null;
  let sent = "";

  function update() {
    const state = store.get();
    const summary = attentionOf(state, ports.remote?.signals());
    const offered = !!state.account?.signedIn && !state.localOnly && state.host.supported;
    const report = trayReport(summary, offered ? state.host.enabled : null, ports.limits?.(), ports.unsaved?.());
    const extra = ports.extra?.();
    const currentLooking = extra ? looking({ ...state, view: extra }, true) : looking(state, ports.focused());
    for (const key of (extra || ports.focused() ? ports.remote?.looking(extra ?? state.view) : null) ?? []) currentLooking.add(key);
    const decided = decideNotices(seen, summary.signals, {
      enabled: state.notifications.on,
      looking: currentLooking,
    });
    seen = decided.seen;
    if (ports.sounds && ports.playSound) {
      const audio = decideSounds(soundSeen, summary.signals, {
        settings: ports.sounds() ?? DEFAULT_SOUNDS,
        looking: currentLooking,
      });
      soundSeen = audio.seen;
      for (const sound of audio.sounds) void ports.playSound(sound).catch(() => undefined);
    }
    const key = JSON.stringify(report);
    if (key !== sent || decided.notices.length) {
      sent = key;
      // A failed report is sent again on the next change.
      ports.report({ ...report, notices: decided.notices }).catch(() => { sent = ""; });
    }
    // Last: it may change what's listed, which comes back here.
    ports.remote?.saw(currentLooking);
  }

  return {
    update,
    unsubscribe: store.subscribe(update),
    open(kind: string, id: string) {
      const state = store.get();
      if (kind === "request" && state.requests[id]) store.show({ kind: "thread", id });
      else if (kind === "ask") store.show({ kind: "asks" });
      else if (kind === "hosted" && state.host.live.tasks.some((task) => task.id === id)) store.show({ kind: "hosted", id });
      else if (kind === "work") {
        const item = state.work.items.find((each) => each.id.toLowerCase() === id.toLowerCase());
        if (item?.share) store.openWork(item);
      } else if (kind === "bot" && state.localBots?.list.some((bot) => bot.id === id)) store.show({ kind: "bot", id });
      else if (kind === "remote") {
        const page = ports.remote?.page(id);
        if (page) store.show(page);
      }
    },
    async hosting(result: { ok: boolean; reason?: string }) {
      if (!result.ok) {
        // Bridge still hosting: the refresh brings back the takeover question instead of an error.
        if (result.reason !== "bridgeRunning") store.hosting.notification("host.error", { reason: result.reason });
        store.show({ kind: "settings", section: "hosting" });
      }
      await store.hosting.refresh();
    },
  };
}
