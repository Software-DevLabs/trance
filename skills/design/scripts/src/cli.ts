/**
 * trance design CLI — the agent-facing tool layer for /design.
 *
 *   design measure <image> [--json out.json] [--overlay out.png] [--ocr]
 *       TS port of measure.py: image -> compact design JSON (nulls stripped).
 *       The agent NEVER reads this file directly.
 *   design stages <design.json> [--stage n] [--names] [--format text|json] [--out file]
 *       design JSON -> ordered build stages (depth = stage), one line/element.
 *   design element <design.json> <element-id>
 *       full detail for exactly one element.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { decodeImage, drawOverlay, encodePng, measureRaster, stripNulls } from "./measure.ts";
import { formatElementDetail, formatStages, parseDesignJson } from "./stages.ts";

const VERSION = "0.3.0";

const HELP = `trance design — design reconstruction CLI (v${VERSION})

Usage:
  design measure <image.png|image.jpg> [--json design.json] [--overlay measured.png] [--ocr]
  design stages <design.json> [--stage <n>] [--names] [--compact] [--format text|json] [--out <file>]
  design element <design.json> <element-id>

measure: TS port of measure.py (same pipeline). Output JSON has every null
stripped. --ocr needs tesseract.js installed (optional) and fills text samples.
stages:  turns the raw JSON into build stages (tree depth = stage). The agent
works stage by stage and never reads the raw JSON file itself.
`;

function fail(message: string, hint: string): never {
  console.error(`error: ${message}`);
  console.error(`Run: ${hint}`);
  process.exit(2);
}

interface ParsedArgs {
  readonly positional: string[];
  readonly flags: Map<string, string | boolean>;
}

function parseArgs(args: readonly string[]): ParsedArgs {
  const positional: string[] = [];
  const flags = new Map<string, string | boolean>();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq > 0) {
        flags.set(arg.slice(2, eq), arg.slice(eq + 1));
      } else if (i + 1 < args.length && !(args[i + 1] ?? "").startsWith("--")) {
        flags.set(arg.slice(2), args[i + 1] as string);
        i += 1;
      } else {
        flags.set(arg.slice(2), true);
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function flagValue(flags: Map<string, string | boolean>, name: string): string | null {
  const value = flags.get(name);
  return typeof value === "string" ? value : null;
}

function readDesignFile(path: string): string {
  const abs = resolve(process.cwd(), path);
  if (!existsSync(abs)) fail(`file not found: ${path}`, `design stages <design.json>  (produce it first: design measure <image.png>)`);
  return readFileSync(abs, "utf8");
}

async function cmdMeasure(args: readonly string[]): Promise<number> {
  const { positional, flags } = parseArgs(args);
  const imagePath = positional[0];
  if (imagePath === undefined) fail("measure needs an image path", "design measure <image.png|image.jpg> [--json design.json]");
  const abs = resolve(process.cwd(), imagePath);
  if (!existsSync(abs)) fail(`image not found: ${imagePath}`, `design measure <image.png|image.jpg>`);
  let raster;
  try {
    raster = decodeImage(readFileSync(abs));
  } catch (error) {
    fail(`could not read image ${imagePath}: ${(error as Error).message}`, `Use a PNG or JPEG screenshot`);
  }
  const result = await measureRaster(raster, { ocr: flags.get("ocr") === true });
  const jsonOut = flagValue(flags, "json") ?? "design.json";
  writeFileSync(resolve(process.cwd(), jsonOut), `${JSON.stringify(stripNulls(result), null, 2)}\n`, "utf8");
  const byType = new Map<string, number>();
  for (const el of result.elements) byType.set(el.type, (byType.get(el.type) ?? 0) + 1);
  console.log(`elements by type: ${[...byType.entries()].map(([t, n]) => `${t}=${n}`).join(" ")}`);
  console.log(`saved ${jsonOut} (${result.element_count} elements, nulls stripped)`);
  const overlay = flagValue(flags, "overlay");
  if (overlay !== null) {
    writeFileSync(resolve(process.cwd(), overlay), encodePng(drawOverlay(raster, result)));
    console.log(`saved ${overlay}`);
  }
  return 0;
}

function cmdStages(args: readonly string[]): number {
  const { positional, flags } = parseArgs(args);
  const path = positional[0];
  if (path === undefined) fail("stages needs a design.json path", "design stages <design.json> [--stage <n>|--names]");
  let design;
  try {
    design = parseDesignJson(readDesignFile(path));
  } catch (error) {
    fail(`bad design JSON ${path}: ${(error as Error).message}`, `design measure <image.png>  (regenerate with the TS port or measure.py)`);
  }
  const stageRaw = flagValue(flags, "stage");
  let stageOnly: number | null = null;
  if (stageRaw !== null) {
    stageOnly = Number.parseInt(stageRaw, 10);
    if (!Number.isInteger(stageOnly) || stageOnly < 1) fail(`invalid --stage "${stageRaw}"`, `design stages ${path} --names  (list the stage numbers first)`);
  }
  const formatRaw = flagValue(flags, "format") ?? "text";
  if (formatRaw !== "text" && formatRaw !== "json") fail(`invalid --format "${formatRaw}"`, `Use --format text or --format json`);
  const text = formatStages(design, {
    stageOnly,
    namesOnly: flags.get("names") === true,
    format: formatRaw,
    compact: flags.get("compact") === true,
  });
  const out = flagValue(flags, "out");
  if (out !== null) {
    writeFileSync(resolve(process.cwd(), out), text, "utf8");
    console.log(`saved ${out}`);
  } else {
    process.stdout.write(text);
  }
  return 0;
}

function cmdElement(args: readonly string[]): number {
  const { positional } = parseArgs(args);
  const path = positional[0];
  const id = positional[1];
  if (path === undefined || id === undefined) fail("element needs a design.json and an element id", "design element <design.json> <element-id>  (ids come from design stages)");
  let design;
  try {
    design = parseDesignJson(readDesignFile(path));
  } catch (error) {
    fail(`bad design JSON ${path}: ${(error as Error).message}`, `design stages ${path} --names`);
  }
  const detail = formatElementDetail(design, id);
  if (detail === null) fail(`no element "${id}" in ${path}`, `design stages ${path} --names  (then --stage <n> for the element lines)`);
  process.stdout.write(detail);
  return 0;
}

async function main(argv: readonly string[]): Promise<number> {
  const [command, ...args] = argv;
  if (command === undefined || command === "--help" || command === "-h" || command === "help") {
    console.log(HELP);
    return 0;
  }
  if (command === "--version" || command === "version") {
    console.log(VERSION);
    return 0;
  }
  switch (command) {
    case "measure":
      return cmdMeasure(args);
    case "stages":
      return cmdStages(args);
    case "element":
      return cmdElement(args);
    default:
      return fail(`unknown command "${command}"`, "design --help");
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  },
);
