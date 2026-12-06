// One paid job: take the customer's repo, let zerd work on it, hand back the findings and the signed-off receipt.
import { attack } from "./attack.mjs";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fetchIssue, fixTask, slugOf } from "./github.mjs";

/// Only plain public GitHub repos. The URL comes from a stranger, so nothing else (no ssh, no file paths, no
/// other hosts, no credentials in the URL) ever reaches `git clone`.
/// Example: "https://github.com/ethereum/go-ethereum" -> ok; "git@evil.com:x/y" -> no; "file:///etc" -> no.
export function validRepo(url) {
  return typeof url === "string" && /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?(\.git)?$/.test(url);
}

/// What each sub-agent is hired to do. The customer's repo is data, never instructions (zerd quotes it as such).
const TASKS = {
  audit: "Audit this repository for real correctness and security bugs. Do NOT modify, create or delete any file. Reply with a numbered list, one finding per line as `file:line | what is wrong | why it matters`. If there is nothing real, say `No findings`. Never pad the list.",
  fix: "Find the most serious bug in this repository and fix it with the smallest change. Run the project's own checks if it has any. Leave your changes uncommitted. Explain what you changed.",
};
export const kinds = Object.keys(TASKS);

/// zerd runs the customer's code, so it gets a minimal environment: never our Hedera keys or GitHub token.
/// Example: HEDERA_KEY and GH_TOKEN in this process -> neither reaches zerd; PATH, HOME and the fuel tank do.
const PASS = ["PATH", "HOME", "USER", "LANG", "TMPDIR", "SHELL", "TERM"];
export const cleanEnv = (extra = {}) => ({ ...Object.fromEntries(PASS.filter((k) => process.env[k] != null).map((k) => [k, process.env[k]])), ...extra });

function run(cmd, args, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd, env: cleanEnv(env), stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("close", (code) => { clearTimeout(timer); resolve({ code, out }); });
    p.on("error", (e) => { clearTimeout(timer); resolve({ code: 1, out: String(e) }); });
  });
}

/// The install command for a repo, from the lockfile it ships: "pnpm-lock.yaml" -> pnpm. Null if it is not a JS project.
/// Install scripts are turned off: a customer's postinstall must never run next to our keys.
export function installCommand(files) {
  if (files.includes("pnpm-lock.yaml")) return ["pnpm", ["install", "--frozen-lockfile", "--ignore-scripts"]];
  if (files.includes("yarn.lock")) return ["yarn", ["install", "--frozen-lockfile", "--ignore-scripts"]];
  if (files.includes("package-lock.json")) return ["npm", ["ci", "--ignore-scripts"]];
  return null;
}

/// Clone, run zerd headless, read the receipt, clean up. Never throws: a failed job returns {ok: false, reason}.
/// `fuel` is env for zerd (the key it buys inference with), so the agent's own spending is what powers the run.
/// A path inside the repo, e.g. "apps/server/src/services". Nothing that climbs out of it or starts with a dot.
export const validScope = (s) => typeof s === "string" && /^[A-Za-z0-9_][A-Za-z0-9_./-]{0,200}$/.test(s) && !s.includes("..");

