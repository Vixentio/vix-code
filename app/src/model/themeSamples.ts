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
  light: { content: "#FFFFFF", chrome: "#F4F4F4", raised: "#F8F8F8", edge: "#D6D6D6", hairline: "#E4E4E4", selection: "#E9E9E9", text: "#0A0A0A", secondary: "#525252" },
  paper: { content: "#FAF7F2", chrome: "#EFECE5", raised: "#F5F2EB", edge: "#CEC8BC", hairline: "#DED9CE", selection: "#E3DFD6", text: "#141210", secondary: "#4E4942" },
  dark: { content: "#0B0B0B", chrome: "#161616", raised: "#1C1C1C", edge: "#303030", hairline: "#262626", selection: "#242424", text: "#EDEDED", secondary: "#A3A3A3" },
  graphite: { content: "#141416", chrome: "#1D1D20", raised: "#242428", edge: "#3B3B42", hairline: "#313136", selection: "#2E2E33", text: "#F0F0F2", secondary: "#B4B4BA" },
  "warm-dark": { content: "#141210", chrome: "#1D1A17", raised: "#25211D", edge: "#3E3832", hairline: "#332E29", selection: "#302B26", text: "#F2EEE8", secondary: "#BAB2A8" },
};
