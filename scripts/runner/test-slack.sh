#!/usr/bin/env bash
# One check for slack.sh with a fake Slack: bash scripts/runner/test-slack.sh
# It puts a fake `curl` first on PATH, so nothing leaves the machine.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
export REACT_FILE="$tmp/reactions.json" tmp

# the fake answers chat.postMessage with a ts, and reactions.get with whatever the test put in REACT_FILE
cat >"$tmp/curl" <<'EOF'
#!/usr/bin/env bash
case "$*" in
  *chat.postMessage*) echo '{"ok":true,"ts":"111.222"}' ;;
  *reactions.get*)    cat "$REACT_FILE" ;;
  *) echo '{"ok":true}' ;;
esac
EOF
chmod +x "$tmp/curl"; export PATH="$tmp:$PATH"
export SLACK_BOT_TOKEN=xoxb-fake SLACK_CHANNEL=C1 SLACK_USER=UME
. "$HERE/slack.sh"
sleep() { :; }   # no real waiting in the test

react() { echo "{\"message\":{\"reactions\":[{\"name\":\"$1\",\"users\":[\"$2\"]}]}}" >"$REACT_FILE"; }
expect() { # expect <0|1> <label> <seconds>
  slack_confirm "push?" "$3" >/dev/null; local rc=$?
  [[ $rc -eq $1 ]] && echo "ok   $2" || { echo "FAIL $2 (got $rc, wanted $1)"; fail=1; }
}
fail=0
react white_check_mark UME;  expect 0 "my check mark allows" 5
react white_check_mark USOMEONE; expect 1 "someone else's check mark is ignored" 1
react x UME;                 expect 1 "my X denies" 5
echo '{"message":{}}' >"$REACT_FILE"; expect 1 "no answer in time is a no" 1
unset SLACK_BOT_TOKEN;       expect 0 "no Slack configured means no gate" 5
exit $fail
