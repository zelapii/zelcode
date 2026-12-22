import { LOGO } from "../src/ui/brand.ts";

export type Daypart = "night" | "morning" | "afternoon";

/** 05-12 morning, 12-19 afternoon, the rest night. */
export function daypart(hour: number = new Date().getHours()): Daypart {
  const forced = process.env.ZELCODE_DAYPART;
  if (forced === "night" || forced === "morning" || forced === "afternoon") return forced;
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 19) return "afternoon";
  return "night";
}

/** The soft zelcode wordmark as lines, ready to center in a scene. */
export function logoLines(): string[] {
  return LOGO.split("\n").map((line) => line.replace(/█/g, "▒"));
}

/** Aligned three-line clouds at the given starting columns. */
export function cloudRows(columns: number[], width = 74, role = "muted"): string[] {
  const shape = ["   .--.", " .(    ).", "(___.__)"];
  const grid = shape.map(() => Array.from({ length: width }, () => " "));
  shape.forEach((row, y) => {
    for (const column of columns) {
      [...row].forEach((char, x) => {
        if (char !== " ") grid[y]![column + x] = char;
      });
    }
  });
  return grid.map((line) => `{${role}}${line.join("").trimEnd()}{/}`);
}

export function center(line: string, width = 74): string {
  const pad = Math.max(0, Math.floor((width - [...line].length) / 2));
  return " ".repeat(pad) + line;
}

/** Decorations above and below, with the zelcode wordmark centered between. */
export function scene(top: string[], bottom: string[], width = 74): string {
  return [...top, ...logoLines().map((line) => center(line, width)), ...bottom].join("\n");
}
