import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const sourceScript = join(import.meta.dirname, "formal-verify-coverage.mjs");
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
const coverageRelative = ".agents/skills/formal-verify-git-chunks/coverage.json";

function digest(text) {
  return createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");
}

function formalTestSource(names, { firstBody = "", evidence = true, needsOs = false } = {}) {
  const testCases = names.map((name, index) => {
    const lines = [];
    if (index === 0 && firstBody) lines.push(firstBody);
    if (evidence) lines.push(`\tt.Log(${JSON.stringify(oracleEvidence[name] ?? "unexpected fixture evidence")})`);
    return `func ${name}(t *testing.T) {\n${lines.join("\n")}\n}`;
  }).join("\n");
  const importClause = needsOs ? "(\n\t\"os\"\n\t\"testing\"\n)" : "\"testing\"";
  return `package cli\n\nimport ${importClause}\n\n${testCases}\n`;
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "formal-coverage-"));
  for (const dir of ["scripts", "internal/cli", ".agents/skills/formal-verify-git-chunks"]) mkdirSync(join(root, dir), { recursive: true });
  copyFileSync(sourceScript, join(root, "scripts", "formal-verify-coverage.mjs"));
  writeFileSync(join(root, "go.mod"), "module example.com/formal-coverage\n\ngo 1.26\n");
  for (const file of pinnedFiles) writeFileSync(join(root, file), "package cli\n");
  writeFileSync(join(root, "internal/cli/formal_test.go"), formalTestSource(oracleTests));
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
  assert.match(result.stdout, /formal verification coverage pins 7 files/);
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
  coverage.files["internal/cli/log.go"] = digest("unpinned file");
  writeFileSync(path, `${JSON.stringify(coverage, null, 2)}\n`);
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unexpected pins: internal\/cli\/log\.go/);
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
  writeFileSync(path, readFileSync(path, "utf8").replace("\n", "\r"));
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /internal\/cli\/chunk\.go changed since the oracle was verified/);
}));

test("write mode replaces existing coverage when the oracle passes", () => withFixture((root) => {
  writeCoverage(root);
  const before = readFileSync(join(root, coverageRelative), "utf8");
  writeFileSync(join(root, "internal/cli/chunk.go"), "package cli\n\n// drift\n");
  const result = run(root, ["--write"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /coverage updated: 7 files pinned/);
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
  writeFileSync(join(root, "internal/cli/formal_test.go"), formalTestSource(oracleTests, { evidence: false }));
  const result = run(root, ["--write"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing case evidence for TestFormalChunkFilesContract/);
  assert.equal(readFileSync(join(root, coverageRelative), "utf8"), before);
}));

test("write mode rejects an unlisted formal test surface", () => withFixture((root) => {
  writeCoverage(root);
  const before = readFileSync(join(root, coverageRelative), "utf8");
  writeFileSync(join(root, "internal/cli/formal_test.go"), formalTestSource([...oracleTests, "TestFormalUnexpected"]));
  const result = run(root, ["--write"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unexpected tests TestFormalUnexpected/);
  assert.equal(readFileSync(join(root, coverageRelative), "utf8"), before);
}));

test("write mode refuses to pin source that changes while the oracle runs", () => withFixture((root) => {
  const coveredPath = JSON.stringify(join(root, "internal/cli/chunk.go"));
  const mutationBody = `	if err := os.WriteFile(${coveredPath}, []byte("package cli\\n\\n// changed during oracle\\n"), 0o644); err != nil {
		t.Fatal(err)
	}`;
  writeFileSync(join(root, "internal/cli/formal_test.go"), formalTestSource(oracleTests, { firstBody: mutationBody, needsOs: true }));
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
