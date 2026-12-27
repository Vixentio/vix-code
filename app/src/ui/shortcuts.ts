// Every keyboard shortcut Vix Code has, declared once. The palette, the key chips next to buttons, the Keyboard
// shortcuts sheet (`?`), Settings › Shortcuts and the native menu bar (src-tauri/src/menu.rs, checked by
// tests/shortcuts.test.ts) all read their keys from here. Pure: the matcher takes the fields of a KeyboardEvent, so
// it's tested without a DOM.
//
// Custom bindings override the defaults at runtime through `setShortcutOverrides` (persisted per computer in
// comfort.json). Letters and other single keys never act while a text field, a select or the terminal has focus, or
// while an input method composes; keys that belong to macOS or typing can't be taken.

export type ShortcutId =
  | "palette"
  | "newRequest"
  | "settings"
  | "searchSessions"
  | "toggleSidebar"
  | "goBack"
  | "goForward"
  | "openWindow"
  | "zoomIn"
  | "zoomOut"
  | "zoomReset"
  | "shortcuts"
  | "leave"
  | "goNeedsYou"
  | "goTeamWork"
  | "goBots"
  | "nextLane"
  | "previousLane"
  | "stopLane"
  | "resumeLane"
  | "answerFirst"
  | "answerSecond"
  | "openEditor"
  | "rawView"
  | "inboxNext"
  | "inboxPrevious"
  | "inboxAct"
  | "inboxDeny"
  | "inboxReply"
  | "inboxOpen"
  | "inboxDone"
  | "send"
  | "queue"
  | "promptHistory"
  | "voice"
  | "changeNext"
  | "changePrevious"
  | "lineNext"
  | "linePrevious"
  | "lineComment"
  | "findInLane"
  | "bigTerminal"
  | "terminal"
  | "newTerminal"
  | "newBrowserTab"
  | "nextTab"
  | "previousTab"
  | "closeTerminal"
  | "findInTerminal";

/** Where a shortcut works. Two shortcuts of one scope never share keys. */
export type ShortcutScope = "app" | "lanes" | "terminal" | "needsYou" | "composer" | "diff";

export const SCOPE_LABELS: Record<ShortcutScope, string> = {
  app: "Everywhere",
  lanes: "A request",
  terminal: "A terminal",
  needsYou: "Needs you",
  composer: "Writing to an agent",
  diff: "A diff",
};

/** The scopes listening at the same time, on every screen: their keys must differ across them too. */
export const ALWAYS_ON: readonly ShortcutScope[] = ["app", "lanes"];

export interface ShortcutBinding {
  /** `KeyboardEvent.key`, lowercase for letters. */
  key: string;
  /** `KeyboardEvent.code` that also counts (⇧. reads as ">" only on some layouts). */
  code?: string;
  /** ⌘ on a Mac, Ctrl elsewhere. */
  mod?: boolean;
  /** Exactly one modifier, whatever the system: ⌃ alone (⌃`, as editors have it; ⌘` is the system's window switch), or ⌘
   *  alone (⌘W: in a terminal ⌃W is the shell's own). */
  only?: "ctrl" | "meta";
  /** ⌃ as well as ⌘ (a Mac combination, as in ⌃⌘S). */
  ctrl?: boolean;
  /** ⌥ is part of it (⌥↩). */
  alt?: boolean;
  /** ⇧ is part of it (?, ⇧.). */
  shift?: boolean;
  /** A key pressed just before, as in G then I. */
  after?: string;
  /** The keys as people read them, one chip each. */
  keys: readonly string[];
  /** The native menu's accelerator (Tauri's syntax), for the shortcuts the menu bar shows. */
  accelerator?: string;
}

export interface Shortcut extends ShortcutBinding {
  /** What it does, in sentence case. */
  label: string;
  scope: ShortcutScope;
  /** Where it works, when not everywhere. */
  where?: string;
  /** Like a single key, it never acts while someone types in a field: there the keys are the field's. */
  notInFields?: true;
}

