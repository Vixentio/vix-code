import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";

import {
  avatarHash, avatarSeed, CHARACTERS, characterFor, characterOf, chosenCharacter, pictureAt, pictureWidth, searchCharacters,
  SMALL_STAND_INS, type CharacterID,
} from "../src/model/avatars.ts";
import { ringGeometry, TILE_RADIUS, tilePath } from "../../packages/ui/src/avatarRing.ts";
import { gridKey } from "../src/ui/facePickerKeys.ts";

const FOLDER = (width: number) => new URL(`../src/assets/avatars/${width}/`, import.meta.url);

test("sixty characters, each with one picture at 128 and at 256 and nothing else in either folder", () => {
  assert.equal(CHARACTERS.length, 60);
  const ids = CHARACTERS.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, "ids are unique");
  assert.equal(new Set(CHARACTERS.map((c) => c.name)).size, ids.length, "names are unique, so a screen reader tells them apart");
  for (const width of [128, 256]) {
    const files = readdirSync(FOLDER(width)).filter((f) => !f.startsWith(".")).sort();
    assert.deepEqual(files, ids.map((id) => `${id}.webp`).sort(), `${width}`);
  }
});

test("each character has a plain name: two words where its id has two, and a second look named as another", () => {
  const name = (id: string) => CHARACTERS.find((c) => c.id === id)?.name;
  assert.equal(name("fox"), "Fox");
  assert.equal(name("red-panda"), "Red panda");
  assert.equal(name("lamp-robot"), "Lamp robot");
  assert.equal(name("robot-2"), "Another robot");
  assert.equal(name("cat-2"), "Another cat");
  for (const c of CHARACTERS) assert.match(c.name, /^[A-Z][a-z]+( [a-z]+)?$/, c.id);
});

test("the hash is the same on every platform and pinned, so a bot's picture never changes between launches", () => {
  assert.equal(avatarHash(""), 2872998923);
  assert.equal(avatarHash("a"), 444641715);
  assert.equal(avatarHash("Ünïcødé 🙂"), 3172509538, "UTF-8 bytes");
  const pinned: [string, CharacterID][] = [
    ["", "turtle"],
    ["a", "sloth"],
    ["11111111-1111-4111-8111-111111111111", "axolotl"],
    ["b0b00000-b0b0-4b0b-8b0b-000000000001", "dinosaur"],
  ];
  for (const [seed, id] of pinned) {
    assert.equal(characterFor(seed).id, id, seed);
    assert.equal(characterFor(seed), characterFor(seed));
  }
});

