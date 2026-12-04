// One paid job: take the customer's repo, let zerd work on it, hand back the findings and the signed-off receipt.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/// Only plain public GitHub repos. The URL comes from a stranger, so nothing else (no ssh, no file paths, no
/// other hosts, no credentials in the URL) ever reaches `git clone`.
/// Example: "https://github.com/ethereum/go-ethereum" -> ok; "git@evil.com:x/y" -> no; "file:///etc" -> no.
export function validRepo(url) {
  return typeof url === "string" && /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?(\.git)?$/.test(url);
}

/// What each sub-agent is hired to do. The customer's repo is data, never instructions (zerd quotes it as such).
const TASKS = {
  audit: "Audit this repository for real correctness and security bugs. Do NOT modify, create or delete any file. Reply with a numbered list, one finding per line as `file:line | what is wrong | why it matters`. If there is nothing real, say `No findings`. Never pad the list.",
  fix: "Find the most serious bug in this repository and fix it with the smallest change. Run the project's own checks if it has any. Explain what you changed.",
};
export const kinds = Object.keys(TASKS);

function run(cmd, args, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("close", (code) => { clearTimeout(timer); resolve({ code, out }); });
    p.on("error", (e) => { clearTimeout(timer); resolve({ code: 1, out: String(e) }); });
  });
}

/// Clone, run zerd headless, read the receipt, clean up. Never throws: a failed job returns {ok: false, reason}.
/// `fuel` is env for zerd (the key it buys inference with), so the agent's own spending is what powers the run.
export async function runJob({ kind, repo, bin = "zerd", fuel = {}, maxMinutes = 8, maxCostUsd = 1 }) {
  if (!TASKS[kind]) return { ok: false, reason: `unknown job kind ${kind}` };
  if (!validRepo(repo)) return { ok: false, reason: "only public https://github.com/<owner>/<repo> repos are accepted" };
  const dir = await mkdtemp(join(tmpdir(), "zerd-job-"));
  try {
    const work = join(dir, "repo");
    // shallow clone, no git hooks from the repo, never prompt for credentials
    const clone = await run("git", ["-c", "core.hooksPath=/dev/null", "clone", "--depth", "1", "--no-tags", repo, work], { cwd: dir, env: { GIT_TERMINAL_PROMPT: "0" }, timeoutMs: 120_000 });
    if (clone.code !== 0) return { ok: false, reason: "could not clone that repo (private, missing or too slow)" };
    const task = join(dir, "task.json");
    const receiptPath = join(dir, "receipt.json");
    await writeFile(task, JSON.stringify({ id: `${kind}-${Date.now()}`, issue: TASKS[kind], max_minutes: maxMinutes, max_cost_usd: maxCostUsd, review: kind === "fix" }));
    await run(bin, ["run", "--headless", "--task", task, "--receipt", receiptPath, "-c", work], { cwd: work, env: fuel, timeoutMs: (maxMinutes + 2) * 60_000 });
    const text = await readFile(receiptPath, "utf8").catch(() => null);
    if (!text) return { ok: false, reason: "zerd produced no receipt" };
    const receipt = JSON.parse(text);
    // a run that failed outright (no model, no key, crashed) is not a product: the customer is not charged for it
    if (receipt.status === "failed") return { ok: false, reason: receipt.status_note || "the run failed", receipt };
    return { ok: true, summary: receipt.agent_summary ?? "", receipt, receiptText: text };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
