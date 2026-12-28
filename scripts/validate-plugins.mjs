#!/usr/bin/env node
// Zero-dependency validator for the trance plugin: manifests, skill layout, referenced files,
// zero runtime dependencies and the POSIX shim. Run from anywhere:
//   node scripts/validate-plugins.mjs
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const SCHEMA_URL = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const checks = [];
let failed = 0;

function check(name, fn) {
  try {
    const detail = fn();
    checks.push({ name, ok: true, detail: typeof detail === "string" ? detail : "" });
  } catch (error) {
    failed += 1;
    checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function readJson(rel) {
  const abs = join(ROOT, rel);
  assert(existsSync(abs), `${rel} is missing`);
  try {
    return JSON.parse(readFileSync(abs, "utf8"));
  } catch (error) {
    throw new Error(`${rel} is not valid JSON: ${error.message}`);
  }
}

function readText(rel) {
  const abs = join(ROOT, rel);
  assert(existsSync(abs), `${rel} is missing`);
  return readFileSync(abs, "utf8");
}

function stripFences(markdown) {
  const out = [];
  let fence = null;
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const open = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length && line.trim() === open[1]) fence = null;
      continue;
    }
    if (open) {
      fence = open[1];
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

function parseFrontmatter(text) {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(normalized);
  assert(match, "missing YAML frontmatter (--- ... ---)");
  const data = {};
  for (const raw of (match[1] ?? "").split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    let value = (kv[2] ?? "").trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    data[kv[1]] = value;
  }
  return data;
}

// ---------------------------------------------------------------------------
// Manifests
// ---------------------------------------------------------------------------

const rootManifest = readJson("plugin.json");
const claudeManifest = readJson(".claude-plugin/plugin.json");
const cursorManifest = readJson(".cursor-plugin/plugin.json");
const pkg = readJson("skills/ticket/scripts/package.json");

check("manifests: same name and version", () => {
  assert(rootManifest.name === "trance", `plugin.json name is "${rootManifest.name}", expected "trance"`);
  assert(claudeManifest.name === rootManifest.name, `.claude-plugin name "${claudeManifest.name}" != "${rootManifest.name}"`);
  assert(cursorManifest.name === rootManifest.name, `.cursor-plugin name "${cursorManifest.name}" != "${rootManifest.name}"`);
  assert(rootManifest.version === claudeManifest.version, `claude version "${claudeManifest.version}" != "${rootManifest.version}"`);
  assert(rootManifest.version === cursorManifest.version, `cursor version "${cursorManifest.version}" != "${rootManifest.version}"`);
  assert(pkg.version === rootManifest.version, `package.json version "${pkg.version}" != "${rootManifest.version}"`);
  return `${rootManifest.name}@${rootManifest.version}`;
});

check("manifests: name format and description", () => {
  for (const [label, manifest] of [
    ["plugin.json", rootManifest],
    [".claude-plugin/plugin.json", claudeManifest],
    [".cursor-plugin/plugin.json", cursorManifest],
  ]) {
    assert(typeof manifest.name === "string" && NAME_RE.test(manifest.name), `${label}: name must match ${NAME_RE}`);
    assert(manifest.name.length <= 64, `${label}: name is longer than 64 chars`);
    assert(typeof manifest.description === "string" && manifest.description.trim().length > 0, `${label}: description is empty`);
    assert(typeof manifest.version === "string" && /^\d+\.\d+\.\d+/.test(manifest.version), `${label}: version is not semver`);
  }
  return "ok";
});

check("manifests: Agent Plugins $schema", () => {
  assert(rootManifest.$schema === SCHEMA_URL, `plugin.json $schema is "${rootManifest.$schema}"`);
  assert(claudeManifest.$schema === SCHEMA_URL, `.claude-plugin/plugin.json $schema is "${claudeManifest.$schema}"`);
  return SCHEMA_URL;
});

check("manifests: cursor skills path", () => {
  assert(cursorManifest.skills === "./skills/", `.cursor-plugin skills is "${cursorManifest.skills}", expected "./skills/"`);
  assert(existsSync(join(ROOT, "skills")) && statSync(join(ROOT, "skills")).isDirectory(), "skills/ folder is missing");
  return cursorManifest.skills;
});

check("manifests: license", () => {
  for (const [label, manifest] of [
    ["plugin.json", rootManifest],
    [".claude-plugin/plugin.json", claudeManifest],
    [".cursor-plugin/plugin.json", cursorManifest],
  ]) {
    assert(manifest.license === "MIT", `${label}: license is "${manifest.license}", expected "MIT"`);
  }
  const license = readText("LICENSE");
  assert(/^MIT License/.test(license), "LICENSE does not start with 'MIT License'");
  assert(/Copyright \(c\) \d{4}/.test(license), "LICENSE has no copyright year");
  return "MIT";
});

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

const skillsDir = join(ROOT, "skills");
const skillFolders = existsSync(skillsDir)
  ? readdirSync(skillsDir).filter((name) => statSync(join(skillsDir, name)).isDirectory())
  : [];

check("skills: at least one skill folder", () => {
  assert(skillFolders.length > 0, "skills/ has no skill folders");
  return skillFolders.join(", ");
});

for (const folder of skillFolders) {
  check(`skills/${folder}/SKILL.md: frontmatter`, () => {
    const rel = `skills/${folder}/SKILL.md`;
    const text = readText(rel);
    const fm = parseFrontmatter(text);
    assert(typeof fm.name === "string" && fm.name.trim() !== "", "frontmatter name is missing");
    assert(fm.name === folder, `frontmatter name "${fm.name}" does not match folder "${folder}"`);
    assert(NAME_RE.test(fm.name), `frontmatter name "${fm.name}" must match ${NAME_RE}`);
    assert(typeof fm.description === "string" && fm.description.trim() !== "", "frontmatter description is missing");
    assert(fm.description.length <= 1024, `description is ${fm.description.length} chars (max 1024)`);
    return `${fm.name} — description ${fm.description.length} chars`;
  });
}

check("skills/ticket: required files", () => {
  const required = [
    "skills/ticket/SKILL.md",
    "skills/ticket/worker.md",
    "skills/ticket/playbooks/ticket.md",
    "skills/ticket/references/report-format.md",
    "skills/ticket/references/brief-format.md",
    "skills/ticket/scripts/ticket",
    "skills/ticket/scripts/ticket.cmd",
    "skills/ticket/scripts/package.json",
    "skills/ticket/scripts/tsconfig.json",
    "skills/ticket/scripts/src/cli.ts",
  ];
  for (const rel of required) assert(existsSync(join(ROOT, rel)), `${rel} is missing`);
  return `${required.length} files`;
});

check("docs: required files", () => {
  for (const rel of ["README.md", "LICENSE", "docs/report-contract.md", "docs/recovery.md"]) {
    assert(existsSync(join(ROOT, rel)), `${rel} is missing`);
  }
  return "README, LICENSE, report-contract, recovery";
});

// ---------------------------------------------------------------------------
// Relative markdown links resolve to real files
// ---------------------------------------------------------------------------

const markdownFiles = [];
function collectMarkdown(dir) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git") continue;
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) collectMarkdown(abs);
    else if (name.endsWith(".md")) markdownFiles.push(abs);
  }
}
collectMarkdown(ROOT);