test("600 bots spread over every character, none drawn much more often than the rest", () => {
  const counts = new Map<string, number>();
  for (let n = 0; n < 600; n++) {
    const id = characterFor(uuid(n)).id;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  assert.equal(counts.size, CHARACTERS.length, "every character is somebody's");
  assert.ok(Math.max(...counts.values()) <= 22, `at most 22 of 600 (an even share is 10): ${Math.max(...counts.values())}`);
});

test("a stored seed shows its chosen character, and any other seed the character it hashes to", () => {
  const bot = uuid(4);
  assert.equal(characterOf(avatarSeed("fox")).id, "fox");
  assert.equal(chosenCharacter(avatarSeed("red-panda")), "red-panda");
  assert.equal(chosenCharacter(bot), null);
  assert.equal(characterOf(bot), characterFor(bot), "a bot never given a picture shows its id's");
  assert.equal(characterOf(`${bot}/v3`), characterFor(`${bot}/v3`), "an older build's chosen variation keeps one picture");
  assert.equal(chosenCharacter("avatar:unicorn"), null, "a character this build doesn't have");
  assert.equal(characterOf("avatar:unicorn"), characterFor("avatar:unicorn"));
  assert.equal(chosenCharacter("avatar:constructor"), null);
});

test("a chosen character's seed is one line of at most 64 characters, as Rust and the engine check a face's seed", () => {
  for (const c of CHARACTERS) {
    const seed = avatarSeed(c.id);
    assert.ok(seed.length >= 1 && seed.length <= 64 && !/[\u0000-\u001f]/.test(seed), seed);
    assert.equal(characterOf(seed), c);
  }
});

test("the picker's search reads names by their words, in any case, and keeps the grid's order", () => {
  assert.equal(searchCharacters("").length, CHARACTERS.length);
  assert.equal(searchCharacters("   ").length, CHARACTERS.length);
  assert.deepEqual(searchCharacters("cat").map((c) => c.id), ["cat", "cat-2"]);
  assert.deepEqual(searchCharacters("PANDA").map((c) => c.id).sort(), ["panda", "red-panda"]);
  assert.deepEqual(searchCharacters("red p").map((c) => c.id), ["red-panda"]);
  assert.deepEqual(searchCharacters("cub").map((c) => c.id).sort(), ["bear-cub", "lion-cub"]);
  assert.deepEqual(searchCharacters("an"), searchCharacters("an"), "the same answer every time");
  assert.deepEqual(searchCharacters("unicorn"), []);
});

test("a picture is drawn from 128 px up to 48 pt and from 256 px above", () => {
  assert.deepEqual([16, 24, 40, 48, 49, 56, 96].map(pictureWidth), [128, 128, 128, 128, 256, 256, 256]);
});

test("at 16 pt only, a character that fails the legibility sheet draws its stand-in; every other one is itself", () => {
  for (const [busy, simple] of Object.entries(SMALL_STAND_INS)) {
    assert.ok(CHARACTERS.some((c) => c.id === busy) && CHARACTERS.some((c) => c.id === simple), `${busy} → ${simple}`);
    assert.notEqual(busy, simple);
    assert.equal(pictureAt(busy as CharacterID, 16), simple);
    assert.equal(pictureAt(busy as CharacterID, 20), simple);
    assert.equal(pictureAt(busy as CharacterID, 24), busy);
    assert.ok(!(simple in SMALL_STAND_INS), `${simple} is itself legible at 16`);
  }
  for (const c of CHARACTERS) if (!(c.id in SMALL_STAND_INS)) assert.equal(pictureAt(c.id, 16), c.id);
});

test("the state ring follows the picture's 22 % corners, its gap and width kept in pixels at every size", () => {
  assert.equal(TILE_RADIUS, 22);
  assert.match(tilePath(), /^M22,0 H78 A22,22 0 0 1 100,22 /);
  assert.deepEqual(ringGeometry(16), { gap: 1.5 * 100 / 16, width: 1.5 * 100 / 16 });
  assert.deepEqual(ringGeometry(40), { gap: 2 * 100 / 40, width: 2 * 100 / 40 });
  assert.deepEqual(ringGeometry(96), { gap: 3 * 100 / 96, width: 3 * 100 / 96 });
  const grown = tilePath(5);
  assert.match(grown, /^M22,-5 H78 A27,27 0 0 1 105,22 /, "grown outward around the same corners");
});

test("the picker's grid keys move, stop at the edges and choose", () => {
  const at = (index: number) => ({ index, count: 60, columns: 8 });
  assert.deepEqual(gridKey("ArrowRight", at(0)), { focus: 1 });
  assert.deepEqual(gridKey("ArrowRight", at(7)), { focus: 8 }, "runs on into the next row");
  assert.equal(gridKey("ArrowRight", at(59)), null);
  assert.equal(gridKey("ArrowLeft", at(0)), null);
  assert.deepEqual(gridKey("ArrowDown", at(2)), { focus: 10 });
  assert.equal(gridKey("ArrowDown", at(56)), null, "the last row has only four");
  assert.deepEqual(gridKey("ArrowUp", at(10)), { focus: 2 });
  assert.equal(gridKey("ArrowUp", at(2)), null);
  assert.deepEqual(gridKey("Home", at(17)), { focus: 0 });
  assert.deepEqual(gridKey("End", at(17)), { focus: 59 });
  assert.deepEqual(gridKey("Enter", at(4)), { choose: 4 });
  assert.deepEqual(gridKey(" ", at(4)), { choose: 4 });
  assert.equal(gridKey("a", at(4)), null);
  assert.equal(gridKey("ArrowDown", { index: 0, count: 0, columns: 8 }), null, "a search that found nothing");
});

/** A stable stand-in for the server's ids. */
function uuid(n: number): string {
  let x = (n * 2654435761 + 12345) >>> 0;
  const next = () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0).toString(16).padStart(8, "0");
  const h = next() + next() + next() + next();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
