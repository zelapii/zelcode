import type { AgentEvent } from "../agent/loop.ts";
import type { Tool } from "../agent/tools.ts";
import type { Theme } from "../ui/theme.ts";

/** What a plugin command can do with the running chat. */
export interface PluginContext {
  /** Print a line into the transcript. */
  print: (text: string) => void;
  /** The model currently selected. */
  model: () => string;
  /** The primary agent currently selected. */
  agent: () => string;
  /** The session's working directory. */
  cwd: string;
}

/** What a plugin may change about the prompt box. */
export interface PromptCustomization {
  placeholder?: string;
  /** Composer rows, 1-10. */
  height?: number;
}

export interface PluginKey {
  /** Binding such as `ctrl+k`, `shift+tab`, or `f2`. */
  key: string;
  description: string;
  run: (ctx: PluginContext) => void | Promise<void>;
}

export interface PluginCommand {
  name: string;
  description: string;
  run: (ctx: PluginContext) => void | Promise<void>;
}

/**
 * A zelcode plugin: a TypeScript module whose default export is this object.
 *
 * Everything is optional except `name`; a plugin can decorate the empty chat
 * (`watermark`), add slash commands, or register extra model tools.
 */
export interface ZelcodePlugin {
  name: string;
  description?: string;
  /** Plain-text art shown behind the chat; the first plugin with one wins. */
  watermark?: (width: number) => string;
  /** Animation frames for the watermark, cycled at `watermarkFps`. */
  watermarkFrames?: (width: number) => string[];
  /** Frames per second for `watermarkFrames` (default 4). */
  watermarkFps?: number;
  commands?: PluginCommand[];
  tools?: Tool[];
  prompt?: PromptCustomization;
  /** Palette overrides per mode, merged over the built-in tokens. */
  theme?: { dark?: Partial<Theme>; light?: Partial<Theme> };
  /** Extra segment on the header's right side. */
  header?: (ctx: PluginContext) => string;
  /** Extra segment in the status bar while idle. */
  status?: (ctx: PluginContext) => string;
  /** Extra global key bindings. */
  keys?: PluginKey[];
  /** Observe agent events (deltas, tool calls, usage, errors, ...). */
  onEvent?: (event: AgentEvent) => void;
}