export const SHORTCUTS: Record<ShortcutId, Shortcut> = {
  palette: { label: "Command palette", scope: "app", key: "k", mod: true, keys: ["⌘", "K"], accelerator: "CmdOrCtrl+K" },
  newRequest: { label: "New request", scope: "app", key: "n", mod: true, keys: ["⌘", "N"], accelerator: "CmdOrCtrl+N" },
  settings: { label: "Settings", scope: "app", key: ",", mod: true, keys: ["⌘", ","], accelerator: "CmdOrCtrl+," },
  toggleSidebar: { label: "Show or hide the sidebar", scope: "app", key: "s", mod: true, ctrl: true, keys: ["⌃", "⌘", "S"],
    accelerator: "Ctrl+Cmd+S" },
  searchSessions: { label: "Search sessions", scope: "app", key: "f", mod: true, shift: true, keys: ["⇧", "⌘", "F"] },
  openWindow: { label: "Open the page in a new window", scope: "app", key: "o", mod: true, shift: true, keys: ["⇧", "⌘", "O"], accelerator: "CmdOrCtrl+Shift+O",
    where: "A request, a terminal, a pull request, Tasks" },
  goBack: { label: "Go back", scope: "app", key: "[", code: "BracketLeft", mod: true, keys: ["⌘", "["], notInFields: true },
  goForward: { label: "Go forward", scope: "app", key: "]", code: "BracketRight", mod: true, keys: ["⌘", "]"], notInFields: true },
  zoomIn: { label: "Zoom in", scope: "app", key: "=", code: "Equal", mod: true, keys: ["⌘", "+"], accelerator: "CmdOrCtrl+Equal" },
  zoomOut: { label: "Zoom out", scope: "app", key: "-", code: "Minus", mod: true, keys: ["⌘", "−"], accelerator: "CmdOrCtrl+Minus" },
  zoomReset: { label: "Actual size", scope: "app", key: "0", code: "Digit0", mod: true, keys: ["⌘", "0"], accelerator: "CmdOrCtrl+0" },
  openEditor: { label: "Open in editor", scope: "app", key: "e", shift: true, mod: true, keys: ["⇧", "⌘", "E"], where: "A local agent" },
  rawView: { label: "Show or hide the raw view", scope: "app", key: "\\", mod: true, keys: ["⌘", "\\"], accelerator: "CmdOrCtrl+Backslash",
    where: "An agent" },
  shortcuts: { label: "Keyboard shortcuts", scope: "app", key: "?", shift: true, keys: ["?"] },
  leave: { label: "Close the top sheet, or leave a field", scope: "app", key: "Escape", keys: ["Esc"] },
  goNeedsYou: { label: "Go to Needs you", scope: "app", key: "i", after: "g", keys: ["G", "I"] },
  goTeamWork: { label: "Go to Team work", scope: "app", key: "t", after: "g", keys: ["G", "T"], where: "Signed in" },
  goBots: { label: "Go to Bots", scope: "app", key: "b", after: "g", keys: ["G", "B"], where: "Signed in" },
  nextLane: { label: "Next request, or the next agent while one is open", scope: "lanes", key: "j", keys: ["J"] },
  previousLane: { label: "Previous request, or the previous agent while one is open", scope: "lanes", key: "k", keys: ["K"] },
  stopLane: { label: "Stop the agent you follow", scope: "lanes", key: ".", keys: ["."], where: "While it works" },
  resumeLane: { label: "Resume the agent you follow", scope: "lanes", key: ">", code: "Period", shift: true, keys: ["⇧", "."],
    where: "Once it stopped" },
  answerFirst: { label: "Allow or approve what's asked", scope: "lanes", key: "a", keys: ["A"], where: "A question or a plan" },
  answerSecond: { label: "Deny what's asked", scope: "lanes", key: "d", keys: ["D"], where: "A question" },
  inboxNext: { label: "Next item", scope: "needsYou", key: "j", keys: ["J"], where: "Needs you" },
  inboxPrevious: { label: "Previous item", scope: "needsYou", key: "k", keys: ["K"], where: "Needs you" },
  inboxAct: { label: "Allow, approve or take the item’s action", scope: "needsYou", key: "a", keys: ["A"], where: "Needs you" },
  inboxDeny: { label: "Deny the question", scope: "needsYou", key: "d", keys: ["D"], where: "Needs you" },
  inboxReply: { label: "Reply to the agent", scope: "needsYou", key: "r", keys: ["R"], where: "Needs you" },
  inboxOpen: { label: "Open the item", scope: "needsYou", key: "o", keys: ["O"], where: "Needs you" },
  inboxDone: { label: "Done: take a review or a stop off the list", scope: "needsYou", key: "e", keys: ["E"], where: "Needs you" },
  send: { label: "Send", scope: "composer", key: "Enter", keys: ["↩"], where: "The composer; ⇧↩ starts a new line" },
  queue: { label: "Queue for when the agent’s turn ends", scope: "composer", key: "Enter", alt: true, keys: ["⌥", "↩"],
    where: "The composer, a diff comment" },
  promptHistory: { label: "Earlier messages in this project", scope: "composer", key: "h", mod: true, shift: true, keys: ["⇧", "⌘", "H"],
    where: "The composer; ↑ in an empty one brings back the last" },
  voice: { label: "Speak instead of typing, or stop", scope: "composer", key: "m", mod: true, shift: true, keys: ["⇧", "⌘", "M"],
    where: "The composer, on macOS 26 or later" },
  changeNext: { label: "Next change", scope: "diff", key: "n", keys: ["N"], where: "A diff" },
  changePrevious: { label: "Previous change", scope: "diff", key: "p", keys: ["P"], where: "A diff" },
  lineNext: { label: "Next line", scope: "diff", key: "ArrowDown", keys: ["↓"], where: "A diff" },
  linePrevious: { label: "Previous line", scope: "diff", key: "ArrowUp", keys: ["↑"], where: "A diff" },
  lineComment: { label: "Comment on the line", scope: "diff", key: "c", keys: ["C"], where: "A diff line" },
  findInLane: { label: "Find in the conversation", scope: "lanes", key: "f", mod: true, keys: ["⌘", "F"],
    where: "An agent, or a single-agent request" },
  bigTerminal: { label: "Big terminal, or back", scope: "lanes", key: "Enter", mod: true, shift: true, keys: ["⇧", "⌘", "↩"],
    where: "An agent on this computer" },
  terminal: { label: "Show the terminal, or go back", scope: "app", key: "`", code: "Backquote", only: "ctrl", keys: ["⌃", "`"],
    accelerator: "Ctrl+Backquote", where: "The agent’s, or your project folder’s" },
  newTerminal: { label: "New terminal in the project folder", scope: "app", key: "~", code: "Backquote", only: "ctrl", shift: true,
    keys: ["⌃", "⇧", "`"], accelerator: "Ctrl+Shift+Backquote" },
  newBrowserTab: { label: "New browser tab", scope: "app", key: "b", mod: true, shift: true, keys: ["⇧", "⌘", "B"], accelerator: "CmdOrCtrl+Shift+B",
    where: "On a Mac" },
  nextTab: { label: "Next tab", scope: "app", key: "}", code: "BracketRight", mod: true, shift: true, keys: ["⇧", "⌘", "]"],
    where: "Beside a terminal or browser tab" },
  previousTab: { label: "Previous tab", scope: "app", key: "{", code: "BracketLeft", mod: true, shift: true, keys: ["⇧", "⌘", "["],
    where: "Beside a terminal or browser tab" },
  closeTerminal: { label: "Close the terminal or browser tab", scope: "terminal", key: "w", only: "meta", keys: ["⌘", "W"],
    where: "A terminal or browser tab beside the requests" },
  findInTerminal: { label: "Find in the terminal", scope: "terminal", key: "f", only: "meta", keys: ["⌘", "F"], where: "While you type in it" },
};

