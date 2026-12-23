import assert from "node:assert/strict";
import { test } from "node:test";

import { arrowHead, cover, dragged, markedName, marksWords, noise, pixelArea } from "../src/model/markup.ts";
import { EMPTY_ATTACHMENTS, replaced, type Attachment } from "../src/model/attachments.ts";

const picture = (width: number, height: number, at: (x: number, y: number) => number) => {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) pixels.set([at(x, y), at(x, y), at(x, y), 255], (y * width + x) * 4);
  return pixels;
};

test("a covered area keeps nothing of what was under it but its average colour", () => {
  // Two different pictures, as many dark pixels in each: covered, they're the same, byte for byte.
  const stripes = picture(60, 24, (x) => (x % 2 ? 0 : 200));
  const halves = picture(60, 24, (x) => (x < 30 ? 0 : 200));
  assert.notDeepEqual(stripes, halves);
  cover(stripes, 60, 24, 7);
  cover(halves, 60, 24, 7);
  assert.deepEqual(stripes, halves);
  // Every pixel moved off what it was, and none is clear.
  for (let i = 0; i < stripes.length; i += 4) {
    assert.ok(stripes[i]! > 60 && stripes[i]! < 140);
    assert.equal(stripes[i + 3], 255);
  }
});

test("a clear or tiny area is covered too", () => {
  const clear = new Uint8ClampedArray(4);
  cover(clear, 1, 1, 1);
  assert.equal(clear[3], 255);
});

test("the whole of a drawn area is covered, inside the picture", () => {
  assert.deepEqual(pixelArea({ x: 10.6, y: -4, width: 5.1, height: 8.2 }, 100, 100), { x: 10, y: 0, width: 6, height: 5 });
  assert.deepEqual(pixelArea({ x: 95, y: 95, width: 50, height: 50 }, 100, 100), { x: 95, y: 95, width: 5, height: 5 });
  assert.equal(pixelArea({ x: 200, y: 0, width: 5, height: 5 }, 100, 100), null);
});

test("a drag any way round makes the same box, and a slip of the hand makes nothing", () => {
  assert.deepEqual(dragged("box", { x: 50, y: 40 }, { x: 10, y: 10 }, 3), { kind: "box", area: { x: 10, y: 10, width: 40, height: 30 } });
  assert.equal(dragged("box", { x: 1, y: 1 }, { x: 3, y: 40 }, 3), null);
  assert.equal(dragged("arrow", { x: 1, y: 1 }, { x: 4, y: 4 }, 3), null);
  assert.deepEqual(dragged("blur", { x: 0, y: 0 }, { x: 20, y: 20 }, 3, 9), { kind: "blur", area: { x: 0, y: 0, width: 20, height: 20 }, seed: 9 });
});

test("an arrow's head opens back along its line", () => {
  const [a, b] = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 20);
  assert.ok(a.x < 100 && Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y + b.y) < 1e-9);
});

test("noise repeats for its seed only", () => {
  const [a, b, c] = [noise(1), noise(1), noise(2)];
  assert.equal(a(), b());
  assert.notEqual(a(), c());
});

test("a marked picture's name and words", () => {
  assert.equal(markedName("Screenshot 1.png"), "Screenshot 1 marked.png");
  assert.equal(markedName("photo marked.jpeg"), "photo marked.png");
  assert.equal(marksWords([{ kind: "text", at: { x: 0, y: 0 }, text: "a" }, { kind: "blur", area: { x: 0, y: 0, width: 1, height: 1 }, seed: 1 }]), "1 text, 1 covered area");
  assert.equal(marksWords([]), "No marks");
});

test("the marked copy takes the picture's place in the message", () => {
  const item = (id: string): Attachment => ({ id, draft: "d", name: id, size: 1, kind: "image" });
  const state = { ...EMPTY_ATTACHMENTS, items: [item("a.png"), item("b.png")], problem: "x" };
  assert.deepEqual(replaced(state, "a.png", item("m.png")).items.map((i) => i.id), ["m.png", "b.png"]);
  assert.equal(replaced(state, "a.png", item("m.png")).problem, null);
  // Removed meanwhile: nothing comes back.
  assert.equal(replaced(state, "gone.png", item("m.png")).items.length, 2);
});
