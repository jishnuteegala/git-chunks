---
name: formal-verify-git-chunks
description: "Verify git-chunks' core planning, option-validation, parsing, redaction, and Git-environment contracts (internal/cli: chunkFiles, validateOptions, Size.Set, parseSpacing, randomSpacing, redactRemote, gitEnv, isTransientPushError) against independent oracles. Run after any change to chunking, CLI validation, size/spacing parsing, credential redaction, pathspec isolation, or push retry classification."
---

# Formal verify: git-chunks contracts

## What it proves

Five user-harm contracts in `internal/cli`, checked directly against the real Go functions with no mocks and no hand model.

First, `chunkFiles` (`internal/cli/chunk.go`) is the core partition promise: every pending file must land in exactly one commit, in deterministic order, with no empty chunks, obeying both `--max-files` and `--max-size` (except an unsplittable single file larger than `--max-size`) and splitting only when the next file would exceed an active limit.
A one-character regression silently drops a file from history, creates an empty chunk that aborts commits, or packs a commit past a remote push limit.

Second, `validateOptions` (`internal/cli/run.go`) is the argument-injection and mode-safety gate: `--remote` starting with `-` (Git option injection such as `--upload-pack=...`), `--branch` starting with `-` or containing `:` (refspec injection such as `:main` deleting a remote branch), `--json` without `--dry-run`, `--spacing` without `--push`/`--dry-run`, missing criteria, or out-of-range retries must always fail with `*UsageError` so `Main` exits `2` rather than `1`.

Third, `Size.Set` (`internal/cli/size.go`), `parseSpacing` (`internal/cli/cli.go`), and `randomSpacing` (`internal/cli/push.go`) govern numeric bounds: invalid sizes must fail without mutating the receiver, accepted sizes must be positive `int64` byte counts matching exact rational arithmetic (never wrapping negative or truncating sub-byte inputs to `0`, which would silently disable `--max-size`), spacing ranges must enforce `0 < min <= max`, and `randomSpacing` must cover both endpoints inclusively.

Fourth, `redactRemote` and `gitEnv` (`internal/cli/git.go`) are the credential and pathspec-safety boundaries: embedded credentials in `scheme://user[:pass]@host` URLs must never leak into error output or logs, non-credential URLs must stay intact, and every Git subprocess environment must strip conflicting `GIT_*_PATHSPECS` variables while setting `GIT_TERMINAL_PROMPT=0` and `GIT_LITERAL_PATHSPECS=1`.

Fifth, `isTransientPushError` (`internal/cli/push.go`) partitions retryable network/5xx errors from permanent rejections (auth failures, non-fast-forward, hook declines, 4xx) so retries neither give up early on transient errors nor hammer permanent ones.

`internal/cli/formal_test.go` exercises all five contracts exhaustively over bounded domains:

- `TestFormalChunkFilesContract`: all 3,906 file sequences of length `0..5` over sizes `{0, 1, 2, 3, 4}` across all 35 `(maxFiles, maxSize)` pairs in `[0..4] x [0..6]`, plus 18,744 boundary sequences around `1<<50` (155,454 cases total), verified against an independent 5-axiom oracle (partition/order, non-empty, count bound, size bound, greedy maximality) plus determinism and input immutability.
- `TestFormalValidateOptionsContract`: all 128 combinations of the 7 boolean option flags crossed with criteria, option-like `--remote`, and option/refspec `--branch` values plus sweeps over `--repo`, `--message`, `--retries`, and `--spacing` (36,864 cases total), verified against an independent boolean contract oracle and `*UsageError` exit-code check.
- `TestFormalSizeSetContract`: 3,591 combinations of whitespace, signs, decimal/boundary/overflow stems, and unit suffixes verified against an independent `math/big.Rat` specification plus receiver non-mutation on error.
- `TestFormalSpacingContract`: 79 single/range duration combinations plus endpoint-reachability draws for `randomSpacing`.
- `TestFormalRedactRemoteContract`: 506 scheme/credential/host/path/multi-URL combinations, including userinfo with no host (end-of-string and hostless-path forms), plus safe non-credential remotes.
- `TestFormalGitEnvContract`: all 32 present/absent subsets of the 5 Git pathspec and terminal-prompt environment variables.
- `TestFormalTransientPushErrorPartition`: all 8 documented transient phrases in multiple casings/wrappers versus permanent rejection errors.

