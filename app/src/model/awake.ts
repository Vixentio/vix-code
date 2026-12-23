// Settings › Hosting › Keep awake with the lid closed (src-tauri/src/power.rs). The core answers one word for what the
// setting is doing now; this turns it into the switch, its words and the status bar's item. Pure.

export type AwakeState = "off" | "unavailable" | "approval" | "waiting" | "battery" | "on" | "problem";

const STATES: readonly AwakeState[] = ["off", "unavailable", "approval", "waiting", "battery", "on", "problem"];

/** The core's answer (`{ state }`), or null when it isn't one (an older core, or the preview without the command). */
export function awakeState(value: unknown): AwakeState | null {
  const state = value && typeof value === "object" ? (value as { state?: unknown }).state : undefined;
  return STATES.includes(state as AwakeState) ? (state as AwakeState) : null;
}

/** Said with the switch whenever it can be turned on or is on: what a closed Mac that stays awake can do. */
export const AWAKE_CAUTION = "It gets warm. Keep it out of a bag.";

export interface AwakeWords {
  /** The switch reads on: the person turned it on, whether or not it's keeping the Mac awake right now. */
  on: boolean;
  /** The switch can be pressed. */
  enabled: boolean;
  detail: string;
  /** The heat caution, where it applies. */
  caution: boolean;
  /** Offer System Settings › General › Login Items, where the person allows the helper. */
  openSettings: boolean;
  /** A dot and a word beside the switch, for the states worth a glance. */
  status: { tone: "running" | "waiting" | "failed"; word: string } | null;
}

export function awakeWords(state: AwakeState): AwakeWords {
  switch (state) {
    case "off":
      return {
        on: false, enabled: true, caution: true, openSettings: false, status: null,
        detail: "While you host or agents run. On power only.",
      };
    case "unavailable":
      return {
        on: false, enabled: false, caution: false, openSettings: false, status: null,
        detail: "Needs the installed, signed Vix Code app. Until then, keep the lid open.",
      };
    case "approval":
      return {
        on: true, enabled: true, caution: true, openSettings: true, status: { tone: "waiting", word: "Needs approval" },
        detail: "Allow Vix Code in System Settings › General › Login Items. It adds a small helper that only turns sleep off and on.",
      };
    case "waiting":
      return {
        on: true, enabled: true, caution: true, openSettings: false, status: null,
        detail: "While you host or agents run. On power only.",
      };
    case "battery":
      return {
        on: true, enabled: true, caution: true, openSettings: false, status: { tone: "waiting", word: "Paused on battery" },
        detail: "Closing the lid sleeps it now. Connect power.",
      };
    case "on":
      return {
        on: true, enabled: true, caution: true, openSettings: false, status: { tone: "running", word: "Keeping awake" },
        detail: "Until hosting and agents stop. On power only.",
      };
    case "problem":
      return {
        on: true, enabled: true, caution: false, openSettings: false, status: { tone: "failed", word: "Helper not answering" },
        detail: "This Mac can sleep with its lid closed. Vix Code tries again shortly.",
      };
  }
}

/** The status bar's item: only while the helper really is keeping this Mac awake. */
export function awakeStatusLine(state: AwakeState | null): string | null {
  return state === "on" ? "Keeping awake" : null;
}
