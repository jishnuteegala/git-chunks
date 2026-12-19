# Dry-run plan

`--dry-run` prints the chunk plan the run would execute - one line per
chunk with its files and pre-pack size estimate, or the same plan as a
JSON array with `--json` - without staging, committing, or pushing
anything.

## Sub-features

- `plan-text` prints a `[i/N] k file(s), <size> (pre-pack estimate)`
  header per chunk, an indented `proposed message:` line, and one
  indented `path (size)` line per file; a non-empty plan then prints
  `estimates are pre-pack; actual sizes will differ` plus an optional
  spacing line. `Dry run: no commits made.` always prints last - it is
  the only stdout line for an empty plan.
- `plan-json` emits the plan as a pretty-printed JSON array on stdout;
  each entry carries `index` (1-based), `files` (capitalized
  `Path`/`Size`), `size`, `uncompressed_bytes_estimate`, and
  `proposed_message`. `size`/`uncompressed_bytes_estimate` are raw byte
  counts (unlike the human-formatted text plan).
- `plan-readonly` leaves the staged contents, commits, and working tree
  unchanged and warns - on stderr - when staged changes exist instead of
  refusing; staged files are still listed in the printed plan.
- `plan-spacing` appends `expected total spacing delay: <min x (N-1)>-<max x (N-1)>` when
  `--spacing` is set and the plan holds more than one chunk (for two
  chunks, a single duration like `--spacing 45s` prints `45s-45s`).

## How to get to it (user POV)

- Run `git chunks -n 100 -s 100M --dry-run` to preview before committing.
- Run `git chunks --max-size 50M --dry-run --json` in a script and parse
  stdout.

## Driving it with the shell

Preconditions:

- Doctor passed; `RUN_DIR` with `scratch/` and `evidence/` exists; a
  fixture made with `mkrepo plan` provides `scratch/plan/work`.

- **Text plan.** Create files of known sizes and run `"$BIN" -C
  scratch/plan/work -n 2 --dry-run`. stdout lists `[i/N]` chunks with
  per-file sizes and ends `Dry run: no commits made.`; `git -C
  scratch/plan/work log --oneline` still shows only `init`.
- **JSON plan.** Run `"$BIN" -C scratch/plan/work -n 2 --dry-run
  --json > evidence/plan.json`. The file parses as a JSON array whose
  entries carry the documented keys; `proposed_message` reads
  `chunk (i/N)`.
- **Read-only guarantee.** After a plan drive that starts with an
  empty index, `git -C scratch/plan/work status --porcelain` still
  lists the pending files and `git diff --cached --name-only` is empty.
- **Staged warning.** Stage a file, then dry-run: exit code stays 0, the
  plan prints, and stderr notes the staged index.
- **Contract errors.** `--json` without `--dry-run` exits 2; running
  with neither `-n` nor `-s` exits 2.

## Gotchas

- Progress/diagnostics share stderr with the staged-index warning;
  capture both streams or the warning is invisible.
- `--json` is only valid with `--dry-run` - proving the pair means
  asserting both the plan file and the usage-error exit code. Validation
  order matters: `--json` alone (no `-n`/`-s`) exits 2 with the
  missing-criterion message, not `--json requires --dry-run`; pass a
  criterion to see the documented message.
- `size` and `uncompressed_bytes_estimate` are the same pre-pack
  estimate; do not treat either as a wire-size guarantee.
- `--dry-run -p` is legal and touches no remote - it returns before
  branch resolution, so no `ls-remote` traffic happens at all.
- `git status` may refresh cached stat metadata in `.git/index`; the
  read-only promise is about logical staged contents, not a byte-identical
  index file. An explicitly requested `--log` file is opened or created
  even for a dry run, but a clean successful plan performs no logger
  writes; content appears only when a warning such as the staged-index
  note is emitted.
- A `--log` path inside the target repository is created before scanning,
  so when it is unignored it lands in its own plan as an untracked file -
  point the log outside the worktree when proving plan contents.
