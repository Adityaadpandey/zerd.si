#!/usr/bin/env bash
# slack.sh: tell Slack what the runner is doing, and ask before the risky step. Source it, needs curl + jq.
#
#   SLACK_BOT_TOKEN   xoxb-...   scopes: chat:write files:write reactions:read channels:history groups:history
#   SLACK_CHANNEL     C0123...   the private channel id, and the bot must be invited to it
#   SLACK_USER        U0123...   the ONLY person whose reaction or message counts
#
# With no token set every function is a no-op, so the runner behaves exactly as it did before Slack.

slack_on() { [[ -n "${SLACK_BOT_TOKEN:-}" && -n "${SLACK_CHANNEL:-}" ]]; }

slack_api() { # slack_api <method> <curl args...>
  local m=$1; shift
  curl -sS --max-time 20 -H "Authorization: Bearer $SLACK_BOT_TOKEN" "https://slack.com/api/$m" "$@"
}

# slack_say <text> [thread_ts]  -> prints the new message's ts so replies can hang off it
slack_say() {
  slack_on || return 0
  slack_api chat.postMessage --data-urlencode "channel=$SLACK_CHANNEL" --data-urlencode "text=$1" \
    ${2:+--data-urlencode "thread_ts=$2"} | jq -r '.ts // empty'
}

# slack_file <path> <title> [thread_ts]: screenshots and logs, uploaded the way Slack wants it now (v2, three steps)
slack_file() {
  slack_on && [[ -f "$1" ]] || return 0
  local up url id
  up=$(slack_api files.getUploadURLExternal --data-urlencode "filename=$(basename "$1")" -d "length=$(wc -c <"$1" | tr -d ' ')")
  url=$(jq -r '.upload_url // empty' <<<"$up"); id=$(jq -r '.file_id // empty' <<<"$up")
  [[ -n $url ]] || return 1
  curl -sS --max-time 60 -X POST --data-binary @"$1" "$url" >/dev/null || return 1
  slack_api files.completeUploadExternal -d "channel_id=$SLACK_CHANNEL" ${3:+-d "thread_ts=$3"} \
    --data-urlencode "files=$(jq -cn --arg id "$id" --arg t "${2:-$(basename "$1")}" '[{id:$id,title:$t}]')" >/dev/null
}

# slack_wait <ts> <seconds>: polls the reactions on one message.
#   SLACK_USER adds a check mark -> return 0.   SLACK_USER adds an X, or time runs out, or Slack is down -> return 1.
# Anyone else's reaction is ignored, so a person invited to the channel cannot approve things.
slack_wait() {
  local end=$((SECONDS + ${2:-900})) names
  while (( SECONDS < end )); do
    names=$(slack_api reactions.get --data-urlencode "channel=$SLACK_CHANNEL" --data-urlencode "timestamp=$1" -d full=true \
      | jq -r --arg u "$SLACK_USER" '[.message.reactions[]? | select(.users | index($u)) | .name] | join(" ")')
    [[ " $names " == *" x "* ]] && return 1            # a no always beats a yes
    [[ " $names " == *" white_check_mark "* || " $names " == *" heavy_check_mark "* ]] && return 0
    sleep 5
  done
  return 1
}

# slack_confirm <text> [seconds] [thread_ts]: post the question, wait for the answer. Default answer is NO.
# Example: slack_confirm "push zerd/issue-12? 3 files changed" 900 "$thread"
slack_confirm() {
  slack_on || return 0                                  # Slack not set up: no gate, same as before
  local ts; ts=$(slack_say "$1"$'\n\n'"React :white_check_mark: to allow, :x: to deny. No answer in ${2:-900}s counts as no." "${3:-}")
  [[ -n $ts ]] || return 1                              # could not even ask, so do not go ahead
  slack_wait "$ts" "${2:-900}"
}
