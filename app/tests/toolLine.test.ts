import assert from "node:assert/strict";
import test from "node:test";
import { parseEarlier } from "../src/model/restore.ts";
import { toolLine, toolParts } from "../src/model/toolLine.ts";

test("Vix Code's own tools read as words, live and in saved requests", () => {
  assert.equal(toolLine("Ask Vixentio (vixentio_web_open)"), "Open a page in the browser");
  assert.equal(toolLine("Ask Vixentio (vixentio_web_proof)"), "Save a picture for your review");
  // One this window doesn't know yet keeps its name, readable.
  assert.equal(toolLine("Ask Vixentio (vixentio_new_tool)"), "Use Vixentio: new tool");
  for (const line of ["Edit src/App.jsx", "Run echo 'Ask Vixentio (vixentio_web_open)'", "Ask Vixentio (constructor)", ""]) assert.equal(toolLine(line), line);
  const saved = parseEarlier({ from: 0, items: [{ kind: "tool", id: "a", summary: "Ask Vixentio (vixentio_web_snapshot)", succeeded: true }] });
  assert.equal(saved?.items[0]?.kind === "tool" && saved.items[0].summary, "Look at the page");
});

test("only a file or a command is drawn as code", () => {
  assert.deepEqual(toolParts("Edit src/App.jsx"), { action: "Edit", target: "src/App.jsx", browser: false });
  assert.deepEqual(toolParts("Open a page in the browser"), { action: "Open a page in the browser", target: "", browser: true });
});

test("its own tools are never counted as file reads, checks or searches", () => {
  const names = ["web_snapshot", "web_console", "design_tokens", "memory_get", "memory_search", "history_get", "history_search", "web_start_server"];
  for (const name of names) assert.doesNotMatch(toolLine(`Ask Vixentio (vixentio_${name})`), /^(read|run|ran|search)\b/i);
});
