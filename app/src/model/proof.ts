// Proof of a lane's change (engine `proofV1`): the pictures its agent took of the lane's own app and the checks that ran,
// each with the version of the change it belongs to. The engine works out the versions; here a version it doesn't name
// is unknown, and only a picture or check of the version there is now ever reads as current. Pure.

/** `current`: taken on the change as it is now. `earlier`: the code changed since. `unknown`: it can't be told. */
export type ProofVersion = "current" | "earlier" | "unknown";

export interface ProofPicture {
  id: string;
  /** The agent's own line on what it shows: untrusted, one plain line. */
  shows: string;
  size: "phone" | "tablet" | "desktop" | null;
  width: number;
  height: number;
  /** The page's path in the lane's app. */
  page: string;
  at: number;
  version: ProofVersion;
  /** Taken before the change it's paired with. */
  before: boolean;
  /** The before picture of the same page and width. */
  pair: string | null;
}

export type CheckState = "passed" | "failed" | "notRun";
export interface ProofCheck { name: string; state: CheckState; /** It failed before the agent's change too. */ failedBefore: boolean }

export interface Proof {
  /** This lane's agent can take pictures: it has the browser, and the project a dev command. */
  supported: boolean;
  /** Its copy has an app to start: a dev command, the project's or the copy's own. */
  app: boolean;
  /** The project's switch: agents take proof on their own. */
  automatic: boolean;
  pictures: ProofPicture[];
  checks: ProofCheck[];
  checksVersion: ProofVersion;
}

/** The engine's own limits (Proof.swift `ProofLimits`): more than that isn't its answer. */
const PICTURES = 24;
const CHECKS = 50;
const LINE = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/u;

type Row = Record<string, unknown>;
const row = (value: unknown): Row | null => (value && typeof value === "object" && !Array.isArray(value) ? value as Row : null);
const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);
const version = (value: unknown): ProofVersion => (value === "current" || value === "earlier" ? value : "unknown");

/** One plain line: control and direction characters go, and it's cut at the engine's limit. */
function line(value: unknown): string {
  if (typeof value !== "string") return "";
  const words = value.replace(/\p{Cf}/gu, "").replace(/[\p{Cc}\s]+/gu, " ").trim();
  const characters = [...words];
  return characters.length > LINE ? characters.slice(0, LINE - 1).join("") + "…" : words;
}

/** `thread.proof`'s answer, or null when it isn't one. A picture or check that can't be read is left out. */
export function parseProof(value: unknown): Proof | null {
  const answer = row(value);
  if (!answer || !Array.isArray(answer.pictures) || !Array.isArray(answer.checks)) return null;
  const pictures = answer.pictures.slice(0, PICTURES).flatMap((item): ProofPicture[] => {
    const picture = row(item);
    const [width, height, at] = [count(picture?.width), count(picture?.height), count(picture?.at)];
    if (!picture || typeof picture.id !== "string" || !UUID.test(picture.id) || !width || !height || !at) return [];
    const size = picture.size === "phone" || picture.size === "tablet" || picture.size === "desktop" ? picture.size : null;
    return [{
      id: picture.id, shows: line(picture.shows) || "No line from the agent", size, width, height, page: line(picture.page), at,
      version: version(picture.state), before: picture.before === true, pair: typeof picture.pair === "string" ? picture.pair : null,
    }];
  });
  const known = new Set(pictures.map(({ id }) => id));
  const checks = answer.checks.slice(0, CHECKS).flatMap((item): ProofCheck[] => {
    const check = row(item);
    const name = line(check?.name);
    if (!check || !name) return [];
    // Anything but the engine's own "passed" and "failed" didn't run.
    const state = check.state === "passed" || check.state === "failed" ? check.state : "notRun";
    return [{ name, state, failedBefore: check.failedBefore === true }];
  });
  return {
    supported: answer.supported === true, app: answer.app === true,
    automatic: answer.automatic === true,
    pictures: pictures.map((picture) => (picture.pair && known.has(picture.pair) && picture.pair !== picture.id ? picture : { ...picture, pair: null })),
    checks,
    checksVersion: version(answer.checksState),
  };
}

/** A picture's `data:` address, or null when the engine's answer isn't that JPEG. */
export function pictureSource(value: unknown, id: string): string | null {
  const answer = row(value);
  return answer?.picture === id && answer.type === "image/jpeg" && typeof answer.data === "string" && BASE64.test(answer.data)
    ? `data:image/jpeg;base64,${answer.data}` : null;
}

export const VERSION_WORDS: Record<ProofVersion, string> = {
  current: "Taken on this version",
  earlier: "Taken on an earlier version",
  unknown: "Version unknown",
};

