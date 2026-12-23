import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { BRAND_KINDS, BRAND_NAMES, brandNamed, connectorBrand, sourceBrand } from "../../packages/ui/src/brands/brandFor.ts";

test("a bot's own tools get their vendor's mark; Vixentio's requests and a connector don't", () => {
  assert.equal(sourceBrand("git"), "git");
  assert.equal(sourceBrand("github"), "github");
  assert.equal(sourceBrand("vercel"), "vercel");
  assert.equal(sourceBrand("vixentio"), null);
  assert.equal(sourceBrand("connector"), null);
});

test("a connector gets a mark only when its kind names one vendor", () => {
  assert.equal(connectorBrand("github", "github"), "github");
  assert.equal(connectorBrand("notion", "Notion"), "notion");
  assert.equal(connectorBrand("linear", "Linear"), "linear");
  // Slack has no mark we may draw; anything else keeps the generic picture.
  assert.equal(connectorBrand("slack", "Slack"), null);
  assert.equal(connectorBrand("other", "internal-docs"), null);
  assert.equal(connectorBrand("other", "linear-algebra"), null);
});

test("mail, calendar and a drive are a vendor's only when the connector's name says which", () => {
  assert.equal(connectorBrand("mail", "claude.ai Gmail"), "gmail");
  assert.equal(connectorBrand("mail", "gmail"), "gmail");
  assert.equal(connectorBrand("mail", "Outlook"), "outlook");
  assert.equal(connectorBrand("mail", "claude.ai Outlook Mail"), "outlook");
  assert.equal(connectorBrand("mail", "outlookish"), null);
  assert.equal(connectorBrand("mail", "Mail"), null);
  assert.equal(connectorBrand("mail", "notgmailish"), null);
  assert.equal(connectorBrand("calendar", "Google Calendar"), "googleCalendar");
  assert.equal(connectorBrand("calendar", "claude.ai Google Calendar"), "googleCalendar");
  assert.equal(connectorBrand("calendar", "gcal"), "googleCalendar");
  assert.equal(connectorBrand("calendar", "Outlook Calendar"), "outlook");
  assert.equal(connectorBrand("other", "Outlook"), null);
  assert.equal(connectorBrand("calendar", "Calendar"), null);
  assert.equal(connectorBrand("drive", "claude.ai Google Drive"), "googleDrive");
  assert.equal(connectorBrand("drive", "OneDrive"), "oneDrive");
  assert.equal(connectorBrand("drive", "Drive"), null);
});

test("an app named in words gets its mark only by its exact name", () => {
  assert.equal(brandNamed("Linear"), "linear");
  assert.equal(brandNamed("notion"), "notion");
  assert.equal(brandNamed("Google Calendar"), "googleCalendar");
  assert.equal(brandNamed("GitHub"), "github");
  assert.equal(brandNamed("Mail"), null);
  for (const name of ["Slack", "GitLab", "HubSpot", "Salesforce", "Zendesk", "QuickBooks", "ClickUp", "PagerDuty"]) assert.equal(brandNamed(name), null, name);
  assert.equal(brandNamed("Outlook"), "outlook");
  assert.equal(brandNamed("Linear issues"), null);
});

test("each connected app with a mark is found by its product name, and the ones whose owners don't allow it are not", () => {
  const marked = [
    "GitHub", "Google Drive", "Google Docs", "Google Sheets", "Google Tasks", "Google Analytics", "Google Search Console",
    "Microsoft Teams", "OneDrive", "Supabase", "Stripe", "Sentry", "Todoist", "Asana", "Trello", "Confluence", "monday.com",
    "Intercom", "Airtable", "Calendly", "Figma",
  ];
  for (const name of marked) {
    const kind = brandNamed(name);
    assert.ok(kind, name);
    assert.equal(BRAND_NAMES[kind], name);
  }
  // SOURCES.md, "Not drawn, and why".
  assert.equal(brandNamed("Slack"), null);
});

test("every mark has its owner's name, for a screen reader when no label is beside it", () => {
  for (const kind of BRAND_KINDS) assert.ok(BRAND_NAMES[kind].length > 0, kind);
});

// The marks are drawn from path data the build bundles: nothing is fetched, run or referenced when the window draws them.
// `url(#…)` alone is let through: a mark's own gradient, drawn beside it (Supabase's).
test("the marks' files hold plain shapes only: no script, link, foreign content, style or raw colour", () => {
  const dir = new URL("../../packages/ui/src/brands/", import.meta.url);
  const files = readdirSync(dir).filter((name) => /\.(tsx?|svg)$/.test(name));
  assert.ok(files.includes("BrandMark.tsx"));
  for (const name of files) {
    const text = readFileSync(new URL(name, dir), "utf8");
    for (const banned of [/<script/i, /foreignObject/i, /href/i, /xlink/i, /\bstyle=/i, /url\((?!#)/i, /dangerouslySetInnerHTML/, /\bon[A-Z][a-z]+=/, /https?:\/\//]) {
      assert.ok(!banned.test(text), `${name} has ${banned}`);
    }
    assert.ok(!/#[0-9A-Fa-f]{3,8}\b/.test(text), `${name} names a raw colour; colours live in brands.css`);
  }
});
