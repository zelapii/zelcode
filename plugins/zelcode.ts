import type { ZelcodePlugin } from "../src/plugin/types.ts";

const LOGO = [
  " ███████╗███████╗██╗     ██████╗ ██████╗ ██████╗ ███████╗",
  " ╚══███╔╝██╔════╝██║    ██╔════╝██╔═══██╗██╔══██╗██╔════╝",
  "   ███╔╝ █████╗  ██║    ██║     ██║   ██║██║  ██║█████╗  ",
  "  ███╔╝  ██╔══╝  ██║    ██║     ██║   ██║██║  ██║██╔══╝  ",
  " ███████╗███████╗███████╗╚██████╗╚██████╔╝██████╔╝███████╗",
  " ╚══════╝╚══════╝╚══════╝ ╚═════╝ ╚═════╝ ╚═════╝ ╚══════╝",
].join("\n");

/** Solid blocks become shade characters, the terminal's soft-focus look. */
const soft = (art: string): string => art.replace(/█/g, "▒");

/**
 * The mandatory logo plugin: loaded after the user's plugins, so any of them
 * that draws a watermark wins. Its art is the fallback every chat starts with.
 */
export default {
  name: "zelcode",
  description: "the zelcode logo behind the chat",
  watermark: (width) => (width >= 60 ? soft(LOGO) : "░ zelcode ░"),
} satisfies ZelcodePlugin;
