import {
  BookOpen, Briefcase, Bug, Calendar, CalendarClock, ChartColumn, CircleCheckBig, CreditCard, Database, FileText,
  FolderGit2, GitMerge, GitPullRequest, Handshake, HardDrive, ListChecks, ListTodo, Mail, MessageCircleQuestion,
  MessagesSquare, PenTool, ReceiptText, ScanSearch, Sheet, Siren, SquareKanban, Sunrise, Table2, Tag, Target, TextSearch, Ticket,
  Users, type LucideIcon,
} from "lucide-react";

import type { ToolkitID } from "../model/connectedAccounts.ts";
import type { TemplateCategory } from "../model/localBots.ts";

/** A small generic picture before each group of templates, for recognition only (New bot and Automations). */
export const CATEGORY_ICONS: Record<TemplateCategory, LucideIcon> = {
  day: Sunrise, reviews: ScanSearch, checks: CircleCheckBig, repository: FolderGit2, releases: Tag, docs: BookOpen, team: Users, business: Briefcase,
};

/** A line picture of what each connected app is for, shown where its owner has no mark here (`toolkitBrand`,
 *  connectedAccounts.ts): Slack today. The seven whose marks may be taken back all differ too, so a list of them reads as
 *  chosen. */
export const TOOLKIT_ICONS: Record<ToolkitID, LucideIcon> = {
  gmail: Mail, googlecalendar: Calendar, outlook: Mail, slack: MessagesSquare, notion: FileText, linear: ListChecks, sentry: Bug,
  github: GitPullRequest, googledrive: HardDrive, googledocs: FileText, googlesheets: Sheet, googletasks: ListTodo,
  supabase: Database, stripe: CreditCard, todoist: ListTodo, asana: ListChecks, trello: SquareKanban,
  clickup: ListChecks, monday: SquareKanban, hubspot: Handshake, salesforce: Target,
  intercom: MessageCircleQuestion, zendesk: Ticket, google_analytics: ChartColumn, google_search_console: TextSearch,
  microsoft_teams: MessagesSquare, one_drive: HardDrive, confluence: BookOpen, airtable: Table2,
  calendly: CalendarClock, gitlab: GitMerge, pagerduty: Siren, quickbooks: ReceiptText, figma: PenTool,
};

