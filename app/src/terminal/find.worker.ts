// Runs a pattern over a terminal's text away from the window, which stops it when it takes too long (findPattern.ts).

import { findInRows, type FindOptions, type Row } from "./find.ts";

addEventListener("message", ({ data }: MessageEvent<{ rows: Row[]; query: string; cols: number; options: FindOptions }>) => {
  postMessage(findInRows(data.rows, data.query, data.cols, data.options));
});
