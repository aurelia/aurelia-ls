import {
  aureliaWorkspaceEditContentRevision as digest,
  type ReviewLocation, type RouterMigrationDestination, type RouterMigrationProposal,
  type RouterMigrationSite, type RouterMigrationSiteReview,
} from "@aurelia-ls/language-server/protocol";
import type { AureliaLanguageClientSession } from "../../client-core.js";
import { documentUriIdentityKey } from "../../core/uri-identity.js";
import type { VscodeApi } from "../../vscode-api.js";
import { workspaceFolderContainsUri } from "../../workspace-activation.js";

type Owner = Pick<AureliaLanguageClientSession, "client" | "incarnation">;
type Review = Pick<RouterMigrationSiteReview, "projectRootUri" | "projectKey" | "target" | "targetRevision" | "activeProfile">;
type Range = NonNullable<ReviewLocation["range"]>;
type Api = Pick<VscodeApi, "Uri">;
type Recovery = { status: "none" | "unmatched" } | { status: "matched"; site: RouterMigrationSite };

// Neither document versions nor server ids are stable over Undo, save, reopening
// or reanalysis. Remember only hashes of exact editor-visible images, never a plan.
interface Bookmark {
  readonly kind: RouterMigrationSite["kind"];
  readonly operation: string;
  readonly images: readonly string[];
}
interface ProjectMemory {
  selection: Bookmark | null;
  recentEdits: Bookmark[];
  reminders: { line: string; images: readonly string[] }[];
  omitted: boolean;
}

const maxProjects = 8;
const maxEdits = 8;
const maxReminders = 32;

/** UTF-16 columns, with CRLF counted as a single line break. */
export function postimageRange(start: Range["start"], newText: string): Range {
  const lines = newText.split(/\r\n?|\n/u);
  const end = { line: start.line + lines.length - 1, character: (lines.length === 1 ? start.character : 0) + lines.at(-1)!.length };
  return { start, end };
}

function image(api: Api, review: Review, source: ReviewLocation | null, text: string): string | null {
  if (!source?.range || !source.contentRevision || source.workspaceDependency || !text) return null;
  const key = documentUriIdentityKey(api, source.uri);
  if (!key) return null;
  const uri = api.Uri.parse(source.uri);
  if (uri.query || uri.fragment || !workspaceFolderContainsUri({ uri: api.Uri.parse(review.projectRootUri) }, uri)) return null;
  const { start, end } = source.range;
  const expected = postimageRange(start, text).end;
  if (!Number.isSafeInteger(start.line) || start.line < 0 || !Number.isSafeInteger(start.character) || start.character < 0
    || expected.line !== end.line || expected.character !== end.character) return null;
  return digest(JSON.stringify([key, source.contentRevision, start.line, start.character, end.line, end.character, text]));
}

function matches(api: Api, review: Review, site: RouterMigrationSite, bookmark: Bookmark): boolean {
  if (site.kind !== bookmark.kind || site.operation !== bookmark.operation || !complete(site)) return false;
  const hash = image(api, review, site.source, site.text);
  return hash != null && bookmark.images.includes(hash);
}

// Only an exact source can be re-found. Clipped presentation lists don't
// change its identity: every placement will still be read again before use.
function complete(site: RouterMigrationSite) {
  return site.omissions.every(field => [
    "searchTerms", "owners", "placements", "summary", "manualChecks", "installedVersions", "activeProfiles",
  ].includes(field));
}

function brief(value: string, limit: number): string {
  const line = value.replace(/[\r\n\u2028-\u202e\u2066-\u2069]/gu, " ");
  const chars = Array.from(line);
  return chars.length <= limit ? line : chars.slice(0, limit - 1).join("") + "…";
}

function fate(destination?: RouterMigrationDestination | null): string {
  if (destination == null) return "unresolved";
  const parameters = Object.entries(destination.parameters).map(([key, value]) => ` ${key}=${value}`).join("");
  return brief(destination.component + parameters, 100);
}

/** A corrected site can lose all evidence of the original href. Retain the
 * author's test cases, not a clickable URL or a claim about today's result. */
