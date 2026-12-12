# Non-interactive failures

git-chunks runs every Git subprocess with `GIT_TERMINAL_PROMPT=0`, so an HTTP(S) remote that would block on a username/password prompt fails fast with "terminal prompts disabled" instead of hanging the process.
SSH passphrases, host-key confirmations, and configured askpass helpers are unaffected and must be pre-configured.

## Sub-features

- `http-fail-fast` fails an unauthenticated HTTP(S) push immediately rather than prompting.
- `ssh-unaffected` leaves SSH and askpass behavior to the user's own configuration (documented residual, not driven).
- `hooks-inherit` runs local Git hooks under the same non-interactive environment.

## How to get to it (user POV)

- Run `git chunks -n 5 -p` against an HTTP(S) remote with no credential helper - the tool exits 1 with the prompt-disabled error instead of sitting on a prompt forever.

## Driving it with the shell

Preconditions:

- Doctor passed; `RUN_DIR` with `scratch/` and `evidence/` exists; `node` is on `PATH` (the 401 helper needs it); the scratch 401 server from `Helpers` is running with its port in `scratch/port.txt` and PID in `scratch/server.pid`.
- Git config is isolated so no credential helper or askpass program can answer: set `GIT_CONFIG_NOSYSTEM=1`, point `HOME`, `USERPROFILE`, and `XDG_CONFIG_HOME` at an empty `scratch/home`, point `GIT_CONFIG_GLOBAL` at an empty file inside it, set `GIT_CONFIG_COUNT=0`, and clear `GIT_CONFIG_PARAMETERS`, `GIT_ASKPASS`, `SSH_ASKPASS`, and proxy variables for the driven command.
- Pin the message locale with `LC_ALL=C` and `LANGUAGE=` when asserting the English `terminal prompts disabled` text.
- A fixture made with `mkrepo creds` provides `scratch/creds/work`; repoint `origin` at the 401 server with `git -C scratch/creds/work remote set-url origin http://127.0.0.1:$(cat scratch/port.txt)/repo.git`.
- Neutralize repository-local credential configuration with `git -C scratch/creds/work config credential.helper ''` and `git -C scratch/creds/work config core.askpass ''`.
- Create the pending file but do not stage it.
  A staged file makes the index guard return before the remote is contacted.

- **401 fails fast.** With the isolated config, run `"$BIN" -C scratch/creds/work -n 1 -p`.
  The command returns exit 1 within seconds - not a hang - and stderr carries the substring `terminal prompts disabled`.
  The full line is `git-chunks: could not check for existing unpushed commits; no new commits were created: git command failed: exit status 128: fatal: could not read Username for 'http://...': terminal prompts disabled`.
  `git -C scratch/creds/work log` shows only `init` because this fixture denies the initial `ls-remote`, before any chunk is created.
  The failure is outside the push-retry loop, so no retry wraps it - it returns immediately.
- **Prompt would fire without the guard.** In a real terminal, sanity-check the fixture with `GIT_TERMINAL_PROMPT=1 git -C scratch/creds/work ls-remote origin` against the same 401 server and confirm that Git asks for a username.
  Do not use `GIT_TERMINAL_PROMPT=`: an empty Git Boolean value is false and still disables prompts.
- **Hooks inherit the environment.** Put a pre-commit hook in a fixture that writes `$GIT_TERMINAL_PROMPT` to a scratch file and exits 0, then run `"$BIN" -C <fixture> -n 1`.
  The file contains `0`, proving hooks spawned by Git inherit the non-interactive environment.
- **Local remotes unaffected.** The `mkrepo` fixtures push over filesystem paths and need no credentials; push drives elsewhere in the map keep working under the same environment.

## Gotchas

- A populated credential helper (e.g. manager-core on Windows), inherited `GIT_CONFIG_*` environment, or an askpass variable masks the prompt path - the run needs the isolated Git config in Preconditions or the drive proves nothing.
- The loopback fixture is plain HTTP, not TLS; it proves the same Git credential-prompt machinery used by HTTPS, not TLS certificate behavior.
- `GIT_TERMINAL_PROMPT=0` does not block SSH passphrases or askpass helpers; verifying a "hang" against `ssh://` or a configured helper is out of scope and must not be reported as covered.
- Time-bound the drive mentally: "fails fast" means seconds; anything that waits is a defect, not a slow pass.
- A remote that allows anonymous reads but requires authentication for push can fail later, after a chunk commit exists.
  That commit is intentionally preserved for resume.
  The `init`-only result belongs to this 401 fixture because it denies the first `ls-remote`.
