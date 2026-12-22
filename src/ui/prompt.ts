import {
  BoxRenderable,
  RenderableEvents,
  TextareaRenderable,
  type CliRenderer,
} from "@opentui/core";
import type { Theme } from "./theme.ts";

export interface PromptOptions {
  placeholder?: string;
  /** Textarea rows; the box adds the border. */
  height?: number;
  onSubmit: (text: string) => void;
  onChange: (text: string) => void;
}

/**
 * The composer: a bordered multi-line text area that owns its prompt history.
 *
 * Plugins customize it through the `prompt` hook (placeholder, height); the
 * chat drives it with `text`, `setText`, `focus`, and the history methods.
 */
export class Prompt {
  readonly container: BoxRenderable;
  readonly textarea: TextareaRenderable;
  private theme: Theme;
  private readonly history: string[] = [];
  private historyIndex = -1;

  constructor(renderer: CliRenderer, theme: Theme, options: PromptOptions) {
    this.theme = theme;
    const rows = options.height ?? 3;
    this.container = new BoxRenderable(renderer, {
      height: rows + 2,
      marginLeft: 1,
      marginRight: 1,
      marginBottom: 1,
      paddingLeft: 1,
      paddingRight: 1,
      border: true,
      borderStyle: "rounded",
      borderColor: theme.border,
      backgroundColor: theme.background,
    });
    this.textarea = new TextareaRenderable(renderer, {
      width: "100%",
      height: rows,
      placeholder: options.placeholder ?? "Ask zelcode to build something…",
      backgroundColor: theme.background,
      focusedBackgroundColor: theme.background,
      textColor: theme.text,
      focusedTextColor: theme.text,
      placeholderColor: theme.mutedStrong,
      cursorColor: theme.accent,
      // Enter sends; Shift+Enter (and Ctrl+J) keep the newline.
      keyBindings: [
        { name: "return", action: "submit" },
        { name: "kpenter", action: "submit" },
        { name: "return", shift: true, action: "newline" },
      ],
      onSubmit: () => {
        const text = this.text().trim();
        if (!text) return;
        this.pushHistory(text);
        this.clear();
        options.onSubmit(text);
      },
      onContentChange: () => {
        options.onChange(this.text());
      },
    });
    this.textarea.on(RenderableEvents.FOCUSED, () => {
      this.container.borderColor = this.theme.accent;
    });
    this.textarea.on(RenderableEvents.BLURRED, () => {
      this.container.borderColor = this.theme.border;
    });
    this.container.add(this.textarea);
  }

  text(): string {
    return this.textarea.plainText;
  }

  cursor(): number {
    return this.textarea.cursorOffset;
  }

  setText(text: string): void {
    this.textarea.setText(text);
    this.textarea.cursorOffset = text.length;
  }

  clear(): void {
    this.setText("");
  }

  focus(): void {
    this.textarea.focus();
  }

  blur(): void {
    this.textarea.blur();
  }

  get focused(): boolean {
    return this.textarea.focused;
  }

  setPlaceholder(text: string): void {
    this.textarea.placeholder = text;
  }

  /** Resize the textarea (and the box around it), clamped to a sane range. */
  setHeight(rows: number): void {
    const height = Math.min(Math.max(1, Math.round(rows)), 10);
    this.textarea.height = height;
    this.container.height = height + 2;
  }

  pushHistory(text: string): void {
    if (this.history.at(-1) !== text) this.history.push(text);
    this.historyIndex = -1;
  }

  /** Recall an older prompt; true when the key was consumed. */
  historyUp(): boolean {
    if (this.history.length === 0) return false;
    if (this.text() !== "" && this.historyIndex < 0) return false;
    this.historyIndex =
      this.historyIndex < 0 ? this.history.length - 1 : Math.max(0, this.historyIndex - 1);
    this.setText(this.history[this.historyIndex]!);
    return true;
  }

  /** Walk history forward, ending on an empty draft. */
  historyDown(): boolean {
    if (this.historyIndex < 0) return false;
    this.historyIndex++;
    if (this.historyIndex >= this.history.length) {
      this.historyIndex = -1;
      this.setText("");
    } else {
      this.setText(this.history[this.historyIndex]!);
    }
    return true;
  }

  /** Re-apply the active palette. */
  repaint(theme: Theme): void {
    this.theme = theme;
    this.container.backgroundColor = theme.background;
    this.container.borderColor = this.focused ? theme.accent : theme.border;
    this.textarea.backgroundColor = theme.background;
    this.textarea.focusedBackgroundColor = theme.background;
    this.textarea.textColor = theme.text;
    this.textarea.focusedTextColor = theme.text;
    this.textarea.placeholderColor = theme.mutedStrong;
    this.textarea.cursorColor = theme.accent;
  }
}
