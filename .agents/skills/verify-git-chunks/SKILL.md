---
name: verify-git-chunks
description: Verify user-facing behavior of git-chunks' CLI (chunked commits, dry-run plans, chunked push with resume, non-interactive failures, repository/path safety) by building the real binary, driving scratch Git repositories, capturing transcripts and remote history as evidence, and cleaning up scratch state. Use for /verify-git-chunks, "verify the CLI", or "prove this feature works" on this repository.
---

# Verify git-chunks

Prove git-chunks' user-facing features work by driving the CLI's real paths
against disposable Git repositories and capturing evidence a reviewer can
trust.

Read `features/README.md` for baseline preconditions and driving conventions,
then follow the matching feature file as the recipe for each drive.

## Launch

- Build the binary once per session: `go build -o "$RUN_DIR/git-chunks"
  ./cmd/git-chunks` - the name is verbatim on every OS; use
  `git-chunks.exe` on Windows when an unambiguous name helps. An
  installed `git-chunks` on `PATH` is an acceptable substitute when the
  goal is proving a shipped channel rather than the checkout.
- git-chunks is a short-lived CLI: every drive is one process invocation
  against a scratch repository. There is no server, daemon, port, or
  instance to keep alive.
- Per-run isolation contract:
  - Give every verification run its own run directory:

    ```sh
    RUN_DIR="$(mktemp -d "${TMPDIR:-/tmp}/git-chunks-verify-XXXXXX")"
    command -v cygpath >/dev/null 2>&1 && RUN_DIR="$(cygpath -u "$RUN_DIR" 2>/dev/null)"
    test -n "$RUN_DIR" && test -d "$RUN_DIR" && test "${RUN_DIR#/}" != "$RUN_DIR"
    ```

    with `scratch/` for repositories and `evidence/` for artifacts. `mktemp -d`
    guarantees a fresh empty directory, so no stale marker or fixture state
    from an earlier run can leak into this one. The `cygpath` line is a no-op
    on macOS and Linux; on Windows it normalizes a Windows-form `TMPDIR` to
    the POSIX path form shell operations assume; the doctor derives the
    native form for Git-consumed paths itself. The final test is
    the immediate stop: if it fails, the run directory is missing, empty,
    or not POSIX-absolute - do not build or drive; fix `TMPDIR` or the
    environment first, because continuing would redirect fixture paths
    outside the isolated tree.
  - Build all Git fixtures inside `scratch/` with the `mkrepo` helper under
    `Helpers`; never run the CLI against the real checkout or any repo you
    did not create.
  - For the credential-prompt drive, start the scratch 401 server under
    `Helpers` and stop it in cleanup.
- Teardown is per-invocation; nothing persists between commands except the
  scratch repositories you created.

## Doctor

Run this health check and fixture isolation setup before any drive:

