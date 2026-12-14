import type { ClientFeature } from "../core/feature.js";
import { CommandFeatures } from "./commands/index.js";
import { RenameFeature } from "./rename/rename-feature.js";
import { ViewFeatures } from "./views/index.js";

/** Explicit activation order for the retained client-owned surfaces. */
export const DefaultFeatures: readonly ClientFeature[] = [
  ...CommandFeatures,
  RenameFeature,
  ...ViewFeatures,
];
