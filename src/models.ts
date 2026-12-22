export type ModelTier = "free" | "payg";

/**
 * The agnes family is served free of charge; every other model is
 * pay-as-you-go (PAYG) on the gateway.
 */
export function modelTier(id: string): ModelTier {
  return id.toLowerCase().startsWith("agnes") ? "free" : "payg";
}

/** Short badge for lists: `free` or `payg`. */
export function modelTierLabel(id: string): string {
  return modelTier(id);
}
