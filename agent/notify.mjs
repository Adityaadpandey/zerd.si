// Posts the moments a team cares about to Slack: hired and paid, PR opened with the reviewer's verdict, failed and refunded.
// With no webhook configured it does nothing, so a local run never needs Slack.

/// Returns notify(text). A Slack outage must never fail a paid job, so every error is swallowed.
export function slackNotifier(webhookUrl, fetchImpl = fetch) {
  if (!webhookUrl) return async () => {};
  return async (text) => {
    try { await fetchImpl(webhookUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) }); } catch { /* Slack being down is not the customer's problem */ }
  };
}