check("docs: relative markdown links resolve", () => {
  let count = 0;
  const broken = [];
  for (const abs of markdownFiles) {
    const rel = relative(ROOT, abs).replace(/\\/g, "/");
    const body = stripFences(readFileSync(abs, "utf8"));
    const linkRe = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    let match;
    while ((match = linkRe.exec(body)) !== null) {
      const target = (match[1] ?? "").trim();
      if (target === "" || target.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      if (target.includes("<") || target.includes(">")) continue;
      const clean = decodeURIComponent(target.split("#")[0] ?? "");
      if (clean === "") continue;
      count += 1;
      const resolved = resolve(dirname(abs), clean);
      if (!existsSync(resolved)) broken.push(`${rel} → ${target}`);
    }
  }
  assert(broken.length === 0, `broken links:\n  ${broken.join("\n  ")}`);
  return `${count} links in ${markdownFiles.length} files`;
});

// ---------------------------------------------------------------------------
// CLI package and shims
// ---------------------------------------------------------------------------

check("package.json: zero runtime dependencies", () => {
  assert(pkg.dependencies === undefined || Object.keys(pkg.dependencies).length === 0, "package.json declares runtime dependencies");
  assert(pkg.optionalDependencies === undefined || Object.keys(pkg.optionalDependencies).length === 0, "package.json declares optionalDependencies");
  assert(pkg.peerDependencies === undefined || Object.keys(pkg.peerDependencies).length === 0, "package.json declares peerDependencies");
  assert(pkg.type === "module", 'package.json "type" must be "module"');
  const dev = Object.keys(pkg.devDependencies ?? {});
  return dev.length > 0 ? `devDependencies: ${dev.join(", ")}` : "no devDependencies";
});

check("scripts/ticket: POSIX sh shim", () => {
  const shim = readText("skills/ticket/scripts/ticket");
  assert(shim.startsWith("#!/bin/sh\n"), "must start with '#!/bin/sh' and use LF line endings");
  assert(!shim.includes("\r"), "contains CR characters (must be LF only)");
  assert(shim.includes("src/cli.ts"), "does not reference src/cli.ts");
  assert(shim.includes("exec "), "does not exec the runtime");
  assert(shim.includes("bun") && shim.includes("node"), "must try bun and node");
  return `${shim.split("\n").length} lines`;
});

check("scripts/ticket.cmd: Windows shim", () => {
  const shim = readText("skills/ticket/scripts/ticket.cmd");
  assert(shim.includes("src\\cli.ts"), "does not reference src\\cli.ts");
  assert(shim.includes("bun") && shim.includes("node"), "must try bun and node");
  return `${shim.split("\n").length} lines`;
});

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

for (const item of checks) {
  console.log(`${item.ok ? "ok  " : "FAIL"} ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
}
if (failed > 0) {
  console.error(`validate-plugins: ${failed} check(s) failed`);
  process.exit(1);
}
console.log(`validate-plugins: ${checks.length} checks passed`);