## Run

```sh
go test -count=1 -v -run '^TestFormal' ./internal/cli
```

No fixtures, no Git subprocesses, and no network access.
Runs in about 2 seconds after compilation (measured 1.9s on Windows; Go 1.26+ per `go.mod`).
The test file lives in `internal/cli/` so it can call the unexported functions directly and run automatically inside `go test ./...` in CI; `go vet`, `gofmt`, and `golangci-lint` check it along with the rest of the package but do not execute it.

## Coverage record

| Covered | Functions | Oracle / Domain |
| --- | --- | --- |
| `internal/cli/chunk.go` | `chunkFiles`, `chunkSize` | 5-axiom partition + greedy-maximality oracle across 155,454 cases (lengths 0..5, sizes 0..4 and `1<<50` boundaries) |
| `internal/cli/run.go` | `validateOptions` | independent boolean spec + `*UsageError` check across all 128 flag modes x boundary values (36,864 cases) |
| `internal/cli/size.go` | `Size.Set` | independent `math/big.Rat` spec + non-mutation on error (3,591 cases) |
| `internal/cli/cli.go` | `parseSpacing` | independent duration-pair spec (73 cases) |
| `internal/cli/push.go` | `randomSpacing`, `isTransientPushError` | inclusive bound + full endpoint reachability; transient vs permanent partition |
| `internal/cli/git.go` | `redactRemote`, `gitEnv` | credential-free output oracle (506 cases); all 32 env-var subset masks |

**Coverage fingerprint:** `coverage.json` pins the CRLF-normalized bytes of `go.mod`, `internal/cli/chunk.go`, `internal/cli/run.go`, `internal/cli/size.go`, `internal/cli/cli.go`, `internal/cli/push.go`, `internal/cli/git.go`, `internal/cli/log.go`, `internal/cli/signals_unix.go`, `internal/cli/signals_other.go`, and `internal/cli/formal_test.go`.
These are exactly the files copied into the oracle snapshot: the covered implementation and oracle plus the module file and package dependencies needed to compile them.
Unpinned files are not copied into the oracle snapshot, so they cannot affect oracle execution.
Because a new non-test file can still change production package behavior, check and write modes both reject unpinned non-test files directly in `internal/cli`; review their effect and pin them or move them out of the package.
`node scripts/formal-verify-coverage.mjs` fails in CI when any pinned file changes without the fingerprint being refreshed.
The fingerprint is not a substitute for the oracle: after an intended change, update the corpus or spec when semantics changed, then refresh the fingerprint with `node scripts/formal-verify-coverage.mjs --write`.
The updater rejects symlinked oracle inputs, runs the oracle against an isolated input snapshot, requires pass events and exactly one correct case-count emission for every `TestFormal*` contract in the pinned oracle surface, and reruns each contract against a disposable snapshot carrying that contract's breaking mutation.
Every formal test must pass unmutated and fail under its own mutation probe before the updater writes, and the working tree's pinned oracle-input files must still match the verified inputs.
The mutation probe is a sensitivity floor, not proof that the oracle means the right thing; human review still owns semantic oracle changes.

Not covered, on purpose:

- `run()` orchestration, real Git index restoration (`restoreIndexAfterFailure`), `pendingFiles` porcelain `-z` parsing, `hasUnpushedCommits`, and `pushWithRetry` backoff execution against real repositories: these spawn real `git` processes and stay covered by `internal/cli/run_test.go` and the end-to-end live drives in `verify-git-chunks`.
- Contract correctness of `validateOptions` itself: the boolean oracle is structurally similar to the implementation, so it detects implementation divergence across the 36,864-case domain but not a shared misreading of the CLI contract (mutation sensitivity is re-proven on every update, which guards accidental drift, not spec error).
  The contract anchor is the documented CLI behavior (`--help` output, `AGENTS.md` product invariants) and the end-to-end drives in `verify-git-chunks`; a divergence between those sources and this suite is a finding against the oracle, not against the code.
