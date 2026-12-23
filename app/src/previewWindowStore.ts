// Each lane's preview window and the elements picked in it (src-tauri/src/preview_window.rs), folded into the one store
// (store.ts). The window itself is Rust's; this holds whether it's open, a pick in progress, how the last one ended and
// the elements (with the person's notes and their pictures) waiting to go with the lane's next message. Never saved.

import type { Failure } from "./ipc.ts";
import type { Attachment } from "./model/attachments.ts";
import { MAX_PICKS, NOTE_LIMIT, parsePickOutcome, PREVIEW_WORDS, type Pick, type PreviewSupport, type PreviewWindowLane } from "./model/pickedElement.ts";
import type { Ports, State } from "./store.ts";

export interface PreviewWindows {
  /** null until Rust answered (or on a build without the commands). */
  support: PreviewSupport | null;
  lanes: Record<string, PreviewWindowLane>;
  /** The elements that go with the lane's next message, by thread, in the order they were picked. */
  picked: Record<string, Pick[]>;
}

export const emptyPreviewWindows: PreviewWindows = { support: null, lanes: {}, picked: {} };

export function createPreviewWindows(
  ports: Ports,
  read: () => State,
  set: (change: Partial<PreviewWindows>) => void,
  failureOf: (error: unknown) => Failure,
) {
  const api = ports.previewWindows;
  const get = () => read().previewWindows;
  let picks = 0;
  // A picture that won't go with a message: its draft copy goes now (Rust sweeps any left after 30 days).
  const discard = (shot: Attachment | undefined) => {
    if (shot && api?.discard) void api.discard(shot.draft, shot.id).catch(() => undefined);
  };
  const setPicks = (thread: string, list: Pick[]) => {
    const { [thread]: _, ...rest } = get().picked;
    set({ picked: list.length ? { ...rest, [thread]: list } : rest });
  };
  const update = (thread: string, change: Partial<PreviewWindowLane>) => {
    const lanes = get().lanes;
    set({ lanes: { ...lanes, [thread]: { open: false, ...lanes[thread], ...change } } });
  };

  return {
    async load() {
      if (!api) return;
      try {
        const answer = await api.support();
        set({ support: { window: answer?.window === true, pick: answer?.pick === true } });
      } catch {
        set({ support: { window: false, pick: false } });
      }
    },

    async open(thread: string, name: string) {
      if (!api || get().lanes[thread]?.busy) return;
      update(thread, { busy: true, error: null, notice: null });
      try {
        await api.open(thread, name);
        update(thread, { busy: false, open: true });
      } catch (error) {
        update(thread, { busy: false, error: failureOf(error).message });
      }
    },

    async reload(thread: string) {
      if (!api) return;
      update(thread, { error: null, notice: null });
      try {
        await api.reload(thread);
      } catch (error) {
        const failure = failureOf(error);
        update(thread, failure.reason === "previewWindowClosed" ? { open: false, picking: false } : { error: failure.message });
      }
    },

    async close(thread: string) {
      if (!api) return;
      try {
        await api.close(thread);
        update(thread, { open: false, picking: false, notice: null, error: null });
      } catch (error) {
        update(thread, { error: failureOf(error).message });
      }
    },

    async pick(thread: string) {
      if (!api || get().lanes[thread]?.picking) return;
      if ((get().picked[thread]?.length ?? 0) >= MAX_PICKS) {
        update(thread, { notice: PREVIEW_WORDS.full });
        return;
      }
      update(thread, { picking: true, error: null, notice: null });
      try {
        const outcome = parsePickOutcome(await api.pick(thread));
        if (outcome?.outcome === "picked") {
          update(thread, { picking: false });
          const held = get().picked[thread] ?? [];
          if (held.length >= MAX_PICKS) {
            discard(outcome.shot);
            update(thread, { notice: PREVIEW_WORDS.full });
            return;
          }
          const pick: Pick = { key: `pick-${(picks += 1)}`, element: outcome.element, note: "", ...(outcome.shot ? { shot: outcome.shot } : {}) };
          setPicks(thread, [...held, pick]);
        } else {
          update(thread, { picking: false, notice: outcome?.outcome === "navigated" ? PREVIEW_WORDS.navigated : PREVIEW_WORDS.cancelled });
        }
      } catch (error) {
        const failure = failureOf(error);
        update(thread, failure.reason === "previewWindowClosed" ? { picking: false, open: false } : { picking: false, error: failure.message });
      }
    },

    /**
     * An element picked somewhere else (a tab of the lane's browser, browserStore.ts): it joins the lane's picked
     * elements exactly as one from the preview window does. Answers what the person should be told, if anything.
     */
    adopt(thread: string, answer: unknown): string | null {
      const outcome = parsePickOutcome(answer);
      if (outcome?.outcome !== "picked") return outcome?.outcome === "navigated" ? PREVIEW_WORDS.navigated : PREVIEW_WORDS.cancelled;
      const held = get().picked[thread] ?? [];
      if (held.length >= MAX_PICKS) {
        discard(outcome.shot);
        return PREVIEW_WORDS.full;
      }
      setPicks(thread, [...held, { key: `pick-${(picks += 1)}`, element: outcome.element, note: "", ...(outcome.shot ? { shot: outcome.shot } : {}) }]);
      return null;
    },

    /** Rust closed the window: the person closed it, the lane's server stopped, or the lane was archived. */
    closed(thread: string) {
      if (get().lanes[thread]) update(thread, { open: false, picking: false, busy: false });
    },

    /** The person's note for one picked element: what they want changed about it. */
    note(thread: string, key: string, note: string) {
      const held = get().picked[thread];
      if (!held?.some((pick) => pick.key === key)) return;
      setPicks(thread, held.map((pick) => (pick.key === key ? { ...pick, note: [...note].slice(0, NOTE_LIMIT).join("") } : pick)));
    },

    /** Remove on an element's card: it and its picture go. */
    removePick(thread: string, key: string) {
      const held = get().picked[thread] ?? [];
      discard(held.find((pick) => pick.key === key)?.shot);
      setPicks(thread, held.filter((pick) => pick.key !== key));
    },

    /**
     * The elements went with a message. Only those that went are removed (one picked while the message was on its way
     * stays); a picture that didn't go with it (a queued message, no room left) is discarded.
     */
    sent(thread: string, sent: readonly Pick[], attached: ReadonlySet<string>) {
      const keys = new Set(sent.map((pick) => pick.key));
      const held = get().picked[thread] ?? [];
      for (const pick of held) if (keys.has(pick.key) && !attached.has(pick.key)) discard(pick.shot);
      setPicks(thread, held.filter((pick) => !keys.has(pick.key)));
    },
  };
}
