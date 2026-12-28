// How words appear (ui/stream/pace.ts): always a piece of the exact text, never backwards, never half of a mark, and all of it
// at the end, whatever came between.

import assert from "node:assert/strict";
import { test } from "node:test";

import { inlineText, parseMarkdown, type Block } from "../src/model/markdown.ts";
import { all, begin, behind, calm, FIRST, follow, goesOn, LONG, SHORT, step, STEP, wordEnd, type Drawn } from "../src/ui/stream/pace.ts";

/** The constructs that showed their marks while they were half there. */
const SAMPLES: Record<string, string> = {
  "bold in a paragraph": "This is **very important text** here.",
  "bold in a heading": "## The **main point here** is this\n\nAnd then text.",
  "code in a heading": "## Run `pnpm test all` now\n\nThen look.",
  "a heading alone": "Text before.\n\n### A heading\n\nText after.",
  "bold in a list": "- one\n- the **second item is** bold\n- three",
  "a table": "Rates:\n\n| Country | Rate |\n| --- | ---: |\n| Germany | the **bold cell here** |\n| France | `20 percent` |\n\nDone.",
  "a link": "See [the release notes page](https://example.test/a/b) for more, and [x] is not one.",
  "a picture": "Here ![a chart of sales](https://example.test/a.png) it is.",
  "a formula on its lines": "So:\n\n$$\nR = a + b\n$$\n\nDone, for $20.",
  "a formula in a line": "The sum \\(a + b + c\\) is right.",
  "code": "Do this:\n\n```ts\nconst a = b[0](c); // **no**\n```\n\nDone.",
  "code in a list": "1. first\n   ```sh\n   npm test\n   ```\n2. second",
  "brackets in code": "Take `list[0]` and `a | b` of it.",
  "strong and em": "A ***very strong thing*** now.",
  "strike": "Not ~~this one here~~ that.",
  "tasks": "- [ ] first thing\n- [x] second thing\n",
  "a quote": "> said **like this** once\n\nyes",
  "a rule": "above\n\n---\n\nbelow",
  "no spaces": "日本語の文章はスペースがないので、そのまま少しずつ表示されます。絵文字😀もあります。",
  "never closed": "An open **mark and an open [bracket that never closes, then a long tail of words.",
};
const long = (size: number) => Object.values(SAMPLES).slice(0, 12).join("\n\n").concat("\n\n").repeat(40).slice(0, size);

