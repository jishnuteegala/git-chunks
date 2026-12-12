# Repository and path safety

git-chunks accepts a repository subdirectory as `-C` or the working directory, resolves it to the worktree root before scanning, and treats filenames literally even when they look like Git pathspec magic.
Push-only remote and branch arguments are validated before they can become Git options or refspecs.

## Sub-features

- `subdir-root` resolves a subdirectory of a worktree to the top level and plans or commits root-relative paths.
- `literal-pathspecs` commits filenames such as `*`, `:!a`, or `[ab]` literally instead of expanding them as Git pathspecs.
- `push-argument-validation` rejects an option-like `--remote` or a refspec-like or option-like `--branch` with exit 2 before Git starts.

## How to get to it (user POV)

- Run `git chunks` from a subdirectory of a repository, or pass that subdirectory with `-C`; the run still covers the whole worktree.
- Commit a file whose name is `*`, `:!a`, or `[ab]`; it is one literal file in the plan and commits.
- Pass `--remote --upload-pack=x` or `--branch main:main`; usage validation exits 2 instead of letting Git interpret an option or refspec.

## Driving it with the shell

Preconditions:

- Doctor passed; `RUN_DIR` with `scratch/` and `evidence/` exists; fixtures made with `mkrepo subdir`, `mkrepo pathspec`, and `mkrepo args` provide the scratch worktrees.

- **Subdirectory root.** Commit a root `README` and `sub/README`, then change the root file and add root and nested pending files. Run `$BIN -C scratch/subdir/work/sub -n 1 --dry-run --json`; the JSON paths are root-relative (`README`, `root.txt`, `sub/a.txt`), not paths prefixed by or resolved inside `sub/`. Run the mutating command from the same subdirectory and confirm the whole worktree ends clean.
- **Literal pathspecs.** Create files named `*`, `:!a`, and `[ab]` in `scratch/pathspec/work`, run `$BIN -C scratch/pathspec/work -n 1`, and inspect `git log --format= --name-only`; each literal name appears in a commit and `git status --porcelain` is empty.
- **Push argument validation.** Run `$BIN -C scratch/args/work -n 1 -p --remote --upload-pack=x` and `$BIN -C scratch/args/work -n 1 -p --branch main:main`; both exit 2, stderr names the validation failure, and no Git subprocess output appears.

## Gotchas

- Literal pathspec behavior is intentionally forced with `GIT_LITERAL_PATHSPECS=1`; ambient `GIT_GLOB_PATHSPECS`, `GIT_ICASE_PATHSPECS`, or `GIT_NOGLOB_PATHSPECS` variables do not change it.
- Windows cannot create literal `*` or `:` filenames. MSYS maps those characters into private-use Unicode points, so a Windows drive proves the no-globbing contract directly with `[ab]` and only indirectly with the mapped `*`/`:!a` names; use byte-aware output such as `git ls-files -z` when asserting exact names.
- A bare repository or a `.git` directory is not a worktree root and errors instead of scanning it as a working tree.
- Validation covers option-like and refspec-like arguments; it does not make an invalid but otherwise ordinary remote name resolvable.
