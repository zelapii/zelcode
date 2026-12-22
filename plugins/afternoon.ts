import type { ZelcodePlugin } from "../src/plugin/types.ts";
import { cloudRows, daypart, scene } from "./art.ts";

const CLOUDS = cloudRows([2, 42]);

const TOP = [
  "    {warning}\\   |   /{/}",
  "   {warning}'.{/}  {accent}.---.{/}  {warning}.'{/}",
  " {warning}--{/}  {accent}.'     '.{/}  {warning}--{/}",
  "    {accent};         ;{/}",
  "    {accent};         ;{/}",
  " {warning}--{/}  {accent}'.     .'{/}  {warning}--{/}",
  "   {warning}'.{/}  {accent}'---'{/}  {warning}.'{/}",
  "     {warning}/   |   \\{/}",
  ...CLOUDS.slice(0, 2),
  CLOUDS[2] + "        {textSecondary}\/       \/{/}",
];

const BOTTOM: string[] = [];

export default {
  name: "afternoon",
  description: "high sun around the logo with birds",
  watermark: (width) => (daypart() === "afternoon" && width >= 80 ? scene(TOP, BOTTOM) : undefined),
} satisfies ZelcodePlugin;