```sh
if test -n "$RUN_DIR" && test -d "$RUN_DIR" && test "${RUN_DIR#/}" != "$RUN_DIR"; then
  BIN="$RUN_DIR/git-chunks"      # or `git-chunks` when testing an installed channel
  RDW="$RUN_DIR"
  if command -v cygpath >/dev/null 2>&1; then RDW="$(cygpath -m "$RUN_DIR" 2>/dev/null)"; fi
  gc_names() {
    if command -v bash >/dev/null 2>&1; then
      env -u BASH_ENV -u ENV -u 'BASH_FUNC_compgen%%' -u 'BASH_FUNC_command%%' \
        -u 'BASH_FUNC_unset%%' -u 'BASH_FUNC_builtin%%' -u 'BASH_FUNC_env%%' \
        bash --norc -c 'compgen -A export' 2>/dev/null
    elif command compgen -A export >/dev/null 2>&1; then
      command compgen -A export
    else
      return 1
    fi
  }
  rm -rf "$RUN_DIR/scratch" "$RUN_DIR/evidence" 2>/dev/null
  mkrc=0
  mkdir "$RUN_DIR/scratch" 2>/dev/null || mkrc=$?
  mkdir "$RUN_DIR/evidence" 2>/dev/null || mkrc=$?
  if test "$mkrc" -eq 0 && test -d "$RUN_DIR/scratch" && test ! -L "$RUN_DIR/scratch" &&
     test -d "$RUN_DIR/evidence" && test ! -L "$RUN_DIR/evidence" && test -n "$RDW"; then
    gc_names | grep -i '^git_' > "$RUN_DIR/scratch/git-env-names"
    while IFS= read -r var; do unset "$var"; done < "$RUN_DIR/scratch/git-env-names"
    export GIT_CONFIG_NOSYSTEM=1
    export GIT_CONFIG_GLOBAL="$RDW/scratch/gitconfig-controlled"
    export GIT_CONFIG_COUNT=0
    export GIT_CONFIG_PARAMETERS=
    export GIT_ATTR_NOSYSTEM=1
    export GIT_TEMPLATE_DIR="$RDW/scratch/git-template-empty"
    if test -z "$(gc_names | grep -i '^git_' | grep -vxE 'GIT_ATTR_NOSYSTEM|GIT_CONFIG_COUNT|GIT_CONFIG_GLOBAL|GIT_CONFIG_NOSYSTEM|GIT_CONFIG_PARAMETERS|GIT_TEMPLATE_DIR')" &&
       test "$(gc_names | grep -xcE 'GIT_ATTR_NOSYSTEM|GIT_CONFIG_COUNT|GIT_CONFIG_GLOBAL|GIT_CONFIG_NOSYSTEM|GIT_CONFIG_PARAMETERS|GIT_TEMPLATE_DIR')" = 6 &&
       test "$GIT_CONFIG_NOSYSTEM" = 1 &&
       test "$GIT_CONFIG_GLOBAL" = "$RDW/scratch/gitconfig-controlled" &&
       test "$GIT_CONFIG_COUNT" = 0 &&
       test -z "$GIT_CONFIG_PARAMETERS" &&
       test "$GIT_ATTR_NOSYSTEM" = 1 &&
       test "$GIT_TEMPLATE_DIR" = "$RDW/scratch/git-template-empty"; then
      mkdir "$RUN_DIR/scratch/git-template-empty" 2>/dev/null
      : > "$RUN_DIR/scratch/gitignore-empty"
      : > "$RUN_DIR/scratch/gitattributes-empty"
      rm -f "$RUN_DIR/scratch/gitconfig-controlled"
      git config -f "$RDW/scratch/gitconfig-controlled" core.excludesFile "$RDW/scratch/gitignore-empty"
      git config -f "$RDW/scratch/gitconfig-controlled" core.attributesFile "$RDW/scratch/gitattributes-empty"
      verrc=0
      "$BIN" --version > "$RUN_DIR/scratch/version.out" 2> "$RUN_DIR/scratch/version.err" || verrc=$?
      ls -A "$RUN_DIR/scratch/git-template-empty" > "$RUN_DIR/scratch/template-ls.out" 2>/dev/null
      lsrc=$?
      test "$verrc" -eq 0 &&
        test ! -s "$RUN_DIR/scratch/version.err" &&
        test $(grep -c '' "$RUN_DIR/scratch/version.out") -eq 1 &&
        test $(tr -cd '\r' < "$RUN_DIR/scratch/version.out" | wc -c) -eq 0 &&
        test $(tr -cd '\000' < "$RUN_DIR/scratch/version.out" | wc -c) -eq 0 &&
        grep -qxE '^git-chunks (dev|(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(\.(0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*)?(\+[0-9a-zA-Z-]+(\.[0-9a-zA-Z-]+)*)?)$' "$RUN_DIR/scratch/version.out" &&
        test -z "$(tail -c 1 "$RUN_DIR/scratch/version.out" 2>/dev/null)" &&
        "$BIN" --help >/dev/null 2>&1 &&
        git --version >/dev/null 2>&1 &&
        test "$(git config -f "$RDW/scratch/gitconfig-controlled" --list --name-only 2>/dev/null)" = "$(printf 'core.excludesfile\ncore.attributesfile')" &&
        excl_live="$(git -C "$RDW/scratch" config --get core.excludesFile 2>/dev/null)" &&
        test -n "$excl_live" && test "$excl_live" -ef "$RUN_DIR/scratch/gitignore-empty" &&
        attr_live="$(git -C "$RDW/scratch" config --get core.attributesFile 2>/dev/null)" &&
        test -n "$attr_live" && test "$attr_live" -ef "$RUN_DIR/scratch/gitattributes-empty" &&
        test -f "$RUN_DIR/scratch/gitignore-empty" && test ! -L "$RUN_DIR/scratch/gitignore-empty" &&
        test ! -s "$RUN_DIR/scratch/gitignore-empty" &&
        test -f "$RUN_DIR/scratch/gitattributes-empty" && test ! -L "$RUN_DIR/scratch/gitattributes-empty" &&
        test ! -s "$RUN_DIR/scratch/gitattributes-empty" &&
        test "$lsrc" -eq 0 && test ! -s "$RUN_DIR/scratch/template-ls.out" &&
        echo doctor-ok > "$RUN_DIR/evidence/doctor.txt"
    else
      echo "doctor: exported Git environment failed exact-set validation - refusing fixture setup" >&2
      false
    fi
  else
    echo "doctor: scratch or evidence failed freshness validation - refusing fixture setup" >&2
    false
  fi
else
  echo "doctor: RUN_DIR is unset, missing, or not POSIX-absolute - refusing fixture setup" >&2
  false
fi
```

