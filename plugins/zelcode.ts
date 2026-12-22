import type { ZelcodePlugin } from "../src/plugin/types.ts";

const LOGO = [
  " ███████╗███████╗██╗     ██████╗ ██████╗ ██████╗ ███████╗",
  " ╚══███╔╝██╔════╝██║    ██╔════╝██╔═══██╗██╔══██╗██╔════╝",
  "   ███╔╝ █████╗  ██║    ██║     ██║   ██║██║  ██║█████╗  ",
  "  ███╔╝  ██╔══╝  ██║    ██║     ██║   ██║██║  ██║██╔══╝  ",
  " ███████╗███████╗███████╗╚██████╗╚██████╔╝██████╔╝███████╗",
  " ╚══════╝╚══════╝╚══════╝ ╚═════╝ ╚═════╝ ╚═════╝ ╚══════╝",
].join("\n");

const soft = (art: string): string => art.replace(/█/g, "▒");

export default {
  name: "zelcode",
  description: "the zelcode logo behind the chat",
  watermark: (width) => (width >= 60 ? soft(LOGO) : "░ zelcode ░"),
} satisfies ZelcodePlugin;
