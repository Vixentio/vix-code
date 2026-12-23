// A request whose files the cloud can't open yet: the server keeps its queued agents queued and its coordinator waiting
// with `cloud_files_unavailable`, until a cloud host reads files (`workFilesV1`). `work_waiting` (src-tauri) reads both.

export const FILES_REASON = "cloud_files_unavailable";

/** Vix Code can't take a file off a request, and a computer that can't read them is refused too: it's sent again. */
export const FILES_HELD = {
  title: "This request has files the cloud can’t open yet.",
  detail: "Send it again without them, and write what the agent needs from them.",
} as const;
/** One row of Needs you: the request's title is above it. */
export const FILES_HELD_ROW = "Files the cloud can’t open yet. Send it again without them.";
export const FILES_HELD_LINE = `${FILES_HELD.title} ${FILES_HELD.detail}`;

const row = (value: unknown) => (value && typeof value === "object" ? value : {}) as Record<string, unknown>;

/** The agents (lowercase ids) held for their files, and whether the coordinator is. */
export function heldForFiles(answer: unknown): { agents: string[]; coordinator: boolean } {
  const { agents, coordinator } = row(answer);
  return {
    agents: (Array.isArray(agents) ? agents : []).map(row)
      .flatMap(({ agent, reason }) => reason === FILES_REASON && typeof agent === "string" ? [agent.toLowerCase()] : []),
    coordinator: coordinator === FILES_REASON,
  };
}
