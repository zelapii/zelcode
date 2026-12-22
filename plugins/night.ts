import type { ZelcodePlugin } from "../src/plugin/types.ts";
import { cloudRows, daypart, scene } from "./art.ts";

const TOP = [
  " {accent}*{/}   {warning}_..._{/}",
  "    {warning}.'   .'   .{/}",
  "  {warning}.    /   .'{/}",
  "      {warning};   ;{/}     {accent}*{/}",
  "      {warning};   ;{/}",
  " {accent}*{/}    {warning}\\   '.{/}",
  "       {warning}'.   '.   .{/}",
  "         {warning}`'''`{/}  {warning}.{/}",
  ...cloudRows([2, 42]),
];

const BOTTOM: string[] = [];

export default {
  name: "night",
  description: "crescent moon and stars around the logo",
  watermark: (width) => (daypart() === "night" && width >= 80 ? scene(TOP, BOTTOM) : undefined),
} satisfies ZelcodePlugin;
