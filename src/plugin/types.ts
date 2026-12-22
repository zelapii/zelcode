import type { AgentEvent } from "../agent/loop.ts";
import type { Tool } from "../agent/tools.ts";
import type { Theme } from "../ui/theme.ts";

export interface PluginContext {

  print: (text: string) => void;

  model: () => string;

  agent: () => string;

  cwd: string;
}

export interface PromptCustomization {
  placeholder?: string;

  height?: number;
}

export interface PluginKey {

  key: string;
  description: string;
  run: (ctx: PluginContext) => void | Promise<void>;
}

export interface PluginCommand {
  name: string;
  description: string;
  run: (ctx: PluginContext) => void | Promise<void>;
}

export interface ZelcodePlugin {
  name: string;
  description?: string;

  watermark?: (width: number) => string | undefined;

  watermarkFrames?: (width: number) => string[];

  watermarkFps?: number;
  commands?: PluginCommand[];
  tools?: Tool[];
  prompt?: PromptCustomization;

  theme?: { dark?: Partial<Theme>; light?: Partial<Theme> };

  header?: (ctx: PluginContext) => string;

  status?: (ctx: PluginContext) => string;

  keys?: PluginKey[];

  onEvent?: (event: AgentEvent) => void;
}
