import assert from "node:assert/strict";
import { test } from "node:test";

import { opens, parseDeployments } from "../src/model/deployments.ts";

const sha = "a".repeat(40);
const one = (extra = {}) => ({ id: 1, environment: "Preview", state: "ready", host: "web.acme.example", at: "2026-12-21T10:00:00Z", ...extra });

test("deployments are read field by field and open only when ready with a host", () => {
  const read = parseDeployments({ sha, deployments: [one(), one({ id: 2, state: "failed" }), one({ id: 3, host: null }), one({ id: 4, state: "x", environment: "", at: 5 }), one({ id: "5" }), null] })!;
  assert.deepEqual(read.list.map((each) => [each.id, each.state, opens(each)]), [[1, "ready", true], [2, "failed", false], [3, "ready", false], [4, "unknown", false]]);
  assert.deepEqual([read.list[3]!.environment, read.list[3]!.at], ["Unnamed environment", null]);
  for (const host of ["https://web.acme.example", "web.acme.example/x", "localhost", "a b.example", "WEB.example", "user@web.example"]) {
    assert.equal(parseDeployments({ sha, deployments: [one({ host })] })!.list[0]!.host, null, host);
  }
  for (const bad of [null, {}, { sha: "abc", deployments: [] }, { sha }]) assert.equal(parseDeployments(bad), null);
});
