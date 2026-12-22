import { describe, expect, test } from "bun:test";
import { matchesBinding } from "../src/ui/keys.ts";
import { palette, setTheme, setThemeOverrides, theme } from "../src/ui/theme.ts";

describe("matchesBinding", () => {
  test("matches modifiers exactly", () => {
    expect(matchesBinding({ name: "x", ctrl: true }, "ctrl+x")).toBe(true);
    expect(matchesBinding({ name: "x" }, "ctrl+x")).toBe(false);
    // An unnamed modifier must be absent.
    expect(matchesBinding({ name: "x", ctrl: true, shift: true }, "ctrl+x")).toBe(false);
    expect(matchesBinding({ name: "x", ctrl: true, shift: true }, "ctrl+shift+x")).toBe(true);
  });

  test("understands aliases and function keys", () => {
    expect(matchesBinding({ name: "escape" }, "esc")).toBe(true);
    expect(matchesBinding({ name: "return" }, "enter")).toBe(true);
    expect(matchesBinding({ name: "f2" }, "f2")).toBe(true);
    expect(matchesBinding({ name: "f2", shift: true }, "f2")).toBe(false);
    expect(matchesBinding({ name: "f2", shift: true }, "shift+f2")).toBe(true);
  });

  test("alt covers meta/option", () => {
    expect(matchesBinding({ name: "k", meta: true }, "alt+k")).toBe(true);
    expect(matchesBinding({ name: "k", option: true }, "alt+k")).toBe(true);
    expect(matchesBinding({ name: "k" }, "alt+k")).toBe(false);
  });
});

describe("theme overrides", () => {
  test("plugin tokens merge over each mode and reset cleanly", () => {
    setThemeOverrides({ dark: { accent: "#123456" }, light: { accent: "#654321" } });
    setTheme("dark");
    expect(theme.accent).toBe("#123456");
    setTheme("light");
    expect(theme.accent).toBe("#654321");
    setThemeOverrides({});
    setTheme("dark");
    expect(theme.accent).toBe(palette("dark").accent);
  });
});
