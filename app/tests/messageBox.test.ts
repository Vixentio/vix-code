import assert from "node:assert/strict";
import { test } from "node:test";

import { fitToWords } from "../src/ui/messageBox.ts";

test("a message box that takes the height of its words never lets its place get lower on the way", () => {
  const LINE = 18, heights: number[] = [];
  let words = 3 * LINE;
  const px = (value: string) => parseFloat(value) || 0;
  const style = (known: Record<string, string>) => new Proxy(known, { set: (all, key, value) => { all[key as string] = value; heights.push(place.offsetHeight); return true; } });
  const box = { style: {} as Record<string, string>, parentElement: null as unknown, get scrollHeight() { return Math.max(words, this.style.height === "auto" ? LINE : px(this.style.height!)); } };
  const place = { style: {} as Record<string, string>, get offsetHeight() { return Math.max(px(this.style.minHeight ?? ""), box.style.height === "auto" ? LINE : px(box.style.height!)); } };
  box.style = style({ height: `${3 * LINE}px` });
  place.style = style({ minHeight: "" });
  box.parentElement = place;
  fitToWords(box as unknown as HTMLTextAreaElement);
  assert.deepEqual([...new Set(heights)], [3 * LINE], "it stands still while it is measured");
  words = 4 * LINE;
  fitToWords(box as unknown as HTMLTextAreaElement);
  assert.equal(place.offsetHeight, 4 * LINE);
  words = LINE;
  fitToWords(box as unknown as HTMLTextAreaElement);
  assert.deepEqual([place.offsetHeight, place.style.minHeight], [LINE, ""], "and gets lower with its words, once");
});
