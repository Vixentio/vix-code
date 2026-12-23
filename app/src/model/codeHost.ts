// Pull request links on github.com and on a company's own GitHub Enterprise host. Mirrors Rust's strict form
// (`pull_request_url` in publish.rs, `is_host` in forge.rs): a link is offered only in this form, and Rust still takes
// one only on github.com or on a host the origin of a project here is on.

export interface PullPlace {
  host: string;
  /** `owner/name`. */
  repository: string;
  number: number;
}

const GITHUB = "github.com";
const LINK = /^https:\/\/([^/]+)\/([A-Za-z\d_-]{1,39})\/([A-Za-z\d._-]{1,100})\/pull\/([1-9]\d*)$/;
const LABEL = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/;
/** This computer, by any name it has. */
const HERE = /(?:^|\.)(?:localhost|local|localdomain|docker\.internal)$/;

export function isHost(host: string): boolean {
  const labels = host.split(".");
  return host.length <= 253 && labels.length > 1 && labels.every((label) => LABEL.test(label)) && /^[a-z]/.test(labels.at(-1)!) && !HERE.test(host);
}

/** The place a pull request link names, or null for anything else. */
export function pullPlace(url: unknown): PullPlace | null {
  const [, host = "", owner = "", name = "", digits] = (typeof url === "string" && LINK.exec(url)) || [];
  const number = Number(digits);
  if (!isHost(host) || name === "." || name === ".." || !Number.isSafeInteger(number)) return null;
  if (host === GITHUB && owner.includes("_")) return null;
  return { host, repository: `${owner}/${name}`, number };
}

/** What the window calls the host of a link: GitHub, or a company's own host by its name. */
export function hostName(url: string): string {
  const host = /^https:\/\/([^/]+)\//.exec(url)?.[1] ?? GITHUB;
  return host === GITHUB ? "GitHub" : host;
}

/** The host to name beside a pull request: none on github.com, where nothing is out of the ordinary. */
export const otherHost = (url: string): string | null => (hostName(url) === "GitHub" ? null : hostName(url));

/** The name of a host that is known not to be GitHub (forge.rs `elsewhere`), so nobody is asked to sign in there with gh. */
export function notGitHub(host: string | null | undefined): string | null {
  const on = (name: string) => host === name || !!host?.endsWith(`.${name}`);
  return on("bitbucket.org") ? "Bitbucket" : on("dev.azure.com") || on("visualstudio.com") ? "Azure DevOps"
    : on("gitlab.com") || host?.startsWith("gitlab.") ? "GitLab" : null;
}

/** "GitHub", "GitHub and git.acme.com": the hosts gh isn't signed in to, for one sentence. */
export const hostList = (hosts: readonly string[]): string =>
  hosts.length < 2 ? hosts[0] ?? "GitHub" : `${hosts.slice(0, -1).join(", ")} and ${hosts.at(-1)}`;
