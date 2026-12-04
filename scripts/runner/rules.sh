#!/usr/bin/env bash
# rules.sh: tell zerd its rules in plain words in Slack, it works out the permission rules and asks you to confirm.
#
#   you:   rule: never touch the prod compose file, and let it pull and fetch without asking
#   zerd:  I understood: + allow Bash(git pull:*), Bash(git fetch:*)   + deny Edit(docker-compose.prod.yaml)
#          React :white_check_mark: to apply.
#   you:   (check mark)   -> written to the permissions file, live for the next run
#
# Also: "rules" lists what is in force. Only SLACK_USER is listened to, in the channel, nobody else.
#
# The model only PROPOSES. The merge below is plain code: it drops anything that is not a valid rule, and it never lets
# Slack remove an entry of the floor file (/etc/zerd-floor.json, root-owned). Example floor: ["Bash(git push:*)", "Bash(sudo:*)"]
#
# Env (same file as the runner, /etc/zerd-runner.env):
#   RULES_FILE   where zerd reads user-level rules. Own it by root so the agent cannot loosen itself. ~zerd-agent/.zerd/permissions.json
#   FLOOR_FILE   default /etc/zerd-floor.json      ZERD_BIN  default zerd

set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
for f in /etc/zerd-runner.env ./runner.env; do [[ -f $f ]] && . "$f"; done
. "$HERE/slack.sh"
FLOOR_FILE="${FLOOR_FILE:-/etc/zerd-floor.json}"; ZERD_BIN="${ZERD_BIN:-zerd}"

# apply_change <current.json> <change.json> <floor.json>  -> the new rules on stdout.
# change.json looks like {"add":{"allow":[],"deny":[],"ask":[]},"remove":["Bash(x:*)"],"summary":"..."}
apply_change() {
  jq -s '
    .[0] as $cur | .[1] as $ch | (.[2] // []) as $floor
    | def valid: select(type == "string" and test("^(Bash|Edit|Write|Read|WebFetch|WebSearch)(\\(.+\\))?$"));
      def drop: ($ch.remove // []) | map(select(. as $r | any($floor[]; . == $r) | not));
      def merge($k): ((($cur[$k] // []) + ($ch.add[$k] // [])) | map(valid) | unique) - drop;
    { allow: merge("allow"), deny: ((merge("deny") + $floor) | unique), ask: merge("ask") }
  ' "$1" "$2" "$3"
}

# what a human should read before saying yes
describe_change() { # describe_change <change.json> <floor.json>
  jq -r --slurpfile fl "$2" '
    (.add // {}) as $a
    | ([$a.allow[]? | "+ allow " + .] + [$a.deny[]? | "+ deny " + .] + [$a.ask[]? | "+ ask " + .]
       + [.remove[]? | select(. as $r | any($fl[0][]; . == $r) | not) | "- remove " + .]
       + [.remove[]? | select(. as $r | any($fl[0][]; . == $r)) | "(kept, it is in the floor file: " + . + ")"])
    | (if length == 0 then ["nothing to change"] else . end) | join("\n")
  ' "$1"
}

# handle_rule <the user's words> <thread_ts>
handle_rule() {
  local d; d=$(mktemp -d); trap 'rm -rf "$d"' RETURN
  local cur="$d/current.json"; [[ -f $RULES_FILE ]] && cp "$RULES_FILE" "$cur" || echo '{}' >"$cur"
  if [[ -f $FLOOR_FILE ]]; then cp "$FLOOR_FILE" "$d/floor.json"; else echo '[]' >"$d/floor.json"; fi
  printf '%s\n' "$1" >"$d/request.txt"

  # the model reads the words and writes change.json; it never touches the real rules file
  "$ZERD_BIN" -c "$d" --trust --approval auto "Read request.txt (a person's rule for a coding agent, in plain words) and current.json (the rules now).
Write change.json: {\"add\":{\"allow\":[],\"deny\":[],\"ask\":[]},\"remove\":[],\"summary\":\"one sentence\"}.
Rule notation: Bash(git diff:*) any command starting with that, Bash(npm run build) exactly that, Edit(src/**), Read(.env*), WebFetch(domain:x.com).
Examples: 'never touch prod' -> deny Edit(**/*prod*) and Bash(*prod*). 'let it pull freely' -> allow Bash(git pull:*).
Only write what the person asked for. If the request is unclear, leave everything empty and say what is unclear in summary." >/dev/null 2>&1

  jq -e . "$d/change.json" >/dev/null 2>&1 || { slack_say "I could not turn that into rules. Try saying it more directly." "$2" >/dev/null; return; }
  local text; text="$(jq -r '.summary // ""' "$d/change.json")"$'\n```\n'"$(describe_change "$d/change.json" "$d/floor.json")"$'\n```'
  if slack_confirm "I understood:"$'\n'"$text" 600 "$2"; then
    apply_change "$cur" "$d/change.json" "$d/floor.json" >"$d/new.json" && mkdir -p "$(dirname "$RULES_FILE")" \
      && mv "$d/new.json" "$RULES_FILE" && chmod 644 "$RULES_FILE" && slack_say "Applied. It takes effect on the next run." "$2" >/dev/null
  else
    slack_say "Not applied." "$2" >/dev/null
  fi
}

main() {
  : "${RULES_FILE:?set RULES_FILE}" "${SLACK_BOT_TOKEN:?}" "${SLACK_CHANNEL:?}" "${SLACK_USER:?}"
  local last m ts text; last="$(date +%s).000000"
  while sleep 5; do
    # oldest first, only top-level messages from you; the bot's own replies and everyone else are skipped
    while read -r m; do
      ts=$(jq -r .ts <<<"$m"); last=$ts; text=$(jq -r .text <<<"$m")
      case "$text" in
        [Rr]ules) slack_say "In force:"$'\n```\n'"$(cat "$RULES_FILE" 2>/dev/null || echo none)"$'\n```' "$ts" >/dev/null ;;
        [Rr]ule:*) handle_rule "${text#*:}" "$ts" ;;
      esac
    done < <(slack_api conversations.history --data-urlencode "channel=$SLACK_CHANNEL" -d "oldest=$last" \
             | jq -c --arg u "$SLACK_USER" '[.messages[]? | select(.user == $u and (.thread_ts // .ts) == .ts)] | reverse | .[]')
  done
}

[[ "${BASH_SOURCE[0]}" == "$0" ]] && main
