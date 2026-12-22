import {
  BoxRenderable,
  InputRenderable,
  InputRenderableEvents,
  TextAttributes,
  TextRenderable,
  type CliRenderer,
  type KeyEvent,
} from "@opentui/core";
import { saveApiKey, updateZelcodeConfig, type ThemeMode } from "../settings.ts";
import { LOGO } from "./brand.ts";
import { theme } from "./theme.ts";

export interface OnboardingOptions {
  initialKey?: string;
  initialTheme: ThemeMode;
}

export interface OnboardingResult {
  apiKey?: string;
  theme: ThemeMode;
}

/**
 * The welcome flow shown on first launch: an API key (skippable for keyless
 * models) and the terminal palette. Resolves with the choices, or `null` when
 * the user backs out with Esc; the caller applies the theme either way.
 */
export async function runOnboarding(
  renderer: CliRenderer,
  options: OnboardingOptions,
): Promise<OnboardingResult | null> {
  const page = new BoxRenderable(renderer, {
    flexDirection: "column",
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.background,
  });
  const column = new BoxRenderable(renderer, {
    flexDirection: "column",
    width: 72,
    paddingLeft: 1,
    paddingRight: 1,
  });
  page.add(column);
  renderer.root.add(page);

  const banner = new TextRenderable(renderer, {
    content: LOGO,
    fg: theme.accent,
    attributes: TextAttributes.BOLD,
  });
  const tagline = new TextRenderable(renderer, {
    content: "a terminal coding agent for the ZelAI gateway",
    fg: theme.muted,
    marginBottom: 1,
  });
  const body = new BoxRenderable(renderer, {
    flexDirection: "column",
    width: "100%",
  });
  column.add(banner);
  column.add(tagline);
  column.add(body);

  let step: 1 | 2 = options.initialKey ? 2 : 1;
  let keyDraft = options.initialKey ?? "";
  let choice: ThemeMode = options.initialTheme;
  let finished = false;

  const keyInput = new InputRenderable(renderer, {
    width: "100%",
    placeholder: "paste your API key, or press Enter to skip",
    backgroundColor: theme.background,
    focusedBackgroundColor: theme.background,
    textColor: theme.text,
    focusedTextColor: theme.text,
    placeholderColor: theme.mutedStrong,
    cursorColor: theme.accent,
  });
  keyInput.on(InputRenderableEvents.ENTER, () => {
    keyDraft = keyInput.value.trim();
    step = 2;
    renderStep();
  });

  const clearBody = (): void => {
    for (const child of body.getChildren()) body.remove(child);
  };

  const label = (text: string): TextRenderable =>
    new TextRenderable(renderer, {
      content: text,
      fg: theme.textSecondary,
      attributes: TextAttributes.BOLD,
    });

  const hint = (text: string, color: string = theme.mutedStrong): TextRenderable =>
    new TextRenderable(renderer, { content: text, fg: color, marginTop: 1 });

  const option = (mode: ThemeMode, name: string, description: string): TextRenderable => {
    const selected = choice === mode;
    return new TextRenderable(renderer, {
      content: `${selected ? "› " : "  "}${name.padEnd(6)}${description}`,
      fg: selected ? theme.accent : theme.textSecondary,
      attributes: selected ? TextAttributes.BOLD : TextAttributes.NONE,
      marginTop: mode === "dark" ? 1 : 0,
    });
  };

  const stepInput = (): void => {
    body.add(label("API key"));
    const field = new BoxRenderable(renderer, {
      flexDirection: "row",
      height: 3,
      marginTop: 1,
      paddingLeft: 1,
      paddingRight: 1,
      border: true,
      borderStyle: "rounded",
      borderColor: theme.accent,
      backgroundColor: theme.background,
    });
    field.add(keyInput);
    body.add(field);
    body.add(hint("No key yet? Create one at app.zelapi.web.id/dashboard · docs: zelapi.web.id/docs", theme.muted));
    body.add(hint("Some models are keyless: skip this and add a key later with /key."));
    body.add(hint("Enter continue · Esc skip setup"));
    keyInput.focus();
  };

  const stepTheme = (): void => {
    keyInput.blur();
    body.add(label("Appearance"));
    body.add(option("dark", "Dark", "warm charcoal · orange accent"));
    body.add(option("light", "Light", "warm paper · deep-orange accent"));
    body.add(hint("↑/↓ choose · Enter save · Esc back"));
  };

  const renderStep = (): void => {
    clearBody();
    if (step === 1) stepInput();
    else stepTheme();
  };

  const cleanup = (): void => {
    renderer.keyInput.removeListener("keypress", onKey);
    renderer.root.remove(page);
  };

  const finish = async (): Promise<void> => {
    if (finished) return;
    finished = true;
    cleanup();
    await updateZelcodeConfig({ theme: choice }).catch(() => undefined);
    if (keyDraft) await saveApiKey(keyDraft).catch(() => undefined);
    resolveResult({ apiKey: keyDraft || undefined, theme: choice });
  };

  const cancel = (): void => {
    if (finished) return;
    finished = true;
    cleanup();
    resolveResult(null);
  };

  let resolveResult!: (result: OnboardingResult | null) => void;
  const result = new Promise<OnboardingResult | null>((resolve) => {
    resolveResult = resolve;
  });

  const onKey = (key: KeyEvent): void => {
    if (key.ctrl && key.name === "c") {
      key.preventDefault();
      cancel();
      return;
    }
    if (step === 1) {
      if (key.name === "escape") {
        key.preventDefault();
        cancel();
      }
      return;
    }
    if (key.name === "up" || key.name === "down" || key.name === "left" || key.name === "right" || key.name === "tab") {
      key.preventDefault();
      choice = choice === "dark" ? "light" : "dark";
      renderStep();
    } else if (key.name === "return" || key.name === "linefeed") {
      key.preventDefault();
      void finish();
    } else if (key.name === "escape") {
      key.preventDefault();
      step = 1;
      renderStep();
    }
  };
  renderer.keyInput.on("keypress", onKey);

  renderStep();
  return result;
}