/** A picture's version as shown: a before picture is meant to be of an earlier one. */
export const pictureVersionWords = (picture: ProofPicture, pictures: readonly ProofPicture[]): string =>
  picture.version === "earlier" && picture.before && pictures.some(({ pair, version }) => pair === picture.id && version === "current")
    ? "Before the change" : VERSION_WORDS[picture.version];

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** The section's one line: what there is for the change as it is now. Never a pass. */
export function proofSummary(proof: Proof): { tone: "done" | "waiting"; words: string } {
  const current = proof.pictures.filter((picture) => picture.version === "current").length;
  if (current) return { tone: "done", words: `${plural(current, "picture")} of this version` };
  if (!proof.pictures.length) return { tone: "waiting", words: "No proof was taken" };
  return { tone: "waiting", words: proof.pictures.some((picture) => picture.version === "unknown") ? VERSION_WORDS.unknown : VERSION_WORDS.earlier };
}

/** One part of the closed section's line. `review` is a pass: only for checks that all passed on this version. */
export interface ProofPart { tone: "failed" | "needs-you" | "waiting" | "review" | "done"; words: string }

const STALE_WORDS = { earlier: "out of date", unknown: "version unknown" } as const;
const notCurrent = (part: string, version: "earlier" | "unknown") => `${part}${version === "earlier" ? " " : ", "}${STALE_WORDS[version]}`;

/** The closed section's one line: its pictures and its checks, each saying when one failed, is stale or is missing. */
export function proofLine(proof: Proof): ProofPart[] {
  const pictures = shownPictures(proof);
  const current = pictures.filter((picture) => picture.version === "current").length;
  const stale = pictures.length - current;
  const picturesVersion = pictures.some((picture) => picture.version === "unknown") ? "unknown" : "earlier";
  const count = (state: CheckState) => proof.checks.filter((check) => check.state === state).length;
  const [passed, failed, notRun] = [count("passed"), count("failed"), count("notRun")];
  const { checksVersion } = proof;

  if (stale && !current && proof.checks.length && checksVersion === picturesVersion) {
    const all: ProofPart = { tone: "needs-you", words: picturesVersion === "unknown" ? VERSION_WORDS.unknown : failed ? "All out of date" : "Pictures and checks out of date" };
    return failed ? [all, { tone: "failed", words: `${plural(failed, "check")} failed` }] : [all];
  }
  const taken: ProofPart = !pictures.length ? { tone: "waiting", words: "No pictures" }
    : !stale ? { tone: "done", words: plural(current, "picture") }
    : { tone: "needs-you", words: current ? `${plural(current, "picture")}, ${stale} ${STALE_WORDS[picturesVersion]}` : notCurrent(plural(stale, "picture"), picturesVersion) };
  if (!proof.checks.length) return [taken, { tone: "waiting", words: "no checks ran" }];
  if (failed) {
    const more = checksVersion !== "current" ? `, ${STALE_WORDS[checksVersion]}` : notRun ? `, ${notRun} not run` : "";
    return [taken, { tone: "failed", words: `${plural(failed, "check")} failed${more}` }];
  }
  if (checksVersion !== "current") return [taken, { tone: "needs-you", words: notCurrent("checks", checksVersion) }];
  if (!passed) return [taken, { tone: "waiting", words: "checks not run" }];
  return [taken, notRun ? { tone: "waiting", words: `${plural(notRun, "check")} not run` } : { tone: "review", words: "checks passed" }];
}

/** Over the checks: whose version they are. Null when they ran on the change as it is now. */
export function checksNote(proof: Proof): string | null {
  if (!proof.checks.length) return "No checks ran";
  if (proof.checksVersion === "current") return null;
  return proof.checksVersion === "earlier" ? "Ran on an earlier version" : "Version unknown";
}

export const CHECK_WORDS: Record<CheckState, string> = { passed: "Passed", failed: "Failed", notRun: "Not run" };

/** A check's dot: a pass is only a success on the version there is now. */
export const checkTone = (check: ProofCheck, version: ProofVersion): "review" | "failed" | "waiting" | "done" =>
  check.state === "notRun" ? "waiting" : check.state === "failed" ? "failed" : version === "current" ? "review" : "done";

const SIZE_WORDS = { phone: "Phone", tablet: "Tablet", desktop: "Desktop" } as const;
export const pictureSize = ({ size, width, height }: Pick<ProofPicture, "size" | "width" | "height">): string =>
  `${size ? `${SIZE_WORDS[size]}, ` : ""}${width} × ${height}`;

/** Newest first, a before picture beside the picture it's paired with rather than on its own. */
export function shownPictures(proof: Proof): ProofPicture[] {
  const paired = new Set(proof.pictures.flatMap(({ pair }) => (pair ? [pair] : [])));
  return proof.pictures.filter(({ id }) => !paired.has(id)).sort((a, b) => b.at - a.at);
}

/** What "Ask for proof" tells the agent: an ordinary instruction in the lane, under the lane's own mode. */
export const PROOF_REQUEST =
  "Take proof of this change with vixentio_web_proof. Open this project’s app in the browser, go to each page the change shows on, and save a picture of it with one line saying what it shows. Don’t change any files. If nothing of it can be seen in the browser, say so.";
