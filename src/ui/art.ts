import { StyledText, fg, type TextChunk } from "@opentui/core";
import type { Theme } from "./theme.ts";

export type ArtRole = keyof Theme;

/**
 * Turn art with `{role}` … `{/}` tags into styled text.
 *
 * Every role of the active theme can be named (`{accent}`, `{warning}`,
 * `{muted}` …); `{/}` returns to `base`. Plain art without tags is one chunk
 * in `base`, so existing plugins keep working.
 */
export function parseArt(art: string, base: ArtRole, colors: Theme): StyledText {
  const chunks: TextChunk[] = [];
  const roles = new Set(Object.keys(colors));
  let role: ArtRole = base;
  let position = 0;

  const push = (text: string): void => {
    if (text) chunks.push(fg(colors[role])(text));
  };

  for (const match of art.matchAll(/\{(\/?)([a-zA-Z]*)\}/g)) {
    push(art.slice(position, match.index));
    if (match[1]) role = base;
    else if (roles.has(match[2]!)) role = match[2] as ArtRole;
    position = match.index! + match[0].length;
  }
  push(art.slice(position));
  return new StyledText(chunks);
}
