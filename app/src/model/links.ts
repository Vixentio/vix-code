// Links to places in Vix Code (docs/links.md). Rust reads the ones that come in (src-tauri/src/links.rs) and hands the
// page a place; this writes the ones the person copies, in the same forms (src-tauri/tests/links.json holds both to it).

/** Where a link can lead. Opening one only ever shows it. */
export type LinkPlace =
  | { kind: "request" | "goal" | "project"; id: string }
  | { kind: "pull"; url: string }
  | { kind: "invitations" }
  | { kind: "new"; text: string };

/** The places a link can be copied for. */
export type CopiedPlace = Exclude<LinkPlace, { kind: "new" | "invitations" }>;

/** What New request's text may be, as Rust bounds it. */
export const LINK_TEXT_LIMIT = 4_000;
const ID = /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/;
const PULL = /^https:\/\/github\.com\/([A-Za-z\d-]{1,39}\/[A-Za-z\d._-]{1,100})\/pull\/([1-9]\d*)$/;

/** The link to a place, or null: a place Vix Code wouldn't open, or a build without a scheme. */
export function linkTo(scheme: string, place: CopiedPlace): string | null {
  if (!scheme) return null;
  if (place.kind === "pull") {
    const [, repository, number] = PULL.exec(place.url) ?? [];
    return repository ? `${scheme}://open/pull/${repository}/${number}` : null;
  }
  return ID.test(place.id) ? `${scheme}://open/${place.kind}/${place.id}` : null;
}

export interface TakenLink { scheme: string; place: LinkPlace | null; refused: boolean }

/** `link_take`'s answer, checked again: anything that isn't one of the places is refused. */
export function parseTaken(answer: unknown): TakenLink {
  const raw = (answer && typeof answer === "object" ? answer : {}) as { scheme?: unknown; link?: unknown; refused?: unknown };
  const link = (raw.link && typeof raw.link === "object" ? raw.link : null) as { kind?: unknown; id?: unknown; url?: unknown; text?: unknown } | null;
  const place = ((): LinkPlace | null => {
    if (!link) return null;
    const { kind, id, url, text } = link;
    if ((kind === "request" || kind === "goal" || kind === "project") && typeof id === "string" && ID.test(id)) return { kind, id };
    if (kind === "pull" && typeof url === "string" && PULL.test(url)) return { kind, url };
    if (kind === "invitations") return { kind };
    if (kind === "new" && typeof text === "string" && text.length <= LINK_TEXT_LIMIT) return { kind, text };
    return null;
  })();
  return { scheme: typeof raw.scheme === "string" && /^[a-z][a-z-]*$/.test(raw.scheme) ? raw.scheme : "", place, refused: raw.refused === true || (!!link && !place) };
}
