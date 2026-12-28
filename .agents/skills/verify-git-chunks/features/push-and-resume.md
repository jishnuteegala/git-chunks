# Push and resume

With `-p`, git-chunks pushes existing unpushed commits first, then creates each chunk commit and pushes it to the remote in order, with retry backoff and optional `--spacing` pacing.
A failed push preserves committed work so rerunning the same command resumes where it stopped.

## Sub-features

- `push-each` pushes every chunk commit to `--remote`/`--branch` as it is created.
- `push-unpushed-first` pushes already-existing unpushed commits before creating any new chunk.
- `push-retry` retries failures whose combined error text matches the transient-message whitelist with exponential backoff up to `--retries` (default 3, max 6).
  `--retries` counts retries, so total attempts are `retries + 1`.
  Ordinary pre-receive, non-fast-forward, and authentication rejections do not match the whitelist and fail immediately.
- `push-spacing` waits a random delay inside the `--spacing` range before each chunk push once a push has already happened in the same run - N chunks sleep N-1 times normally, but N times when the run first pushed unpushed leftovers.
- `push-resume` keeps committed chunks after a failed push; the next run pushes them before chunking what remains.
- `push-diverged` refuses to chunk when the remote is ahead or has diverged, telling the user to integrate it first.

## How to get to it (user POV)

- Run `git chunks -s 50M -p` to commit and push each chunk.
- Run `git chunks -s 50M -p --spacing 30s-2m --retries 5` on a host with rate limits.
- Rerun the same command after a failure to resume.

## Driving it with the shell

Preconditions:

- Doctor passed; `RUN_DIR` with `scratch/` and `evidence/` exists; a fixture made with `mkrepo push` provides `scratch/push/work` with `origin` at `scratch/push/remote.git`.
- For ordering proof, install a `pre-receive` hook in `remote.git` that appends each input line's new object ID and ref name to a scratch `pushes.log` before accepting.
  Commit-graph order alone cannot prove separate pushes because each new chunk is necessarily a descendant of the previous commit.

- **Chunked push.** Create two files and run `"$BIN" -C scratch/push/work -n 1 -p`.
  `git -C scratch/push/remote.git log --oneline main` lists `chunk (2/2)`, `chunk (1/2)`, `init`, and `pushes.log` has two separate one-ref records.
- **Unpushed first.** Commit one local commit manually, add a pending file, then run with `-p`.
  The next `pushes.log` record carries the manual commit's object ID, and the following record carries the final chunk commit's object ID.
- **Failed push preserves commits.** In a synchronized fixture, create two new unstaged files.
  Install or configure a `pre-receive` hook that accepts the first chunk push and rejects the second, then run `"$BIN" -C scratch/push/work -n 1 -p --retries 0`.
  Exit code is 1.
  The local log holds both chunk commits, the remote holds only the first, and the working tree is clean.
  Disable the rejection and rerun the same command.
  The preserved second commit pushes, the run prints `Nothing to commit.`, and exit code is 0.
- **Remote ahead.** Push from a second clone so the remote moves ahead - `remote.git` is bare, so committing inside it is not possible.
  Run `git clone -c commit.gpgsign=false --origin origin scratch/push/remote.git scratch/push/ahead-clone`.
  Run `git -C scratch/push/ahead-clone config user.name verify` and `git -C scratch/push/ahead-clone config user.email verify@example.com`.
  Run `git -C scratch/push/ahead-clone commit -q --allow-empty -m ahead`, then `git -C scratch/push/ahead-clone push -q origin HEAD:refs/heads/main`.
  The controlled Git environment strips every ambient `GIT_*` variable and re-exports only the isolation set, keeping ambient system/global/environment-config settings, `GIT_CONFIG` redirection, repository-location and protocol overrides, attribute sources, default user ignore and attribute files, system attributes, identity variables, template hooks, clone defaults, push defaults, and status settings out of the fixture.
  The explicit origin, push refspec, clone-local identity, and signing override keep the fixture's exact commands deterministic inside that controlled environment.
  Record the worktree head with `before=$(git -C scratch/push/work rev-parse HEAD)`.
  Create pending work with `printf 'pending\n' > scratch/push/work/pending.txt`.
  Then run `"$BIN" -C scratch/push/work -n 1 -p`.
  Exit code is 1, stderr wraps `remote origin/main is ahead; integrate it before pushing` inside `could not check for existing unpushed commits; no new commits were created: ...`, and no new commits are created.
  Run `test "$(git -C scratch/push/work rev-parse HEAD)" = "$before"`.
  Run `test -z "$(git -C scratch/push/work diff --cached --name-only)"`.
  `git -C scratch/push/work status --porcelain --untracked-files=all` shows `?? pending.txt` under the controlled Git config.
- **Spacing contract.** With `-p --spacing 1s-1s` and two chunks, the run sleeps once between pushes.
  On `--dry-run` with no unpushed leftovers, the plan prints the expected total spacing delay.

## Gotchas

- Never point `-p` at a network remote; the bare `remote.git` under `scratch/` is the only valid target.
- Push failure messages are progress, not data: they land on stderr.
  Remote `git log` proves the final refs, while hook records prove how many pushes occurred and in what order.
- Retry classification is message-based best effort, not protocol knowledge: the whitelist covers phrases such as `timed out`, `connection reset`, `could not resolve host`, `failed to connect`, `remote end hung up`, `unexpected disconnect`, `temporarily unavailable`, and `http 5`.
  A permanent hook message containing one of those phrases can retry, and an unusually phrased transient failure can fail fast.
- `--retries 0` is harmless on failure-injection drives.
  A normal `pre-receive` rejection is permanent, so it is never retried either way; it still makes its one attempt (`retries + 1` total).
- `--spacing` requires `--push` (or `--dry-run`); using it alone exits 2.
  It also accepts a single duration (`45s`), not only a range.
- A dry-run spacing estimate always uses `len(chunks)-1` intervals because it returns before remote resolution; when unpushed leftovers exist, a real run sleeps one additional time before the first new chunk push.
- The ahead/diverged check may fetch the remote branch and update `FETCH_HEAD` even though it creates no commit.
- A resumed run only chunks what is still pending; count hook records and remote commits rather than assuming the same plan replays.
  A clean tree with leftover unpushed commits still resumes (pushes them, prints `Nothing to commit.`, exit 0).
- In a non-dry-run pushing invocation, a detached HEAD with `-p` and no `--branch` is a usage error: exit 2, not 1.
  `--dry-run -p` is allowed detached because it returns before branch resolution.
