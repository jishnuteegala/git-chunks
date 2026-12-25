import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const sourceScript = join(import.meta.dirname, "formal-verify-coverage.mjs");
const repoRoot = join(import.meta.dirname, "..");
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
const oracleTests = [
  "TestFormalChunkFilesContract",
  "TestFormalValidateOptionsContract",
  "TestFormalSizeSetContract",
  "TestFormalSpacingContract",
  "TestFormalRedactRemoteContract",
  "TestFormalGitEnvContract",
  "TestFormalTransientPushErrorPartition",
];
const coverageRelative = ".agents/skills/formal-verify-git-chunks/coverage.json";

function digest(text) {
  return createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");
}

function emptyFormalTestSource(names) {
  const testCases = names.map((name) => `func ${name}(t *testing.T) {}`).join("\n");
  return `package cli\n\nimport "testing"\n\n${testCases}\n`;
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "formal-coverage-"));
  for (const dir of ["scripts", "internal/cli", ".agents/skills/formal-verify-git-chunks"]) mkdirSync(join(root, dir), { recursive: true });
  copyFileSync(sourceScript, join(root, "scripts", "formal-verify-coverage.mjs"));
  for (const file of pinnedFiles) copyFileSync(join(repoRoot, file), join(root, file));
  return root;
}

function writeCoverage(root) {
  const files = Object.fromEntries(pinnedFiles.map((file) => [file, digest(readFileSync(join(root, file), "utf8"))]));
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
  assert.match(result.stdout, /formal verification coverage pins 11 files/);
}));

test("a pinned file change without a fingerprint refresh fails with the update command", () => withFixture((root) => {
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

test("a missing pinned source file fails with a named file instead of crashing", () => withFixture((root) => {
  writeCoverage(root);
  rmSync(join(root, "internal/cli/chunk.go"));
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing or unreadable file: internal\/cli\/chunk\.go/);
  assert.doesNotMatch(result.stderr + result.stdout, /ENOENT/);
}));

test("coverage missing a required pin fails", () => withFixture((root) => {
  writeCoverage(root);
  const path = join(root, coverageRelative);
  const coverage = JSON.parse(readFileSync(path, "utf8"));
  delete coverage.files["internal/cli/formal_test.go"];
  writeFileSync(path, `${JSON.stringify(coverage, null, 2)}\n`);
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing required pins: internal\/cli\/formal_test\.go/);
}));

test("coverage cannot add an unpinned file silently", () => withFixture((root) => {
  writeCoverage(root);
  const path = join(root, coverageRelative);
  const coverage = JSON.parse(readFileSync(path, "utf8"));
  coverage.files["internal/cli/chunk_test.go"] = digest("unpinned file");
  writeFileSync(path, `${JSON.stringify(coverage, null, 2)}\n`);
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unexpected pins: internal\/cli\/chunk_test\.go/);
}));

test("an unpinned production package file fails instead of escaping the oracle boundary", () => withFixture((root) => {
  writeCoverage(root);
  writeFileSync(join(root, "internal/cli/redact_runtime.go"), "package cli\n");
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /does not account for production package files: internal\/cli\/redact_runtime\.go/);
}));

test("hand-maintained top-level metadata cannot persist beside the fingerprint", () => withFixture((root) => {
  writeCoverage(root);
  const path = join(root, coverageRelative);
  const coverage = JSON.parse(readFileSync(path, "utf8"));
  coverage.syncCommit = "deadbeef";
  writeFileSync(path, `${JSON.stringify(coverage, null, 2)}\n`);
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unexpected top-level fields: syncCommit/);
}));

test("a null coverage document fails shape validation", () => withFixture((root) => {
  writeFileSync(join(root, coverageRelative), "null\n");
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /must be a JSON object with a `files` object/);
}));

test("CRLF and LF spellings of the same source share one fingerprint", () => withFixture((root) => {
  writeCoverage(root);
  const path = join(root, "internal/cli/chunk.go");
  writeFileSync(path, readFileSync(path, "utf8").replace(/\n/g, "\r\n"));
  const result = run(root);
  assert.equal(result.status, 0, result.stderr);
}));

test("a bare carriage return changes the fingerprint", () => withFixture((root) => {
  writeCoverage(root);
  const path = join(root, "internal/cli/chunk.go");
  const source = readFileSync(path, "utf8");
  const newline = source.indexOf("\n");
  assert.notEqual(newline, -1);
  writeFileSync(path, `${source.slice(0, newline)}\r${source.slice(newline + 1)}`);
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /internal\/cli\/chunk\.go changed since the oracle was verified/);
}));

