// New request › From an issue (gap 1.5): the project's open GitHub issues (the person's first) through their own gh, or
// its GitLab issues through their glab, and
// a connected Linear account's issues when one is connected (Linear isn't offered otherwise). Picking one shows its
// words through the safe Markdown path; Use issue fills the request's words and keeps the issue for "Closes #N". The
// only write is GitHub's "Assign me", and only when the person ticks it; Linear is never written to.

import { Button, DIALOG, SCRIM, SHEET_TITLE, Select } from "@vixentio/ui";
import { CircleDot, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { connectedAccounts, isFailure, issues as issueCalls, type Project } from "../ipc.ts";
import { parseAccounts, type ConnectedAccount } from "../model/connectedAccounts.ts";
import {
  canAssign, issueLine, parseGitHubIssues, parseLinearIssues, updatedWords, type GitHubIssue, type GitHubIssues, type IssueRef, type LinearIssue,
} from "../model/issues.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { Markdown } from "./Markdown.tsx";

const row = "flex w-full items-center gap-2.5 rounded-row px-2.5 py-1.5 text-left text-[13px] hover:bg-hover aria-pressed:bg-selection";
const field = "flex h-9 min-w-0 flex-1 items-center gap-2 rounded-control border border-edge bg-surface-content px-2.5 text-fg-secondary focus-within:border-control";
const input = "min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-tertiary";
const tab = "h-7 rounded-control px-2.5 text-xs text-fg-secondary hover:bg-hover hover:text-fg aria-selected:bg-selection aria-selected:text-fg";

type Source = "github" | "linear";
const linearRef = ({ key, title, workspace }: LinearIssue): IssueRef => ({ source: "linear", key, title, ...(workspace ? { workspace } : {}) });
type Picked = { ref: IssueRef; body: string; labels: string[] };

/** What a GitHub read failed with, in the window's words (Rust's fixed sentences). */
function failureWords(error: unknown): string {
  // On another host Rust names it, and what to run.
  if (isFailure(error) && error.reason === "ghSignedOut" && !error.message.includes("--hostname")) return "Sign in to GitHub with gh (gh auth login in Terminal) to list this project’s issues.";
  return isFailure(error) ? error.message : "Couldn’t read this project’s issues.";
}

const matches = (query: string, words: string) => !query.trim() || words.toLowerCase().includes(query.trim().toLowerCase());

export function IssueSheet({ project, signedIn, choose, close, now = Date.now() }: {
  project: Project;
  /** Signed in to Vixentio: connected accounts (Linear) can be read. */
  signedIn: boolean;
  choose: (picked: { ref: IssueRef; body: string; assign: boolean }) => void;
  close: () => void;
  now?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const [source, setSource] = useState<Source>("github");
  const [query, setQuery] = useState("");
  const [github, setGitHub] = useState<{ loading: boolean; list: GitHubIssues | null; error: string | null }>({ loading: true, list: null, error: null });
  const [linearAccounts, setLinearAccounts] = useState<ConnectedAccount[]>([]);
  const [linearAccount, setLinearAccount] = useState<string>("");
  const [linear, setLinear] = useState<{ loading: boolean; list: LinearIssue[] | null; error: string | null }>({ loading: false, list: null, error: null });
  const [picked, setPicked] = useState<Picked | null>(null);
  const [assign, setAssign] = useState(false);

  useEffect(() => {
    let active = true;
    issueCalls.github(project.id).then((answer) => {
      const list = parseGitHubIssues(answer);
      if (active) setGitHub({ loading: false, list, error: list ? null : "This project’s issues weren’t readable." });
    }, (error) => { if (active) setGitHub({ loading: false, list: null, error: failureWords(error) }); });
    return () => { active = false; };
  }, [project.id]);

  // Linear only when signed in and a Linear account is connected and active.
  useEffect(() => {
    if (!signedIn) return;
    let active = true;
    connectedAccounts.list().then((answer) => {
      const linearOnes = (parseAccounts(answer) ?? []).filter((account) => account.toolkit === "linear" && account.state === "active");
      if (!active) return;
      setLinearAccounts(linearOnes);
      setLinearAccount((current) => current || linearOnes[0]?.id || "");
    }, () => { /* No accounts to read: Linear isn't offered. */ });
    return () => { active = false; };
  }, [signedIn]);

  useEffect(() => {
    if (source !== "linear" || !linearAccount) return;
    let active = true;
    setLinear({ loading: true, list: null, error: null });
    issueCalls.linear(linearAccount).then((answer) => {
      const list = parseLinearIssues(answer);
      if (active) setLinear({ loading: false, list, error: list ? null : "Linear’s issues weren’t readable." });
    }, (error) => { if (active) setLinear({ loading: false, list: null, error: isFailure(error) ? error.message : "Couldn’t read Linear’s issues." }); });
    return () => { active = false; };
  }, [source, linearAccount]);

  const offerLinear = linearAccounts.length > 0;
  const groups = useMemo(() => {
    const list = github.list;
    if (!list) return [];
    const keep = (issue: GitHubIssue) => matches(query, `#${issue.number} ${issue.title} ${issue.labels.join(" ")}`);
    return [
      { title: "Assigned to you", issues: list.assigned.filter(keep) },
      { title: "Open in this project", issues: list.open.filter(keep) },
    ].filter((group) => group.issues.length);
  }, [github.list, query]);
  const linearShown = (linear.list ?? []).filter((issue) => matches(query, `${issue.key ?? ""} ${issue.title}`));

  const projectRef = (issue: GitHubIssue): IssueRef => ({ source: github.list!.gitlab ? "gitlab" : "github", number: issue.number, title: issue.title, repo: github.list!.repo });
  const pickGitHub = (issue: GitHubIssue) => setPicked({
    ref: projectRef(issue), body: issue.body, labels: issue.labels,
  });
  const pickLinear = (issue: LinearIssue) => setPicked({ ref: linearRef(issue), body: issue.body, labels: [] });
  const isPicked = (ref: IssueRef) => !!picked && issueLine(picked.ref) === issueLine(ref) && picked.ref.source === ref.source;

  const status = source === "github"
    ? github.loading ? "Reading this project’s issues…" : github.error ?? (!groups.length ? (query.trim() ? "No issues match." : "No open issues in this project.") : null)
    : linear.loading ? "Reading Linear’s issues…" : linear.error ?? (!linearShown.length ? (query.trim() ? "No issues match." : "No open issues in this Linear account.") : null);

  return (
    <div className={`fixed inset-0 z-50 grid place-items-center ${SCRIM}`} onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div ref={box} className={`${DIALOG} max-h-[90vh] w-[620px]! max-w-[calc(100vw-48px)]! overflow-y-auto`} role="dialog" aria-modal="true" aria-labelledby="issue-title"
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } else trap(e); }}>
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="issue-title" className={`${SHEET_TITLE} truncate`}>From an issue <span className="text-fg-secondary">· {project.name}</span></h2>
          <Button variant="plain" aria-label="Close" onClick={close}><X size={15} /></Button>
        </div>
        <div className="mb-3 flex items-center gap-1.5">
          <div role="tablist" aria-label="Where the issues come from" className="flex items-center gap-1">
            <button type="button" role="tab" aria-selected={source === "github"} className={tab} onClick={() => { setSource("github"); setPicked(null); }}>{github.list?.gitlab ? "GitLab" : "GitHub"}</button>
            {offerLinear && <button type="button" role="tab" aria-selected={source === "linear"} className={tab} onClick={() => { setSource("linear"); setPicked(null); }}>Linear</button>}
          </div>
          {source === "github" && github.list && <code className="ml-auto truncate text-xs text-fg-tertiary">{github.list.repo}</code>}
          {source === "linear" && linearAccounts.length > 1 && (
            <span className="ml-auto">
              <Select label="Linear account" value={linearAccount} width="w-56" onChange={(id) => { setLinearAccount(id); setPicked(null); }}
                options={linearAccounts.map((account, index) => ({ value: account.id, label: account.label ?? `Linear account ${index + 1}` }))} />
            </span>
          )}
        </div>
        <label className={field}>
          <Search size={14} /><input autoFocus aria-label="Search issues" placeholder="Search by title, number or label" className={input}
            value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="mt-1 h-56 overflow-y-auto" role="group" aria-label="Issues">
          {source === "github" && groups.map((group) => (
            <section key={group.title} aria-label={group.title}>
              <h3 className="px-2.5 pt-2.5 pb-1 text-xs text-fg-tertiary">{group.title}</h3>
              {group.issues.map((issue) => {
                const ref = projectRef(issue);
                const when = updatedWords(issue.updatedAt, now);
                return (
                  <button key={issue.number} type="button" className={row} aria-pressed={isPicked(ref)} onClick={() => pickGitHub(issue)}>
                    <CircleDot size={14} aria-hidden className="shrink-0 text-success" />
                    <span className="shrink-0 font-mono text-xs text-fg-tertiary">#{issue.number}</span>
                    <span className="min-w-0 flex-1 truncate text-fg">{issue.title}</span>
                    {issue.labels.slice(0, 2).map((label) => <span key={label} className="hidden shrink-0 rounded-row border border-hairline px-1.5 text-[11px] text-fg-secondary min-[700px]:inline">{label}</span>)}
                    {when && <span className="shrink-0 text-xs text-fg-tertiary">{when}</span>}
                  </button>
                );
              })}
            </section>
          ))}
          {source === "linear" && linearShown.map((issue, index) => {
            const ref = linearRef(issue);
            return (
              <button key={`${issue.key ?? ""}${issue.title}${index}`} type="button" className={row} aria-pressed={isPicked(ref)} onClick={() => pickLinear(issue)}>
                <CircleDot size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
                {issue.key && <span className="shrink-0 font-mono text-xs text-fg-tertiary">{issue.key}</span>}
                <span className="min-w-0 flex-1 truncate text-fg">{issue.title}</span>
              </button>
            );
          })}
          {status && <p role="status" className="p-3 text-xs text-fg-secondary">{status}</p>}
          {source === "github" && github.list?.more && !query.trim() && (
            <p className="px-2.5 pb-2 text-xs text-fg-tertiary">Showing the newest issues. Search to narrow them down.</p>
          )}
        </div>
        <div className="mt-3 border-t border-hairline pt-3">
          {picked ? (
            <>
              <h3 className="text-[13px] font-medium text-fg"><span className="font-mono text-fg-tertiary">{picked.ref.source !== "linear" ? `#${picked.ref.number}` : picked.ref.key ?? ""}</span> {picked.ref.title}</h3>
              <div className="mt-1.5 max-h-40 overflow-y-auto rounded-row border border-hairline bg-surface-content px-3 py-2 text-[13px] text-fg-secondary">
                {picked.body ? <Markdown text={picked.body} /> : <p className="text-fg-tertiary">No description.</p>}
              </div>
            </>
          ) : <p className="text-xs text-fg-tertiary">Choose an issue to read it here. Its title and description become the request’s words, which you can edit before you send.</p>}
          <div className="mt-3 flex items-center gap-3">
            {picked && canAssign(github.list, picked.ref) && (
              <label className="flex items-center gap-2 text-xs text-fg-secondary">
                <input type="checkbox" checked={assign} onChange={(e) => setAssign(e.target.checked)} className="size-3.5 shrink-0 accent-fg" />
                Assign me on GitHub when the request starts
              </label>
            )}
            <Button variant="primary" className="ml-auto" disabled={!picked} onClick={() => picked && choose({ ref: picked.ref, body: picked.body, assign: assign && canAssign(github.list, picked.ref) })}>
              Use issue
            </Button>
          </div>
          {source === "linear" && <p className="mt-2 text-xs text-fg-tertiary">Read through your connected Linear account. Starting a request changes nothing in Linear.</p>}
        </div>
      </div>
    </div>
  );
}
