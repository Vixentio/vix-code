import assert from "node:assert/strict";
import { test } from "node:test";

import { bookmarked, forgetVisits, NO_PLACES, parsePlaces, parseServers, PLACE_LIMITS, placeLetter, placeOf, serverCards, shortAddress, toggleBookmark, visited } from "../src/model/browserPlaces.ts";

test("only web pages are kept, without what follows # and never with a key in the address", () => {
  assert.equal(placeOf("https://example.com/docs?page=2#part"), "https://example.com/docs?page=2");
  assert.equal(placeOf("http://localhost:3000"), "http://localhost:3000/");
  assert.equal(placeOf("https://example.com/how-to-write-a-very-long-article-title-in-2026"), "https://example.com/how-to-write-a-very-long-article-title-in-2026");
  for (const address of ["about:blank", "file:///etc/passwd", "javascript:alert(1)", "not an address", "https://ada:pw@example.com/",
    "https://example.com/reset?token=abc", "https://example.com/cb?code=1&state=2", "https://example.com/x?api_key=1",
    `https://example.com/reset/${"a1B2".repeat(12)}`, `https://example.com/${"a".repeat(PLACE_LIMITS.url)}`]) assert.equal(placeOf(address), null, address.slice(0, 60));
});

test("a page visited again goes to the top once, and its bookmark takes its new title", () => {
  let places = visited(visited(NO_PLACES, "https://a.test/", "A", 1), "https://b.test/", "B", 2);
  places = toggleBookmark(places, "https://a.test/", "A", 2);
  places = visited(places, "https://a.test/#later", "A,\n  renamed", 3);
  assert.deepEqual(places.recent.map(({ url, title, at }) => [url, title, at]), [["https://a.test/", "A, renamed", 3], ["https://b.test/", "B", 2]]);
  assert.equal(places.bookmarks[0]!.title, "A, renamed");
  assert.equal(visited(places, "about:blank", "", 4), places, "nothing kept: nothing changes");
  for (let i = 0; i < 100; i++) places = visited(places, `https://many.test/${i}`, "", i);
  assert.equal(places.recent.length, PLACE_LIMITS.recent);
});

test("the star adds a bookmark and takes it away; recent pages go one by one or all together", () => {
  const on = toggleBookmark(NO_PLACES, "https://a.test/x#y", "A", 1);
  assert.ok(bookmarked(on, "https://a.test/x") && !bookmarked(on, "https://a.test/"));
  assert.deepEqual(toggleBookmark(on, "https://a.test/x", "A", 2).bookmarks, []);
  const places = visited(visited(on, "https://b.test/", "B", 1), "https://c.test/", "C", 2);
  assert.deepEqual(forgetVisits(places, "https://b.test/").recent.map((each) => each.title), ["C"]);
  assert.deepEqual([forgetVisits(places).recent.length, forgetVisits(places).bookmarks.length], [0, 1]);
});

test("what was saved is checked before it's shown", () => {
  const places = toggleBookmark(visited(NO_PLACES, "https://a.test/", "A", 1), "https://b.test/", "B", 2);
  assert.deepEqual(parsePlaces(JSON.stringify(places)), places);
  for (const raw of [null, "", "{", "[]", "7", '{"recent":7}']) assert.deepEqual(parsePlaces(raw), NO_PLACES);
  assert.deepEqual(parsePlaces('{"recent":[null,{"url":"javascript:1"},{"url":"https://a.test/?token=x"},{"url":"https://a.test/"}]}').recent, [{ url: "https://a.test/", title: "", at: 0 }]);
});

test("what runs on this computer is named by its page, else its project; a request's own server by the request", () => {
  const servers = parseServers([{ port: 5173, title: "Vite App", folder: "admin", process: "node" }, { port: 8080, title: null, folder: "api", process: "Python" },
    { port: 41000, title: "Preview", folder: "copy", process: "node" }, { port: 0 }, null, { port: "80" }]);
  assert.deepEqual(serverCards(servers, [{ port: 41000, name: "Refund buttons" }]).map(({ port, name, about }) => [port, name, about]),
    [[5173, "Vite App", "admin"], [8080, "api", "Python"], [41000, "Refund buttons", "This request’s dev server"]]);
  assert.equal(shortAddress("https://www.example.com/"), "example.com");
  assert.equal(placeLetter({ title: "", url: "https://linear.app/x" }), "L");
});
