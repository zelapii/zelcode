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
  CLOUDS[2] + "        {mutedStrong}~   ~   ~{/}",
];

const BOTTOM: string[] = [];

export default {
  name: "morning",
  description: "rising sun around the logo",
  watermark: (width) => (daypart() === "morning" && width >= 80 ? scene(TOP, BOTTOM) : undefined),
} satisfies ZelcodePlugin;
