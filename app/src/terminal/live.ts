// The app's terminals and machines, bound to the Rust core's commands and events.

import { machines, terminals } from "../ipc.ts";
import { createMachines } from "./machines.ts";
import { createSavedCommands } from "./savedCommands.ts";
import { createTerminalSessions } from "./sessions.ts";

export const terminalSessions = createTerminalSessions(terminals);
export const machineStore = createMachines(machines);
/** A machine's name, as the person typed it. */
export const machineHost = (machine: string) => machineStore.machine(machine)?.address.host ?? "that machine";
export const savedCommands = createSavedCommands(typeof localStorage === "undefined" ? null : localStorage);