/** Menu commands that show accelerators in the native macOS menu bar (src-tauri/src/menu.rs). */
export const MENU_SHORTCUT_COMMANDS: Readonly<Record<string, ShortcutId>> = {
  palette: "palette",
  "new-request": "newRequest",
  settings: "settings",
  "toggle-sidebar": "toggleSidebar",
  "open-window": "openWindow",
  "raw-view": "rawView",
  terminal: "terminal",
  "new-terminal": "newTerminal",
  "new-browser-tab": "newBrowserTab",
  "zoom-in": "zoomIn",
  "zoom-out": "zoomOut",
  "zoom-reset": "zoomReset",
};

/** The keys of the window's own tabs. They work while someone types in a terminal, and never behind a sheet. */
export const TAB_KEYS: ReadonlySet<ShortcutId> = new Set(["terminal", "newTerminal", "newBrowserTab", "nextTab", "previousTab", "closeTerminal"]);

/** Active user overrides for shortcuts, updated via `setShortcutOverrides`. */
let activeOverrides: Partial<Record<ShortcutId, ShortcutBinding>> = {};
let version = 0;
const listeners = new Set<() => void>();

export function defaultBinding(id: ShortcutId): ShortcutBinding {
  const { key, code, mod, only, ctrl, alt, shift, after, keys, accelerator } = SHORTCUTS[id];
  return {
    key,
    ...(code ? { code } : {}),
    ...(mod ? { mod } : {}),
    ...(only ? { only } : {}),
    ...(ctrl ? { ctrl } : {}),
    ...(alt ? { alt } : {}),
    ...(shift ? { shift } : {}),
    ...(after ? { after } : {}),
    keys,
    ...(accelerator ? { accelerator } : {}),
  };
}

export function shortcutBinding(id: ShortcutId, overrides: Partial<Record<ShortcutId, ShortcutBinding>> = activeOverrides): ShortcutBinding {
  return overrides[id] ?? defaultBinding(id);
}

export function isCustomized(id: ShortcutId, overrides: Partial<Record<ShortcutId, ShortcutBinding>> = activeOverrides): boolean {
  return Boolean(overrides[id]);
}

export function getShortcutOverrides(): Partial<Record<ShortcutId, ShortcutBinding>> {
  return { ...activeOverrides };
}

export function setShortcutOverrides(next: Partial<Record<ShortcutId, ShortcutBinding>>): void {
  activeOverrides = { ...next };
  version += 1;
  for (const listener of listeners) listener();
}

export function subscribeShortcuts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function shortcutsVersion(): number {
  return version;
}

/**
 * A shortcut's words with this engine. Where it can pause a lane (engine `pauseV1`), `.` pauses the followed lane's
 * agent at its next step and ⇧. lets a paused one go on (a stopped one still resumes); otherwise they stop and resume.
 */
export function shortcutLabel(id: ShortcutId, engine: { pause?: boolean } = {}): string {
  if (engine.pause && id === "stopLane") return "Pause the agent you follow";
  if (engine.pause && id === "resumeLane") return "Continue a paused agent, or resume a stopped one";
  return SHORTCUTS[id].label;
}

