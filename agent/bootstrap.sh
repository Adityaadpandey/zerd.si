#!/usr/bin/env bash
# Turns a blank Ubuntu machine (say a fresh EC2 box) into a working zerd agent that can fix issues for a repo.
#
#   curl -fsSL <this file> | ENV_FILE=./agent.env REPO=https://github.com/you/zerd.si bash
#
# agent.env holds the keys (Hedera accounts, UPSTREAM_KEY, GH_TOKEN, SLACK_WEBHOOK_URL, ...). It is copied to agent/.env
# and never committed. When it finishes, the dashboard answers on port 4021 and both services restart on reboot.
set -euo pipefail

REPO="${REPO:?set REPO to the zerd repo url}"
ENV_FILE="${ENV_FILE:?set ENV_FILE to the path of your agent.env}"
DIR="${DIR:-$HOME/zerd}"

echo "1/5 system packages"
sudo apt-get update -y
sudo apt-get install -y git curl build-essential pkg-config libssl-dev ca-certificates

echo "2/5 node 22 and pnpm (the agent runs on node; customers' repos are installed with their own package manager)"
command -v node >/dev/null || { curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -; sudo apt-get install -y nodejs; }
sudo npm i -g pnpm

echo "3/5 rust, then zerd itself"
command -v cargo >/dev/null || curl -fsSL https://sh.rustup.rs | sh -s -- -y
. "$HOME/.cargo/env"
[ -d "$DIR/.git" ] && git -C "$DIR" pull --ff-only || git clone "$REPO" "$DIR"
(cd "$DIR" && cargo build --release)
sudo install -m 0755 "$DIR/target/release/zerd" /usr/local/bin/zerd

echo "4/5 the agent and its keys"
(cd "$DIR/agent" && npm ci)
install -m 0600 "$ENV_FILE" "$DIR/agent/.env"

echo "5/5 services that survive a reboot"
for svc in server fuel-server; do
  name="zerd-${svc%-server}"
  sudo tee "/etc/systemd/system/$name.service" >/dev/null <<UNIT
[Unit]
Description=zerd $svc
After=network-online.target
[Service]
WorkingDirectory=$DIR/agent
EnvironmentFile=$DIR/agent/.env
ExecStart=$(command -v node) $svc.mjs
Restart=always
User=$USER
[Install]
WantedBy=multi-user.target
UNIT
done
sudo systemctl daemon-reload
sudo systemctl enable --now zerd-fuel zerd-server
echo "done: http://$(curl -s ifconfig.me):4021"
