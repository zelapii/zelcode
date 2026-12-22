/** The parts of an OpenTUI key event a binding can match. */
export interface KeyLike {
  name: string;
  ctrl?: boolean;
  shift?: boolean;
  meta?: boolean;
  option?: boolean;
}

const ALIASES: Record<string, string> = {
  esc: "escape",
  enter: "return",
  control: "ctrl",
  cmd: "super",
};

const normalize = (part: string): string => ALIASES[part] ?? part;

/**
 * Does a key event match a binding such as `ctrl+x`, `shift+tab`, or `f2`?
 *
 * Modifiers not named in the binding must be absent, so `tab` does not match
 * Shift+Tab.
 */
export function matchesBinding(key: KeyLike, binding: string): boolean {
  const parts = binding
    .toLowerCase()
    .split("+")
    .map((part) => normalize(part.trim()))
    .filter(Boolean);
  const name = parts.at(-1);
  if (!name) return false;
  if (key.name.toLowerCase() !== name) return false;
  const wants = new Set(parts.slice(0, -1));
  if (Boolean(key.ctrl) !== wants.has("ctrl")) return false;
  if (Boolean(key.shift) !== wants.has("shift")) return false;
  const alt = Boolean(key.meta) || Boolean(key.option);
  if (alt !== (wants.has("alt") || wants.has("meta") || wants.has("option"))) return false;
  return true;
}
