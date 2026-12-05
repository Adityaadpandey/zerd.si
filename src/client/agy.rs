//! Antigravity models through Google's own `agy` CLI, the same way Paradev uses it. `-m agy/gemini-4-hydrogen-high`
//! starts `agy` as a child process and lets it do the Google login and keep its own keychain entry. zerd never reads,
//! copies or replays a token, so as far as Google can tell this is just the official client being used normally.
//!
//! agy is a whole agent, not a bare model, so three things keep it acting like a plain chat model:
//!   1. it runs in an empty temp dir, never in your project
//!   2. we never pass --dangerously-skip-permissions, so any tool it reaches for gets refused in print mode
//!   3. the prompt tells it to answer with text only, and to ask for zerd's tools in a `<tool_call>` block
//! The whole conversation goes in as one message each turn (agy keeps no state we rely on).
use super::adapters::{Adapter, EventStream, StreamReq};
use super::errors::ProviderError;
use super::response::{parse_tool_call_arguments, StreamEvent, TokenUsage, ToolCall};
use async_trait::async_trait;
use serde_json::{json, Value};
use std::process::Stdio;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

pub const PREFIX: &str = "agy/";

pub struct AgyAdapter {
    bin: String,
}

impl AgyAdapter {
    pub fn new() -> AgyAdapter {
        // AGY_BIN lets you point at a specific install; paradev's wrapper in ~/.paradev/bin works too
        AgyAdapter { bin: std::env::var("AGY_BIN").unwrap_or_else(|_| "agy".into()) }
    }
}

