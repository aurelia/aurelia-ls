import type { RouterMigrationDestination, RouterMigrationOutcome } from "@aurelia-ls/language-server/protocol";

// URL inputs belong to the unedited active source. Their entry results
// belong to the router and source variant being inspected, never the menu.
export function activeUrls(active: RouterMigrationOutcome | null) {
  return [
    { field: "previousHref", label: "active href", role: "Copied link", url: active?.href },
    { field: "previousAddress", label: "active written address", role: "Written address",
      url: active?.disposition === "generated" ? null : active?.address },
  ] as const;
}

export function urlSample(url: string, limit = 256): string {
  const quoted = JSON.stringify(url);
  return quoted.length > limit || /[\u2028-\u202e\u2066-\u2069]/u.test(url) ? "(URL omitted)" : quoted;
}

export function brief(value: string, limit: number): string {
  const line = value.replace(/[\r\n\u2028-\u202e\u2066-\u2069]/gu, " ");
  const chars = Array.from(line);
  return chars.length <= limit ? line : chars.slice(0, limit - 1).join("") + "…";
}

export function entryDestination(destination?: RouterMigrationDestination | null): string {
  if (destination == null) return "unresolved";
  const parameters = Object.entries(destination.parameters).map(([key, value]) => ` ${key}=${value}`).join("");
  return brief(destination.component + parameters, 100);
}
