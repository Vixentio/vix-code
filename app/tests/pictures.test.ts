import assert from "node:assert/strict";
import { test } from "node:test";

import { isPage, isPicture, shownSides, videoLength } from "../src/model/pictures.ts";

test("pictures and PDFs are told by their names", () => {
  for (const path of ["a.png", "docs/B.JPG", "c.jpeg", "d.gif", "e.webp", "f.pdf", "g.mp4", "H.MOV", "i.webm"]) assert.equal(isPicture(path), true, path);
  for (const path of ["a.svg", "png", "a.png.ts", "a.ico", "a.html", "a.m3u8", "a.avi"]) assert.equal(isPicture(path), false, path);
});

test("both sides are shown, each as a data address of a known type", () => {
  const [before, now] = shownSides({ type: "image/png", base: "main", before: { size: 900, data: "AAAA" }, now: { size: 2048, data: "BBBB" } });
  assert.deepEqual(before, { title: "Before, on main", source: "data:image/png;base64,AAAA", words: null, size: "900 bytes" });
  assert.deepEqual([now.source, now.size], ["data:image/png;base64,BBBB", "2 KB"]);
  // Only the types Rust answers become an address.
  const [odd] = shownSides({ type: "text/html", base: "main", before: { size: 1, data: "AAAA" }, now: null });
  assert.equal(odd.source, null);
});

test("a missing or unshowable side says why", () => {
  const words = (sides: Parameters<typeof shownSides>[0]) => shownSides(sides).map((side) => side.words);
  assert.deepEqual(words({ type: "image/png", base: "main", before: null, now: { size: 9, data: "AA" } }), ["Not on main: this file is new.", null]);
  assert.deepEqual(words({ type: "image/png", base: "main", before: { size: 9, data: "AA" }, now: null }), [null, "Deleted in this change."]);
  assert.deepEqual(words({ type: "application/pdf", base: null, before: null, now: { size: 9e6, reason: "tooLarge" } }), ["No main branch to compare with.", "Too large to show here."]);
  assert.deepEqual(words({ type: "image/png", base: "main", before: { size: 9, reason: "binary" }, now: null })[0], "Not a picture this app can show.");
});

test("a video is shown from its own data, and says when it can't be", () => {
  const [before, now] = shownSides({ type: "video/mp4", base: "main", before: { size: 40_000_000, reason: "tooLarge" }, now: { size: 2048, data: "BBBB" } });
  assert.deepEqual([before.source, before.words, now.source], [null, "Too large to show here.", "data:video/mp4;base64,BBBB"]);
  const [, odd] = shownSides({ type: "video/webm", base: "main", before: null, now: { size: 9, reason: "binary" } });
  assert.equal(odd.words, "Not a video this app can show.");
  assert.deepEqual([6.6, 59.7, 750, Number.NaN, Number.POSITIVE_INFINITY].map(videoLength), ["0:07", "1:00", "12:30", null, null]);
});

test("only an HTML file is shown as a page", () => {
  assert.deepEqual(["docs/report.html", "A.HTM", "a.xhtml", "a.html.ts", "html", "a.svg"].map(isPage), [true, true, false, false, false, false]);
});
