// The characters' pictures as the build serves them: hashed files bundled with the app (never inlined, so a page loads
// only the ones it shows; never fetched from a server). The content security policy's `img-src 'self'` covers them.

import type { CharacterID } from "../model/avatars.ts";

const small = import.meta.glob<string>("../assets/avatars/128/*.webp", { eager: true, import: "default", query: "?no-inline" });
const large = import.meta.glob<string>("../assets/avatars/256/*.webp", { eager: true, import: "default", query: "?no-inline" });

const byId = (files: Record<string, string>) =>
  new Map(Object.entries(files).map(([path, url]) => [path.slice(path.lastIndexOf("/") + 1, -".webp".length), url]));

const PICTURES = { 128: byId(small), 256: byId(large) } as const;

export function pictureURL(id: CharacterID, width: 128 | 256): string {
  return PICTURES[width].get(id) ?? "";
}