function* reminders(api: Api, review: Review, change: RouterMigrationProposal) {
  const file = api.Uri.parse(change.source.uri).path.slice(api.Uri.parse(review.projectRootUri).path.length).replace(/^\//u, "");
  const start = change.source.range!.start;
  const label = `${brief(file, 80)}:${start.line + 1}:${start.character + 1}`;
  for (const { owner, placement, before, editedAfter, editedLegacy } of change.placements) {
    const where = brief(placement ?? owner ?? "App", 80);
    for (const [role, url, key] of [
      ["copied link", before?.href, "previousHref"],
      ["written address", before?.address, "previousAddress"],
    ] as const) {
      if (url == null) continue;
      const sample = url.length > 256 || /[\u2028-\u202e\u2066-\u2069]/u.test(url) ? "(URL omitted)" : JSON.stringify(url);
      yield `At edit · old ${role} ${sample} · #2595: ${fate(editedAfter?.[key])} · Legacy: ${fate(editedLegacy?.[key])} · ${where} · ${label} · retest`;
    }
  }
}

/** Volatile presentation hints only. Callers must acquire a new review, bind
 * its guards and use *its* site and placement ids for every subsequent action. */
export class RouterReviewMemory {
  readonly #sessions = new WeakMap<Owner["client"], { incarnation: number; projects: Map<string, ProjectMemory> }>();
  constructor(private readonly api: Api) {}

  #project(owner: Owner, review: Review, create = false): ProjectMemory | undefined {
    const root = documentUriIdentityKey(this.api, review.projectRootUri);
    if (!root) return undefined;
    const key = digest(JSON.stringify([root, review.projectKey, review.activeProfile, review.target, review.targetRevision]));
    let session = this.#sessions.get(owner.client);
    if (session && session.incarnation > owner.incarnation) return undefined;
    if (!session || session.incarnation !== owner.incarnation) {
      session = { incarnation: owner.incarnation, projects: new Map() };
      this.#sessions.set(owner.client, session);
    }
    let state = session.projects.get(key);
    if (create) {
      state ??= { selection: null, recentEdits: [], reminders: [], omitted: false };
      session.projects.delete(key);
      session.projects.set(key, state);
      if (session.projects.size > maxProjects) session.projects.delete(session.projects.keys().next().value!);
    }
    return state;
  }

  select(owner: Owner, review: Review, site: RouterMigrationSite): void {
    const state = this.#project(owner, review, true);
    if (!state) return;
    const hash = complete(site) ? image(this.api, review, site.source, site.text) : null;
    state.selection = !hash ? null : state.recentEdits.find(edit => matches(this.api, review, site, edit))
      ?? { kind: site.kind, operation: site.operation, images: [hash] };
  }

  /** Only after successful applyEdit, using the exact authenticated diff's after text. */
  applied(owner: Owner, review: Review, change: RouterMigrationProposal, after: string): void {
    const state = this.#project(owner, review);
    if (!state || !change.source.range || change.projectKey !== review.projectKey
      || change.projectRootUri !== review.projectRootUri || change.target !== review.target
      || change.targetRevision !== review.targetRevision) return;
    const original = image(this.api, review, change.source, change.oldText);
    if (!original || (state.selection && !state.selection.images.includes(original))) return;
    // History comes from the authenticated successful transaction, not the
    // recoverability of its compact row. It never grants a navigation target.
    const edited = image(this.api, review, {
      ...change.source, contentRevision: digest(after),
      range: postimageRange(change.source.range.start, change.newText),
    }, change.newText);
    const images = edited ? [original, edited] : [original];
    const unique = new Map([...reminders(this.api, review, change)].map(line => [line, { line, images }]));
    for (const reminder of state.reminders) {
      if (!unique.has(reminder.line)) unique.set(reminder.line, { line: reminder.line, images: [...reminder.images] });
    }
    state.omitted ||= unique.size > maxReminders;
    state.reminders = [...unique.values()].slice(0, maxReminders);
    if (!state.selection || !edited) return;
    state.selection = { ...state.selection, images };
    state.recentEdits.unshift(state.selection);
    state.recentEdits.length = Math.min(maxEdits, state.recentEdits.length);
  }

  recover(owner: Owner, review: Review, sites: readonly RouterMigrationSite[]): Recovery {
    const state = this.#project(owner, review);
    if (!state) return { status: "none" };
    const { selection } = state;
    const found = selection && sites.filter(site => matches(this.api, review, site, selection));
    return found?.length === 1 ? { status: "matched", site: found[0]! } : { status: "unmatched" };
  }

  history(owner: Owner, review: Review, site?: RouterMigrationSite): readonly string[] {
    const state = this.#project(owner, review);
    if (!state) return [];
    const key = site && image(this.api, review, site.source, site.text);
    const lines = state.reminders.filter(item => !site || (key && item.images.includes(key))).map(item => item.line);
    if (state.omitted) lines.push("Some earlier URL reminders were omitted. Retest published links separately.");
    return lines;
  }
}
