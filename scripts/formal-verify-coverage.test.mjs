import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const sourceScript = join(import.meta.dirname, "formal-verify-coverage.mjs");
const coveredFiles = [
  "internal/cli/chunk.go",
  "internal/cli/run.go",
  "internal/cli/size.go",
  "internal/cli/cli.go",
  "internal/cli/push.go",
  "internal/cli/git.go",
];
const coverageRelative = ".agents/skills/formal-verify-git-chunks/coverage.json";

function digest(text) {
  return createHash("sha256").update(text.replace(/\r\n/g, "\n").replace(/\r/g, "\n")).digest("hex");
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "formal-coverage-"));
  for (const dir of ["scripts", "internal/cli", ".agents/skills/formal-verify-git-chunks"]) mkdirSync(join(root, dir), { recursive: true });
  copyFileSync(sourceScript, join(root, "scripts", "formal-verify-coverage.mjs"));
  writeFileSync(join(root, "go.mod"), "module example.com/formal-coverage\n\ngo 1.26\n");
  for (const file of coveredFiles) writeFileSync(join(root, file), "package cli\n");
  writeFileSync(join(root, "internal/cli/formal_test.go"), "package cli\n\nimport \"testing\"\n\nfunc TestFormalFixture(t *testing.T) {}\n");
  return root;
}

function writeCoverage(root) {
  const files = Object.fromEntries(coveredFiles.map((file) => [file, digest(readFileSync(join(root, file), "utf8"))]));
  writeFileSync(join(root, coverageRelative), `${JSON.stringify({ files }, null, 2)}\n`);
}

function run(root, args = []) {
  return spawnSync(process.execPath, [join(root, "scripts", "formal-verify-coverage.mjs"), ...args], { encoding: "utf8" });
}

function withFixture(body) {
  const root = fixture();
  try {
    body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("matching coverage passes", () => withFixture((root) => {
  writeCoverage(root);
  const result = run(root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /formal verification coverage pins 6 files/);
}));

test("a covered file change without a fingerprint refresh fails with the update command", () => withFixture((root) => {
  writeCoverage(root);
  writeFileSync(join(root, "internal/cli/chunk.go"), "package cli\n\n// drift\n");
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /internal\/cli\/chunk\.go changed since the oracle was verified/);
  assert.match(result.stderr, /formal-verify-coverage\.mjs --write/);
}));

test("missing coverage fails with the update command", () => withFixture((root) => {
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /coverage is missing/);
  assert.match(result.stderr, /formal-verify-coverage\.mjs --write/);
}));

test("a missing covered source file fails with a named file instead of crashing", () => withFixture((root) => {
  writeCoverage(root);
  rmSync(join(root, "internal/cli/chunk.go"));
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing or unreadable file: internal\/cli\/chunk\.go/);
  assert.doesNotMatch(result.stderr + result.stdout, /ENOENT/);
}));

test("coverage cannot add an uncovered file silently", () => withFixture((root) => {
  writeCoverage(root);
  const path = join(root, coverageRelative);
  const coverage = JSON.parse(readFileSync(path, "utf8"));
  coverage.files["internal/cli/formal_test.go"] = digest("formal test");
  writeFileSync(path, `${JSON.stringify(coverage, null, 2)}\n`);
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unexpected pins: internal\/cli\/formal_test\.go/);
}));

test("a null coverage document fails shape validation", () => withFixture((root) => {
  writeFileSync(join(root, coverageRelative), "null\n");
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /must be a JSON object with a `files` object/);
}));

test("CRLF and LF spellings of the same source share one fingerprint", () => withFixture((root) => {
  writeCoverage(root);
  writeFileSync(join(root, "internal/cli/chunk.go"), "package cli\r\n");
  const result = run(root);
  assert.equal(result.status, 0, result.stderr);
}));

test("write mode refreshes coverage only after the oracle passes", () => withFixture((root) => {
  const result = run(root, ["--write"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /coverage updated: 6 files pinned/);
  assert.equal(run(root).status, 0);
}));

test("write mode leaves coverage absent when the oracle fails", () => withFixture((root) => {
  writeFileSync(join(root, "internal/cli/formal_test.go"), "package cli\n\nimport \"testing\"\n\nfunc TestFormalFixture(t *testing.T) { t.Fatal(\"oracle failure\") }\n");
  const result = run(root, ["--write"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /oracle failed; coverage was not updated/);
  assert.equal(existsSync(join(root, coverageRelative)), false);
}));

test("write mode refuses to pin source that changes while the oracle runs", () => withFixture((root) => {
  writeFileSync(join(root, "internal/cli/formal_test.go"), "package cli\n\nimport (\n\t\"os\"\n\t\"testing\"\n)\n\nfunc TestFormalFixture(t *testing.T) {\n\tif err := os.WriteFile(\"chunk.go\", []byte(\"package cli\\n\\n// changed during oracle\\n\"), 0o644); err != nil {\n\t\tt.Fatal(err)\n\t}\n}\n");
  const result = run(root, ["--write"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /inputs changed while the oracle ran: internal\/cli\/chunk\.go/);
  assert.equal(existsSync(join(root, coverageRelative)), false);
}));

test("unknown arguments are usage errors", () => withFixture((root) => {
  const result = run(root, ["--check"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /usage: formal-verify-coverage\.mjs \[--write\]/);
}));