/** What a reader sees of a tree, marks and all; code and formulas aside, whose words may be marks. */
const seen = (blocks: readonly Block[]): string => blocks.map((block): string => {
  switch (block.kind) {
    case "heading": case "paragraph": return inlineText(block.children.filter((node) => node.kind !== "code"));
    case "quote": return seen(block.children);
    case "list": return block.items.map((item) => seen(item.children)).join("\n");
    case "table": return [block.head, ...block.rows].map((row) => row.map((cell) => inlineText(cell.filter((node) => node.kind !== "code"))).join("\n")).join("\n");
    default: return "";
  }
}).join("\n");
const RAW = /\*\*|~~|`|\]\(|(?:^|\s)!?\[[^\]\n]*$|\||\$\$|\\\(|\([abc] \+|(?:^|\n)\s*(?:#{1,6}|\[[ x]?\]?)\s*$/;

/** Numbers that look random and are the same every time. */
function dice(seed: number) {
  let now = seed;
  return (most: number) => { now = (now * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor((now / 2_147_483_648) * most); };
}

test("a page holds only whole words of the exact text, and all of it soon after it is whole", () => {
  const roll = dice(7);
  for (const text of [...Object.values(SAMPLES), long(3_000), long(12_000)]) for (let run = 0; run < 12; run += 1) {
    let got = 1 + roll(text.length), now = begin(text.slice(0, got), true), last = 0;
    const look = () => {
      assert.equal(now.text.slice(0, now.to), text.slice(0, now.to));
      assert.ok(now.to >= last, "it never goes back");
      last = now.to;
    };
    look();
    while (got < text.length) {
      for (let wait = roll(6); wait > 0; wait -= 1) { now = step(now, true, STEP); look(); }
      got = Math.min(text.length, got + 1 + roll(run % 3 ? 40 : 1_500));
      now = follow(now, text.slice(0, got), true); look();
    }
    // Whole: in the same place, or as a row of its own that knows what was read. Sometimes stopped, with what there was.
    const read = text.slice(0, now.to);
    now = run % 2 ? follow(now, text, false) : begin(text, false, read); look();
    let ms = 0;
    while (behind(now)) { now = step(now, false, STEP); ms += STEP; look(); assert.ok(ms <= 600, `still not there after ${ms} ms`); }
    assert.equal(now.to, text.length);
    // Stopped in the middle, and another message right away.
    const cut = text.slice(0, 1 + roll(text.length)), stopped = begin(cut, true);
    let kept = begin(cut, false, cut.slice(0, stopped.to));
    while (behind(kept)) kept = step(kept, false, STEP);
    assert.equal(kept.text.slice(0, kept.to), cut);
    const next = `Another: ${text}`;
    let other = goesOn(stopped, next, true) ? follow(stopped, next, true) : begin(next, true);
    while (behind(other)) other = step(other, true, STEP);
    other = follow(other, next, false);
    while (behind(other)) other = step(other, false, STEP);
    assert.equal(other.text.slice(0, other.to), next);
  }
});

test("no cut of a message shows a half mark", () => {
  for (const [name, text] of Object.entries(SAMPLES)) {
    if (name === "never closed") continue;
    for (let to = 0; to <= text.length; to += 1) {
      // Both as a provider's piece ends and as the pace stops in a text that goes on.
      for (const known of [text.slice(0, to), text]) {
        const shown = known.slice(0, calm(known, to));
        assert.doesNotMatch(seen(parseMarkdown(shown, { streaming: true })), RAW, `${name}: ${JSON.stringify(shown)}`);
      }
    }
  }
});

test("a mark that never closes doesn't hold the words back, and a whole message is exactly itself", () => {
  const text = `Look at [this ${"and that ".repeat(80)}`;
  assert.equal(calm(text, 300), "Look at".length + 1);
  assert.equal(calm(text, 600), 600);
  assert.equal(calm("Use [x] of it", 7), 7, "a box in a sentence is no link");
  assert.equal(calm("Use [x](", 7), 4, "one that goes on is");
  for (const text of Object.values(SAMPLES)) assert.deepEqual(all(text), { text, at: text.length, to: text.length, rate: null });
});

test("the first words are there at once, and a short message whole", () => {
  const first = begin("The refund goes through three services, and this is the path that a request takes.", true);
  assert.ok(first.to >= FIRST - 10 && first.to < FIRST + 10);
  assert.equal(begin("Short.", true).to, 6);
  assert.equal(begin("x ".repeat(SHORT / 2), false).to, SHORT);
  assert.ok(begin("word ".repeat(100), false).to < FIRST + 10);
});

test("a chunk is spread over the time to the next one, a burst goes faster, and nothing is far behind", () => {
  const most = (sizes: number[], every: number) => {
    const text = "word ".repeat(4_000);
    let got = sizes[0]!, now = begin(text.slice(0, got), true), jump = 0, lag = 0;
    for (let ms = 0, next = 1; next < sizes.length || behind(now); ms += STEP) {
      if (next < sizes.length && ms >= next * every) { lag = Math.max(lag, now.text.length - now.to); got += sizes[next]!; next += 1; now = follow(now, text.slice(0, got), true); }
      const before = now.to;
      now = step(now, true, STEP);
      jump = Math.max(jump, now.to - before);
    }
    return { jump, lag };
  };
  const chunks = most(Array.from({ length: 15 }, () => 200), 165), bursts = most([1_300, 1_300, 1_300], 520);
  assert.ok(chunks.jump <= 75 && chunks.lag <= 150, JSON.stringify(chunks));
  assert.ok(bursts.jump <= 230 && bursts.lag <= 200, JSON.stringify(bursts));
});

test("a whole message comes evenly within half a second, and one taller than a page is there at once", () => {
  for (const words of [60, 200, 470]) {
    const text = "word ".repeat(words);
    let now = begin(text, false), ms = 0, jump = 0;
    while (behind(now)) { const before = now.to; now = step(now, false, STEP); ms += STEP; jump = Math.max(jump, now.to - before); }
    assert.ok(ms <= 500, `${ms} ms`);
    assert.ok(jump <= Math.max(25, text.length * 0.08 + 5), `${jump} of ${text.length} at once`);
  }
  const text = "word ".repeat(LONG);
  assert.equal(begin(text, false).to, text.length);
  // So is what is left of one, when that much came with its end.
  assert.equal(follow(begin(text.slice(0, 500), true), text, false).to, text.length);
});

test("what was read while it was written isn't shown again", () => {
  const text = "word ".repeat(100);
  assert.equal(begin(text, false, text.slice(0, 300)).to, 300);
  assert.equal(begin(text, false, "other words").to, text.length, "what isn't its beginning says nothing: all of it is there");
  // A planner's second message, of which 40 characters were read.
  const first = all("Let me look."), second = `Let me look.\n\n${text}`;
  assert.ok(follow(first, second, false, text.slice(0, 40)).to >= 14 + 40);
  assert.ok(follow(first, second, false).to < 14 + 40);
  // The first is still on its way when the second is whole: what was read of the second stays on the page.
  const early = begin(text, false), both = `${text}\n\nThen the second one, which is long enough to go on for a while.`;
  assert.ok(follow(early, both, false, "Then the second one, which").to >= text.length + 26);
});

test("another message in its place begins anew, and a secret taken back doesn't", () => {
  const text = "The key is sk-abc and the rest of this message goes on.";
  let now: Drawn = all(text);
  const redacted = text.replace("sk-abc", "[hidden]");
  assert.ok(goesOn(now, redacted, true));
  now = follow(now, redacted, true);
  assert.ok(now.to >= text.length - 2 && now.to <= redacted.length);
  assert.equal(goesOn(all(text.repeat(9)), "Now something else begins right after it.", true), false);
  assert.equal(goesOn(all("One. Two. Three."), "One.", false), false, "a part cut shorter by who gives it");
});

test("words end at a space, and a character is never cut in half", () => {
  assert.equal(wordEnd("one two", 1), 3);
  assert.equal(wordEnd("one two", 3), 3);
  assert.equal(wordEnd("one two", 5), 7);
  const face = "a".repeat(10) + "😀" + "b".repeat(60);
  assert.equal(wordEnd(face, 11), 12);
});
