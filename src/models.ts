export type ModelTier = "free" | "payg";

export function modelTier(id: string): ModelTier {
  return id.toLowerCase().startsWith("agnes") ? "free" : "payg";
}

export function modelTierLabel(id: string): string {
  return modelTier(id);
}
