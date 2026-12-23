// Settings › Projects › Folders agents get (src-tauri/src/lane_folders.rs): which folders of a big project a new agent's
// copy holds. Typed one per line; the core checks that each is a folder in the project and answers them as it kept them.

/** The folders typed: one per line, without the slashes and dots people write around a path. */
export function typedFolders(text: string): string[] {
  const folders = text.split("\n").map((line) => line.trim().replace(/^(\.?\/)+/, "").replace(/\/+$/, "")).filter((line) => line && line !== ".");
  return [...new Set(folders)];
}

/** One project's folders in the core's answer; anything else reads as none (every folder). */
export function foldersOf(answer: unknown, project: string): string[] {
  const own = answer && typeof answer === "object" ? (answer as Record<string, unknown>)[project] : null;
  return Array.isArray(own) ? own.filter((folder): folder is string => typeof folder === "string") : [];
}
