// The browser's start page: bookmarks and the pages the person visited lately. Kept in this window's own storage on this
// computer and nowhere else. An address that carries a sign-in's or a link's key is never kept, and neither is what
// follows # (some sites put a token there).

import { looksSecret } from "./promptHistory.ts";

export interface Place { url: string; title: string; at: number }
export interface BrowserPlaces { bookmarks: readonly Place[]; recent: readonly Place[] }

export const PLACES_KEY = "vix.browserPlaces";
export const PLACE_LIMITS = { bookmarks: 60, recent: 60, url: 2_000, title: 200 } as const;
export const NO_PLACES: BrowserPlaces = { bookmarks: [], recent: [] };

const KEYED = /token|code|key|secret|pass|session|auth|sig|otp|state|ticket|credential/iu;

/** The address to keep, without its #; null for one that isn't a web page's or that carries a key. */
export function placeOf(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (!/^https?:$/u.test(url.protocol) || url.username || url.password || address.length > PLACE_LIMITS.url) return null;
  if ([...url.searchParams.keys()].some((name) => KEYED.test(name))) return null;
  // A long unbroken part of a path is a link's own key (a reset link, a share link), not a page's name.
  if (url.pathname.split("/").some((part) => part.length >= 40 && /\d/u.test(part) && /^[\w.~-]+$/u.test(part) && !/[a-z]{3,}-[a-z]{3,}/u.test(part))) return null;
  url.hash = "";
  return looksSecret(url.href) ? null : url.href;
}

const line = (title: string) => [...title.replace(/\s+/gu, " ").trim()].slice(0, PLACE_LIMITS.title).join("");
const first = (list: readonly Place[], place: Place, most: number) => [place, ...list.filter((each) => each.url !== place.url)].slice(0, most);

/** The page goes to the top of the recent ones; a bookmark of it takes its newest title. */
export function visited(places: BrowserPlaces, address: string, title: string, at: number): BrowserPlaces {
  const url = placeOf(address);
  if (!url) return places;
  const place = { url, title: line(title), at };
  return {
    bookmarks: place.title && places.bookmarks.some((each) => each.url === url && each.title !== place.title)
      ? places.bookmarks.map((each) => (each.url === url ? { ...each, title: place.title } : each)) : places.bookmarks,
    recent: first(places.recent, place, PLACE_LIMITS.recent),
  };
}

export function bookmarked(places: BrowserPlaces, address: string): boolean {
  const url = placeOf(address);
  return url !== null && places.bookmarks.some((each) => each.url === url);
}

/** Adds the bookmark at the end, or takes it away. */
export function toggleBookmark(places: BrowserPlaces, address: string, title: string, at: number): BrowserPlaces {
  const url = placeOf(address);
  if (!url) return places;
  const without = places.bookmarks.filter((each) => each.url !== url);
  return { ...places, bookmarks: without.length < places.bookmarks.length ? without : [...without, { url, title: line(title), at }].slice(-PLACE_LIMITS.bookmarks) };
}

/** Without one of the recent pages, or (no address) without any. */
export const forgetVisits = (places: BrowserPlaces, url?: string): BrowserPlaces =>
  ({ ...places, recent: url === undefined ? [] : places.recent.filter((each) => each.url !== url) });

/** What's saved, checked; anything it can't read is none. */
export function parsePlaces(raw: string | null): BrowserPlaces {
  try {
    const value = JSON.parse(raw ?? "null") as { bookmarks?: unknown; recent?: unknown } | null;
    const list = (from: unknown, most: number): Place[] => (Array.isArray(from) ? from : []).flatMap((each: Partial<Place> | null) => {
      const url = typeof each?.url === "string" ? placeOf(each.url) : null;
      return url ? [{ url, title: typeof each!.title === "string" ? line(each!.title) : "", at: Number.isFinite(each!.at) ? each!.at! : 0 }] : [];
    }).slice(0, most);
    return { bookmarks: list(value?.bookmarks, PLACE_LIMITS.bookmarks), recent: list(value?.recent, PLACE_LIMITS.recent) };
  } catch {
    return NO_PLACES;
  }
}

/** An address as a person reads it: without http(s)://, www. and a lone slash at its end. */
export const shortAddress = (url: string) => url.replace(/^https?:\/\/(?:www\.)?/u, "").replace(/\/$/u, "");
export const placeName = ({ title, url }: Pick<Place, "title" | "url">) => title || shortAddress(url);
/** The letter a bookmark shows. */
export const placeLetter = (place: Pick<Place, "title" | "url">) => (/[\p{L}\p{N}]/u.exec(placeName(place))?.[0] ?? "·").toUpperCase();

/** A web server running on this computer (src-tauri/src/local_servers.rs). */
export interface LocalServer { port: number; title: string | null; folder: string | null; process: string }

export function parseServers(value: unknown): LocalServer[] {
  const text = (from: unknown) => (typeof from === "string" && from.trim() ? line(from) : null);
  return (Array.isArray(value) ? value : []).flatMap((each: Record<string, unknown> | null) => {
    const port = each?.port;
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535) return [];
    return [{ port, title: text(each!.title), folder: text(each!.folder), process: text(each!.process) ?? "A program" }];
  });
}

/** One card of what runs here: a request's own dev server is named by its request, anything else by its page. */
export interface ServerCard { port: number; url: string; name: string; about: string }

export function serverCards(servers: readonly LocalServer[], own: readonly { port: number; name: string }[]): ServerCard[] {
  const cards = new Map<number, ServerCard>();
  for (const { port, title, folder, process } of servers) {
    const name = title ?? folder ?? `localhost:${port}`;
    cards.set(port, { port, url: `http://localhost:${port}/`, name, about: folder && folder !== name ? folder : process });
  }
  for (const { port, name } of own) cards.set(port, { port, url: `http://127.0.0.1:${port}/`, name, about: "This request’s dev server" });
  return [...cards.values()].sort((one, other) => one.port - other.port);
}
