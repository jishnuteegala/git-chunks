#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const coveragePath = join(root, ".agents", "skills", "formal-verify-git-chunks", "coverage.json");
const updateCommand = "node scripts/formal-verify-coverage.mjs --write";
const pinnedFiles = [
  "internal/cli/chunk.go",
  "internal/cli/run.go",
  "internal/cli/size.go",
  "internal/cli/cli.go",
  "internal/cli/push.go",
  "internal/cli/git.go",
  "internal/cli/formal_test.go",
];
const oracleEvidence = {
  TestFormalChunkFilesContract: "chunkFiles verified across 155454 cases",
  TestFormalValidateOptionsContract: "validateOptions verified across 36864 cases",
  TestFormalSizeSetContract: "Size.Set verified across 3591 cases",
  TestFormalSpacingContract: "parseSpacing/randomSpacing verified across 79 cases",
  TestFormalRedactRemoteContract: "redactRemote verified across 506 cases",
  TestFormalGitEnvContract: "gitEnv verified across 32 cases",
  TestFormalTransientPushErrorPartition: "isTransientPushError verified across 32 cases",
};
const oracleTests = Object.keys(oracleEvidence);
const args = process.argv.slice(2);

if (args.length > 1 || (args.length === 1 && args[0] !== "--write")) {
  console.error("usage: formal-verify-coverage.mjs [--write]");
  process.exit(2);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function normalizeCrlf(bytes) {
  const normalized = Buffer.allocUnsafe(bytes.length);
  let length = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] === 13 && bytes[index + 1] === 10) {
      normalized[length] = 10;
      index += 1;
    } else {
      normalized[length] = bytes[index];
    }
    length += 1;
  }
  return normalized.subarray(0, length);
}

function digest(file, base = root) {
  try {
    return createHash("sha256").update(normalizeCrlf(readFileSync(join(base, file)))).digest("hex");
  } catch {
    fail(`formal verification coverage names missing or unreadable file: ${file}`);
  }
}

function fingerprints(base = root) {
  return Object.fromEntries(pinnedFiles.map((file) => [file, digest(file, base)]));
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
  const unexpectedFields = Object.keys(coverage).filter((key) => key !== "files");
  if (unexpectedFields.length > 0) fail(`formal verification coverage has unexpected top-level fields: ${unexpectedFields.join(", ")}`);

  const entries = Object.entries(coverage.files).sort(([a], [b]) => a.localeCompare(b));
  for (const [file, hash] of entries) {
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) fail(`formal verification coverage has an invalid sha256 for ${file}.`);
  }
  const pinned = new Set(entries.map(([file]) => file));
  const missing = pinnedFiles.filter((file) => !pinned.has(file));
  if (missing.length > 0) fail(`formal verification coverage is missing required pins: ${missing.join(", ")}`);
  const extra = [...pinned].filter((file) => !pinnedFiles.includes(file));
  if (extra.length > 0) fail(`formal verification coverage has unexpected pins: ${extra.join(", ")}`);
  return entries;
}

function snapshotOracleInputs() {
  const snapshot = mkdtempSync(join(tmpdir(), "formal-verify-oracle-"));
  try {
    mkdirSync(join(snapshot, "internal"), { recursive: true });
    copyFileSync(join(root, "go.mod"), join(snapshot, "go.mod"));
    cpSync(join(root, "internal", "cli"), join(snapshot, "internal", "cli"), { recursive: true });
    return snapshot;
  } catch (error) {
    rmSync(snapshot, { recursive: true, force: true });
    fail(`formal verification oracle inputs could not be snapshotted: ${error.message}`);
  }
}

function runOracle(cwd) {
  const oracle = spawnSync("go", ["test", "-json", "-count=1", "-run", "^TestFormal", "./internal/cli"], { cwd, encoding: "utf8" });
  if (oracle.error) fail(`formal verification oracle could not start: ${oracle.error.message}`);

  const events = [];
  const invalidLines = [];
  for (const line of oracle.stdout.split("\n")) {
    if (!line) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      invalidLines.push(line);
    }
  }

  if (oracle.status !== 0) {
    for (const event of events) {
      if (typeof event.Output === "string") process.stderr.write(event.Output);
    }
    process.stderr.write(oracle.stderr);
    for (const line of invalidLines) process.stderr.write(`${line}\n`);
    fail("formal verification oracle failed; coverage was not updated.");
  }
  if (invalidLines.length > 0) fail("formal verification oracle produced malformed test evidence; coverage was not updated.");

  const seen = new Set();
  const passed = new Set();
  const output = new Map(oracleTests.map((test) => [test, ""]));
  for (const event of events) {
    if (typeof event.Test !== "string" || !event.Test.startsWith("TestFormal") || event.Test.includes("/")) continue;
    seen.add(event.Test);
    if (event.Action === "pass") passed.add(event.Test);
    if (event.Action === "output" && output.has(event.Test) && typeof event.Output === "string") output.set(event.Test, output.get(event.Test) + event.Output);
  }
  const missing = oracleTests.filter((test) => !passed.has(test));
  const unexpected = [...seen].filter((test) => !oracleTests.includes(test));
  if (missing.length > 0 || unexpected.length > 0) {
    const problems = [];
    if (missing.length > 0) problems.push(`missing passes for ${missing.join(", ")}`);
    if (unexpected.length > 0) problems.push(`unexpected tests ${unexpected.join(", ")}`);
    fail(`formal verification oracle evidence does not match the pinned contract: ${problems.join("; ")}; coverage was not updated.`);
  }
  const missingEvidence = oracleTests.filter((test) => !output.get(test).includes(oracleEvidence[test]));
  if (missingEvidence.length > 0) fail(`formal verification oracle is missing case evidence for ${missingEvidence.join(", ")}; coverage was not updated.`);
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
  const snapshot = snapshotOracleInputs();
  process.once("exit", () => rmSync(snapshot, { recursive: true, force: true }));
  const pinned = fingerprints(snapshot);
  runOracle(snapshot);
  const after = fingerprints();
  const changed = pinnedFiles.filter((file) => pinned[file] !== after[file]);
  if (changed.length > 0) fail(`formal verification inputs changed while the oracle ran: ${changed.join(", ")}; coverage was not updated.`);
  writeCoverage(pinned);
  console.log(`formal verification coverage updated: ${pinnedFiles.length} files pinned.`);
} else {
  const entries = readCoverage();
  const stale = entries.filter(([file, expected]) => digest(file) !== expected).map(([file]) => file);
  if (stale.length > 0) {
    console.error("formal verification coverage is stale:");
    for (const file of stale) console.error(`  ${file} changed since the oracle was verified.`);
    console.error(`Fix: review \`.agents/skills/formal-verify-git-chunks/SKILL.md\` and \`internal/cli/formal_test.go\` against the change, then run \`${updateCommand}\`; it refreshes the fingerprint only after the oracle passes.`);
    process.exit(1);
  }
  console.log(`formal verification coverage pins ${pinnedFiles.length} files`);
}