Doctor passes only when the whole chained gate completes: `--version` exits 0, writes nothing to stderr, and writes exactly one LF-terminated stdout line matching `git-chunks dev` or `git-chunks` plus a strict semantic version (the full semver grammar - numeric identifiers without leading zeroes, nonempty dot-separated prerelease identifiers, optional build metadata), `--help` exits 0, `git` resolves, the controlled config file contains exactly the two intended keys and nothing else, the two merged config readbacks resolve to the empty fixture files themselves, those fixture files are empty regular files, the template directory listing succeeds and is byte-empty, and exactly the six controlled `GIT_*` variables are exported with their intended values.
The environment validation runs in its own chain immediately after the controlled re-exports and before the first Git invocation, so even a readonly hostile variable that survives the strip - malformed or not - is caught before it can reach any fixture command.
Every fixture and version check is then part of the one `&&` chain, so any failure short-circuits it and `doctor-ok` is never written; a failed doctor means the build, checkout, or Git isolation is broken and no drive may start.
The whole setup is also wrapped in the `RUN_DIR` validity guard, so a failed `mktemp` or a non-POSIX-form run directory cannot redirect fixture paths outside the isolated tree.
Fixture freshness is enforced structurally rather than validated after the fact: the doctor deletes `scratch/` and `evidence/` wholesale and recreates them with plain `mkdir`, and every later fixture write is gated behind the inner freshness check, so a reused or tampered run directory cannot smuggle content into the fixture tree.
Deletion-plus-recreation is what makes pre-seeded attack shapes inert: a pre-existing directory at a fixture path, a hostile hardlink, a symlink, or a junction redirecting a write outside the isolated tree is removed before any write happens, and no write or delete ever executes against a pre-existing path inside the fixture tree - `rm -rf` never follows symlinks or junctions, so outside targets are byte-identical afterward.
Recreation also replaces marker management: the old `doctor-ok` is destroyed with `evidence/` before any gate work, so a failed rerun can never leave a stale pass behind even when a run directory is reused by hand, and there is no unchecked pre-guard deletion that a delete-denied or redirected path could turn into an outside-tree write.
If the deletion or recreation fails (for example a busy file on Windows), the inner guard refuses before any fixture write runs, and both `scratch/` and `evidence/` are required to be real directories rather than symlinks before the `doctor-ok` write may land there.
The version proof validates the captured file bytes directly and never routes the output through a shell variable: command substitution strips trailing newlines and silently drops NUL bytes, so any variable-based comparison can be balanced into a false pass by a payload crafted around those losses.
The byte contract is exact: the line count must be one, no carriage-return byte may appear anywhere, no NUL byte may appear anywhere, the strict semver pattern must match the whole line as anchored by `grep -x` against the file itself, and the final byte must be a LF - which the empty-result `tail -c 1` test proves only because the independent zero-NUL check has already ruled out the other byte that command substitution drops, so an unterminated final line, a CRLF line ending, or a NUL-terminated payload all fail even when the visible text and byte count look right.
The count comparisons intentionally use unquoted command substitutions with `-eq`: BSD `wc` pads its output with leading spaces, and word-splitting collapses that padding portably where a quoted string comparison would false-fail on macOS.
On Windows, native Git cannot resolve POSIX-form paths containing certain legal filename characters (`'`, `;`, `[`, `]`, backtick) because the MSYS argument-conversion heuristics mangle them, so the doctor derives `RDW` - the native mixed form of the run directory through `cygpath -m` - and uses it for every path native Git consumes: `-f` and `-C` arguments, the config values themselves, and the path-carrying environment variables `GIT_CONFIG_GLOBAL` and `GIT_TEMPLATE_DIR`.
On macOS and Linux `cygpath` does not exist and `RDW` is simply the POSIX path, so the same recipe is correct everywhere; shell filesystem operations (`test`, `ls`, redirections) keep the POSIX form throughout.
The controlled config file is written with `git config -f`, which serializes values correctly for any path characters - a raw heredoc would corrupt paths containing `#`, `;`, or backslashes into broken or truncated config.
`git config -f` adds keys without removing pre-existing ones, so the gate validates the complete key set through `--list --name-only`: exactly `core.excludesfile` and `core.attributesfile` in write order, no more and no less, which rejects any hostile or leftover key no matter how the file got there.
The readback proof uses `test -ef` file identity rather than string equality: platform path conversion can legitimately rewrite a POSIX path into a different spelling of the same file, so the merged readback is compared by inode against the validated empty fixture file - a readback naming any other file, or a nonexistent path, fails the gate.
The template-emptiness proof captures the `ls -A` output into a file and checks both the exit status and the byte size: empty command substitution cannot distinguish a failed listing from an empty directory, and a filename consisting of newline characters would strip away to nothing, so only the byte-level file test proves the directory is really empty.
The exported Git isolation is part of the fixture contract, and the strip runs before the first Git invocation: inherited repository-location, index and object-store, protocol, attribute-source, identity, editor, and `GIT_CONFIG` overrides - including malformed inherited config that would otherwise abort even the controlled writes - can never reach any fixture command.
Enumeration uses `compgen -A export` rather than line-oriented `env` output: `env` output is not a line-per-variable format because values can contain newlines, so a continuation line inside an unrelated variable can forge a phantom `GIT_*` entry or imitate the exact `GIT_CONFIG_PARAMETERS=` proof line, while `compgen` emits only real exported shell-variable names, one per line, with values never entering the stream.
The enumeration always runs in a sanitized child `bash` rather than the current shell: the child inherits exactly the caller's exported environment, but `env -u` strips `BASH_ENV` and `ENV` before the child starts, so a poisoned startup file cannot replace the enumeration output, and the exact `BASH_FUNC_<name>%%` entries for every builtin the child uses are stripped too, so an exported shell function cannot import into the child and shadow the enumeration oracle - an attack that otherwise forges exactly the controlled six names while hostile variables survive unenumerated.
When `bash` itself is missing the recipe falls back to the current shell's own `compgen` if it has one, and refuses closed otherwise; names that are not valid shell identifiers cannot be read by Git under any fixed name, so shell-level enumeration covers the whole attack surface.
The boundary of this defense is the current shell's command resolution itself: the recipe assumes the shell the operator pastes it into executes builtins and PATH utilities faithfully, because a shell whose builtin lookup is actively adversarial can shadow `git`, `rm`, or `unset` just as easily as the enumeration, and no in-shell recipe can defend against its own interpreter.
The strip unsets the enumerated names through a file-fed `while IFS= read -r` loop in the current shell, so caller shell state such as a custom `IFS` cannot defeat it, and only the controlled set is then re-exported.
The controlled global file replaces host global config and points per-user ignore and attribute lookups at empty fixture files.
`GIT_CONFIG_NOSYSTEM` removes system config, `GIT_CONFIG_COUNT=0` suppresses inherited environment config pairs, and the empty `GIT_CONFIG_PARAMETERS` removes inherited command-scope config.
`GIT_ATTR_NOSYSTEM` removes system attributes, and the empty template directory keeps template hooks out of new fixture repositories.
The environment validation is the effectiveness proof: the surplus check fails when any exported `GIT_*` name outside the controlled six survives, the count check proves all six are really exported rather than merely present as shell variables, and the per-variable shell-value checks fail when any controlled variable holds the wrong value.
The empty `GIT_CONFIG_PARAMETERS` carries both proofs independently: `test -z` on the shell value plus export membership, so a readonly hostile value that defeats the unset also defeats the gate instead of forging past it.
`GIT_CONFIG_GLOBAL` requires git 2.32 or newer; on older git the variable is ignored, the readbacks cannot resolve to the fixture files, and doctor fails instead of writing `doctor-ok`.
Repository-local config still applies intentionally.