- `int64` overflow in `chunkFiles` (`currentSize+f.Size > maxSize` at `internal/cli/chunk.go:19`): the enumerated domain bounds total chunk sizes to `<= 2^54` (realistic filesystems).
  Passing synthetic `File.Size` values whose sum exceeds `math.MaxInt64` (for example `[{Size: math.MaxInt64}, {Size: 1}]` with `maxSize = 100`) wraps `currentSize+f.Size` negative and violates the size bound; keep this bound explicit unless `chunk.go` adds overflow-safe addition.
- Non-decimal `strconv.ParseFloat` spellings (`0x1p10`, `1_000`) in `Size.Set` and case-insensitive environment variable matching (`git_glob_pathspecs`) on Windows in `gitEnv`.
- `Logger`, `etaEstimate`, `formatSize`, and `cmd/git-chunks/main.go`.

## Reading a failure

- `TestFormalChunkFilesContract`: `premature split` points to an off-by-one comparison (`>=` instead of `>`) or bad reset in `chunkFiles`; `has size X > maxSize` or `has N files > maxFiles` points to a broken bound check; `flattened chunks != input` means files were dropped, duplicated, or reordered.
- `TestFormalValidateOptionsContract`: `err=<nil>, wantValid=false` prints the exact `Options` struct that slipped past `validateOptions`; `non-UsageError` means an invalid option would exit `1` instead of `2`.
- `TestFormalSizeSetContract`: `mutated receiver on error` means `*s` was written before validation finished; `oracle ok` mismatches point to boundary, rounding, or suffix regressions in `Size.Set`.
- `TestFormalSpacingContract`: `hit N distinct values` means `randomSpacing` dropped an endpoint (usually missing `+1` in `Int63n`).
- `TestFormalRedactRemoteContract`: `credential ... leaked` or output mismatch means `credentialURL` failed to match a valid `scheme://cred@host` form or over-redacted a safe string.
- `TestFormalGitEnvContract`: `conflicting GIT_* leaked` means `gitEnv` failed to strip a pathspec override from `os.Environ()`.

If the printed counterexample violates a documented invariant in `AGENTS.md`, it is a real product bug.
If the code intentionally changed a rule (for example adding a `T` size suffix or raising `maxPushRetries`), it is a contract update; check the commit message, docs, and unit tests before editing the oracle.

## Updating the verification

When an intended change modifies any covered function:

1. Inspect the current diff for `internal/cli/chunk.go`, `internal/cli/run.go`, `internal/cli/size.go`, `internal/cli/cli.go`, `internal/cli/push.go`, `internal/cli/git.go`, and `internal/cli/formal_test.go`.
2. Update the matching oracle or domain in `internal/cli/formal_test.go` to match the new contract.
   If a contract is added, renamed, or its enumerated case count changes, update `oracleEvidence` in `scripts/formal-verify-coverage.mjs` in the same change.
   If an edited implementation fragment is named by a mutation probe, update `mutationProbes` in the same change so each contract still has one failing probe.
   If the oracle needs a new compile input, add it to `pinnedFiles` in `scripts/formal-verify-coverage.mjs` and `scripts/formal-verify-coverage.test.mjs` in the same change.
3. Prove sensitivity by introducing a one-line break in the changed code (for example flipping `>` to `>=` in `chunk.go`, dropping the `:` check in `run.go`, or dropping `bytes < 1` in `size.go`), running `go test -count=1 -v -run '^TestFormal' ./internal/cli`, and confirming it fails with a clear counterexample before reverting the break.
4. Run `gofmt -l internal/cli/formal_test.go`, `go vet ./...`, and `go test -count=1 -v -run '^TestFormal' ./internal/cli`, then refresh the fingerprint with `node scripts/formal-verify-coverage.mjs --write`.

Run `/maintain-formal-verification-skill` after changes that touched covered files without rechecking this skill.
