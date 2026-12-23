// Bots' avatars: Vixentio's own illustrated characters, in place of the generated faces (design day, 2026-12-19). Pure:
// which characters there are, which one a bot shows, the picker's search and the picture drawn at a size. The pictures
// are `app/src/assets/avatars/{128,256}/<id>.webp` (ui/avatarImages.ts loads them); they are Vixentio's own images,
// project assets rather than AGPL code (THIRD_PARTY_NOTICES.md › Bot avatars).
//
// A bot's record keeps its face as before, `{ seed, palette?, shape? }` (Rust and the engine check it: a seed is one line
// of 1 to 64 characters). A chosen character is stored as the seed `avatar:<id>`. Any other seed (the bot's own id, an
// older build's variation like `<id>/v3`) shows the character the seed hashes to, so every old record still decodes and
// a bot keeps one picture across launches until the person picks one. The colour is in the picture: a palette or shape
// on an older record is kept, never drawn.

export const CHARACTER_IDS = [
  "cat", "cat-2", "fox", "raccoon", "raccoon-2", "red-panda", "panda", "koala", "bear-cub", "lion-cub",
  "puppy", "bunny", "mouse", "hedgehog", "otter", "sloth", "sheep", "seal", "whale", "octopus",
  "jellyfish", "jellyfish-2", "hermit-crab", "turtle", "frog", "frog-2", "axolotl", "dinosaur", "dragon", "dragon-2",
  "snail", "snail-2", "owl", "puffin", "puffin-2", "chick", "duckling", "bee", "ladybug", "butterfly",
  "robot", "robot-2", "lamp-robot", "ghost", "cloud", "moon", "star", "star-2", "comet", "planet",
  "planet-2", "pebble", "pebble-2", "sprout", "sprout-2", "cactus", "mushroom", "coffee-mug", "lightbulb", "paper-plane",
] as const;

export type CharacterID = (typeof CHARACTER_IDS)[number];

export interface Character {
  id: CharacterID;
  /** What a screen reader says and the picker's search reads: "Red panda"; a second look is "Another robot". */
  name: string;
}

function nameOf(id: string): string {
  const second = id.endsWith("-2");
  const words = (second ? id.slice(0, -2) : id).split("-").join(" ");
  return second ? `Another ${words}` : words[0]!.toUpperCase() + words.slice(1);
}

/** The characters in the picker's order: creatures first, each second look beside its first, then things. */
export const CHARACTERS: readonly Character[] = CHARACTER_IDS.map((id) => ({ id, name: nameOf(id) }));

const BY_ID = new Map<string, Character>(CHARACTERS.map((c) => [c.id, c]));

// ---- Which character a bot shows ------------------------------------------------------------------------------------

/** FNV-1a over the seed's UTF-8 bytes, finished with murmur3's fmix32 (the hash the generated faces used). */
export function avatarHash(seed: string): number {
  let h = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(seed)) {
    h ^= byte;
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** The character a seed hashes to. The list's order is fixed: changing it would change bots' pictures. */
export function characterFor(seed: string): Character {
  return CHARACTERS[avatarHash(seed) % CHARACTERS.length]!;
}

const PREFIX = "avatar:";

/** The seed a chosen character is stored as. */
export const avatarSeed = (id: CharacterID) => `${PREFIX}${id}`;

/** The character a stored seed names, or null when the seed isn't a choice this build knows. */
export function chosenCharacter(seed: string): CharacterID | null {
  return seed.startsWith(PREFIX) ? (BY_ID.get(seed.slice(PREFIX.length))?.id ?? null) : null;
}

/** What a seed shows: its chosen character, else the one it hashes to. */
export function characterOf(seed: string): Character {
  const chosen = chosenCharacter(seed);
  return chosen ? BY_ID.get(chosen)! : characterFor(seed);
}

export const characterById = (id: CharacterID): Character => BY_ID.get(id)!;

// ---- The picker -----------------------------------------------------------------------------------------------------

/** The characters whose name has a word starting with each word typed ("red p" is Red panda), in the picker's order. */
export function searchCharacters(query: string): Character[] {
  const typed = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!typed.length) return [...CHARACTERS];
  return CHARACTERS.filter((c) => {
    const words = c.name.toLowerCase().split(" ");
    return typed.every((t) => words.some((w) => w.startsWith(t)));
  });
}

// ---- Drawing at a size ----------------------------------------------------------------------------------------------

/** The picture's width in pixels: 128 up to 48 pt (enough at 2×), 256 above. */
export const pictureWidth = (size: number): 128 | 256 => (size <= 48 ? 128 : 256);

/**
 * The rule for 16 pt (a tab's icon, rows in the palette, Activity and the Runs table): a character whose picture turns
 * to noise there draws a simpler character instead (`busy: simpler`); from 24 pt every character is itself. Checked by
 * eye on the legibility sheet (`?preview=faces`) at 1× and 2×, in both themes: none needs it. The weakest is the comet
 * on a 1× display, whose tail smears into a pale ball on its teal tile; it stays itself, because the tile's colour and
 * the shape still tell it apart, and a second picture would make one bot look like two in the same window (its tab
 * beside its card). A character that fails the sheet goes in here, with its stand-in.
 */
export const SMALL_STAND_INS: Partial<Record<CharacterID, CharacterID>> = {};

/** The picture drawn for a character at a size (points). */
export function pictureAt(id: CharacterID, size: number): CharacterID {
  return size <= 20 ? (SMALL_STAND_INS[id] ?? id) : id;
}