/** Where a shortcut works, in the same terms as `shortcutLabel`. */
export function shortcutWhere(id: ShortcutId, engine: { pause?: boolean } = {}): string | undefined {
  if (engine.pause && id === "resumeLane") return "Once it paused or stopped";
  return SHORTCUTS[id].where;
}

/** The order Settings › Shortcuts and the sheet list them in. */
export const SHORTCUT_ORDER: readonly ShortcutId[] = [
  "palette", "newRequest", "settings", "searchSessions", "toggleSidebar", "openWindow", "goBack", "goForward", "zoomIn", "zoomOut", "zoomReset",
  "openEditor", "rawView", "shortcuts", "leave", "goNeedsYou", "goTeamWork",
  "goBots", "nextLane", "previousLane", "stopLane", "resumeLane", "answerFirst", "answerSecond", "inboxNext",
  "inboxPrevious", "inboxAct", "inboxDeny", "inboxReply", "inboxOpen", "inboxDone", "send", "queue", "promptHistory", "voice", "lineNext",
  "linePrevious", "lineComment", "changeNext", "changePrevious",
  "findInLane", "bigTerminal",
  "terminal", "newTerminal", "newBrowserTab", "nextTab", "previousTab", "closeTerminal", "findInTerminal",
];

export function bindingText(binding: Pick<ShortcutBinding, "keys" | "after">): string {
  return binding.keys.join(binding.after ? " " : "");
}

/** "⌘K", "⌃⌘S", "J", "G I": one string for a chip. */
export function shortcutText(id: ShortcutId, overrides: Partial<Record<ShortcutId, ShortcutBinding>> = activeOverrides): string {
  return bindingText(shortcutBinding(id, overrides));
}

export interface KeyFields {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
  repeat?: boolean;
}

function matchesBinding(event: KeyFields, binding: ShortcutBinding, id?: ShortcutId): boolean {
  if (event.isComposing) return false;
  const meta = !!event.metaKey;
  const ctrl = !!event.ctrlKey;
  const alt = !!event.altKey;
  const shift = !!event.shiftKey;

  // Built-in zoomIn matches ⌘= and ⌘+ (with or without Shift, and numpad +) when not customized.
  if (id === "zoomIn" && !activeOverrides.zoomIn) {
    if (alt) return false;
    if (!((meta || ctrl) && !(meta && ctrl))) return false;
    return event.key === "+" || event.key === "=" || event.code === "Equal" || event.code === "NumpadAdd";
  }
  if (id === "zoomOut" && !activeOverrides.zoomOut) {
    if (alt || shift) return false;
    if (!((meta || ctrl) && !(meta && ctrl))) return false;
    return event.key === "-" || event.key === "_" || event.code === "Minus" || event.code === "NumpadSubtract";
  }
  if (id === "zoomReset" && !activeOverrides.zoomReset) {
    if (alt || shift) return false;
    if (!((meta || ctrl) && !(meta && ctrl))) return false;
    return event.key === "0" || event.code === "Digit0" || event.code === "Numpad0";
  }

  if (alt !== !!binding.alt || shift !== !!binding.shift) return false;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (key !== binding.key && !(binding.code && event.code === binding.code)) return false;
  if (binding.only) return binding.only === "ctrl" ? ctrl && !meta : meta && !ctrl;
  if (binding.ctrl) return meta && ctrl;
  if (binding.mod) return (meta || ctrl) && !(meta && ctrl);
  return !meta && !ctrl;
}

/** Whether a key event is this shortcut (the second key, for a sequence). ⌘ and Ctrl both count as the primary
 * modifier. */
export function matchesShortcut(event: KeyFields, id: ShortcutId): boolean {
  return matchesBinding(event, shortcutBinding(id), id);
}

/** Whether a key sends what is written: the Send shortcut, or ⌘↩, which sends in every box. Never the ↩ that chooses an
 *  input method's word (WebKit says 229 for it after the composition has ended). */
