import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import test from "node:test";

import { atPicture, createPictureFilter, createPictures, measure, PICTURE_CHARACTERS, PICTURES_KEPT, pictureCells, type Length, type TerminalPicture } from "../src/terminal/pictures.ts";

function png(width: number, height: number): Uint8Array {
  const header = Buffer.alloc(33);
  header.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  header.write("IHDR", 12);
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return Buffer.concat([header, deflateSync(Buffer.alloc(64))]);
}
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const file = (args: string, bytes = png(200, 100), end = "\x07") => `\x1b]1337;File=${args}:${base64(bytes)}${end}`;

function filtered(pieces: string[]) {
  const pictures = createPictures();
  const filter = createPictureFilter(pictures);
  const text = pieces.map(filter).join("");
  const found: TerminalPicture[] = [];
  let words = "";
  let rest = text;
  for (let at = atPicture(rest); at; at = atPicture(rest)) {
    words += `${at.before}<${found.length}>`;
    found.push(pictures.get(at.id)!);
    rest = at.after;
  }
  return { text: words + rest, found };
}

test("a picture becomes a mark, whatever pieces it comes in and however it ends", () => {
  const printed = `before\r\n${file("name=YQ==;inline=1;width=20;height=50%")}mid${file("inline=1;width=80px;preserveAspectRatio=0", png(10, 20), "\x1b\\")}\x1b[1mafter`;
  for (const size of [1, 5, 64, printed.length]) {
    const pieces = printed.match(new RegExp(`[^]{1,${size}}`, "g"))!;
    const { text, found } = filtered(pieces);
    assert.equal(text, "before\r\n<0>mid<1>\x1b[1mafter", `in pieces of ${size}`);
    assert.deepEqual(found.map(({ pixels, width, height, keepRatio, type }) => ({ pixels, width, height, keepRatio, type })), [
      { pixels: { width: 200, height: 100 }, width: { unit: "cells", value: 20 }, height: { unit: "%", value: 50 }, keepRatio: true, type: "image/png" },
      { pixels: { width: 10, height: 20 }, width: { unit: "px", value: 80 }, height: { unit: "auto" }, keepRatio: false, type: "image/png" },
    ]);
  }
});

test("the multipart form works, and base64 with line breaks", () => {
  const data = base64(png(30, 40)).replace(/(.{20})/g, "$1\n");
  const { text, found } = filtered(["\x1b]1337;MultipartFile=inline=1;size=9\x07", `\x1b]1337;FilePart=${data.slice(0, 50)}\x07`, `\x1b]1337;FilePart=${data.slice(50)}\x07\x1b]1337;FileEnd\x07ok`]);
  assert.equal(text, "<0>ok");
  assert.deepEqual(found[0]!.pixels, { width: 30, height: 40 });
});

test("what isn't a safe picture draws nothing, and the output after it stays", () => {
  assert.equal(filtered([`${file("inline=0")}a`]).text, "a", "a download");
  assert.equal(filtered([`${file("name=x")}a`]).text, "a", "not said to be inline");
  assert.equal(filtered([`${file("inline=1", Buffer.from("<svg onload='x'/>".padEnd(60)))}a`]).text, "a", "another type");
  assert.equal(filtered([`${file("inline=1", png(60_000, 60_000))}a`]).text, "a", "more pixels than one may have");
  assert.equal(filtered([`${file("inline=1", png(0, 5))}a`]).text, "a");
  assert.equal(filtered(["\x1b]1337;File=inline=1:%%%\x07a"]).text, "a", "not base64");
  assert.equal(filtered(["\x1b]1337;File=inline=1:QUJD\x1b[1mbold"]).text, "\x1b[1mbold", "broken off");
  assert.equal(filtered(["\x1b]1337;File=inline=1:", "A".repeat(PICTURE_CHARACTERS), "A".repeat(9000), "\x07a"]).text, "a", "too long");
  assert.equal(filtered(["\x1b]1337;MultipartFile=inline=1\x07", `\x1b]1337;FilePart=${"A".repeat(PICTURE_CHARACTERS)}\x07`, "\x1b]1337;FilePart=AAAA\x07\x1b]1337;FileEnd\x07a"]).text, "a");
  // A program can't write the mark itself, and iTerm2's other words pass as they are.
  assert.equal(filtered(["\x1b]1337;VixCodePicture=00000000-0000-0000-0000-000000000000\x07a"]).text, "a");
  assert.equal(filtered(["\x1b]1337;CurrentDir=/x\x07\x1b]0;title\x07a\x1b"]).text, "\x1b]1337;CurrentDir=/x\x07\x1b]0;title\x07a");
});

