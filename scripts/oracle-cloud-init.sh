#!/bin/bash
# NebulaVPN node, installed hands-free at the first boot of a new server.
#
# Oracle Cloud: Compute → Instances → Create instance → "Show advanced options" → Management →
# "Paste cloud-init script", and paste this file with the five values below filled in. Other
# providers that accept a cloud-init / user-data shell script work the same way.
#
# The node installs itself in about 5 minutes, registers with your dashboard and shows up there as
# Online. Progress is logged to /var/log/nebula-setup.log on the server.
#
# Note: user data stays readable through the instance metadata service from inside the server.
# If you prefer the secret never to be stored there, SSH in and run setup-free-node.sh instead.

export CONTROL_PLANE_URL="${CONTROL_PLANE_URL-https://nebula-vpn.<your-subdomain>.workers.dev}"
export NODE_API_SECRET="${NODE_API_SECRET-<the NODE_API_SECRET of your dashboard>}"
export NODE_ID="${NODE_ID-fra-1}"                 # a-z, 0-9 and dashes; unique per node
export NODE_NAME="${NODE_NAME-Frankfurt 1}"
export NODE_CITY="${NODE_CITY-Frankfurt}"
export NODE_COUNTRY_CODE="${NODE_COUNTRY_CODE-DE}"

# Any other installer setting can be exported here too (see "Node installer reference" in the README).
NEBULA_REPO="${NEBULA_REPO:-mosesadera777-dev/nebula-vpn}"
NEBULA_REF="${NEBULA_REF:-main}"                  # a branch, tag or commit to install from

set -euo pipefail
exec > >(tee -a /var/log/nebula-setup.log) 2>&1
echo "==> NebulaVPN cloud-init started at $(date -u +%FT%TZ)"
if [[ "$CONTROL_PLANE_URL$NODE_API_SECRET" == *"<"* ]]; then
  echo "[x] Fill in CONTROL_PLANE_URL and NODE_API_SECRET at the top of this script." >&2
  exit 1
fi
export HOME="${HOME:-/root}"
base="https://raw.githubusercontent.com/${NEBULA_REPO}/${NEBULA_REF}"
export NEBULA_AGENT_SOURCE="${NEBULA_AGENT_SOURCE:-$base/node-agent/nebula-agent.mjs}"
curl -fsSL --retry 5 --retry-delay 5 "$base/scripts/setup-free-node.sh" -o /root/setup-free-node.sh
bash /root/setup-free-node.sh
echo "==> NebulaVPN cloud-init finished at $(date -u +%FT%TZ)"
