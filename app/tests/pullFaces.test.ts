import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("../src/ui/pull.css", import.meta.url), "utf8");

/** oklch to the relative luminance WCAG measures with. */
function luminance(lightness: number, chroma: number, hue: number): number {
  const a = chroma * Math.cos((hue * Math.PI) / 180), b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  const [red, green, blue] = rgb.map((part) => Math.min(1, Math.max(0, part)));
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}

test("initials are readable on every hue, light and dark", () => {
  const looks = [...css.matchAll(/\.pull-face \{ background: oklch\(([\d.]+) ([\d.]+) var\(--hue\)\); color: oklch\(([\d.]+) ([\d.]+) var\(--hue\)\); \}/g)].map((match) => match.slice(1).map(Number));
  const hues = [...css.matchAll(/--hue: (\d+);/g)].map((match) => Number(match[1]));
  assert.equal(looks.length, 2);
  assert.equal(hues.length, 6);
  for (const [backL, backC, inkL, inkC] of looks) for (const hue of hues) {
    const [one, two] = [luminance(backL!, backC!, hue), luminance(inkL!, inkC!, hue)].sort((a, b) => b - a);
    const contrast = (one! + 0.05) / (two! + 0.05);
    assert.ok(contrast >= 6.5, `${hue}: ${contrast.toFixed(2)}`);
  }
});
