#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const coveragePath = join(root, ".agents", "skills", "formal-verify-git-chunks", "coverage.json");
const updateCommand = "node scripts/formal-verify-coverage.mjs --write";
const pinnedFiles = [
  "go.mod",
  "internal/cli/chunk.go",
  "internal/cli/run.go",
  "internal/cli/size.go",
  "internal/cli/cli.go",
  "internal/cli/push.go",
  "internal/cli/git.go",
  "internal/cli/log.go",
  "internal/cli/signals_unix.go",
  "internal/cli/signals_other.go",
  "internal/cli/formal_test.go",
];
const oracleEvidence = {
  TestFormalChunkFilesContract: { label: "chunkFiles", cases: 155454 },
  TestFormalValidateOptionsContract: { label: "validateOptions", cases: 36864 },
  TestFormalSizeSetContract: { label: "Size.Set", cases: 3591 },
  TestFormalSpacingContract: { label: "parseSpacing/randomSpacing", cases: 79 },
  TestFormalRedactRemoteContract: { label: "redactRemote", cases: 506 },
  TestFormalGitEnvContract: { label: "gitEnv", cases: 32 },
  TestFormalTransientPushErrorPartition: { label: "isTransientPushError", cases: 32 },
};
const oracleTests = Object.keys(oracleEvidence);
const mutationProbes = [
  { test: "TestFormalChunkFilesContract", file: "internal/cli/chunk.go", from: "currentSize+f.Size > maxSize", to: "currentSize+f.Size >= maxSize" },
  { test: "TestFormalValidateOptionsContract", file: "internal/cli/run.go", from: "strings.HasPrefix(opts.Branch, \"-\") || strings.ContainsAny(opts.Branch, \":\")", to: "strings.HasPrefix(opts.Branch, \"-\")" },
  { test: "TestFormalSizeSetContract", file: "internal/cli/size.go", from: "bytes < 1", to: "bytes < 0" },
  { test: "TestFormalSpacingContract", file: "internal/cli/push.go", from: "int64(max-min)+1", to: "int64(max-min)" },
  { test: "TestFormalRedactRemoteContract", file: "internal/cli/git.go", from: "return credentialURL.ReplaceAllString(remote, `${1}[redacted]@`)", to: "return remote" },
  { test: "TestFormalGitEnvContract", file: "internal/cli/git.go", from: " || key == \"GIT_GLOB_PATHSPECS\"", to: "" },
  { test: "TestFormalTransientPushErrorPartition", file: "internal/cli/push.go", from: "\"timed out\", ", to: "" },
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

function oracleInputManifest(base) {
  return new Map(pinnedFiles.map((relative) => {
    let stat;
    try {
      stat = lstatSync(join(base, relative));
    } catch {
      return [relative, "missing"];
    }
    if (stat.isSymbolicLink()) return [relative, "symlink"];
    if (!stat.isFile()) return [relative, "other"];
    try {
      return [relative, `file:${createHash("sha256").update(readFileSync(join(base, relative))).digest("hex")}`];
    } catch {
      return [relative, "unreadable-file"];
    }
  }));
}

function changedOracleInputs(before, base) {
  const after = oracleInputManifest(base);
  return pinnedFiles.filter((file) => before.get(file) !== after.get(file));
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

function rejectSymlink(base, relative) {
  let stat;
  try {
    stat = lstatSync(join(base, relative));
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) fail(`formal verification oracle input must not be a symlink: ${relative}`);
}

function rejectSymlinkedOracleInputs(base) {
  rejectSymlink(base, "internal");
  rejectSymlink(base, "internal/cli");
  for (const file of pinnedFiles) rejectSymlink(base, file);
}

function rejectUnpinnedProductionInputs(base) {
  let entries;
  try {
    entries = readdirSync(join(base, "internal", "cli"), { withFileTypes: true });
  } catch {
    return;
  }
  const unpinned = entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => !name.endsWith("_test.go") && !pinnedFiles.includes(`internal/cli/${name}`))
    .sort();
  if (unpinned.length > 0) {
    fail(`formal verification coverage does not account for production package files: ${unpinned.map((name) => `internal/cli/${name}`).join(", ")}; review their effect on covered contracts, then pin them or move them out of internal/cli.`);
  }
}

function copyOracleInputs(source, destination) {
  mkdirSync(join(destination, "internal", "cli"), { recursive: true });
  for (const file of pinnedFiles) copyFileSync(join(source, file), join(destination, file));
}

function temporaryOracleDirectory(prefix) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  process.once("exit", () => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function snapshotOracleInputs() {
  const snapshot = temporaryOracleDirectory("formal-verify-oracle-");
  try {
    copyOracleInputs(root, snapshot);
    return snapshot;
  } catch (error) {
    rmSync(snapshot, { recursive: true, force: true });
    fail(`formal verification oracle inputs could not be snapshotted: ${error.message}`);
  }
}

function executeOracle(cwd, runPattern = "^TestFormal") {
  const oracle = spawnSync("go", ["test", "-json", "-count=1", "-run", runPattern, "./internal/cli"], { cwd, encoding: "utf8" });
  if (oracle.error) fail(`formal verification oracle could not start: ${oracle.error.message}`);

  const events = [];
  const invalidLines = [];
  for (const line of oracle.stdout.split("\n")) {
    if (!line) continue;
    try {
      const event = JSON.parse(line);
      if (event === null || typeof event !== "object" || Array.isArray(event)) {
        invalidLines.push(line);
      } else {
        events.push(event);
      }
    } catch {
      invalidLines.push(line);
    }
  }
  return { oracle, events, invalidLines };
}

function replayOracleOutput({ oracle, events, invalidLines }) {
  for (const event of events) {
    if (typeof event.Output === "string") process.stderr.write(event.Output);
  }
  process.stderr.write(oracle.stderr);
  for (const line of invalidLines) process.stderr.write(`${line}\n`);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasExactCaseEvidence(output, evidence) {
  const pattern = new RegExp(`${escapeRegExp(evidence.label)} verified across (\\d+) cases`, "g");
  const matches = [...output.matchAll(pattern)];
  return matches.length === 1 && Number(matches[0][1]) === evidence.cases;
}

function runOracle(cwd) {
  const result = executeOracle(cwd);
  if (result.oracle.status !== 0) {
    replayOracleOutput(result);
    fail("formal verification oracle failed; coverage was not updated.");
  }
  if (result.invalidLines.length > 0) fail("formal verification oracle produced malformed test evidence; coverage was not updated.");

  const seen = new Set();
  const passed = new Set();
  const output = new Map(oracleTests.map((test) => [test, ""]));
  for (const event of result.events) {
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
  const missingEvidence = oracleTests.filter((test) => !hasExactCaseEvidence(output.get(test), oracleEvidence[test]));
  if (missingEvidence.length > 0) fail(`formal verification oracle is missing exact case evidence for ${missingEvidence.join(", ")}; coverage was not updated.`);
}

function mutationSnapshot(snapshot, probe) {
  const mutated = temporaryOracleDirectory("formal-verify-mutation-");
  try {
    copyOracleInputs(snapshot, mutated);
    const path = join(mutated, probe.file);
    const text = readFileSync(path, "utf8");
    const occurrences = text.split(probe.from).length - 1;
    if (occurrences !== 1) fail(`formal verification mutation probe for ${probe.test} is stale: ${probe.file} does not contain exactly one expected implementation fragment; update mutationProbes with the oracle change.`);
    writeFileSync(path, text.replace(probe.from, probe.to));
    return mutated;
  } catch (error) {
    rmSync(mutated, { recursive: true, force: true });
    fail(`formal verification mutation inputs could not be snapshotted: ${error.message}`);
  }
}

function runMutationProbe(snapshot) {
  for (const probe of mutationProbes) {
    const result = executeOracle(mutationSnapshot(snapshot, probe), `^${probe.test}$`);
    if (result.invalidLines.length > 0) fail("formal verification mutation probe produced malformed test evidence; coverage was not updated.");

    const failed = new Set();
    for (const event of result.events) {
      if (typeof event.Test !== "string" || !event.Test.startsWith("TestFormal") || event.Test.includes("/")) continue;
      if (event.Action === "fail") failed.add(event.Test);
    }
    if (!failed.has(probe.test)) {
      replayOracleOutput(result);
      fail(`formal verification mutation probe did not prove oracle sensitivity for ${probe.test}; coverage was not updated.`);
    }
  }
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

rejectSymlinkedOracleInputs(root);
rejectUnpinnedProductionInputs(root);

if (args[0] === "--write") {
  const snapshot = snapshotOracleInputs();
  const snapshotManifest = oracleInputManifest(snapshot);
  const pinned = fingerprints(snapshot);
  runOracle(snapshot);
  runMutationProbe(snapshot);
  const changed = changedOracleInputs(snapshotManifest, root);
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