## Drive

- Drive only through the CLI surface: `git-chunks` (or `git chunks`). No
  internal Go APIs, test hooks, or environment poking beyond the documented
  flags and the Git isolation variables named in this skill and its feature files.
- Prefer stable handles: long flags and documented output text, not
  terminal coordinates or column positions.
- Every drive runs a real user path inside `scratch/` repositories created
  by `mkrepo`; point the binary at them with `-C <path>` or `cd`.
- Capture each invocation's stdout, stderr, and exit code as it happens;
  exit codes are part of the contract: 0 success, 1 runtime error, 2 usage
  error.
- stdout is reserved for dry-run plans (including `--json`); progress and
  diagnostics go to stderr. A clean plan drive prints on stdout only.

## Evidence

- Write every artifact under `$RUN_DIR/evidence/`: command transcripts
  (command + stdout + stderr + exit code), captured `--dry-run` and
  `--json` output, `git log`/`rev-list` output from the scratch work repo
  and its bare remote, and `git status` snapshots proving the index
  contract.
- A drive is proven only when the evidence shows both the user action and
  the resulting state: the command that ran and the commits, remote refs,
  or plan output it produced.
- Mutation proof needs a read-only second look: after a chunked commit or
  push, inspect `git -C work log` or `git -C remote.git log` rather than
  trusting the progress lines.
