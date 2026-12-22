import { describe, expect, test } from "bun:test";
import { RGBA } from "@opentui/core";
import { center, cloudRows, daypart, logoLines, scene } from "../plugins/art.ts";
import { parseArt } from "../src/ui/art.ts";
import { palette } from "../src/ui/theme.ts";

describe("sky art", () => {
  test("daypart splits the day into three windows", () => {
    expect(daypart(23)).toBe("night");
    expect(daypart(3)).toBe("night");
    expect(daypart(5)).toBe("morning");
    expect(daypart(11)).toBe("morning");
    expect(daypart(12)).toBe("afternoon");
    expect(daypart(18)).toBe("afternoon");
    expect(daypart(19)).toBe("night");
  });

  test("the zelcode wordmark stays in the middle of a scene", () => {
    const art = scene(["TOP"], ["BOTTOM"]);
    const lines = art.split("\n");
    expect(lines[0]).toBe("TOP");
    expect(lines.at(-1)).toBe("BOTTOM");
    expect(logoLines()).toHaveLength(6);
    expect(art).toContain("▒");
  });

  test("center pads both sides evenly", () => {
    expect(center("x", 9)).toBe("    x");
    expect(center("xxx", 9)).toBe("   xxx");
    expect(center("toolong", 4)).toBe("toolong");
  });
});

test("parseArt colors tagged segments by theme role", () => {
  const colors = palette("dark");
  const styled = parseArt("a{warning}b{/}c", "muted", colors);
  expect(styled.chunks.map((chunk) => chunk.text)).toEqual(["a", "b", "c"]);
  expect(styled.chunks[0]!.fg?.equals(RGBA.fromHex(colors.muted))).toBe(true);
  expect(styled.chunks[1]!.fg?.equals(RGBA.fromHex(colors.warning))).toBe(true);
  expect(styled.chunks[2]!.fg?.equals(RGBA.fromHex(colors.muted))).toBe(true);
});

test("parseArt drops unknown tags", () => {
  const styled = parseArt("{nope}x", "muted", palette("dark"));
  expect(styled.chunks.map((chunk) => chunk.text).join("")).toBe("x");
});

test("cloudRows keeps the cloud shape aligned around its column", () => {
  const rows = cloudRows([4], 20, "muted");
  expect(rows).toEqual([
    "{muted}       .--.{/}",
    "{muted}     .(    ).{/}",
    "{muted}    (___.__){/}",
  ]);
});
