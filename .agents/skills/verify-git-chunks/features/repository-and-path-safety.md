# Repository and path safety

git-chunks accepts a repository subdirectory as `-C` or the working directory, resolves it to the worktree root before scanning, and treats filenames literally even when they look like Git pathspec magic.
Remote and branch arguments are validated before they can become Git options or refspecs.

## Sub-features

- `subdir-root` resolves a subdirectory of a worktree to the top level and plans or commits root-relative paths.
- `literal-pathspecs` commits filenames such as `*`, `:!a`, or `[ab]` literally instead of expanding them as Git pathspecs.
- `push-argument-validation` rejects a leading-dash `--remote` or a leading-dash or colon-containing `--branch` with exit 2 before Git starts.

## How to get to it (user POV)

- Run `git chunks` from a subdirectory of a repository, or pass that subdirectory with `-C`; the run still covers the whole worktree.
- Commit a file whose name is `*`, `:!a`, or `[ab]`; it is one literal file in the plan and commits.
- Pass `--remote --upload-pack=x` or `--branch main:main`; usage validation exits 2 instead of letting Git interpret an option or construct an unsafe refspec.

## Driving it with the shell

Preconditions:

- Doctor passed; `RUN_DIR` with `scratch/` and `evidence/` exists; fixtures made with `mkrepo subdir`, `mkrepo pathspec`, and `mkrepo args` provide the scratch worktrees.

- **Subdirectory root.** Commit a root `README` and `sub/README`, then change the root file and add root and nested pending files.
  Run `"$BIN" -C scratch/subdir/work/sub -n 1 --dry-run --json`.
  The JSON paths are root-relative (`README`, `root.txt`, `sub/a.txt`), not paths prefixed by or resolved inside `sub/`, and the root file carries its root-based byte size.
  Run `(cd scratch/subdir/work/sub && "$BIN" -n 1)`.
  The whole worktree ends clean.
- **Literal pathspecs.** Create `[ab]` plus decoy files named `a` and `b` in `scratch/pathspec/work`.
  On platforms that permit them, also create literal files named `*` and `:!a`.
  Run `"$BIN" -C scratch/pathspec/work -n 1`.
  Inspect each commit with byte-aware output such as `git ls-files -z` or per-commit `git show --format= --name-only`.
  Every commit contains exactly one file.
  The commit containing `[ab]` does not contain either decoy, and `git status --porcelain` is empty.
- **Push argument validation.** Run `"$BIN" -C scratch/args/work -n 1 -p --remote --upload-pack=x`.
  Exit code is 2 and stderr is exactly `git-chunks: --remote must not start with -`.
  Run `"$BIN" -C scratch/args/work -n 1 -p --branch main:main`.
  Exit code is 2 and stderr is exactly `git-chunks: --branch must not be a refspec or start with -`.
  Repeat with `--branch -x` and expect the same exit and stderr.
  Both stdout files are empty, neither repository state nor remote state changes, and an explicitly passed `--log` path is not created because validation runs before logger setup.

## Gotchas

- Literal pathspec behavior is intentionally forced with `GIT_LITERAL_PATHSPECS=1`; ambient `GIT_GLOB_PATHSPECS`, `GIT_ICASE_PATHSPECS`, or `GIT_NOGLOB_PATHSPECS` variables do not change it.
- Windows cannot create literal `*` or `:` filenames.
  MSYS maps those characters into private-use Unicode points, so a Windows drive directly proves the no-globbing contract with `[ab]` only and treats any mapped `*` or `:!a` names as indirect evidence.
  This means Windows coverage of leading-colon pathspec magic is partial; do not report it as fully covered there.
- A bare repository or a `.git` directory is not a worktree root and exits 1 with Git's runtime error instead of scanning it as a working tree.
- Validation covers leading-dash and colon-containing arguments; it does not make an invalid but otherwise ordinary remote name resolvable.