export function sends(event: KeyFields & { keyCode?: number }): boolean {
  if (event.keyCode === 229) return false;
  return matchesShortcut(event, "send") || (event.key === "Enter" && !!(event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey);
}

function bindingIsSingleKey(binding: ShortcutBinding): boolean {
  return !binding.mod && !binding.ctrl && !binding.only && !binding.alt && (binding.key.length === 1 || binding.key.startsWith("Arrow"));
}

/** A shortcut without ⌘ or Ctrl (a letter, `.`, `?`, an arrow). These never fire while someone types in a field. */
export function isSingleKey(id: ShortcutId): boolean {
  return bindingIsSingleKey(shortcutBinding(id));
}

/**
 * The first of `ids` this event is, or null. Single keys (and ⌘[ and ⌘]) are skipped while typing; a sequence's second
 * key counts only right after its first (`pending`).
 */
export function shortcutFor(event: KeyFields, ids: readonly ShortcutId[], typing: boolean, pending: string | null = null): ShortcutId | null {
  if (event.defaultPrevented) return null;
  for (const id of ids) {
    const binding = shortcutBinding(id);
    if (typing && (bindingIsSingleKey(binding) || SHORTCUTS[id].notInFields)) continue;
    const after = binding.after;
    if (after ? pending !== after : false) continue;
    if (matchesBinding(event, binding, id)) return id;
  }
  return null;
}

/**
 * Every plain key a shortcut claims (A, D, J, K, `.`, `?`, and G, which starts a sequence), lower case. A list that
 * searches as someone types (the sidebar's tree) never starts a search on one of these: the shortcut keeps it.
 */
export function claimedKeys(overrides: Partial<Record<ShortcutId, ShortcutBinding>> = activeOverrides): Set<string> {
  return new Set(
    (Object.keys(SHORTCUTS) as ShortcutId[]).flatMap((id) => {
      const binding = shortcutBinding(id, overrides);
      if (!bindingIsSingleKey(binding) || binding.key.length !== 1) return [];
      return [binding.after ?? binding.key.toLowerCase()];
    }),
  );
}

export const CLAIMED_KEYS: ReadonlySet<string> = claimedKeys({});

/** How long the first key of a sequence (G) waits for the second. */
export const SEQUENCE_MS = 1200;

/** The first key of a sequence this event starts (`g`), or null. */
export function sequenceStart(event: KeyFields, typing: boolean): string | null {
  if (typing || event.isComposing || event.defaultPrevented || event.repeat) return null;
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
  const key = event.key.toLowerCase();
  return SHORTCUT_ORDER.some((id) => shortcutBinding(id).after === key) ? key : null;
}

/**
 * True when keys go to a text field, an open select or the terminal (xterm takes keys through a textarea of its own),
 * so letters are text, not commands.
 */
export function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as { closest?: (selector: string) => unknown } | null;
  // Anywhere in a modal sheet counts too: a letter pressed on one of its buttons never acts on the lane behind it.
  return !!element?.closest?.("textarea,input,select,[role=combobox],[contenteditable]:not([contenteditable='false']),[data-code-editor],.xterm,[aria-modal='true']");
}

/** Escape leaves a text field (so letters are commands again); never the terminal's, where Escape is the program's. */
export function leavesField(target: EventTarget | null): boolean {
  const element = target as { closest?: (selector: string) => unknown } | null;
  if (!isTypingTarget(target) || element?.closest?.(".xterm,[data-code-editor],select,[role=combobox]")) return false;
  // A button in a sheet isn't a field: Escape there is the sheet's own.
  return !element?.closest?.("[aria-modal='true']") || !!element.closest("textarea,input,[contenteditable]:not([contenteditable='false'])");
}

/** Every shortcut of one scope, in the sheet's order. */
export function shortcutsOf(scope: ShortcutScope): ShortcutId[] {
  return SHORTCUT_ORDER.filter((id) => SHORTCUTS[id].scope === scope);
}

/** Canonical chord string from a binding. */
export function chordKey(binding: Pick<ShortcutBinding, "key" | "code" | "mod" | "ctrl" | "only" | "alt" | "shift" | "after">): string {
  const { key, code, mod, ctrl, only, alt, shift, after } = binding;
  return [after ? `${after} then` : "", mod ? "mod" : "", only ? `${only} only` : "", ctrl ? "ctrl" : "", alt ? "alt" : "", shift ? "shift" : "", code ?? key]
    .filter(Boolean).join("+");
}

/** A shortcut's keys as one comparable string: two with the same chord collide. */
export function chordOf(id: ShortcutId): string {
  return chordKey(shortcutBinding(id));
}

// MARK: Custom shortcut capture, validation and clash checks

const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "Shift", "CapsLock", "OS", "AltGraph", "Fn", "Hyper", "Super"]);

const CODE_DISPLAY: Record<string, { label: string; key: string; acc: string }> = {
  Backquote: { label: "`", key: "`", acc: "Backquote" },
  Minus: { label: "−", key: "-", acc: "Minus" },
  Equal: { label: "+", key: "=", acc: "Equal" },
  BracketLeft: { label: "[", key: "[", acc: "BracketLeft" },
  BracketRight: { label: "]", key: "]", acc: "BracketRight" },
  Backslash: { label: "\\", key: "\\", acc: "Backslash" },
  Semicolon: { label: ";", key: ";", acc: "Semicolon" },
  Quote: { label: "'", key: "'", acc: "Quote" },
  Comma: { label: ",", key: ",", acc: "Comma" },
  Period: { label: ".", key: ".", acc: "Period" },
  Slash: { label: "/", key: "/", acc: "Slash" },
  Enter: { label: "↩", key: "Enter", acc: "Enter" },
  Escape: { label: "Esc", key: "Escape", acc: "Escape" },
  Tab: { label: "⇥", key: "Tab", acc: "Tab" },
  Space: { label: "Space", key: " ", acc: "Space" },
  Backspace: { label: "⌫", key: "Backspace", acc: "Backspace" },
  Delete: { label: "⌦", key: "Delete", acc: "Delete" },
  ArrowUp: { label: "↑", key: "ArrowUp", acc: "Up" },
  ArrowDown: { label: "↓", key: "ArrowDown", acc: "Down" },
  ArrowLeft: { label: "←", key: "ArrowLeft", acc: "Left" },
  ArrowRight: { label: "→", key: "ArrowRight", acc: "Right" },
};