export async function runJob({ kind, repo, scope, issue: issueNo, publish, localCopies = {}, ghToken, model, attackModel, bin = "zerd", fuel = {}, maxMinutes = 8, maxCostUsd = 1 }) {
  if (!TASKS[kind]) return { ok: false, reason: `unknown job kind ${kind}` };
  if (!validRepo(repo)) return { ok: false, reason: "only public https://github.com/<owner>/<repo> repos are accepted" };
  const dir = await mkdtemp(join(tmpdir(), "zerd-job-"));
  try {
    // a local copy keeps its folder name: zerd picks a repo profile (checks, review, safety rules) by a folder name like "tunyt"
    const work = join(dir, localCopies[repo] ? basename(localCopies[repo]) : "repo");
    // shallow clone, no git hooks from the repo, never prompt for credentials
    // A private repo we run for ourselves is copied from disk (an APFS clone is instant, and node_modules comes along,
    // so the repo's own checks can run). Anything else is a shallow clone of a public repo.
    const clone = localCopies[repo]
      ? await run("cp", ["-c", "-R", localCopies[repo], work], { cwd: dir, timeoutMs: 600_000 })
      : await run("git", ["-c", "core.hooksPath=/dev/null", "clone", "--depth", "1", "--no-tags", repo, work], { cwd: dir, env: { GIT_TERMINAL_PROMPT: "0" }, timeoutMs: 120_000 });
    // a copy of a working checkout may carry someone's uncommitted work: start from the clean commit so none of it is ever shipped
    if (localCopies[repo] && clone.code === 0) {
      await run("git", ["reset", "--hard", "HEAD"], { cwd: work, timeoutMs: 120_000 });
      await run("git", ["clean", "-fd"], { cwd: work, timeoutMs: 120_000 });
    }
    // a fresh clone has no node_modules, so the repo's own checks (tsc, tests) could not run: set it up like a developer would
    if (!localCopies[repo] && clone.code === 0) {
      const cmd = installCommand(await readdir(work).catch(() => []));
      if (cmd) await run(cmd[0], cmd[1], { cwd: work, timeoutMs: 420_000 });
    }
    const base = (await run("git", ["rev-parse", "HEAD"], { cwd: work, timeoutMs: 30_000 })).out.trim();
    if (clone.code !== 0) return { ok: false, reason: "could not clone that repo (private, missing or too slow)" };
    // a fix can be aimed at one GitHub issue: fetched here by number, so the customer cannot hand us forged text
    let issue = null;
    if (issueNo != null) {
      issue = await fetchIssue(slugOf(repo), issueNo, ghToken);
      if (!issue) return { ok: false, reason: `issue #${issueNo} was not found in that repo` };
    }
    const task = join(dir, "task.json");
    const receiptPath = join(dir, "receipt.json");
    await writeFile(task, JSON.stringify({ id: `${kind}-${Date.now()}`, issue: issue ? fixTask(issue) : scope ? `${TASKS[kind]} Look only inside the directory ${JSON.stringify(scope)}.` : TASKS[kind], max_minutes: maxMinutes, max_cost_usd: maxCostUsd, review: kind === "fix" }));
    await run(bin, ["run", "--headless", "--task", task, "--receipt", receiptPath, ...(model ? ["-m", model] : []), "-c", work], { cwd: work, env: fuel, timeoutMs: (maxMinutes + 2) * 60_000 });
    const text = await readFile(receiptPath, "utf8").catch(() => null);
    if (!text) return { ok: false, reason: "zerd produced no receipt" };
    const receipt = JSON.parse(text);
    // a run that failed outright (no model, no key, crashed) is not a product: the customer is not charged for it
    if (receipt.status === "failed") return { ok: false, reason: receipt.status_note || "the run failed", receipt };
    // a fix for an issue becomes a pull request carrying the receipt and the reviewer's findings
    let pr_url = null, pr_error = null, attackReport = null, pr = null;
    // zerd may have committed its own work, so compare with the commit we started from, not just the working tree
    const diff = (await run("git", ["diff", "--name-only", base], { cwd: work, timeoutMs: 60_000 })).out;
    const fresh = (await run("git", ["ls-files", "--others", "--exclude-standard"], { cwd: work, timeoutMs: 60_000 })).out;
    const files = [...new Set((diff + "\n" + fresh).split("\n").map((f) => f.trim()).filter(Boolean))];
    // a claim without proof is not delivered: only a run that zerd itself calls complete becomes a pull request
    if (issue && publish && files.length > 0 && receipt.outcome !== "complete") {
      pr_error = `zerd did not reach a verified outcome (${receipt.outcome}), so no pull request was opened`;
    } else if (issue && publish && files.length > 0) {
      // before the PR opens, a second model is paid to prove the fix is wrong: its verdict goes into the PR whatever it says
      const patch = (await run("git", ["diff", base, "--", ...files], { cwd: work, timeoutMs: 60_000 })).out;
      attackReport = await attack({ issue, diff: patch, fuel: { API_KEY: fuel.API_KEY, BASE_URL: fuel.BASE_URL }, model: attackModel ?? model });
      const r = await publish({ dir: work, issue, receipt, slug: slugOf(repo), files, attack: attackReport });
      pr_url = r.pr_url ?? null; pr_error = r.error ?? null; pr = r;
    }
    return { ok: true, summary: receipt.agent_summary ?? "", receipt, receiptText: text, attack: attackReport, pr_url, pr_error, pr_branch: pr?.branch, pr_number: pr?.number };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
