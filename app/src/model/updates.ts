// Updates (src-tauri/src/updater.rs): what Settings › General says about them. Pure: the core decides everything; this
// only turns its status into words. Versions are this build's and the update the core verified, nothing else.

export type UpdatePhase = "notConfigured" | "notChecked" | "checking" | "upToDate" | "ready" | "failed";

/** What a chosen restart waits for (`Waiting` in updater.rs). */
export type UpdateWait = "hosting" | "agents" | "files" | "quitQuestion";

export interface UpdateStatus {
  installed: string;
  phase: UpdatePhase;
  available: string | null;
  /** The person chose Restart to update: now, or once what it waits for is over. */
  restartWhenIdle: boolean;
  waitingFor: UpdateWait | null;
}

export interface UpdateWords {
  line: string;
  /** The sidebar's few words for a restart that was chosen. */
  short?: string;
  canCheck: boolean;
  canRestart: boolean;
}

const PHASES: readonly UpdatePhase[] = ["notConfigured", "notChecked", "checking", "upToDate", "ready", "failed"];

/** The core's answer, or null when it isn't one (an older core, or the preview without the command). */
export function updateStatus(value: unknown): UpdateStatus | null {
  if (!value || typeof value !== "object") return null;
  const status = value as Record<string, unknown>;
  if (typeof status.installed !== "string" || !PHASES.includes(status.phase as UpdatePhase)) return null;
  return {
    installed: status.installed,
    phase: status.phase as UpdatePhase,
    available: typeof status.available === "string" ? status.available : null,
    restartWhenIdle: status.restartWhenIdle === true,
    waitingFor: Object.hasOwn(WAITS, String(status.waitingFor)) ? status.waitingFor as UpdateWait : null,
  };
}

const WAITS: Record<UpdateWait, { line: string; short: string }> = {
  hosting: { line: "Vix Code restarts when your teammate’s request on this computer is done.", short: "Waiting for a teammate" },
  agents: { line: "Vix Code restarts when the agents at work are done.", short: "Waiting for agents" },
  files: { line: "Vix Code restarts when the file you edited is saved, or closed without saving.", short: "Save your edited file" },
  quitQuestion: { line: "Vix Code restarts when you answer its question about quitting.", short: "Waiting for your answer" },
};

export function updateWords(status: UpdateStatus): UpdateWords {
  const configured = status.phase !== "notConfigured";
  switch (status.phase) {
    case "notConfigured":
      return { line: "Updates aren’t set up in this build.", canCheck: false, canRestart: false };
    case "notChecked":
      return { line: "Vix Code checks for updates by itself every few hours.", canCheck: true, canRestart: false };
    case "checking":
      return { line: "Checking", canCheck: false, canRestart: false };
    case "upToDate":
      return { line: "Up to date", canCheck: true, canRestart: false };
    case "failed":
      return { line: "Couldn’t check. Vix Code will try again.", canCheck: true, canRestart: false };
    case "ready": {
      const version = status.available ? `Version ${status.available}` : "An update";
      if (status.restartWhenIdle) {
        const wait = status.waitingFor ? WAITS[status.waitingFor] : { line: "Vix Code is restarting.", short: "Restarting" };
        return { line: `${version} is ready. ${wait.line}`, short: wait.short, canCheck: false, canRestart: false };
      }
      return { line: `${version} is ready. Restart to update.`, canCheck: false, canRestart: configured };
    }
  }
}
