import type { ThemeMode } from "../settings.ts";

/**
 * The zelapi design tokens, mapped onto a terminal.
 *
 * The web palette is dark and warm with a single orange accent; each mode
 * keeps the same role names, one hex per role, so a screen reads like the
 * site in both.
 */
export interface Theme {
  background: string;
  surface: string;
  surfaceRaised: string;
  border: string;
  borderMuted: string;
  text: string;
  textSecondary: string;
  muted: string;
  mutedStrong: string;
  accent: string;
  accentSoft: string;
  accentDeep: string;
  success: string;
  warning: string;
  danger: string;
  user: string;
  assistant: string;
  tool: string;
}

const dark: Theme = {
  background: "#0e0f0e",
  surface: "#171717",
  surfaceRaised: "#252525",
  border: "#404040",
  borderMuted: "#262626",
  text: "#ffffff",
  textSecondary: "#d8d8d8",
  muted: "#a2a2a2",
  mutedStrong: "#737373",
  accent: "#fd5a0e",
  accentSoft: "#d4400a",
  accentDeep: "#2b1408",
  success: "#2ecc71",
  warning: "#ffcc66",
  danger: "#ff6b5f",
  user: "#fd5a0e",
  assistant: "#eeeeee",
  tool: "#ffcc66",
};

// The site has no light theme, so this keeps the same warm hue family and
// roles and only flips the value polarity, darkening the accent for contrast
// on paper.
const light: Theme = {
  background: "#faf8f5",
  surface: "#f1ece6",
  surfaceRaised: "#e6dfd7",
  border: "#d3c9be",
  borderMuted: "#e5ded5",
  text: "#1b1917",
  textSecondary: "#3a3530",
  muted: "#5f5a54",
  mutedStrong: "#8a837b",
  accent: "#d4400a",
  accentSoft: "#fd5a0e",
  accentDeep: "#ffe4d6",
  success: "#1a7f4b",
  warning: "#a15c00",
  danger: "#c0392b",
  user: "#d4400a",
  assistant: "#1b1917",
  tool: "#a15c00",
};

/**
 * The active palette. It is a single mutable object so render code can keep
 * reading `theme.accent` while `setTheme` swaps the values in place.
 */
export const theme: Theme = { ...dark };

let currentMode: ThemeMode = "dark";
let overrides: Partial<Record<ThemeMode, Partial<Theme>>> = {};

/** Switch palettes, re-applying any plugin overrides for that mode. */
export function setTheme(mode: ThemeMode): void {
  currentMode = mode;
  Object.assign(theme, palette(mode), overrides[mode] ?? {});
}

/** Plugin palette overrides, merged over the built-in tokens per mode. */
export function setThemeOverrides(
  next: Partial<Record<ThemeMode, Partial<Theme>>> = {},
): void {
  overrides = next;
  setTheme(currentMode);
}

export function currentThemeMode(): ThemeMode {
  return currentMode;
}

export function palette(mode: ThemeMode): Theme {
  return mode === "light" ? light : dark;
}
