// Which vendor's mark names a source or connector: pure, so the tests can ask it without drawing anything. The marks
// themselves are in BrandMark.tsx; where each came from, and on what terms, is in SOURCES.md beside this file.
// A kind with no mark here (Slack, GitLab, anything unknown) keeps the caller's generic picture.

export const BRAND_KINDS = [
  "git", "github", "vercel", "gmail", "googleCalendar", "outlook", "notion", "linear", "googleDrive", "googleDocs",
  "googleSheets", "googleTasks", "googleAnalytics", "googleSearchConsole", "microsoftTeams", "oneDrive",
  "supabase", "stripe", "sentry", "todoist", "asana", "trello", "confluence", "monday", "intercom", "airtable",
  "calendly", "figma",
] as const;

export type BrandKind = (typeof BRAND_KINDS)[number];

/** Each mark's owner's name for the product, as a screen reader says the mark when no label sits beside it. */
export const BRAND_NAMES: Readonly<Record<BrandKind, string>> = {
  git: "Git", github: "GitHub", vercel: "Vercel", gmail: "Gmail", googleCalendar: "Google Calendar",
  outlook: "Outlook", notion: "Notion", linear: "Linear", googleDrive: "Google Drive", googleDocs: "Google Docs",
  googleSheets: "Google Sheets", googleTasks: "Google Tasks", googleAnalytics: "Google Analytics",
  googleSearchConsole: "Google Search Console", microsoftTeams: "Microsoft Teams", oneDrive: "OneDrive",
  supabase: "Supabase", stripe: "Stripe", sentry: "Sentry", todoist: "Todoist", asana: "Asana", trello: "Trello",
  confluence: "Confluence", monday: "monday.com", intercom: "Intercom", airtable: "Airtable", calendly: "Calendly",
  figma: "Figma",
};

/** A bot's own tool on this computer (its `SourceKind`): git, GitHub and Vercel have marks; Vixentio's requests don't. */
export function sourceBrand(kind: string): BrandKind | null {
  return kind === "git" || kind === "github" || kind === "vercel" ? kind : null;
}

const words = (name: string) => name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * A connector the agent lists, by the engine's kind. Mail and calendar don't say whose they are, so the name must:
 * "gmail" as a word for Gmail; "google" or "gcal" as a word for Google Calendar; "outlook" as a word for Outlook (one
 * app for both). A drive's name must too: "google" for Google Drive, "onedrive" for OneDrive. Anything else keeps its
 * generic picture.
 */
export function connectorBrand(kind: string, name: string): BrandKind | null {
  if (kind === "github" || kind === "notion" || kind === "linear") return kind;
  const said = words(name);
  if ((kind === "mail" || kind === "calendar") && said.includes("outlook")) return "outlook";
  if (kind === "mail") return said.includes("gmail") ? "gmail" : null;
  if (kind === "calendar") return said.includes("google") || said.includes("gcal") ? "googleCalendar" : null;
  if (kind === "drive") return said.includes("google") ? "googleDrive" : said.includes("onedrive") ? "oneDrive" : null;
  return null;
}

/** An app named in words (an idea's "needs"), by its exact product name, whatever the case. */
export function brandNamed(word: string): BrandKind | null {
  const wanted = word.trim().toLowerCase();
  return BRAND_KINDS.find((kind) => BRAND_NAMES[kind].toLowerCase() === wanted) ?? null;
}