- If a path is unreachable (no network remote permitted, platform lacks a
  prerequisite), record the attempted command and the unmet precondition as
  evidence; do not report it verified through a different path.
- The evidence directory must survive `Cleanup`.

## Cleanup

- Stop the scratch 401 server if one was started: `kill <pid>` with the
  PID recorded at launch (a bash PID - works on Windows Git Bash too).
- Remove `$RUN_DIR/scratch/` only. Never delete `$RUN_DIR/evidence/`.
- Do not kill processes by name; a correctly launched run owns at most the
  one optional helper PID.
- After cleanup, confirm `ls "$RUN_DIR/evidence"` still lists artifacts.

## Helpers

- Scratch repository with bare remote (`mkrepo <name>`): creates
  `scratch/<name>/work` with committed `init`, `scratch/<name>/remote.git`
  as `origin`, and pushes `main` - the fixture every repository drive
  starts from.
  Every path is passed to Git in the native `RDW` form the doctor derives,
  because these are absolute paths and hostile characters in the run
  directory would otherwise break MSYS argument conversion; drives that
  `cd` into `scratch/` and use relative paths need no such care:

  ```sh
  mkrepo() {
    local name="$1"
    local base="${RDW:-$RUN_DIR}/scratch/$name"
    git init -q -b main "$base/work"
    git -C "$base/work" config user.name verify
    git -C "$base/work" config user.email verify@example.com
    git -C "$base/work" config commit.gpgsign false
    git -C "$base/work" commit -q --allow-empty -m init
    git init -q --bare -b main "$base/remote.git"
    git -C "$base/work" remote add origin "$base/remote.git"
    git -C "$base/work" push -q -u origin main
  }
  ```

- Scratch 401 server (credential-prompt drive only): returns HTTP 401
  with a `WWW-Authenticate` challenge to every request, so a
  `http://127.0.0.1:<port>` remote demands credentials no terminal can
  supply (the header mimics a real authenticated endpoint; current git
  demands credentials on a bare 401 too, but older git only prompts
  after a challenge):

  ```sh
  node -e 'require("http").createServer((q,s)=>{s.writeHead(401,{"WWW-Authenticate":"Basic realm=\"git\""});s.end()}).listen(0,"127.0.0.1",function(){console.log(this.address().port)})' \
    > "$RUN_DIR/scratch/port.txt" & echo $! > "$RUN_DIR/scratch/server.pid"
  ```

  Wait for `port.txt` to be non-empty before driving against it.
- Evidence transcript helper (per drive):

  ```sh
  run_capture() { # label, then command...
    local label="$1"; shift
    { echo "+ $*"; "$@" >"$RUN_DIR/evidence/$label.stdout" 2>"$RUN_DIR/evidence/$label.stderr"; echo "exit=$?"; } \
      > "$RUN_DIR/evidence/$label.transcript" 2>&1
  }
  ```

Keep this skill honest: run `/maintain-verification-skill` when CLI flags,
exit codes, or feature behavior change.
