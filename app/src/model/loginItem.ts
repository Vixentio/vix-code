// Launch at login (Settings › General; src-tauri/src/login_item.rs): the system's own login item for Vix Code, read
// from the system each time, so the switch says what macOS will really do. Pure: the core answers a word, this turns
// it into the switch's state and words.

export type LoginItemState = "on" | "off" | "approval" | "unavailable";

const STATES: readonly LoginItemState[] = ["on", "off", "approval", "unavailable"];

/** The core's answer (`{ state }`), or null when it isn't one (an older core, or the preview without the command). */
export function loginItemState(value: unknown): LoginItemState | null {
  const state = value && typeof value === "object" ? (value as { state?: unknown }).state : undefined;
  return STATES.includes(state as LoginItemState) ? (state as LoginItemState) : null;
}

export interface LoginItemWords {
  /** The switch reads on: registered, whether or not macOS still waits for the person to allow it. */
  on: boolean;
  /** The switch can be pressed. */
  enabled: boolean;
  /** What the name and the switch don't say: what macOS still needs, or why it can't be pressed. */
  detail: string | null;
  /** Offer System Settings › General › Login Items, where the person allows it. */
  openSettings: boolean;
}

export function loginItemWords(state: LoginItemState): LoginItemWords {
  switch (state) {
    case "on":
      return { on: true, enabled: true, detail: null, openSettings: false };
    case "off":
      return { on: false, enabled: true, detail: null, openSettings: false };
    case "approval":
      return { on: true, enabled: true, detail: "Allow Vix Code in System Settings › General › Login Items to finish turning this on.", openSettings: true };
    case "unavailable":
      return { on: false, enabled: false, detail: "Works in the installed Vix Code app on a Mac.", openSettings: false };
  }
}
