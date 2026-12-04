#!/usr/bin/env bash
# One check for rules.sh: bash scripts/runner/test-rules.sh
# A stub "model" writes a fixed change.json and a fake curl plays Slack, so no model call and no network.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT

# the stub model: wants to allow a pull, deny a prod edit, add junk, and REMOVE a floor rule (which must not work)
cat >"$tmp/zerd" <<'EOF'
#!/usr/bin/env bash
while [[ $# -gt 0 ]]; do [[ $1 == -c ]] && d=$2; shift; done
cat >"$d/change.json" <<'J'
{"add":{"allow":["Bash(git pull:*)","not a rule"],"deny":["Edit(docker-compose.prod.yaml)"]},"remove":["Bash(sudo:*)","Bash(curl:*)"],"summary":"test"}
J
EOF
cat >"$tmp/curl" <<'EOF'
#!/usr/bin/env bash
case "$*" in
  *chat.postMessage*) echo '{"ok":true,"ts":"1.2"}' ;;
  *reactions.get*)    echo '{"message":{"reactions":[{"name":"white_check_mark","users":["UME"]}]}}' ;;
  *) echo '{"ok":true}' ;;
esac
EOF
chmod +x "$tmp/zerd" "$tmp/curl"; export PATH="$tmp:$PATH"

export SLACK_BOT_TOKEN=x SLACK_CHANNEL=C1 SLACK_USER=UME
export RULES_FILE="$tmp/permissions.json" FLOOR_FILE="$tmp/floor.json" ZERD_BIN="$tmp/zerd"
echo '["Bash(sudo:*)","Bash(git push:*)"]' >"$FLOOR_FILE"
echo '{"allow":["Bash(curl:*)"],"deny":[],"ask":[]}' >"$RULES_FILE"
. "$HERE/rules.sh"
sleep() { :; }

handle_rule "let it pull, never edit the prod compose file" "1.0"

fail=0
check() { jq -e "$1" "$RULES_FILE" >/dev/null && echo "ok   $2" || { echo "FAIL $2"; fail=1; }; }
check '.allow | index("Bash(git pull:*)") != null'           "a plain-words rule became an allow"
check '.deny  | index("Edit(docker-compose.prod.yaml)") != null' "and a deny"
check '(.allow | index("not a rule")) == null'               "junk the model wrote is dropped"
check '.allow | index("Bash(curl:*)") == null'               "a normal rule can be removed"
check '.deny  | index("Bash(sudo:*)") != null'               "a floor rule cannot be removed from Slack"
check '.deny  | index("Bash(git push:*)") != null'           "the floor is always in deny"
exit $fail