const KEY_ACC: Record<string, string> = {
  Enter: "Enter",
  Escape: "Escape",
  Tab: "Tab",
  " ": "Space",
  Backspace: "Backspace",
  Delete: "Delete",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  "`": "Backquote",
  "-": "Minus",
  "=": "Equal",
  "[": "BracketLeft",
  "]": "BracketRight",
  "\\": "Backslash",
  ";": "Semicolon",
  "'": "Quote",
  ",": "Comma",
  ".": "Period",
  "/": "Slash",
};

function keyMeta(event: KeyFields): { key: string; code?: string; label: string; acc: string } | null {
  const rawKey = event.key;
  if (!rawKey || MODIFIER_KEYS.has(rawKey) || rawKey === "Dead" || rawKey === "Unidentified") return null;
  if (event.code && /^Key([A-Z])$/.test(event.code)) {
    const letter = event.code.slice(3);
    return { key: letter.toLowerCase(), code: event.code, label: letter, acc: letter };
  }
  if (event.code && /^Digit([0-9])$/.test(event.code)) {
    const digit = event.code.slice(5);
    return { key: digit, code: event.code, label: digit, acc: digit };
  }
  if (event.code && /^F([1-9]|1[0-2])$/.test(event.code)) {
    return { key: event.code, code: event.code, label: event.code, acc: event.code };
  }
  if (event.code && CODE_DISPLAY[event.code]) {
    const mapped = CODE_DISPLAY[event.code]!;
    return { key: mapped.key, code: event.code, label: mapped.label, acc: mapped.acc };
  }
  if (/^F([1-9]|1[0-2])$/.test(rawKey)) {
    return { key: rawKey, label: rawKey, acc: rawKey };
  }
  if (rawKey.length === 1) {
    const lower = rawKey.toLowerCase();
    const acc = /^[a-z0-9]$/.test(lower) ? lower.toUpperCase() : KEY_ACC[lower] ?? "";
    return { key: lower, label: rawKey === " " ? "Space" : rawKey.toUpperCase(), acc };
  }
  const acc = KEY_ACC[rawKey] ?? "";
  const label = CODE_DISPLAY[rawKey]?.label ?? rawKey;
  return { key: rawKey, label, acc };
}

/** Converts a KeyboardEvent from the shortcut recorder into a normalized ShortcutBinding, or null for bare modifiers. */
export function captureBinding(event: KeyFields): ShortcutBinding | null {
  if (event.isComposing) return null;
  const info = keyMeta(event);
  if (!info) return null;

  const meta = !!event.metaKey;
  const ctrl = !!event.ctrlKey;
  const alt = !!event.altKey;
  const shift = !!event.shiftKey;

  const keys: string[] = [];
  const accParts: string[] = [];
  let mod: boolean | undefined;
  let only: "ctrl" | "meta" | undefined;
  let bothCtrl: boolean | undefined;

  if (ctrl && meta) {
    mod = true;
    bothCtrl = true;
    keys.push("⌃");
    if (alt) keys.push("⌥");
    if (shift) keys.push("⇧");
    keys.push("⌘");
    accParts.push("Ctrl", "Cmd");
    if (alt) accParts.push("Alt");
    if (shift) accParts.push("Shift");
  } else if (ctrl) {
    only = "ctrl";
    keys.push("⌃");
    if (alt) keys.push("⌥");
    if (shift) keys.push("⇧");
    accParts.push("Ctrl");
    if (alt) accParts.push("Alt");
    if (shift) accParts.push("Shift");
  } else if (meta) {
    mod = true;
    if (alt) keys.push("⌥");
    if (shift) keys.push("⇧");
    keys.push("⌘");
    accParts.push("CmdOrCtrl");
    if (alt) accParts.push("Alt");
    if (shift) accParts.push("Shift");
  } else {
    if (alt) { keys.push("⌥"); accParts.push("Alt"); }
    if (shift) { keys.push("⇧"); accParts.push("Shift"); }
  }

  keys.push(info.label);
  const accelerator = info.acc && (mod || only || bothCtrl || alt) ? [...accParts, info.acc].join("+") : undefined;

  return {
    key: info.key,
    ...(info.code ? { code: info.code } : {}),
    ...(mod ? { mod: true } : {}),
    ...(only ? { only } : {}),
    ...(bothCtrl ? { ctrl: true } : {}),
    ...(alt ? { alt: true } : {}),
    ...(shift ? { shift: true } : {}),
    keys,
    ...(accelerator ? { accelerator } : {}),
  };
}