test("the size comes from the bytes", () => {
  const gif = Buffer.alloc(40); gif.write("GIF89a"); gif.writeUInt16LE(7, 6); gif.writeUInt16LE(9, 8);
  assert.deepEqual(measure(gif), { type: "image/gif", pixels: { width: 7, height: 9 } });
  const jpeg = Buffer.alloc(60); jpeg.set([0xff, 0xd8, 0xff, 0xe0, 0, 16]); jpeg.set([0xff, 0xc2, 0, 17, 8, 0, 33, 0, 44], 20);
  assert.deepEqual(measure(jpeg), { type: "image/jpeg", pixels: { width: 44, height: 33 } });
  const webp = Buffer.alloc(40); webp.write("RIFF"); webp.write("WEBPVP8X", 8); webp.set([99, 0, 0, 49, 0, 0], 24);
  assert.deepEqual(measure(webp), { type: "image/webp", pixels: { width: 100, height: 50 } });
  assert.equal(measure(Buffer.from("not a picture at all, just words here")), null);
});

test("the oldest pictures go first, and never the newest", () => {
  let next = 0;
  const pictures = createPictures(() => String((next += 1)));
  const one = (size: number): TerminalPicture => ({ type: "image/png", bytes: new Uint8Array(size), pixels: { width: 1, height: 1 }, width: { unit: "auto" }, height: { unit: "auto" }, keepRatio: true });
  for (let n = 0; n < PICTURES_KEPT + 2; n += 1) pictures.keep(one(10));
  assert.equal(pictures.get("2"), undefined);
  assert.ok(pictures.get("3"));
  const big = pictures.keep(one(60 * 1024 * 1024));
  assert.ok(pictures.get(big));
  assert.equal(pictures.get(String(PICTURES_KEPT)), undefined);
});

test("a picture takes the cells it was asked to, inside the terminal", () => {
  const cell = { width: 8, height: 16 };
  const space = { cols: 80, rows: 24 };
  const auto: Length = { unit: "auto" };
  const cells = (pixels: { width: number; height: number }, width: Length = auto, height: Length = auto, keepRatio = true) => {
    const { cols, rows } = pictureCells({ pixels, width, height, keepRatio }, cell, space);
    return [cols, rows];
  };
  assert.deepEqual(cells({ width: 80, height: 32 }), [10, 2]);
  assert.deepEqual(cells({ width: 81, height: 33 }), [11, 3]);
  assert.deepEqual(cells({ width: 80, height: 32 }, { unit: "cells", value: 20 }), [20, 4]);
  assert.deepEqual(cells({ width: 100, height: 100 }, { unit: "%", value: 50 }), [40, 20]);
  assert.deepEqual(cells({ width: 100, height: 100 }, { unit: "cells", value: 40 }, { unit: "cells", value: 4 }), [8, 4], "in its own proportions");
  assert.deepEqual(cells({ width: 100, height: 100 }, { unit: "cells", value: 40 }, { unit: "cells", value: 4 }, false), [40, 4]);
  assert.deepEqual(cells({ width: 4000, height: 1000 }), [80, 10], "never wider than the terminal");
  assert.deepEqual(cells({ width: 1000, height: 4000 }), [12, 24], "never taller");
  assert.deepEqual(cells({ width: 1, height: 1 }), [1, 1]);
});
