// Start a request from an issue (gap 1.5). GitHub issues come from the person's own `gh` in Rust (issues.rs), and a
// GitLab project's from their `glab`: the project's open issues, theirs first. Linear issues come from a connected Linear account through Vixentio's
// connectors, read-only (connectors.rs `linear_issues`); Linear is offered only when such an account is connected.
// Picking one fills the request's words (its title, then its body, bounded) and suggests the branch name Publish
// derives from them; a GitHub issue's pull request then says "Closes #N". Pure: answers in, rows and words out.

/** The issue a request started from, kept on the request for its pull request's "Closes #N". */
export type IssueRef =
  | { source: "github" | "gitlab"; number: number; title: string; repo: string }
  // `workspace` is the name in Linear's addresses, read off the issue's own; absent for issues picked before it was kept.
  | { source: "linear"; key: string | null; title: string; workspace?: string };

export interface GitHubIssue {
  number: number;
  title: string;
  body: string;
  truncated: boolean;
  labels: string[];
  updatedAt: string | null;
}

export interface GitHubIssues {
  repo: string;
  assigned: GitHubIssue[];
  open: GitHubIssue[];
  more: boolean;
  /** The project is on GitLab: the same list, through glab. */
  gitlab: boolean;
}

export interface LinearIssue {
  /** Linear's identifier (`ENG-12`) when the title starts with one. */
  key: string | null;
  title: string;
  body: string;
  workspace?: string;
}

/** What New request's text gets from an issue: at most this much of its body. */
export const BODY_CHARS = 6_000;

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);
/** `owner/name`, or `host/owner/name` on a company's own GitHub. */
const REPO = /^(?:[a-z0-9][a-z0-9.-]{0,251}\.[a-z][a-z0-9-]*\/)?[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;

/** `host/group/project` on GitLab, with any groups between. */
const GITLAB_REPO = /^[a-z0-9][a-z0-9.-]{0,251}\.[a-z][a-z0-9-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}){2,21}$/;

/** One line: control characters out, whitespace collapsed, bounded. */
function line(value: unknown, most: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  return text ? Array.from(text).slice(0, most).join("") : null;
}

/** Markdown text kept as text: newlines and tabs stay, other control characters go, bounded. */
function block(value: unknown, most: number): string {
  if (typeof value !== "string") return "";
  return Array.from(value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim()).slice(0, most).join("");
}

function gitHubIssue(value: unknown): GitHubIssue | null {
  if (!isRow(value)) return null;
  const number = typeof value.number === "number" && Number.isSafeInteger(value.number) && value.number > 0 ? value.number : null;
  const title = line(value.title, 256);
  if (number === null || !title) return null;
  return {
    number, title,
    body: block(value.body, 8_000),
    truncated: value.truncated === true,
    labels: (Array.isArray(value.labels) ? value.labels : []).map((label) => line(label, 50)).filter((label): label is string => !!label).slice(0, 6),
    updatedAt: typeof value.updatedAt === "string" && !Number.isNaN(Date.parse(value.updatedAt)) ? value.updatedAt : null,
  };
}

/** Rust's `project_issues` answer, checked again; null when it isn't one. */
export function parseGitHubIssues(answer: unknown): GitHubIssues | null {
  if (!isRow(answer) || typeof answer.repo !== "string" || !(answer.gitlab === true ? GITLAB_REPO : REPO).test(answer.repo)) return null;
  const list = (value: unknown) => {
    const issues: GitHubIssue[] = [];
    for (const issue of (Array.isArray(value) ? value : []).map(gitHubIssue)) {
      if (issue && !issues.some((kept) => kept.number === issue.number) && issues.length < 50) issues.push(issue);
    }
    return issues;
  };
  const assigned = list(answer.assigned);
  const open = list(answer.open).filter((issue) => !assigned.some((mine) => mine.number === issue.number));
  return { repo: answer.repo, assigned, open, more: answer.more === true, gitlab: answer.gitlab === true };
}

/** "Assign me" is offered only for a GitHub issue that isn't already the person's (`gh`'s assigned list says so). */
export function canAssign(list: GitHubIssues | null, ref: IssueRef): boolean {
  return ref.source === "github" && !(list?.assigned.some((issue) => issue.number === ref.number) ?? false);
}

const LINEAR_KEY = /^([A-Z][A-Z0-9]{0,9}-\d{1,7})\b[\s:–-]*/;

/** A workspace's name as Linear's addresses have it. */
export const isWorkspace = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);