test("write mode replaces existing coverage when the oracle passes", () => withFixture((root) => {
  writeCoverage(root);
  const before = readFileSync(join(root, coverageRelative), "utf8");
  const formalPath = join(root, "internal/cli/formal_test.go");
  writeFileSync(formalPath, `${readFileSync(formalPath, "utf8")}\n`);
  writeFileSync(join(root, "internal/cli/unpinned_test.go"), "package cli\n\nthis is not valid Go\n");
  const result = run(root, ["--write"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /coverage updated: 11 files pinned/);
  assert.notEqual(readFileSync(join(root, coverageRelative), "utf8"), before);
  assert.equal(run(root).status, 0);
}));

test("write mode leaves existing coverage unchanged when the oracle fails", () => withFixture((root) => {
  writeCoverage(root);
  const before = readFileSync(join(root, coverageRelative), "utf8");
  writeFileSync(join(root, "internal/cli/formal_test.go"), "package cli\n\nimport \"testing\"\n\nfunc TestFormalChunkFilesContract(t *testing.T) { t.Fatal(\"oracle failure\") }\n");
  const result = run(root, ["--write"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /oracle failed; coverage was not updated/);
  assert.equal(readFileSync(join(root, coverageRelative), "utf8"), before);
}));

test("write mode rejects a vacuous formal oracle", () => withFixture((root) => {
  writeCoverage(root);
  const before = readFileSync(join(root, coverageRelative), "utf8");
  writeFileSync(join(root, "internal/cli/formal_test.go"), "package cli\n");
  const result = run(root, ["--write"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing passes for TestFormalChunkFilesContract/);
  assert.equal(readFileSync(join(root, coverageRelative), "utf8"), before);
}));

test("write mode rejects named but empty formal tests", () => withFixture((root) => {
  writeCoverage(root);
  const before = readFileSync(join(root, coverageRelative), "utf8");
  writeFileSync(join(root, "internal/cli/formal_test.go"), emptyFormalTestSource(oracleTests));
  const result = run(root, ["--write"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing exact case evidence for TestFormalChunkFilesContract/);
  assert.equal(readFileSync(join(root, coverageRelative), "utf8"), before);
}));

test("write mode rejects conflicting case evidence", () => withFixture((root) => {
  writeCoverage(root);
  const before = readFileSync(join(root, coverageRelative), "utf8");
  const formalPath = join(root, "internal/cli/formal_test.go");
  const source = readFileSync(formalPath, "utf8");
  const dynamicLine = "\tt.Logf(\"gitEnv verified across %d cases\", cases)";
  const conflicting = "\tt.Log(\"gitEnv verified across 31 cases\")\n" + dynamicLine;
  const changed = source.replace(dynamicLine, conflicting);
  assert.notEqual(changed, source);
  writeFileSync(formalPath, changed);
  const result = run(root, ["--write"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing exact case evidence for TestFormalGitEnvContract/);
  assert.equal(readFileSync(join(root, coverageRelative), "utf8"), before);
}));

test("write mode rejects assertions weakened behind exact case evidence", () => withFixture((root) => {
  writeCoverage(root);
  const before = readFileSync(join(root, coverageRelative), "utf8");
  const formalPath = join(root, "internal/cli/formal_test.go");
  const source = readFileSync(formalPath, "utf8");
  const weakened = source.replace("\tt.Helper()\n", "\tt.Helper()\n\t\treturn\n");
  assert.notEqual(weakened, source);
  writeFileSync(formalPath, weakened);
  const result = run(root, ["--write"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /mutation probe did not prove oracle sensitivity for TestFormalChunkFilesContract/);
  assert.equal(readFileSync(join(root, coverageRelative), "utf8"), before);
}));

test("write mode rejects symlinked oracle inputs", (t) => withFixture((root) => {
  const chunkPath = join(root, "internal/cli/chunk.go");
  const targetPath = join(root, "chunk-target.go");
  writeFileSync(targetPath, readFileSync(chunkPath, "utf8"));
  rmSync(chunkPath);
  try {
    symlinkSync(targetPath, chunkPath, "file");
  } catch (error) {
    if (["EACCES", "EPERM", "ENOSYS"].includes(error.code)) return t.skip("file symlink creation is not permitted");
    throw error;
  }
  const result = run(root, ["--write"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /oracle input must not be a symlink: internal\/cli\/chunk\.go/);
}));

test("write mode rejects an unlisted formal test surface", () => withFixture((root) => {
  writeCoverage(root);
  const before = readFileSync(join(root, coverageRelative), "utf8");
  const formalPath = join(root, "internal/cli/formal_test.go");
  writeFileSync(formalPath, `${readFileSync(formalPath, "utf8")}\nfunc TestFormalUnexpected(t *testing.T) {}\n`);
  const result = run(root, ["--write"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unexpected tests TestFormalUnexpected/);
  assert.equal(readFileSync(join(root, coverageRelative), "utf8"), before);
}));

test("write mode refuses to pin an oracle input that changes while the oracle runs", () => withFixture((root) => {
  const coveredPath = JSON.stringify(join(root, "go.mod"));
  const formalPath = join(root, "internal/cli/formal_test.go");
  const mutationHook = `\nfunc TestMain(m *testing.M) {\n\t_ = os.WriteFile(${coveredPath}, []byte("module example.com/changed\\n\\ngo 1.25.0\\n"), 0o644)\n\tos.Exit(m.Run())\n}\n`;
  writeFileSync(formalPath, readFileSync(formalPath, "utf8") + mutationHook);
  const result = run(root, ["--write"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /inputs changed while the oracle ran: go\.mod/);
  assert.equal(existsSync(join(root, coverageRelative)), false);
}));

test("unknown arguments are usage errors", () => withFixture((root) => {
  const result = run(root, ["--check"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /usage: formal-verify-coverage\.mjs \[--write\]/);
}));
