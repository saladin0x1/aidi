import { fileURLToPath } from "node:url";

export type { ByteMap, MapMark } from "./byte-map.ts";
export { byteMap } from "./byte-map.ts";
export type { ReportData, ReportInput } from "./build.ts";
export { buildReport, describeRun } from "./build.ts";
export type { DraftCheck, Sources } from "./check.ts";
export { checkDraft, findingAt, runsBehind } from "./check.ts";
export type { Bar, Block, CodePart, Indicator, ReportDraft } from "./draft.ts";
export { COVER_ANSWER, COVER_LEDE, DraftError, INDICATOR_KINDS, parseDraft } from "./draft.ts";
export type { InlineRun, InlineText } from "./inline.ts";
export { parseInline, visible } from "./inline.ts";
export { Outputs, unsupported } from "./support.ts";
export type { CheckedRule, YaraDraft, YaraString, YaraVariant } from "./yara.ts";
export { checkRule } from "./yara.ts";

/** The page template, in Typst's language, and the fonts it uses. */
export const TEMPLATE_PATH = fileURLToPath(new URL("../template/report.typ", import.meta.url));
export const FONTS_DIR = fileURLToPath(new URL("../fonts/", import.meta.url));
