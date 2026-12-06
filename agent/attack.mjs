// A second reviewer whose only job is to prove the fix is wrong.
// It reads the issue and the diff, argues against the change, asks the questions a sceptical maintainer would,
// and says what it could not check. It does not run code: the report says so, so nobody mistakes it for a test.

const PROMPT = `You are a hostile code reviewer. A different engineer fixed the GitHub issue below. Your job is to show the fix is wrong, incomplete or risky.
Work only from the issue and the diff. Do not praise. Look for: the bug still reproducing by another path, a race or ordering problem, callers the change forgot, behaviour change for existing users, tests that would pass even without the fix, and anything the diff claims but does not do.
Quote the file and line for every attack. If you cannot find a real problem, say so plainly: do not invent one.
Answer with JSON only:
{"questions":["a question the author must answer"],
 "attacks":[{"claim":"what is wrong","where":"file:line","evidence":"the diff text that shows it","severity":"high|medium|low"}],
 "could_not_check":["what you could not verify from a diff alone"],
 "verdict":"holds|does_not_hold",
 "conclusion":"two sentences a maintainer can act on"}`;

/// Asks the reviewer model. `fuel` is {API_KEY, BASE_URL}: the agent's own tank, so the attack is paid for like the rest.
/// Never throws: a reviewer that could not run says so, and the PR says so too.
export async function attack({ issue, diff, fuel, model, fetchImpl = fetch }) {
  if (!fuel?.BASE_URL || !fuel?.API_KEY) return { ran: false, reason: "no inference key for the reviewer" };
  const body = { model, temperature: 0.2, messages: [
    { role: "system", content: PROMPT },
    { role: "user", content: `<issue title=${JSON.stringify(issue.title)}>\n${issue.body.slice(0, 4000)}\n</issue>\n\n<diff>\n${diff.slice(0, 60000)}\n</diff>` },
  ] };
  try {
    const r = await fetchImpl(`${fuel.BASE_URL}/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${fuel.API_KEY}` }, body: JSON.stringify(body) });
    if (!r.ok) return { ran: false, reason: `the reviewer model answered ${r.status}` };
    const text = (await r.json()).choices?.[0]?.message?.content ?? "";
    // models like to wrap JSON in a fence or a sentence: take the outermost braces
    const j = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    return { ran: true, model, questions: j.questions ?? [], attacks: j.attacks ?? [], could_not_check: j.could_not_check ?? [], verdict: j.verdict === "does_not_hold" ? "does_not_hold" : "holds", conclusion: String(j.conclusion ?? "") };
  } catch (e) {
    return { ran: false, reason: `the reviewer's answer could not be read (${String(e.message).slice(0, 80)})` };
  }
}

/// The section of the PR that shows the attack, whatever its outcome.
export function attackMarkdown(a) {
  if (!a?.ran) return `Adversarial review did not run: ${a?.reason ?? "unknown"}.`;
  const attacks = a.attacks.map((x) => `- **${x.severity}** \`${x.where}\`: ${x.claim}`).join("\n") || "- no concrete attack found";
  const qs = a.questions.map((q) => `- ${q}`).join("\n") || "- none";
  const unk = a.could_not_check.map((q) => `- ${q}`).join("\n") || "- nothing listed";
  return `Reviewer verdict: **${a.verdict === "holds" ? "the fix holds" : "the fix does not hold"}**\n\n${a.conclusion}\n\n**Attacks tried**\n${attacks}\n\n**Questions for the author**\n${qs}\n\n**Could not check (read-only review, no code was run)**\n${unk}`;
}
