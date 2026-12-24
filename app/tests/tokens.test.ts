import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The palette's contrast, measured from the token files themselves (packages/ui/src): semantic.css (the web's roles),
// then neutral.css over it, as the app imports them. Light and dark must each clear WCAG's bars wherever the tokens
// meet: text 4.5:1, state dots, icons, control edges and the focus ring 3:1.

const read = (name: string) => readFileSync(new URL(`../../packages/ui/src/${name}`, import.meta.url), "utf8");

/** The `--vx-*` hex values of one rule block (`:root {` or `:root[data-theme="dark"] {`), outside @media. */
function block(css: string, selector: string): Record<string, string> {
  const body = css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
  const start = body.indexOf(`${selector} {`);
  if (start < 0) return {};
  const end = body.indexOf("}", start);
  const values: Record<string, string> = {};
  for (const [, name, value] of body.slice(start, end).matchAll(/--(vx-[a-z-]+):\s*(#[0-9A-Fa-f]{6})\s*;/g)) values[name!] = value!;
  return values;
}

function palette(theme: "light" | "dark"): Record<string, string> {
  const selector = theme === "light" ? ":root" : ':root[data-theme="dark"]';
  return { ...block(read("semantic.css"), selector), ...block(read("neutral.css"), selector) };
}

const channel = (value: number) => {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex).map(channel) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
function ratio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
/** `amount` of `top` over `base`, as color-mix in srgb and the rgb()/alpha washes compose. */
function over(top: string, base: string, amount: number): string {
  const [t, b] = [rgb(top), rgb(base)];
  return `#${t.map((value, i) => Math.round(value * amount + b[i]! * (1 - amount)).toString(16).padStart(2, "0")).join("")}`;
}

for (const theme of ["light", "dark"] as const) {
  const p = palette(theme);
  const v = (name: string) => {
    const value = p[name];
    assert.ok(value, `${theme}: --${name} is set`);
    return value;
  };
  const hover = (base: string) => over(theme === "light" ? "#000000" : "#FFFFFF", base, theme === "light" ? 0.04 : 0.05);
  const surfaces = {
    content: v("vx-surface-content"),
    chrome: v("vx-surface-chrome"),
    raised: v("vx-surface-raised"),
    selection: v("vx-selection"),
    "hover on chrome": hover(v("vx-surface-chrome")),
    "hover on content": hover(v("vx-surface-content")),
  };

  test(`${theme}: primary, secondary and tertiary text read at 4.5:1 on every surface, the selection and a hover included`, () => {
    for (const [where, surface] of Object.entries(surfaces)) {
      for (const text of ["vx-text-primary", "vx-text-secondary", "vx-text-tertiary"]) {
        assert.ok(ratio(v(text), surface) >= 4.5, `${theme}: --${text} on ${where} is ${ratio(v(text), surface).toFixed(2)}`);
      }
    }
  });

  test(`${theme}: the accent, the agent's violet and the status words read at 4.5:1 on content, chrome and the selection`, () => {
    for (const [where, surface] of Object.entries({ content: surfaces.content, chrome: surfaces.chrome, selection: surfaces.selection })) {
      for (const text of ["vx-accent-text", "vx-agent", "vx-success", "vx-warning", "vx-danger"]) {
        assert.ok(ratio(v(text), surface) >= 4.5, `${theme}: --${text} on ${where} is ${ratio(v(text), surface).toFixed(2)}`);
      }
    }
    assert.ok(ratio(v("vx-accent-label"), v("vx-accent-fill")) >= 4.5, `${theme}: the primary button's label`);
  });

  test(`${theme}: the diff's and highlighter's colours read at 4.5:1 on their washes and in a code block`, () => {
    const content = surfaces.content;
    const washes: [string, string][] = [["vx-success", over(v("vx-success"), content, 0.12)], ["vx-danger", over(v("vx-danger"), content, 0.1)]];
    for (const [text, wash] of washes) {
      assert.ok(ratio(v(text), wash) >= 4.5, `${theme}: --${text} on its wash is ${ratio(v(text), wash).toFixed(2)}`);
      assert.ok(ratio(v("vx-text-primary"), wash) >= 4.5, `${theme}: code on the ${text} wash`);
    }
    // A code block is the chrome surface (markdown.css); its own colours are measured below.
    for (const text of ["vx-text-tertiary", "vx-text-secondary", "vx-agent", "vx-success", "vx-warning", "vx-danger"]) {
      assert.ok(ratio(v(text), surfaces.chrome) >= 4.5, `${theme}: --${text} in a code block is ${ratio(v(text), surfaces.chrome).toFixed(2)}`);
    }
  });

  test(`${theme}: find's highlights read at 4.5:1 under primary text, and a whole matched row under every text`, () => {
    for (const mark of ["vx-find", "vx-find-current"]) {
      assert.ok(ratio(v("vx-text-primary"), v(mark)) >= 4.5, `${theme}: text on --${mark} is ${ratio(v("vx-text-primary"), v(mark)).toFixed(2)}`);
    }
    // A row whose words can't be marked one by one is washed whole (half the highlight over the work area).
    const row = over(v("vx-find"), surfaces.content, 0.5);
    for (const text of ["vx-text-primary", "vx-text-secondary", "vx-text-tertiary"]) {
      assert.ok(ratio(v(text), row) >= 4.5, `${theme}: --${text} on a matched row is ${ratio(v(text), row).toFixed(2)}`);
    }
    // The current match stands apart from the others by more than its colour (an underline and the row's outline),
    // and the focus ring that outlines its row stands at 3:1 on the work area.
    assert.notEqual(v("vx-find"), v("vx-find-current"));
    assert.ok(ratio(v("vx-focus"), surfaces.content) >= 3);
  });

  test(`${theme}: state dots, control edges and the focus ring stand at 3:1 against what they sit on`, () => {
    for (const [where, surface] of Object.entries({ content: surfaces.content, chrome: surfaces.chrome, raised: surfaces.raised, selection: surfaces.selection })) {
      assert.ok(ratio(v("vx-focus"), surface) >= 3, `${theme}: the focus ring on ${where} is ${ratio(v("vx-focus"), surface).toFixed(2)}`);
      for (const dot of ["vx-accent-text", "vx-success", "vx-warning", "vx-danger", "vx-text-tertiary"]) {
        assert.ok(ratio(v(dot), surface) >= 3, `${theme}: a --${dot} dot on ${where}`);
      }
    }
    for (const where of ["content", "chrome"] as const) {
      assert.ok(ratio(v("vx-border-control"), surfaces[where]) >= 3, `${theme}: a control's edge on ${where} is ${ratio(v("vx-border-control"), surfaces[where]).toFixed(2)}`);
    }
  });
}

test("light keeps its surfaces apart: the work area, the chrome and the selection are three steps, white the lightest", () => {
  const p = palette("light");
  assert.ok(luminance(p["vx-surface-chrome"]!) < luminance(p["vx-surface-content"]!));
  assert.ok(luminance(p["vx-selection"]!) < luminance(p["vx-surface-chrome"]!));
  // A grey fill alone would vanish on the chrome, so a light filled control carries an edge (base.css).
  assert.match(read("neutral.css"), /--vx-fill-edge: var\(--vx-border-control\)/);
});

test("a running dot's pulse never fades below 3:1, in either theme, on any surface it sits on", () => {
  const faintest = Number(/@keyframes vx-pulse \{[^}]*\}\s*50% \{ opacity: ([\d.]+); \}/.exec(read("base.css"))?.[1]);
  assert.ok(faintest > 0 && faintest <= 1, "the pulse's faintest step is read from base.css");
  for (const theme of ["light", "dark"] as const) {
    const p = palette(theme);
    for (const surface of [p["vx-surface-content"]!, p["vx-surface-chrome"]!, p["vx-selection"]!]) {
      const dot = over(p["vx-accent-text"]!, surface, faintest);
      assert.ok(ratio(dot, surface) >= 3, `${theme}: the pulse at ${faintest} on ${surface} is ${ratio(dot, surface).toFixed(2)}`);
    }
  }
});

// What came in on 2026-12-19: the bot faces' rings wherever a face sits, the Bots tree's status lines and counts and
// the bot home's footers (secondary and tertiary text on chrome, content and the selection, above), the status bar's
// agents line, and the app's own select (its button's fill, its raised list and the hovered option).
for (const theme of ["light", "dark"] as const) {
  const p = palette(theme);
  const v = (name: string) => {
    const value = p[name];
    assert.ok(value, `${theme}: --${name} is set`);
    return value;
  };
  const hover = (base: string) => over(theme === "light" ? "#000000" : "#FFFFFF", base, theme === "light" ? 0.04 : 0.05);

  test(`${theme}: a bot face's rings stand at 3:1 on the tree, the work area, the selection and a sheet`, () => {
    const under = { chrome: v("vx-surface-chrome"), content: v("vx-surface-content"), selection: v("vx-selection"), raised: v("vx-surface-raised") };
    for (const [where, surface] of Object.entries(under)) {
      for (const ring of ["vx-accent-text", "vx-warning", "vx-danger"]) {
        assert.ok(ratio(v(ring), surface) >= 3, `${theme}: the --${ring} ring on ${where} is ${ratio(v(ring), surface).toFixed(2)}`);
      }
    }
  });

  test(`${theme}: the status bar's agents line and the select read at 4.5:1, its chevron and check at 3:1`, () => {
    assert.ok(ratio(v("vx-text-secondary"), v("vx-surface-chrome")) >= 4.5, `${theme}: the status bar's agents line`);
    const fill = v("vx-fill");
    const list = v("vx-surface-raised");
    const option = hover(list);
    assert.ok(ratio(v("vx-text-primary"), fill) >= 4.5, `${theme}: the select's choice on its fill is ${ratio(v("vx-text-primary"), fill).toFixed(2)}`);
    assert.ok(ratio(v("vx-text-tertiary"), fill) >= 3, `${theme}: the select's chevron on its fill is ${ratio(v("vx-text-tertiary"), fill).toFixed(2)}`);
    assert.ok(ratio(v("vx-text-primary"), option) >= 4.5, `${theme}: a hovered option is ${ratio(v("vx-text-primary"), option).toFixed(2)}`);
    assert.ok(ratio(v("vx-text-secondary"), option) >= 3, `${theme}: the check on a hovered option is ${ratio(v("vx-text-secondary"), option).toFixed(2)}`);
  });
}

// The tree's state shapes (packages/ui/src/stateGlyphs.ts): each state has a shape of its own, and each shape's ink
// stands at 3:1 on the tree's chrome, a hovered row, the selection and the work area, in both themes.
import { GLYPH_SHAPE, GLYPH_TOKEN } from "../../packages/ui/src/stateGlyphs.ts";

test("every state draws its own shape, so none is told apart by colour alone", () => {
  const shapes = Object.values(GLYPH_SHAPE);
  assert.equal(new Set(shapes).size, shapes.length, `shapes: ${shapes.join(", ")}`);
  assert.deepEqual(Object.keys(GLYPH_SHAPE).sort(), Object.keys(GLYPH_TOKEN).sort());
});

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: the tree's state shapes stand at 3:1 on the chrome, a hovered row, the selection and the work area`, () => {
    const p = palette(theme);
    const chrome = p["vx-surface-chrome"]!;
    const hover = over(theme === "light" ? "#000000" : "#FFFFFF", chrome, theme === "light" ? 0.04 : 0.05);
    const under = { chrome, "hover on chrome": hover, selection: p["vx-selection"]!, content: p["vx-surface-content"]! };
    for (const [kind, token] of Object.entries(GLYPH_TOKEN)) {
      const ink = p[token];
      assert.ok(ink, `${theme}: --${token} is set`);
      for (const [where, surface] of Object.entries(under)) {
        assert.ok(ratio(ink, surface) >= 3, `${theme}: the ${kind} shape (--${token}) on ${where} is ${ratio(ink, surface).toFixed(2)}`);
      }
    }
  });
}

