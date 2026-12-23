// The machines the person reaches over SSH, and the ports of theirs that are open here, as the window shows them. Pure:
// the IPC is a port, so it's tested without Tauri. The core decides everything that matters (whether an address may be
// used, what ssh is run with, who may use an open port: src-tauri/src/machine.rs, machine_ports.rs).

/** How a machine is reached: what the person types after `ssh`, and the folder a terminal starts in there. */
export interface MachineAddress {
  host: string;
  user?: string | null;
  port?: number | null;
  folder?: string | null;
}

export interface Machine {
  id: string;
  address: MachineAddress;
}

export interface MachinePort {
  list(): Promise<Machine[]>;
  add(address: MachineAddress): Promise<Machine[]>;
  /** Gives it another address. What is open on it stays on the one it started with until it reconnects. */
  edit(machine: string, address: MachineAddress): Promise<Machine[]>;
  /** Takes it off the list and closes its terminals and ports. */
  remove(machine: string): Promise<Machine[]>;
  /** The machine's ports a terminal page has open. */
  ports(page: string): Promise<{ port: number }[]>;
  /** Opens one, or brings the window it has forward. */
  openPort(page: string, port: number): Promise<{ port: number }[]>;
  closePort(page: string, port: number): Promise<{ port: number }[]>;
}

/** The form's fields, as typed. */
export interface MachineForm {
  host: string;
  user: string;
  port: string;
  folder: string;
}

/** A saved address as the form shows it, to change. */
export const formOf = ({ host, user, port, folder }: MachineAddress): MachineForm =>
  ({ host, user: user ?? "", port: port ? String(port) : "", folder: folder ?? "" });

/** What a terminal says while its machine has an address other than the one it started with; null when it hasn't, or
 *  when only the folder changed (the connection is the same). */
export function movedWords(started: MachineAddress | undefined, saved: MachineAddress | undefined): string | null {
  if (!started || !saved || machineAddress(started) === machineAddress(saved)) return null;
  return `The machine is now ${machineAddress(saved)}. This terminal and its ports stay on ${machineAddress(started)} until Reconnect.`;
}

/** "sam@build-box:2222": the address as people write it. */
export function machineAddress({ host, user, port }: MachineAddress): string {
  return `${user ? `${user}@` : ""}${port && host.includes(":") ? `[${host}]` : host}${port ? `:${port}` : ""}`;
}

/** A port as typed: a whole number from 1 to 65535, or null. */
export function portOf(text: string): number | null {
  const digits = text.trim();
  if (!/^\d{1,5}$/.test(digits)) return null;
  const port = Number(digits);
  return port >= 1 && port <= 65535 ? port : null;
}

const PORT_WORDS = "The port has to be a number from 1 to 65535.";

/** What the form asks the core for; the core checks the rest and says what's wrong. */
export function addressOf(form: MachineForm): MachineAddress | { error: string } {
  const [host, user, folder] = [form.host.trim(), form.user.trim(), form.folder.trim()];
  if (!host) return { error: "Enter the name you use after ssh." };
  const port = form.port.trim() ? portOf(form.port) : null;
  if (form.port.trim() && port === null) return { error: PORT_WORDS };
  return { host, ...(user ? { user } : {}), ...(port ? { port } : {}), ...(folder ? { folder } : {}) };
}

const words = (error: unknown) => {
  const message = error && typeof error === "object" ? (error as { message?: unknown }).message : null;
  return typeof (error as { reason?: unknown } | null)?.reason === "string" && typeof message === "string" ? message : "That didn’t work. Try again.";
};

export function createMachines(port: MachinePort) {
  let list: readonly Machine[] = [];
  let loaded: Promise<void> | null = null;
  let sheet = false;
  let busy = false;
  let error: string | null = null;
  const ports = new Map<string, readonly number[]>();
  /** The port each page is opening now. */
  const opening = new Map<string, number>();
  let version = 0;
  const listeners = new Set<() => void>();
  const notify = () => {
    version += 1;
    for (const listener of listeners) listener();
  };
  /** One change of the list at a time; its failure is said in the sheet. */
  async function change(work: () => Promise<Machine[]>): Promise<boolean> {
    if (busy) return false;
    busy = true;
    error = null;
    notify();
    try {
      list = await work();
      return true;
    } catch (failure) {
      error = words(failure);
      return false;
    } finally {
      busy = false;
      notify();
    }
  }
  /** What the form says, once it can be asked for. */
  async function save(form: MachineForm, work: (address: MachineAddress) => Promise<Machine[]>): Promise<boolean> {
    const address = addressOf(form);
    if (!("error" in address)) return change(() => work(address));
    error = address.error;
    notify();
    return false;
  }
  const take = (page: string, open: { port: number }[]) => {
    ports.set(page, open.map((item) => item.port));
    notify();
  };

  return {
    version: () => version,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    list: () => list,
    machine: (id: string | undefined) => list.find((item) => item.id === id),
    /** The sheet: whether it's open, and what it says. */
    sheet: () => ({ open: sheet, busy, error }),
    /** Reads the list; once (again after a failure). */
    load(): Promise<void> {
      loaded ??= port.list().then((read) => { list = read; notify(); }).catch(() => { loaded = null; });
      return loaded;
    },
    show(open: boolean) {
      sheet = open;
      error = null;
      notify();
    },
    say(message: string | null) {
      error = message;
      notify();
    },
    add: (form: MachineForm) => save(form, port.add),
    /** Gives a saved machine the form's address. */
    edit: (id: string, form: MachineForm) => save(form, (address) => port.edit(id, address)),
    remove: (id: string) => change(() => port.remove(id)),
    ports: (page: string) => ports.get(page) ?? [],
    opening: (page: string) => opening.get(page) ?? null,
    async refreshPorts(page: string) {
      try {
        take(page, await port.ports(page));
      } catch {
        // Kept as it was; the next read settles it.
      }
    },
    /** Opens a port of the page's machine in the built-in browser; the sentence to show when it didn't. */
    async openPort(page: string, text: string): Promise<string | null> {
      const number = portOf(text);
      if (number === null) return PORT_WORDS;
      if (opening.has(page)) return null;
      opening.set(page, number);
      notify();
      try {
        take(page, await port.openPort(page, number));
        return null;
      } catch (failure) {
        return words(failure);
      } finally {
        opening.delete(page);
        notify();
      }
    },
    async closePort(page: string, number: number): Promise<string | null> {
      try {
        take(page, await port.closePort(page, number));
        return null;
      } catch (failure) {
        return words(failure);
      }
    },
  };
}
