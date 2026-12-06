import test from "node:test";
import assert from "node:assert/strict";
import { slackNotifier } from "./notify.mjs";

test("a message goes to the webhook as Slack text", async () => {
  let sent;
  await slackNotifier("https://hooks.slack.test/x", async (url, init) => { sent = { url, body: JSON.parse(init.body) }; })("fix.zerd.eth was hired");
  assert.deepEqual(sent, { url: "https://hooks.slack.test/x", body: { text: "fix.zerd.eth was hired" } });
});

test("no webhook means silence, and a Slack outage never throws", async () => {
  await slackNotifier(undefined)("x");
  await slackNotifier("https://hooks.slack.test/x", async () => { throw new Error("down"); })("x");
});
