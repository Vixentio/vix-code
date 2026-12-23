// Bitbucket and Azure DevOps (`pushOnlyPublishV1`): Publish pushes the branch with the person's own git, and they open the
// pull request on the site's own page. Vix Code has no way to see one there, so nothing here says there is one. Pure.
import type { Publication, PullRequest } from "./publication.ts";

export type PushOnlyHost = "bitbucket" | "azureDevOps";

export const pushOnlyHost = (value: unknown): PushOnlyHost | null => (value === "bitbucket" || value === "azureDevOps" ? value : null);
export const siteName = (host: PushOnlyHost): string => (host === "bitbucket" ? "Bitbucket" : "Azure DevOps");

/** A published change without a pull request Vix Code can see: its branch, and the site's page for opening one. */
export interface PushedBranch extends Omit<PullRequest, "number"> {
  /** The branch the change is for. */
  base: string;
}

/** The site a pushed branch is on. Its page is the engine's; Rust checks it again before it opens (publish.rs). */
export const siteOf = (pushed: Pick<PushedBranch, "url">): string => siteName(pushed.url.startsWith("https://bitbucket.org/") ? "bitbucket" : "azureDevOps");

/** What Publish made of the request, on any host: a pull request, or a branch the person opens one from. */
export const delivered = (publication: Publication | undefined): PullRequest | PushedBranch | undefined => publication?.pullRequest ?? publication?.pushed;

/** `thread.publish`'s answer. */
export function publishedAs(answer: PullRequest & { newPullRequest?: { url: string; base: string } }): Pick<Publication, "pullRequest" | "pushed"> {
  const { newPullRequest, number: _none, ...rest } = answer;
  return newPullRequest ? { pushed: { ...rest, url: newPullRequest.url, base: newPullRequest.base } } : { pullRequest: answer };
}