fn text_of(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

/// The history as one prompt. A tool call the assistant made is replayed in the same `<tool_call>` form we ask for,
/// so the model sees its own earlier habit and keeps using it.
pub fn build_prompt(messages: &[Value], tools: Option<&[Value]>) -> String {
    let mut out = String::from(
        "You are a plain text model inside another program. Do NOT use any of your built-in tools (no shell, no file \
         reads or edits, no browser, no web search). Reply with text only.\n",
    );
    if let Some(tools) = tools.filter(|t| !t.is_empty()) {
        out.push_str(
            "\nTo use one of the tools below, put a JSON object in a <tool_call> block, e.g.\n\
             <tool_call>{\"name\": \"read_file\", \"arguments\": {\"path\": \"a.txt\"}}</tool_call>\n\
             You may write a short sentence before it, then stop and wait for the <tool_result>. \
             Call a tool only when you need it; otherwise just answer.\n\nTools:\n",
        );
        for t in tools {
            out.push_str(&format!("- {}: {} | parameters: {}\n", t["name"].as_str().unwrap_or(""), t["description"].as_str().unwrap_or(""), t.get("parameters").unwrap_or(&json!({}))));
        }
    }
    out.push_str("\n--- conversation ---\n");
    for m in messages {
        let body = text_of(&m["content"]);
        match m["role"].as_str().unwrap_or("") {
            "system" => out.push_str(&format!("[system]\n{body}\n\n")),
            "assistant" => {
                out.push_str(&format!("[assistant]\n{body}\n"));
                for c in m["tool_calls"].as_array().into_iter().flatten() {
                    let f = &c["function"];
                    let args: Value = serde_json::from_str(f["arguments"].as_str().unwrap_or("{}")).unwrap_or(json!({}));
                    out.push_str(&format!("<tool_call>{}</tool_call>\n", json!({"name": f["name"], "arguments": args})));
                }
                out.push('\n');
            }
            "tool" => out.push_str(&format!("[tool_result id={}]\n{body}\n\n", m["tool_call_id"].as_str().unwrap_or(""))),
            _ => out.push_str(&format!("[user]\n{body}\n\n")),
        }
    }
    out.push_str("[assistant]\n");
    out
}

/// Splits a reply into the plain text and the `<tool_call>` blocks in it. A block that isn't valid JSON stays in the
/// text, so the model's mistake is visible instead of silently dropped.
pub fn parse_reply(reply: &str) -> (String, Vec<ToolCall>) {
    let (mut text, mut calls, mut rest) = (String::new(), vec![], reply);
    while let Some(start) = rest.find("<tool_call>") {
        let after = &rest[start + 11..];
        let Some(end) = after.find("</tool_call>") else { break };
        let raw = after[..end].trim();
        let parsed = parse_tool_call_arguments(raw);
        match parsed.get("name").and_then(Value::as_str) {
            Some(name) => {
                let arguments = parsed.get("arguments").and_then(Value::as_object).cloned().unwrap_or_default();
                calls.push(ToolCall { call_id: format!("agy_{}", calls.len()), name: name.to_string(), arguments });
                text.push_str(&rest[..start]);
            }
            None => text.push_str(&rest[..start + 11 + end + 12]),
        }
        rest = &after[end + 12..];
    }
    text.push_str(rest);
    (text.trim().to_string(), calls)
}

/// agy reports a failure as plain words. Out of credits will not fix itself by retrying, so it's flagged as quota and
/// the router can move to another provider.
fn failure(msg: &str) -> ProviderError {
    let low = msg.to_lowercase();
    let mut e = ProviderError::new(format!("Antigravity: {msg}"), None);
    if low.contains("credits") || low.contains("resource_exhausted") || low.contains("quota") {
        e.quota = true;
        e.fallback = true;
    } else if low.contains("rate") || low.contains("unavailable") || low.contains("timed out") || low.contains("deadline") {
        e.retry = true;
        e.fallback = true;
    } else if low.contains("login") || low.contains("auth") || low.contains("sign in") {
        e.message = format!("Antigravity: {msg}. Run `agy` once in a terminal to sign in.");
        e.fallback = true;
    }
    e
}

#[async_trait]
impl Adapter for AgyAdapter {
    fn stream(&self, req: StreamReq) -> EventStream<'_> {
        Box::pin(async_stream::try_stream! {
            let model = req.model.strip_prefix(PREFIX).unwrap_or(&req.model).to_string();
            let prompt = build_prompt(&req.messages, req.tools.as_deref());
            let line = json!({"event": "user", "message": {"content": prompt}}).to_string();
            let scratch = tempfile::tempdir().map_err(|e| ProviderError::new(format!("agy scratch dir: {e}"), None))?;

            // `-p=` with an empty value + stream-json input = read the prompt from stdin, so size never hits the OS arg limit
            let mut cmd = Command::new(&self.bin);
            cmd.args(["--input-format=stream-json", "--output-format=stream-json", &format!("--model={model}"), "-p="])
                .current_dir(scratch.path()).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
            if let Some(e) = req.effort.as_deref().filter(|e| ["low", "medium", "high", "xhigh", "max"].contains(e)) { cmd.arg(format!("--effort={e}")); }
            let mut child = cmd.spawn().map_err(|e| ProviderError::new(format!("Can't start `{}`: {e}. Install the Antigravity CLI and run `agy` once to sign in.", self.bin), Some(401)))?;
            let mut stdin = child.stdin.take().unwrap();
            stdin.write_all(line.as_bytes()).await.ok();
            stdin.write_all(b"\n").await.ok();
            drop(stdin); // end of input = agy finishes this turn and exits
            let out = child.wait_with_output().await.map_err(|e| ProviderError::new(format!("agy: {e}"), None))?;

            // the last `result` event holds the full reply and usage
            let stdout = String::from_utf8_lossy(&out.stdout).to_string();
            let result = stdout.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).filter(|v| v["event"] == "result").last();
            let Some(r) = result.map(|v| v["result"].clone()) else { Err(failure("no answer came back from agy"))?; unreachable!() };
            if r["status"] == "ERROR" || r["finished_reason"] == "error" { Err(failure(r["error"].as_str().unwrap_or("unknown error")))?; }

            let (text, calls) = parse_reply(r["response"].as_str().unwrap_or(""));
            if !text.is_empty() { yield StreamEvent::TextDelta(text); }
            let finish = if calls.is_empty() { "stop" } else { "tool_calls" };
            for c in calls {
                yield StreamEvent::ToolCallStart { call_id: c.call_id.clone(), name: c.name.clone() };
                yield StreamEvent::ToolCallComplete(c);
            }
            let u = &r["usage"];
            let (i, o) = (u["input_tokens"].as_i64().unwrap_or(0), u["output_tokens"].as_i64().unwrap_or(0) + u["thinking_tokens"].as_i64().unwrap_or(0));
            let usage = TokenUsage { prompt_tokens: i, completion_tokens: o, total_tokens: i + o, cached_tokens: u["cache_read_tokens"].as_i64().unwrap_or(0), cache_write_tokens: 0 };
            yield StreamEvent::MessageComplete { finish_reason: Some(finish.into()), usage: Some(usage), reasoning: None, text: None };
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::StreamExt;

    #[test]
    fn tool_calls_come_out_of_the_reply() {
        let (text, calls) = parse_reply("Let me look.\n<tool_call>{\"name\": \"read_file\", \"arguments\": {\"path\": \"a.txt\"}}</tool_call>");
        assert_eq!(text, "Let me look.");
        assert_eq!((calls.len(), calls[0].name.as_str(), calls[0].arguments["path"].as_str()), (1, "read_file", Some("a.txt")));
        // broken JSON stays visible as text instead of vanishing
        let (text, calls) = parse_reply("ok <tool_call>not json</tool_call>");
        assert!(calls.is_empty() && text.contains("not json"));
    }

    #[test]
    fn history_replays_tool_calls_and_results() {
        let msgs = vec![
            json!({"role": "user", "content": "hi"}),
            json!({"role": "assistant", "content": "", "tool_calls": [{"id": "1", "function": {"name": "ls", "arguments": "{\"dir\": \".\"}"}}]}),
            json!({"role": "tool", "tool_call_id": "1", "content": "a.txt"}),
        ];
        let p = build_prompt(&msgs, Some(&[json!({"name": "ls", "description": "list"})]));
        assert!(p.contains("<tool_call>{\"arguments\":{\"dir\":\".\"},\"name\":\"ls\"}</tool_call>") && p.contains("[tool_result id=1]\na.txt") && p.ends_with("[assistant]\n"));
    }

    /// A stand-in `agy` that prints the events a real one would, so the whole path runs without spending quota.
    fn fake(script: &str) -> (tempfile::TempDir, AgyAdapter) {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("agy");
        std::fs::write(&p, format!("#!/bin/sh\ncat >/dev/null\n{script}\n")).unwrap();
        std::process::Command::new("chmod").arg("755").arg(&p).status().unwrap();
        let bin = p.to_string_lossy().to_string();
        (d, AgyAdapter { bin })
    }

    async fn run(a: &AgyAdapter) -> Vec<Result<StreamEvent, ProviderError>> {
        let req = StreamReq { model: "agy/gemini-4-hydrogen-low".into(), messages: vec![json!({"role": "user", "content": "hi"})], ..Default::default() };
        a.stream(req).collect().await
    }

    #[tokio::test]
    async fn reads_the_answer_and_usage() {
        let (_d, a) = fake(r#"echo '{"event":"result","result":{"status":"DONE","response":"hello","usage":{"input_tokens":7,"output_tokens":2,"thinking_tokens":1}}}'"#);
        let ev = run(&a).await;
        assert!(matches!(&ev[0], Ok(StreamEvent::TextDelta(t)) if t == "hello"));
        assert!(matches!(&ev[1], Ok(StreamEvent::MessageComplete { usage: Some(u), .. }) if u.prompt_tokens == 7 && u.completion_tokens == 3));
    }

    #[tokio::test]
    async fn out_of_credits_is_a_quota_error() {
        let (_d, a) = fake(r#"echo '{"event":"result","result":{"status":"ERROR","response":"","error":"Your AI credits balance is too low to continue."}}'"#);
        let ev = run(&a).await;
        assert!(matches!(&ev[0], Err(e) if e.quota && e.fallback));
    }
}