/** The workspace in the address of this very issue (`https://linear.app/acme/issue/ENG-12/title`), or null. */
function workspaceOf(url: unknown, key: string | undefined): string | null {
  const [, workspace, named] = (typeof url === "string" && /^https:\/\/linear\.app\/([^/]+)\/issue\/([^/?#]+)/.exec(url)) || [];
  return key && named === key && isWorkspace(workspace) ? workspace : null;
}

/** A Linear read's items (connectors.rs's closed item shape: `title`, `text`, `url`); the key split off the title. */
export function parseLinearIssues(answer: unknown): LinearIssue[] | null {
  if (!isRow(answer) || !Array.isArray(answer.items)) return null;
  const issues: LinearIssue[] = [];
  for (const item of answer.items) {
    if (!isRow(item)) continue;
    const full = line(item.title, 256);
    if (!full) continue;
    const match = LINEAR_KEY.exec(full);
    const title = match ? full.slice(match[0].length).trim() || full : full;
    const workspace = workspaceOf(item.url, match?.[1]);
    issues.push({ key: match?.[1] ?? null, title, body: block(item.text, 8_000), ...(workspace ? { workspace } : {}) });
    if (issues.length === 50) break;
  }
  return issues;
}

/** The issue's line as the request's first words: "#12 Login redirect loops", "ENG-12 Login redirect loops". */
export function issueLine(issue: IssueRef): string {
  return issue.source !== "linear" ? `#${issue.number} ${issue.title}` : issue.key ? `${issue.key} ${issue.title}` : issue.title;
}

/** New request's words from an issue: its line, then its body, bounded. Plain text the person edits before Send. */
export function issueRequestText(ref: IssueRef, body: string): string {
  const text = block(body, BODY_CHARS);
  const cut = Array.from(block(body, BODY_CHARS + 1)).length > BODY_CHARS;
  return [issueLine(ref), text ? `${text}${cut ? "\n…" : ""}` : ""].filter(Boolean).join("\n\n");
}

/**
 * The branch Publish names from the request's first words, as the engine does (`PublishText.branchName`: lower-case
 * letters and digits, other runs a dash, at most 32 characters, then the lane's short id): "vixentio/12-login-redirect".
 */
export const suggestedBranch = (ref: IssueRef): string => branchFor(issueLine(ref));

/** The same for a request's name, which leads its words (request.ts `namedInstruction`). */
export function branchFor(words: string): string {
  let slug = "";
  for (const char of words.toLowerCase()) {
    if (/[a-z0-9]/.test(char)) slug += char;
    else if (slug && !slug.endsWith("-")) slug += "-";
    if (slug.length >= 32) break;
  }
  slug = slug.replace(/^-+|-+$/g, "");
  return `vixentio/${slug || "task"}`;
}

/** The line of a pull or merge request that closes an issue of the same repository on merge; none for Linear. */
export function closesLine(ref: IssueRef | undefined): string | null {
  return ref && ref.source !== "linear" ? `Closes #${ref.number}` : null;
}

/** A body with the closing line once at its end (never twice, never for a body that already closes the issue). */
export function withCloses(body: string, ref: IssueRef | undefined): string {
  const closing = closesLine(ref);
  if (!closing || !ref || ref.source === "linear") return body;
  if (new RegExp(`\\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\\s+#${ref.number}\\b`, "i").test(body)) return body;
  return [body.trimEnd(), closing].filter(Boolean).join("\n\n");
}

/** A saved request's issue, checked field by field; undefined when it isn't one. */
export function parseIssueRef(value: unknown): IssueRef | undefined {
  if (!isRow(value)) return undefined;
  const title = line(value.title, 256);
  if (!title) return undefined;
  if ((value.source === "github" || value.source === "gitlab") && typeof value.number === "number" && Number.isSafeInteger(value.number) && value.number > 0
    && typeof value.repo === "string" && (value.source === "gitlab" ? GITLAB_REPO : REPO).test(value.repo)) {
    return { source: value.source, number: value.number, title, repo: value.repo };
  }
  if (value.source === "linear") {
    const key = typeof value.key === "string" && /^[A-Z][A-Z0-9]{0,9}-\d{1,7}$/.test(value.key) ? value.key : null;
    return { source: "linear", key, title, ...(key && isWorkspace(value.workspace) ? { workspace: value.workspace } : {}) };
  }
  return undefined;
}

/** "2 h ago", "3 days ago": when an issue last changed, for its row. */
export function updatedWords(at: string | null, now: number): string | null {
  if (!at) return null;
  const ms = now - Date.parse(at);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return minutes <= 1 ? "just now" : `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}
