import type { RouterMigrationEditParams, RouterMigrationParams, RouterMigrationSiteReview } from "@aurelia-ls/language-server/protocol";

type Target = RouterMigrationParams["target"];
type Review = Pick<RouterMigrationSiteReview, "target" | "activeProfile">;

// These are explicit user choices, never inferred from an advertised package
// version or the active profile. The server alone can authorize a proposal.
export const candidate = "candidate-5e3888dfe6" satisfies Target;
export const freeze = "freeze-5ca34bb1f0" satisfies Target;
export const corrected = "redesign-2595-a46dfd2565" satisfies Target;

export const previews = [candidate, freeze] as const;
export type Preview = typeof previews[number];

export function isFullPreview(value: unknown): value is Preview {
  return value === candidate || value === freeze;
}

export function previewRevision(target: Preview) {
  return target.slice(target.indexOf("-") + 1);
}

/** Keep the exact project setting and request IDs separate from visible target names. */
export function routerProfile(value: string | null) {
  if (value === candidate) return "2.0 candidate";
  return value === freeze ? "2.0 preview" : value ?? "unknown";
}

export function routerName(target: Target) {
  return isFullPreview(target) ? routerProfile(target) : "#2595";
}

export function previewTarget({ target, activeProfile }: Review): RouterMigrationEditParams["target"] | null {
  return target !== activeProfile && (target === corrected || isFullPreview(target)) ? target : null;
}
