// Commands the person saved to run in a terminal of a project's own folder: from the strip's + menu, the palette or the
// sheet (ui/SavedCommands.tsx). Kept on this computer and written only by that sheet: an agent, a bot, a project's files
// or a teammate can't add, change or run one. What runs is the text as it's shown, typed into the person's own shell.

export interface SavedCommand {
  id: string;
  name: string;
  command: string;
  /** The one project it's for, or null: every project. */
  project: string | null;
}

export const COMMANDS_KEY = "savedCommands";
export const COMMAND_LIMITS = { list: 50, name: 60, command: 1_000 } as const;

/** One line with nothing unseen in it: a break would run half of it, and a hidden character would show another command. */
const plain = (value: unknown, limit: number): string | null => {
  const text = typeof value === "string" ? value.trim() : "";
  return text && text.length <= limit && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text) ? text : null;
};

/** What keeps it from being saved, in the words the form shows; null when it can be. */
export function commandProblem(name: string, command: string): string | null {
  if (!plain(name, COMMAND_LIMITS.name)) return name.trim() ? "Use a shorter, plain name." : "Give it a name.";
  if (plain(command, COMMAND_LIMITS.command)) return null;
  return !command.trim() ? "Write the command." : /[\r\n]/.test(command) ? "A saved command is one line." : command.trim().length > COMMAND_LIMITS.command ? "The command is too long." : "The command has characters that don’t show.";
}

export function parseCommands(raw: string | null): SavedCommand[] {
  let list: unknown;
  try { list = JSON.parse(raw ?? "[]"); } catch { return []; }
  const seen = new Set<string>();
  return (Array.isArray(list) ? list : []).slice(0, COMMAND_LIMITS.list).flatMap((value): SavedCommand[] => {
    const item = value as Partial<Record<keyof SavedCommand, unknown>> | null;
    const id = typeof item?.id === "string" && /^[\w-]{1,64}$/.test(item.id) && !seen.has(item.id) ? item.id : null;
    const name = plain(item?.name, COMMAND_LIMITS.name);
    const command = plain(item?.command, COMMAND_LIMITS.command);
    if (!id || !name || !command) return [];
    seen.add(id);
    return [{ id, name, command, project: typeof item?.project === "string" ? item.project : null }];
  });
}

/** The commands a project's terminal offers, its own first. */
export const commandsFor = (list: readonly SavedCommand[], project: string | null): SavedCommand[] =>
  project === null ? [] : [...list.filter((one) => one.project === project), ...list.filter((one) => one.project === null)];

export function createSavedCommands(storage: Pick<Storage, "getItem" | "setItem"> | null, newId: () => string = () => crypto.randomUUID()) {
  const read = () => { try { return storage?.getItem(COMMANDS_KEY) ?? null; } catch { return null; } };
  let list = parseCommands(read());
  let open = false;
  let version = 0;
  const listeners = new Set<() => void>();
  const changed = () => { version += 1; for (const listener of listeners) listener(); };
  const keep = (next: SavedCommand[]) => {
    list = next;
    try { storage?.setItem(COMMANDS_KEY, JSON.stringify(next)); } catch { /* Kept for this session. */ }
    changed();
  };
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => void listeners.delete(listener); },
    version: () => version,
    list: () => list,
    open: () => open,
    show(on: boolean) { if (on !== open) { open = on; changed(); } },
    /** Adds one, or changes the one with this id. False when it can't be saved. */
    save(input: Omit<SavedCommand, "id"> & { id?: string }): boolean {
      if (commandProblem(input.name, input.command)) return false;
      const one = { id: input.id ?? newId(), name: input.name.trim(), command: input.command.trim(), project: input.project };
      if (list.some((each) => each.id === one.id)) keep(list.map((each) => (each.id === one.id ? one : each)));
      else if (list.length >= COMMAND_LIMITS.list) return false;
      else keep([...list, one]);
      return true;
    },
    remove(id: string) { keep(list.filter((one) => one.id !== id)); },
    /** A project's data was deleted: the commands that were only for it go. */
    forgetProject(project: string) { if (list.some((one) => one.project === project)) keep(list.filter((one) => one.project !== project)); },
  };
}
