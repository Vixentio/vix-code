import assert from "node:assert/strict";
import { test } from "node:test";

import { hostList, hostName, otherHost, pullPlace } from "../src/model/codeHost.ts";

test("a pull request link is one strict form, on github.com or on a company's own host", () => {
  assert.deepEqual(pullPlace("https://github.com/acme/web.ui/pull/12"), { host: "github.com", repository: "acme/web.ui", number: 12 });
  assert.deepEqual(pullPlace("https://git.acme.com/ada_acme/web/pull/3"), { host: "git.acme.com", repository: "ada_acme/web", number: 3 });
  for (const bad of [
    null, 4, "", "http://git.acme.com/acme/web/pull/3", "https://git.acme.com:8443/acme/web/pull/3", "https://ada@git.acme.com/acme/web/pull/3",
    "https://GIT.acme.com/acme/web/pull/3", "https://git.acme.com/acme/../pull/3", "https://git.acme.com/acme/web/pull/0", "https://git.acme.com/acme/web/pull/3?x",
    "https://git.acme.com/acme/web/pull/3/files", "https://localhost/acme/web/pull/3", "https://mac.local/acme/web/pull/3", "https://127.0.0.1/acme/web/pull/3",
    "https://host.docker.internal/acme/web/pull/3", "https://ghe/acme/web/pull/3", "https://github.com/ada_acme/web/pull/3", "https://-a.acme.com/acme/web/pull/3",
  ]) assert.equal(pullPlace(bad), null, String(bad));
});

test("a company's host is named, and github.com is GitHub", () => {
  assert.equal(hostName("https://github.com/acme/web/pull/1"), "GitHub");
  assert.equal(otherHost("https://github.com/acme/web/pull/1"), null);
  assert.equal(otherHost("https://git.acme.com/acme/web/pull/1"), "git.acme.com");
  assert.equal(hostList([]), "GitHub");
  assert.equal(hostList(["GitHub", "git.acme.com"]), "GitHub and git.acme.com");
});