/** Normalized signature for clash and reserved-key checks (treats `mod` and `only: "meta"` as ⌘). */
function normalizedChord(binding: ShortcutBinding): string {
  const hasCmd = Boolean(binding.mod || binding.only === "meta");
  const hasCtrl = Boolean(binding.ctrl || binding.only === "ctrl");
  const hasAlt = Boolean(binding.alt);
  const hasShift = Boolean(binding.shift);
  const key = normalizeKeyIdentity(binding);
  return [
    binding.after ? `after:${binding.after}` : "",
    hasCtrl ? "ctrl" : "",
    hasAlt ? "alt" : "",
    hasShift ? "shift" : "",
    hasCmd ? "cmd" : "",
    key,
  ].filter(Boolean).join("+");
}

function normalizeKeyIdentity(binding: Pick<ShortcutBinding, "key" | "code">): string {
  if (binding.code && /^Key[A-Z]$/.test(binding.code)) return binding.code.slice(3).toLowerCase();
  if (binding.code && /^Digit[0-9]$/.test(binding.code)) return binding.code.slice(5);
  if (binding.code && CODE_DISPLAY[binding.code]) return CODE_DISPLAY[binding.code]!.key;
  return binding.key.length === 1 ? binding.key.toLowerCase() : binding.key;
}

const RESERVED_MACOS: Readonly<Record<string, string>> = {
  "cmd+c": "⌘C belongs to Copy.",
  "cmd+v": "⌘V belongs to Paste.",
  "cmd+x": "⌘X belongs to Cut.",
  "cmd+a": "⌘A belongs to Select all.",
  "cmd+z": "⌘Z belongs to Undo.",
  "shift+cmd+z": "⇧⌘Z belongs to Redo.",
  "cmd+q": "⌘Q belongs to Quit.",
  "cmd+w": "⌘W belongs to Close window.",
  "cmd+h": "⌘H belongs to Hide.",
  "alt+cmd+h": "⌥⌘H belongs to Hide others.",
  "cmd+m": "⌘M belongs to Minimize.",
  "cmd+Tab": "⌘⇥ belongs to switching apps.",
  "shift+cmd+Tab": "⇧⌘⇥ belongs to switching apps.",
  "cmd+`": "⌘` belongs to switching windows.",
  "shift+cmd+`": "⇧⌘` belongs to switching windows.",
  "cmd+ ": "⌘Space belongs to Spotlight.",
  "ctrl+cmd+q": "⌃⌘Q belongs to locking the screen.",
  "ctrl+cmd+f": "⌃⌘F belongs to Full Screen.",
  "shift+cmd+3": "⇧⌘3 belongs to macOS screenshots.",
  "shift+cmd+4": "⇧⌘4 belongs to macOS screenshots.",
  "shift+cmd+5": "⇧⌘5 belongs to macOS screenshots.",
};

const BARE_NAVIGATION = new Set(["Escape", "Tab", "Enter", "Backspace", "Delete", " "]);
const SCOPES_REQUIRING_MODIFIER: ReadonlySet<ShortcutScope> = new Set(["app", "composer", "terminal"]);

/** Returns a plain-English reason if a key combination belongs to macOS or typing and cannot be taken, else null. */
export function reservedKeyReason(binding: ShortcutBinding, targetId: ShortcutId): string | null {
  const sig = normalizedChord(binding);
  if (sig === normalizedChord(defaultBinding(targetId))) return null;
  if (RESERVED_MACOS[sig]) return RESERVED_MACOS[sig]!;

  const hasCmdOrCtrl = Boolean(binding.mod || binding.ctrl || binding.only);
  const hasAnyMod = hasCmdOrCtrl || Boolean(binding.alt);
  const key = normalizeKeyIdentity(binding);

  if (!hasAnyMod && BARE_NAVIGATION.has(key)) {
    return "That key belongs to typing and navigation.";
  }

  // Plain keys (or Shift + key) cannot be taken by commands that work in text fields, the terminal, or globally.
  const scope = SHORTCUTS[targetId].scope;
  if (!hasAnyMod && (SCOPES_REQUIRING_MODIFIER.has(scope) || !bindingIsSingleKey(defaultBinding(targetId)))) {
    return "Plain keys belong to typing in text fields. Add ⌘, ⌃ or ⌥.";
  }

  // Option + plain letter without ⌘/⌃ types accented characters on macOS in text fields.
  if (binding.alt && !hasCmdOrCtrl && key.length === 1 && /^[a-z0-9]$/.test(key) && SCOPES_REQUIRING_MODIFIER.has(scope)) {
    return "⌥ with a letter is used for accented characters while typing. Add ⌘ or ⌃.";
  }

  return null;
}

export function scopesOverlap(a: ShortcutScope, b: ShortcutScope): boolean {
  if (a === b) return true;
  if (a === "app" || b === "app") return true;
  return ALWAYS_ON.includes(a) && ALWAYS_ON.includes(b);
}

