import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { THEMES } from "../src/model/comfort.ts";
import { THEME_SAMPLES, type ThemeSample } from "../src/model/themeSamples.ts";

const css = readFileSync(new URL("../../packages/ui/src/neutral.css", import.meta.url), "utf8");
const TOKENS: Record<keyof ThemeSample, string> = {
  content: "surface-content", chrome: "surface-chrome", raised: "surface-raised", edge: "edge", hairline: "hairline",
  selection: "selection", text: "text-primary", secondary: "text-secondary",
};

test("each theme's picture is drawn in that theme's own colours", () => {
  for (const theme of THEMES) {
    if (theme.id === "system") continue;
    const selector = theme.palette ? `:root[data-theme="${theme.scheme}"][data-palette="${theme.palette}"] {` : theme.scheme === "light" ? ":root {" : ':root[data-theme="dark"] {';
    const start = css.indexOf(selector);
    assert.ok(start >= 0, `${theme.id}: its rule is in neutral.css`);
    const rule = css.slice(start, css.indexOf("}", start));
    for (const [part, token] of Object.entries(TOKENS) as [keyof ThemeSample, string][]) {
      const value = rule.match(new RegExp(`--vx-${token}: (#[0-9A-F]{6});`))?.[1];
      assert.equal(THEME_SAMPLES[theme.id][part], value, `${theme.id}: ${part} is --vx-${token}`);
    }
  }
});