/** Extracts `--vx-*` hex values from a selector inside `@media (prefers-contrast: more) { ... }`. */
function highContrastBlock(css: string, selector: string): Record<string, string> {
  const mediaMatch = /@media\s*\(prefers-contrast:\s*more\)\s*\{([\s\S]*)\}\s*$/.exec(css);
  if (!mediaMatch) return {};
  const inner = mediaMatch[1]!;
  const start = inner.indexOf(`${selector} {`);
  if (start < 0) return {};
  const end = inner.indexOf("}", start);
  const values: Record<string, string> = {};
  for (const [, name, value] of inner.slice(start, end).matchAll(/--(vx-[a-z-]+):\s*(#[0-9A-Fa-f]{6})\s*;/g)) values[name!] = value!;
  return values;
}

const ALL_THEMES: readonly {
  name: string;
  base: "light" | "dark";
  selector: string | null;
}[] = [
  { name: "light", base: "light", selector: null },
  { name: "paper", base: "light", selector: ':root[data-theme="light"][data-palette="paper"]' },
  { name: "dark", base: "dark", selector: null },
  { name: "graphite", base: "dark", selector: ':root[data-theme="dark"][data-palette="graphite"]' },
  { name: "warm-dark", base: "dark", selector: ':root[data-theme="dark"][data-palette="warm-dark"]' },
];

function fullPalette(theme: (typeof ALL_THEMES)[number], highContrast: boolean): Record<string, string> {
  const semantic = read("semantic.css");
  const neutral = read("neutral.css");
  const baseSelector = theme.base === "light" ? ":root" : ':root[data-theme="dark"]';
  const result: Record<string, string> = {
    ...block(semantic, baseSelector),
    ...block(neutral, baseSelector),
    ...(theme.selector ? block(neutral, theme.selector) : {}),
  };
  if (highContrast) {
    Object.assign(
      result,
      highContrastBlock(semantic, baseSelector),
      highContrastBlock(neutral, baseSelector),
      theme.selector ? highContrastBlock(neutral, theme.selector) : {},
    );
  }
  return result;
}

for (const theme of ALL_THEMES) {
  for (const highContrast of [false, true]) {
    const tag = highContrast ? `${theme.name} (high contrast)` : theme.name;
    test(`${tag}: every text token reads at 4.5:1 and every control/dot/focus token at 3:1`, () => {
      const p = fullPalette(theme, highContrast);
      const v = (name: string) => {
        const value = p[name];
        assert.ok(value, `${tag}: --${name} is set`);
        return value;
      };
      const hover = (base: string) => over(theme.base === "light" ? "#000000" : "#FFFFFF", base, theme.base === "light" ? 0.04 : 0.05);
      const surfaces = {
        content: v("vx-surface-content"),
        chrome: v("vx-surface-chrome"),
        raised: v("vx-surface-raised"),
        selection: v("vx-selection"),
        "hover on chrome": hover(v("vx-surface-chrome")),
        "hover on content": hover(v("vx-surface-content")),
      };
      for (const [where, surface] of Object.entries(surfaces)) {
        for (const text of ["vx-text-primary", "vx-text-secondary", "vx-text-tertiary"]) {
          assert.ok(ratio(v(text), surface) >= 4.5, `${tag}: --${text} on ${where} is ${ratio(v(text), surface).toFixed(2)}`);
        }
      }
      for (const [where, surface] of Object.entries({ content: surfaces.content, chrome: surfaces.chrome, selection: surfaces.selection })) {
        for (const text of ["vx-accent-text", "vx-agent", "vx-success", "vx-warning", "vx-danger"]) {
          assert.ok(ratio(v(text), surface) >= 4.5, `${tag}: --${text} on ${where} is ${ratio(v(text), surface).toFixed(2)}`);
        }
      }
      assert.ok(ratio(v("vx-accent-label"), v("vx-accent-fill")) >= 4.5, `${tag}: primary button label`);
      for (const [where, surface] of Object.entries({ content: surfaces.content, chrome: surfaces.chrome, raised: surfaces.raised, selection: surfaces.selection })) {
        assert.ok(ratio(v("vx-focus"), surface) >= 3, `${tag}: focus ring on ${where} is ${ratio(v("vx-focus"), surface).toFixed(2)}`);
        for (const dot of ["vx-accent-text", "vx-success", "vx-warning", "vx-danger", "vx-text-tertiary"]) {
          assert.ok(ratio(v(dot), surface) >= 3, `${tag}: --${dot} dot on ${where}`);
        }
      }
      for (const where of ["content", "chrome"] as const) {
        assert.ok(ratio(v("vx-border-control"), surfaces[where]) >= 3, `${tag}: control edge on ${where} is ${ratio(v("vx-border-control"), surfaces[where]).toFixed(2)}`);
      }
      for (const mark of ["vx-find", "vx-find-current"]) {
        assert.ok(ratio(v("vx-text-primary"), v(mark)) >= 4.5, `${tag}: text on --${mark} is ${ratio(v("vx-text-primary"), v(mark)).toFixed(2)}`);
      }
      const washes: [string, string][] = [["vx-success", over(v("vx-success"), surfaces.content, 0.12)], ["vx-danger", over(v("vx-danger"), surfaces.content, 0.1)]];
      for (const [text, wash] of washes) {
        assert.ok(ratio(v(text), wash) >= 4.5, `${tag}: --${text} on its wash is ${ratio(v(text), wash).toFixed(2)}`);
        assert.ok(ratio(v("vx-text-primary"), wash) >= 4.5, `${tag}: code on ${text} wash`);
      }
      assert.ok(ratio(v("vx-text-primary"), v("vx-fill")) >= 4.5, `${tag}: text on fill`);
      assert.ok(ratio(v("vx-text-tertiary"), v("vx-fill")) >= 3, `${tag}: chevron on fill`);
      // "Needs you": its words on the yellow, and the Cube's ink outline on it (the yellow alone is never the only sign).
      assert.ok(ratio(v("vx-signal-label"), v("vx-signal")) >= 4.5, `${tag}: "Needs you" on its yellow`);
      // Code, on the work area, in a code block and on a diff's added and removed lines.
      const under = { content: surfaces.content, chrome: surfaces.chrome, added: over(v("vx-success"), surfaces.content, 0.12), removed: over(v("vx-danger"), surfaces.content, 0.1) };
      for (const role of ["keyword", "function", "type", "string", "comment", "line"]) {
        for (const [where, surface] of Object.entries(under)) {
          assert.ok(ratio(v(`vx-syn-${role}`), surface) >= 4.5, `${tag}: code's ${role} on ${where} is ${ratio(v(`vx-syn-${role}`), surface).toFixed(2)}`);
        }
      }
      for (const [kind, token] of Object.entries(GLYPH_TOKEN)) {
        for (const [where, surface] of Object.entries({ content: surfaces.content, chrome: surfaces.chrome, selection: surfaces.selection })) {
          assert.ok(ratio(v(token), surface) >= 3, `${tag}: ${kind} glyph on ${where}`);
        }
      }
    });
  }
}
