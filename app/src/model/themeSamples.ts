// The colours of each theme's picture in Settings › General. A theme's tokens apply to the whole window
// (packages/ui/src/neutral.css), so a picture of a theme that isn't chosen can't read them: these are the same values,
// and tests/themeSamples.test.ts holds them to that file.

import type { ThemeId } from "./comfort.ts";

export interface ThemeSample {
  content: string;
  chrome: string;
  raised: string;
  edge: string;
  hairline: string;
  selection: string;
  text: string;
  secondary: string;
}

export const THEME_SAMPLES: Record<Exclude<ThemeId, "system">, ThemeSample> = {
  light: { content: "#FDFCFB", chrome: "#F5F4F2", raised: "#FDFCFB", edge: "#D3D0CC", hairline: "#E5E3E0", selection: "#EAE8E5", text: "#1A1918", secondary: "#53514E" },
  paper: { content: "#FAF7F2", chrome: "#EFECE5", raised: "#F5F2EB", edge: "#CEC8BC", hairline: "#DED9CE", selection: "#E3DFD6", text: "#141210", secondary: "#4E4942" },
  dark: { content: "#11100F", chrome: "#1A1918", raised: "#1C1B1A", edge: "#3A3836", hairline: "#292826", selection: "#292725", text: "#EDECEA", secondary: "#ABA9A6" },
  graphite: { content: "#141416", chrome: "#1D1D20", raised: "#242428", edge: "#3B3B42", hairline: "#313136", selection: "#2E2E33", text: "#F0F0F2", secondary: "#B4B4BA" },
  "warm-dark": { content: "#141210", chrome: "#1D1A17", raised: "#25211D", edge: "#3E3832", hairline: "#332E29", selection: "#302B26", text: "#F2EEE8", secondary: "#BAB2A8" },
};
