// A request tried in the person's own folder (`folderTryV1`): what its agents changed is in the project's folder, where
// the person's own dev server runs, until they take it out. The engine keeps the record on disk, so it's there after a
// restart too. Pure: Rust's checked answers in, words out.

export interface FolderTry {
  project: string;
  threads: string[];
  /** How many files are in the folder from the request. */
  files: number;
  /** Files the person changed, left as they are. */
  left: string[];
}

/** What the window knows of one project's try. */
export interface TryState {
  on?: FolderTry;
  busy?: "putting" | "takingOut";
  error?: string;
  /** Files the error is about. */
  files?: string[];
  /** After taking out: files where the person's own edits overlap, which still have the agents' lines. */
  stayed?: string[];
}

export type Tries = Record<string, TryState>;

const files = (count: number) => (count === 1 ? "1 file" : `${count} files`);

/** While it's in the folder. */
export function tryWords(tried: FolderTry): string {
  const inside = tried.files ? `${files(tried.files)} from this request ${tried.files === 1 ? "is" : "are"} in your folder.` : "Your folder already has everything from this request.";
  return tried.left.length ? `${inside} ${tried.left.length === 1 ? "One you changed stays as you have it." : `${tried.left.length} you changed stay as you have them.`}` : inside;
}

export const stayedWords = (stayed: readonly string[]): string =>
  `Taken out. You changed the same lines in ${files(stayed.length)}, so ${stayed.length === 1 ? "it stays" : "they stay"} as ${stayed.length === 1 ? "it is" : "they are"}.`;
