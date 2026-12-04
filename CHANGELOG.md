# Changelog

All notable changes to zerd. Newest first. Versions follow [semver](https://semver.org).

## Unreleased

## 0.1.6

- `zerd run --task <file> --headless` runs unattended with caps, exit codes and a `receipt.json`. The receipt says whether the work is complete, stopped or incomplete, keeps the agent's own summary, lists every question it could not ask, explains a missing cost, and marks checks that were already red as `baseline_red`. Rounds are capped by the task file (`max_rounds`, default 60); running out exits 4 as incomplete.
- Headless runs stay on the issue: unrelated fixes and `git stash` are forbidden, unrelated findings go to an `out_of_scope` list, and risky diffs (auth, routes, middleware, size) get a review that is always recorded in the receipt.
- A post-run scope check fails on forbidden paths, new `.sql` files, and deleted or weakened tests. The sandbox `prisma` shim exits 1, so an agent can never run `migrate` or `db push`.
- `browser` tool: drive headless or attached Chrome over CDP, with a landing-page check script that has a deadline and a keychain-safe launch.
- `/add-dir` lets a sibling repo join the workspace mid-session, and the outside-workspace refusal now says so.
- `/budget` shows or changes the tool-call ceiling.
- `/loop` is steadier: each round starts clean, a loop stops after 3 idle rounds, a stuck round is pushed to run the first open check, DONE must be proven a second time, approval questions are refused at once, and background jobs stop after 30 minutes. A request is sent back when its task list is still open or a UI change was never looked at.
- Edits are more forgiving: runs of spaces and tabs inside a line are ignored when matching, a failed edit shows the closest lines with whitespace spelled out, and the result says when `old_string` was not byte-exact but still matched one place.
- Old tool results are cleared from 100k prompt tokens instead of 180k, so big file reads stop riding along on every later turn.
- A model that is cooling down is still tried when it is the only one, and a dropped connection is retried for about 45 seconds.
- `verify` runs a package's own test script as a check, and the profile finds the packages of a JS workspace.
- Dropped screenshot paths work on Windows.
- New landing page: hero-first layout with copy built around what the buyer gets.

## 0.1.5

- zerd is open source under the MIT license. It was source-available before; you can now copy, modify and redistribute the code.
- `/loop <task>` works with no approval prompts and no round limit. It first writes a brief to `.zerd/loop/` with the goal, the starting state and a "done when" list of commands that must pass, then repeats until each item is proven or you press Ctrl+C. Screenshots work in it: they go out once with the brief, which writes down what they show, and the history is compacted after so they are not re-billed every round. It also compacts between rounds once the context is half full.

## 0.1.4

- Drop a screenshot into the input and zerd attaches it. An `[image: path]` line in a message goes to the model as a picture. Resumed sessions show only what you typed, not the nudges zerd sent.
- The side panel holds the work and the conversation holds what zerd says. Text printed before the first frame wraps to the conversation pane.
- Edits get sanity checks: CSS gets a brace check (a stray `}`, an unclosed `{`, a declaration outside any rule), and an edit that loses a selector line or a wrapping tag, or doubles a comma at its edge, says so. An eslint run handed CSS or Markdown files says it did not check them.
- `read_file` is more forgiving: top-level data like `export const cases = [...]` is a symbol, `use-client.mdx` opens `use-client.md`, and a read over the output cap stops on a whole line.
- `parallel_tasks` takes a single task and tasks without ids. A failed call shows the reason instead of the model's whole argument JSON.
- Nudges fit the task: a question tucked into a work request rides along as a reminder, "just do it" is not pushed when you asked how, a content question does not trigger code review, and an edit resets the write-down checkpoint.

## 0.1.3

- zerd checks once a day, when it opens in a terminal, whether a newer release is out and asks `Update now? [Y/n]`. Yes installs it next to the current binary and restarts on it. `zerd update` does the same on demand, and `/update` installs it from inside a session for the next start. `ZERD_NO_UPDATE_CHECK=1` turns the launch check off.
- zerd knows its name and who built it (Aditya Dutt Pandey, https://lab.adpandey.dev), so "who are you?" gets a straight answer instead of the underlying model's.
- The side panel shows from the start, and the conversation no longer repeats what it lists: files read, files changed, commands run and sub-agents get no line of their own while the panel is on screen. Failures still print. `/verbose` brings the full output back.
- A change to auth, payments, secrets or migrations gets an independent review even with `auto_review` off (`review_risky`, on by default).
- The code graph finds far more real callers: calls inside Rust macros (`assert!`, `format!`, `vec!`) count, Python imports resolve from the project folder in a monorepo, and TypeScript follows workspace packages (`@acme/utils`) and nested `index.ts` re-exports. A cut-off callers list says how many it left out. `zerd graph --help` prints usage.
- Checks run automatically in the interactive prompt again. One still running after 30 seconds (`verify_wait_sec`) moves to the background and prints its result when it finishes; a failure reaches the model with your next message.
- When no check covers the changed files, zerd asks the model once to run something that proves the change.
- An `unverified` result now says why (no check for these files, checks still running, token budget, a check that was already failing, docs only). It used to print "No verification commands found" for all of them.
- A run that hits the token budget before changing anything is no longer filed as `unverified`: it ends `failed` for a change request and `done_no_changes` for a question. `zerd insights` shows the reason beside each outcome and counts zerd's own reviewer and sub-agent runs separately.
- A run with nobody to approve a step (a script, a parallel worker) skips that step and finishes the rest, then lists what was skipped. It used to stop at the first one. The report carries the list as `needs_approval`.
- Parallel workers are told where their own checkout is and get the request with its paths rewritten to it, so they stop being blocked reaching for the original repo.

## 0.1.2

- The project is now called **zerd** (it was melon). Config moves to `.zerd/` and `~/.zerd`, env vars to `ZERD_*`. Nothing is read from the old names, so move your files by hand.
- Install from `https://zerd.si/install.sh` or `https://zerd.si/install.ps1`.
- New site at [zerd.si](https://zerd.si): a landing page with a recorded zerd run, and these docs as searchable pages. The docs are built from the README, so the README stays the one place they are written.
- Community files: contributing guide, code of conduct, security policy, issue forms and a PR template. CI gets weekly dependency updates and a RustSec audit.

## 0.1.1

First tagged release of the Rust binary.
