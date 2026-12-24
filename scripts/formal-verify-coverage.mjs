#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const coveragePath = join(root, ".agents", "skills", "formal-verify-git-chunks", "coverage.json");
const updateCommand = "node scripts/formal-verify-coverage.mjs --write";
const coveredFiles = [
  "internal/cli/chunk.go",
  "internal/cli/run.go",
  "internal/cli/size.go",
  "internal/cli/cli.go",
  "internal/cli/push.go",
  "internal/cli/git.go",
];
const args = process.argv.slice(2);

if (args.length > 1 || (args.length === 1 && args[0] !== "--write")) {
  console.error("usage: formal-verify-coverage.mjs [--write]");
  process.exit(2);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function digest(file) {
  try {
    const text = readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    return createHash("sha256").update(text).digest("hex");
  } catch {
    fail(`formal verification coverage names missing or unreadable file: ${file}`);
  }
}

function fingerprints() {
  return Object.fromEntries(coveredFiles.map((file) => [file, digest(file)]));
}

function readCoverage() {
  let text;
  try {
    text = readFileSync(coveragePath, "utf8");
  } catch {
    fail(`formal verification coverage is missing: run \`${updateCommand}\` after verifying the oracle.`);
  }

  let coverage;
  try {
    coverage = JSON.parse(text);
  } catch {
    fail(`formal verification coverage is not valid JSON: repair \`.agents/skills/formal-verify-git-chunks/coverage.json\` or regenerate it with \`${updateCommand}\`.`);
  }
  if (coverage === null || typeof coverage !== "object" || Array.isArray(coverage) || coverage.files === null || typeof coverage.files !== "object" || Array.isArray(coverage.files)) {
    fail("formal verification coverage must be a JSON object with a `files` object.");
  }

  const entries = Object.entries(coverage.files).sort(([a], [b]) => a.localeCompare(b));
  for (const [file, hash] of entries) {
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) fail(`formal verification coverage has an invalid sha256 for ${file}.`);
  }
  const pinned = new Set(entries.map(([file]) => file));
  const missing = coveredFiles.filter((file) => !pinned.has(file));
  if (missing.length > 0) fail(`formal verification coverage is missing required pins: ${missing.join(", ")}`);
  const extra = [...pinned].filter((file) => !coveredFiles.includes(file));
  if (extra.length > 0) fail(`formal verification coverage has unexpected pins: ${extra.join(", ")}`);
  return entries;
}

function runOracle() {
  const oracle = spawnSync("go", ["test", "-count=1", "-run", "^TestFormal", "./internal/cli"], { cwd: root, stdio: "inherit" });
  if (oracle.error) fail(`formal verification oracle could not start: ${oracle.error.message}`);
  if (oracle.status !== 0) fail("formal verification oracle failed; coverage was not updated.");
}

function writeCoverage(files) {
  const temporaryPath = `${coveragePath}.${process.pid}.tmp`;
  try {
    writeFileSync(temporaryPath, `${JSON.stringify({ files }, null, 2)}\n`);
    renameSync(temporaryPath, coveragePath);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    fail(`formal verification coverage could not be written: ${error.message}`);
  }
}

if (args[0] === "--write") {
  const before = fingerprints();
  runOracle();
  const after = fingerprints();
  const changed = coveredFiles.filter((file) => before[file] !== after[file]);
  if (changed.length > 0) fail(`formal verification inputs changed while the oracle ran: ${changed.join(", ")}; coverage was not updated.`);
  writeCoverage(after);
  console.log(`formal verification coverage updated: ${coveredFiles.length} files pinned.`);
} else {
  const entries = readCoverage();
  const stale = entries.filter(([file, expected]) => digest(file) !== expected).map(([file]) => file);
  if (stale.length > 0) {
    console.error("formal verification coverage is stale:");
    for (const file of stale) console.error(`  ${file} changed since the oracle was verified.`);
    console.error(`Fix: review \`.agents/skills/formal-verify-git-chunks/SKILL.md\` and \`internal/cli/formal_test.go\` against the change, then run \`${updateCommand}\`; it refreshes the fingerprint only after the oracle passes.`);
    process.exit(1);
  }
  console.log(`formal verification coverage pins ${coveredFiles.length} files`);
}