/** Finds another command whose active binding clashes with `binding` for `targetId`, or null. */
export function findShortcutClash(
  targetId: ShortcutId,
  binding: ShortcutBinding,
  overrides: Partial<Record<ShortcutId, ShortcutBinding>> = activeOverrides,
): ShortcutId | null {
  const targetScope = SHORTCUTS[targetId].scope;
  const sig = normalizedChord(binding);
  const isBareSingle = bindingIsSingleKey(binding) && !binding.shift && !binding.after && binding.key.length === 1;
  const singleLetter = isBareSingle ? normalizeKeyIdentity(binding) : null;

  for (const otherId of SHORTCUT_ORDER) {
    if (otherId === targetId) continue;
    const otherScope = SHORTCUTS[otherId].scope;
    if (!scopesOverlap(targetScope, otherScope)) continue;
    const other = shortcutBinding(otherId, overrides);
    if (normalizedChord(other) === sig) return otherId;
    // A bare letter clashes with any sequence that starts with that letter (e.g. `g` vs `G I`).
    if (singleLetter && other.after === singleLetter) return otherId;
    if (binding.after && bindingIsSingleKey(other) && !other.shift && !other.after && normalizeKeyIdentity(other) === binding.after) {
      return otherId;
    }
  }
  return null;
}

export type ShortcutValidation =
  | { ok: true }
  | { ok: false; reason: "reserved" | "clash"; message: string; clashWith?: ShortcutId };

export function validateShortcutChange(
  targetId: ShortcutId,
  binding: ShortcutBinding,
  overrides: Partial<Record<ShortcutId, ShortcutBinding>> = activeOverrides,
  engine: { pause?: boolean } = {},
): ShortcutValidation {
  const reserved = reservedKeyReason(binding, targetId);
  if (reserved) return { ok: false, reason: "reserved", message: reserved };
  const clash = findShortcutClash(targetId, binding, overrides);
  if (clash) {
    return {
      ok: false,
      reason: "clash",
      clashWith: clash,
      message: `Already used by ${shortcutLabel(clash, engine)}. Change or reset it first.`,
    };
  }
  return { ok: true };
}

/** Parses stored shortcut overrides defensively, dropping unknown ids, malformed bindings, reserved keys and clashes. */
export function parseShortcutOverrides(raw: unknown): Partial<Record<ShortcutId, ShortcutBinding>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const known = new Set<string>(SHORTCUT_ORDER);
  const candidates: [ShortcutId, ShortcutBinding][] = [];
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!known.has(id) || !value || typeof value !== "object" || Array.isArray(value)) continue;
    const item = value as Record<string, unknown>;
    if (typeof item.key !== "string" || !item.key || item.key.length > 24) continue;
    if (!Array.isArray(item.keys) || item.keys.length === 0 || item.keys.length > 5) continue;
    if (!item.keys.every((k): k is string => typeof k === "string" && k.length > 0 && k.length <= 12)) continue;
    const binding: ShortcutBinding = {
      key: item.key,
      ...(typeof item.code === "string" && item.code.length <= 24 ? { code: item.code } : {}),
      ...(item.mod === true ? { mod: true } : {}),
      ...(item.only === "ctrl" || item.only === "meta" ? { only: item.only } : {}),
      ...(item.ctrl === true ? { ctrl: true } : {}),
      ...(item.alt === true ? { alt: true } : {}),
      ...(item.shift === true ? { shift: true } : {}),
      ...(typeof item.after === "string" && item.after.length === 1 ? { after: item.after } : {}),
      keys: [...item.keys],
      ...(typeof item.accelerator === "string" && item.accelerator.length <= 48 ? { accelerator: item.accelerator } : {}),
    };
    candidates.push([id as ShortcutId, binding]);
  }

  // Apply in order so an earlier override wins on duplicate chords, while swaps across two commands stay valid.
  const unreserved = candidates.filter(([id, binding]) => !reservedKeyReason(binding, id));
  const deduped: [ShortcutId, ShortcutBinding][] = [];
  for (const [id, binding] of unreserved) {
    const sig = normalizedChord(binding);
    const scope = SHORTCUTS[id].scope;
    const clashesEarlier = deduped.some(([prevId, prevBinding]) =>
      scopesOverlap(scope, SHORTCUTS[prevId].scope) && normalizedChord(prevBinding) === sig);
    if (!clashesEarlier) deduped.push([id, binding]);
  }
  const planned: Partial<Record<ShortcutId, ShortcutBinding>> = {};
  for (const [id, binding] of deduped) planned[id] = binding;

  const accepted: Partial<Record<ShortcutId, ShortcutBinding>> = {};
  for (const [id, binding] of deduped) {
    const effective: Partial<Record<ShortcutId, ShortcutBinding>> = { ...planned };
    delete effective[id];
    const clash = findShortcutClash(id, binding, effective);
    if (!clash) accepted[id] = binding;
    else delete planned[id];
  }
  return accepted;
}

/** Native menu accelerator map (`menuCommandId -> Tauri accelerator | null`) for syncing src-tauri/src/menu.rs. */
export function menuAccelerators(
  overrides: Partial<Record<ShortcutId, ShortcutBinding>> = activeOverrides,
): Record<string, string | null> {
  const result: Record<string, string | null> = {};
  for (const [menuId, shortcutId] of Object.entries(MENU_SHORTCUT_COMMANDS)) {
    result[menuId] = shortcutBinding(shortcutId, overrides).accelerator ?? null;
  }
  return result;
}
