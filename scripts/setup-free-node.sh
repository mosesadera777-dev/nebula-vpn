#!/usr/bin/env bash
# =================================================================================================
#  NebulaVPN — free VPN node installer
#
#  Target: Oracle Cloud "Always Free" Ubuntu 24.04 (Ampere A1 ARM or AMD micro) or any
#          Ubuntu 22.04+/Debian 12+ VPS (arm64 or amd64).
#
#  Installs and configures, idempotently (safe to re-run; keys and peers are preserved):
#    * WireGuard (UDP, default 51820) with NAT + UFW firewall rules
#    * Xray-core VLESS + Reality on TCP 443 (censorship-resistant fallback)
#    * NebulaVPN node agent (signed API for the web dashboard, quotas, `nebula-node` CLI)
#    * Caddy (automatic HTTPS for the agent API on :8443) — or a Cloudflare Tunnel
#
#  Usage (as root):
#    CONTROL_PLANE_URL=https://your-app.workers.dev \
#    NODE_API_SECRET=<same value as the web app> \
#    NODE_NAME="Frankfurt 1" NODE_CITY=Frankfurt NODE_COUNTRY_CODE=DE \
#    bash scripts/setup-free-node.sh
#
#  Every setting can be passed as an environment variable; see "Settings" below.
# =================================================================================================
set -Eeuo pipefail
umask 077

readonly SCRIPT_VERSION="1.0.0"
readonly ENV_FILE="/etc/nebula-agent/agent.env"
readonly AGENT_DIR="/opt/nebula-agent"
readonly STATE_DIR="/var/lib/nebula-agent"
readonly XRAY_CONFIG="/usr/local/etc/xray/config.json"
readonly DEFAULT_AGENT_URL="https://raw.githubusercontent.com/mosesadera777-dev/nebula-vpn/main/node-agent/nebula-agent.mjs"

log()  { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[!]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[x]\033[0m %s\n' "$*" >&2; exit 1; }
trap 'die "failed at line $LINENO: $BASH_COMMAND"' ERR

# ------------------------------------------------------------------------------------------------
# Pre-flight
# ------------------------------------------------------------------------------------------------
[[ $EUID -eq 0 ]] || die "run as root (sudo -E bash $0)"
[[ -r /etc/os-release ]] || die "cannot detect the operating system"
# shellcheck source=/dev/null
. /etc/os-release
case "${ID:-}:${ID_LIKE:-}" in
  ubuntu:*|debian:*|*:*debian*) ;;
  *) die "unsupported OS '${PRETTY_NAME:-unknown}'; use Ubuntu 22.04+/24.04 or Debian 12+" ;;
esac
case "$(uname -m)" in
  aarch64|arm64) ARCH=arm64 ;;
  x86_64|amd64)  ARCH=amd64 ;;
  *) die "unsupported CPU architecture $(uname -m)" ;;
esac
export DEBIAN_FRONTEND=noninteractive

# Load previous settings so re-runs keep the same keys/secrets. Explicit env vars win.
read_saved() {
  if [[ -f $ENV_FILE ]]; then sed -n "s/^$1=//p" "$ENV_FILE" | tail -n1; fi
}
setting() { # setting NAME DEFAULT
  local name=$1 default=${2-} value
  value=${!name-}
  [[ -n $value ]] || value=$(read_saved "$name")
  [[ -n $value ]] || value=$default
  printf -v "$name" '%s' "$value"
}

# ------------------------------------------------------------------------------------------------
# Settings
# ------------------------------------------------------------------------------------------------
setting CONTROL_PLANE_URL ""            # https://<your app>, enables automatic node registration
setting NODE_API_SECRET ""               # shared with the web app; generated if empty
setting NODE_ID ""                       # slug, e.g. fra-1 (default: from hostname)
setting NODE_NAME ""
setting NODE_CITY ""
setting NODE_COUNTRY_CODE ""
setting PUBLIC_HOST ""                   # public IPv4/hostname clients connect to (auto-detected)
setting AGENT_EXPOSE "caddy"             # caddy | tunnel | none
setting NODE_HOSTNAME ""                 # TLS hostname for the agent API (default <ip>.sslip.io)
setting AGENT_HTTPS_PORT "8443"
setting AGENT_PUBLIC_URL ""              # required for AGENT_EXPOSE=tunnel
setting CF_TUNNEL_TOKEN ""               # Cloudflare Tunnel token (AGENT_EXPOSE=tunnel)
setting ACME_EMAIL ""
setting ACME_CA ""                       # ACME directory URL; empty = Let's Encrypt (Caddy's default)
setting ACME_CA_ROOT ""                  # PEM file to trust for a private ACME server's HTTPS
setting WG_PORT "51820"
setting WG_SUBNET "10.66.0.0/22"
setting ENABLE_XRAY "true"
setting VLESS_PORT "443"
setting REALITY_SNI "dl.google.com"           # a TLS 1.3 + H2 site Reality impersonates
setting REALITY_DEST ""
setting REALITY_PRIVATE_KEY ""
setting REALITY_PUBLIC_KEY ""
setting REALITY_SHORT_ID ""
setting CLIENT_DNS "1.1.1.1,1.0.0.1"
setting USAGE_POLL_SECONDS "60"         # how often traffic counters are sampled
setting ADMIN_CLIENT "wg"                # wg | vless | none — create a first client for the admin
setting NEBULA_AGENT_SOURCE ""           # local path or https URL of nebula-agent.mjs
setting NEBULA_AGENT_SHA256 ""           # optional checksum for a downloaded agent
setting XRAY_UPGRADE "false"
setting XRAY_VERSION ""                  # e.g. v26.11.9; empty = latest release

validate() { [[ $2 =~ $3 ]] || die "$1 is invalid: '$2'"; }

if [[ -z $NODE_API_SECRET ]]; then
  NODE_API_SECRET=$(openssl rand -hex 32)
  GENERATED_SECRET=1
fi
validate NODE_API_SECRET "$NODE_API_SECRET" '^[A-Za-z0-9._~+/=-]{32,256}$'
[[ -z $CONTROL_PLANE_URL ]] || validate CONTROL_PLANE_URL "$CONTROL_PLANE_URL" '^https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~/-]*)?$'
CONTROL_PLANE_URL=${CONTROL_PLANE_URL%/}
[[ -z $ACME_EMAIL ]] || validate ACME_EMAIL "$ACME_EMAIL" '^[^[:space:]@{}]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$'
[[ -z $ACME_CA ]] || validate ACME_CA "$ACME_CA" '^https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~/-]*)?$'
if [[ -n $ACME_CA_ROOT ]]; then
  validate ACME_CA_ROOT "$ACME_CA_ROOT" '^/[A-Za-z0-9._/-]+$'
  [[ -r $ACME_CA_ROOT ]] || die "ACME_CA_ROOT file not found: $ACME_CA_ROOT"
fi

if [[ -z $NODE_ID ]]; then
  NODE_ID=$(hostname -s | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9-\n' '-' | sed 's/^-*//; s/-*$//' | cut -c1-40)
  [[ ${#NODE_ID} -ge 3 ]] || NODE_ID="node-$(openssl rand -hex 3)"
fi
validate NODE_ID "$NODE_ID" '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'
[[ -n $NODE_NAME ]] || NODE_NAME=$NODE_ID
validate NODE_NAME "$NODE_NAME" '^[A-Za-z0-9 ._()-]{1,60}$'
validate NODE_CITY "$NODE_CITY" '^[A-Za-z0-9 ._()-]{0,60}$'
NODE_COUNTRY_CODE=${NODE_COUNTRY_CODE^^}
validate NODE_COUNTRY_CODE "$NODE_COUNTRY_CODE" '^([A-Z]{2})?$'
validate WG_PORT "$WG_PORT" '^[0-9]{2,5}$'
validate VLESS_PORT "$VLESS_PORT" '^[0-9]{2,5}$'
validate XRAY_VERSION "$XRAY_VERSION" '^(v?[0-9]+\.[0-9]+\.[0-9]+[0-9A-Za-z.-]*)?$'
validate AGENT_HTTPS_PORT "$AGENT_HTTPS_PORT" '^[0-9]{2,5}$'
validate WG_SUBNET "$WG_SUBNET" '^10\.[0-9]{1,3}\.[0-9]{1,3}\.0/(1[6-9]|2[0-4])$'
validate AGENT_EXPOSE "$AGENT_EXPOSE" '^(caddy|tunnel|none)$'
validate ENABLE_XRAY "$ENABLE_XRAY" '^(true|false)$'
validate ADMIN_CLIENT "$ADMIN_CLIENT" '^(wg|vless|none)$'
validate REALITY_SNI "$REALITY_SNI" '^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$'
[[ -n $REALITY_DEST ]] || REALITY_DEST="${REALITY_SNI}:443"
validate REALITY_DEST "$REALITY_DEST" '^[A-Za-z0-9.-]+:[0-9]{2,5}$'
validate CLIENT_DNS "$CLIENT_DNS" '^[0-9a-fA-F.:, ]+$'
validate USAGE_POLL_SECONDS "$USAGE_POLL_SECONDS" '^[0-9]{1,5}$'

# ------------------------------------------------------------------------------------------------
# Packages
# ------------------------------------------------------------------------------------------------
log "Installing packages (WireGuard, UFW, Node.js, qrencode)…"
# On a first boot (for example from cloud-init), unattended-upgrades often holds the apt/dpkg
# locks for a few minutes. Wait for them instead of failing; this also covers the NodeSource,
# Xray and Caddy installers, which call apt themselves.
cat >/etc/apt/apt.conf.d/90nebula-lock-timeout <<'EOF'
// Managed by NebulaVPN setup-free-node.sh: wait up to 10 minutes for the dpkg lock.
DPkg::Lock::Timeout "600";
EOF
for attempt in $(seq 1 20); do
  apt-get update -qq && break
  [[ $attempt -lt 20 ]] || die "apt-get update kept failing"
  warn "apt-get update failed (another apt process may be running), retrying in 15s…"
  sleep 15
done
apt-get install -y -qq --no-install-recommends \
  wireguard wireguard-tools ufw qrencode curl ca-certificates openssl iproute2 iptables unzip \
  unattended-upgrades >/dev/null

node_major() { node -e 'process.stdout.write(process.versions.node.split(".")[0])' 2>/dev/null || echo 0; }
apt-get install -y -qq nodejs >/dev/null 2>&1 || true
if (( $(node_major) < 18 )); then
  log "Installing Node.js 22 LTS from NodeSource (distro version is too old)…"
  curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh
  bash /tmp/nodesource_setup.sh >/dev/null
  apt-get install -y -qq nodejs >/dev/null
  rm -f /tmp/nodesource_setup.sh
fi
(( $(node_major) >= 18 )) || die "Node.js >= 18 is required"

# Automatic security updates keep the free node patched without babysitting.
dpkg-reconfigure -f noninteractive unattended-upgrades >/dev/null 2>&1 || true

# ------------------------------------------------------------------------------------------------
# Network facts
# ------------------------------------------------------------------------------------------------
WAN_IF=$(ip -4 route show default | awk '{for (i=1;i<=NF;i++) if ($i=="dev") {print $(i+1); exit}}') || true
[[ -n $WAN_IF ]] || die "could not detect the default network interface"
if [[ -z $PUBLIC_HOST ]]; then
  for url in https://api.ipify.org https://ipv4.icanhazip.com https://ifconfig.me/ip; do
    PUBLIC_HOST=$(curl -4 -fsS --max-time 6 "$url" 2>/dev/null | tr -d '[:space:]') || true
    [[ $PUBLIC_HOST =~ ^[0-9]+(\.[0-9]+){3}$ ]] && break
    PUBLIC_HOST=""
  done
  [[ -n $PUBLIC_HOST ]] || die "could not detect the public IPv4; set PUBLIC_HOST"
fi
validate PUBLIC_HOST "$PUBLIC_HOST" '^[A-Za-z0-9.-]+$'
# `sshd -T` fails on hosts without OpenSSH; with pipefail that must not abort the install.
SSH_PORT=$(sshd -T 2>/dev/null | awk '$1=="port"{print $2; exit}') || true
SSH_PORT=${SSH_PORT:-22}

if [[ $AGENT_EXPOSE == caddy ]]; then
  if [[ -z $NODE_HOSTNAME ]]; then
    [[ $PUBLIC_HOST =~ ^[0-9]+(\.[0-9]+){3}$ ]] || die "set NODE_HOSTNAME (PUBLIC_HOST is not an IPv4)"
    NODE_HOSTNAME="${PUBLIC_HOST//./-}.sslip.io"  # free wildcard DNS → this IP
  fi
  validate NODE_HOSTNAME "$NODE_HOSTNAME" '^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$'
  AGENT_PUBLIC_URL="https://${NODE_HOSTNAME}:${AGENT_HTTPS_PORT}"
elif [[ $AGENT_EXPOSE == tunnel ]]; then
  [[ -n $CF_TUNNEL_TOKEN ]] || die "AGENT_EXPOSE=tunnel needs CF_TUNNEL_TOKEN"
  validate AGENT_PUBLIC_URL "$AGENT_PUBLIC_URL" '^https://[A-Za-z0-9.-]+$'
fi
log "Public host: $PUBLIC_HOST  WAN: $WAN_IF  SSH port: $SSH_PORT  arch: $ARCH"

# ------------------------------------------------------------------------------------------------
# Kernel networking
# ------------------------------------------------------------------------------------------------
log "Enabling IP forwarding and BBR congestion control…"
cat >/etc/sysctl.d/99-nebulavpn.conf <<'EOF'
net.ipv4.ip_forward = 1
net.ipv6.conf.all.forwarding = 1
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr
net.ipv4.tcp_fastopen = 3
net.ipv4.tcp_mtu_probing = 1
net.ipv4.conf.all.rp_filter = 2
net.ipv4.conf.default.rp_filter = 2
EOF
sysctl --system >/dev/null

# Oracle Cloud images ship netfilter-persistent rules that REJECT everything not explicitly
# allowed and would override UFW. Back them up, then let UFW own the firewall.
if systemctl is-enabled netfilter-persistent >/dev/null 2>&1; then
  log "Disabling Oracle's default netfilter-persistent rules in favour of UFW…"
  [[ -f /etc/iptables/rules.v4 && ! -f /etc/iptables/rules.v4.nebula-backup ]] && cp -a /etc/iptables/rules.v4 /etc/iptables/rules.v4.nebula-backup
  systemctl disable --now netfilter-persistent >/dev/null 2>&1 || true
fi
for chain in INPUT FORWARD; do
  while iptables -C "$chain" -j REJECT --reject-with icmp-host-prohibited 2>/dev/null; do
    iptables -D "$chain" -j REJECT --reject-with icmp-host-prohibited
  done
done

# ------------------------------------------------------------------------------------------------
# WireGuard
# ------------------------------------------------------------------------------------------------
log "Configuring WireGuard on UDP ${WG_PORT}…"
install -d -m 700 /etc/wireguard
if [[ ! -s /etc/wireguard/server_private.key ]]; then
  wg genkey >/etc/wireguard/server_private.key
fi
chmod 600 /etc/wireguard/server_private.key
wg pubkey </etc/wireguard/server_private.key >/etc/wireguard/server_public.key
WG_SERVER_PUB=$(cat /etc/wireguard/server_public.key)
IFS=/ read -r WG_NET WG_PREFIX <<<"$WG_SUBNET"
WG_SERVER_ADDR="${WG_NET%.*}.1/${WG_PREFIX}"

# Peers are managed by the agent (from its state file), so wg0.conf holds only the interface.
WG_CONF_NEW=$(cat <<EOF
# Managed by NebulaVPN setup-free-node.sh — peers are added at runtime by nebula-agent.
[Interface]
Address = ${WG_SERVER_ADDR}
ListenPort = ${WG_PORT}
MTU = 1420
PostUp = wg set %i private-key /etc/wireguard/server_private.key
EOF
)
if [[ ! -f /etc/wireguard/wg0.conf ]] || [[ "$(cat /etc/wireguard/wg0.conf)" != "$WG_CONF_NEW" ]]; then
  printf '%s\n' "$WG_CONF_NEW" >/etc/wireguard/wg0.conf
  chmod 600 /etc/wireguard/wg0.conf
  WG_CHANGED=1
fi
systemctl enable wg-quick@wg0 >/dev/null 2>&1
if systemctl is-active --quiet wg-quick@wg0; then
  [[ -z ${WG_CHANGED:-} ]] || systemctl restart wg-quick@wg0
else
  systemctl start wg-quick@wg0
fi

# ------------------------------------------------------------------------------------------------
# Firewall (UFW) + NAT
# ------------------------------------------------------------------------------------------------
log "Configuring UFW firewall and NAT…"
NAT_BLOCK=$(cat <<EOF
# NEBULA-NAT-BEGIN
*nat
:POSTROUTING ACCEPT [0:0]
-A POSTROUTING -s ${WG_SUBNET} -o ${WAN_IF} -j MASQUERADE
COMMIT
# NEBULA-NAT-END
EOF
)
sed -i '/^# NEBULA-NAT-BEGIN$/,/^# NEBULA-NAT-END$/d' /etc/ufw/before.rules
printf '%s\n%s\n' "$NAT_BLOCK" "$(cat /etc/ufw/before.rules)" >/etc/ufw/before.rules

ufw --force default deny incoming >/dev/null
ufw --force default allow outgoing >/dev/null
ufw --force default deny routed >/dev/null
ufw limit "${SSH_PORT}/tcp" comment 'SSH' >/dev/null
ufw allow "${WG_PORT}/udp" comment 'WireGuard' >/dev/null
[[ $ENABLE_XRAY != true ]] || ufw allow "${VLESS_PORT}/tcp" comment 'VLESS Reality' >/dev/null
if [[ $AGENT_EXPOSE == caddy ]]; then
  ufw allow 80/tcp comment 'ACME HTTP-01' >/dev/null
  ufw allow "${AGENT_HTTPS_PORT}/tcp" comment 'NebulaVPN agent API' >/dev/null
fi
# VPN clients may reach the internet, but never private ranges, the cloud metadata service,
# or each other.
for net in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10; do
  ufw route deny in on wg0 to "$net" >/dev/null
done
ufw route allow in on wg0 out on "$WAN_IF" comment 'WireGuard egress' >/dev/null
ufw --force enable >/dev/null
ufw reload >/dev/null

# ------------------------------------------------------------------------------------------------
# Xray (VLESS + Reality)
# ------------------------------------------------------------------------------------------------
if [[ $ENABLE_XRAY == true ]]; then
  if [[ ! -x /usr/local/bin/xray || $XRAY_UPGRADE == true ]]; then
    log "Installing Xray-core with the official installer…"
    curl -fsSL --retry 3 --max-time 60 https://github.com/XTLS/Xray-install/raw/main/install-release.sh -o /tmp/xray-install.sh
    # The official installer asks the GitHub API for the latest release, and that API allows only
    # 60 anonymous requests per hour per IP (shared cloud IPs often hit it). Resolve the tag from the
    # releases/latest redirect instead and pass it with --version, which skips the API call.
    XRAY_TAG=$XRAY_VERSION
    if [[ -z $XRAY_TAG ]]; then
      XRAY_TAG=$(curl -fsS --max-time 20 -o /dev/null -w '%{redirect_url}' \
                   https://github.com/XTLS/Xray-core/releases/latest 2>/dev/null \
                 | sed -n 's#.*/tag/\(v[0-9][0-9A-Za-z.-]*\)$#\1#p') || XRAY_TAG=""
    fi
    XRAY_ARGS=(install)
    [[ -z $XRAY_TAG ]] || XRAY_ARGS+=(--version "$XRAY_TAG")
    for attempt in 1 2 3; do
      bash /tmp/xray-install.sh "${XRAY_ARGS[@]}" >/dev/null && break
      [[ $attempt -lt 3 ]] || die "Xray installation failed (set XRAY_VERSION=vX.Y.Z to pin a release)"
      warn "Xray installation failed, retrying in $((attempt * 15))s…"
      sleep $((attempt * 15))
    done
    rm -f /tmp/xray-install.sh
  fi
  if [[ -z $REALITY_PRIVATE_KEY || -z $REALITY_PUBLIC_KEY ]]; then
    log "Generating Reality key pair…"
    KEYS=$(/usr/local/bin/xray x25519)
    # Older Xray prints "Private key: / Public key:"; v25+ prints "PrivateKey: / Password (PublicKey):".
    REALITY_PRIVATE_KEY=$(awk -F': *' 'tolower($1) ~ /^private ?key$/ {print $2; exit}' <<<"$KEYS")
    REALITY_PUBLIC_KEY=$(awk -F': *' 'tolower($1) ~ /^(public ?key|password)/ {print $2; exit}' <<<"$KEYS")
  fi
  [[ -n $REALITY_SHORT_ID ]] || REALITY_SHORT_ID=$(openssl rand -hex 8)
  validate REALITY_PRIVATE_KEY "$REALITY_PRIVATE_KEY" '^[A-Za-z0-9_-]{43}$'
  validate REALITY_PUBLIC_KEY "$REALITY_PUBLIC_KEY" '^[A-Za-z0-9_-]{43}$'
  validate REALITY_SHORT_ID "$REALITY_SHORT_ID" '^([0-9a-f]{2}){1,8}$'
fi

# ------------------------------------------------------------------------------------------------
# Agent
# ------------------------------------------------------------------------------------------------
log "Installing the NebulaVPN node agent…"
install -d -m 755 "$AGENT_DIR"
install -d -m 700 "$STATE_DIR" /etc/nebula-agent
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || echo /nonexistent)
if [[ -z $NEBULA_AGENT_SOURCE && -f "$SCRIPT_DIR/../node-agent/nebula-agent.mjs" ]]; then
  NEBULA_AGENT_SOURCE="$SCRIPT_DIR/../node-agent/nebula-agent.mjs"
fi
NEBULA_AGENT_SOURCE=${NEBULA_AGENT_SOURCE:-$DEFAULT_AGENT_URL}
TMP_AGENT=$(mktemp --suffix=.mjs)
if [[ $NEBULA_AGENT_SOURCE == https://* ]]; then
  curl -fsSL --max-time 60 "$NEBULA_AGENT_SOURCE" -o "$TMP_AGENT"
else
  cp "$NEBULA_AGENT_SOURCE" "$TMP_AGENT"
fi
if [[ -n $NEBULA_AGENT_SHA256 ]]; then
  echo "${NEBULA_AGENT_SHA256}  ${TMP_AGENT}" | sha256sum -c --quiet - || die "agent checksum mismatch"
fi
node --check "$TMP_AGENT" || die "downloaded agent is not valid JavaScript"
install -m 755 "$TMP_AGENT" "$AGENT_DIR/nebula-agent.mjs"
rm -f "$TMP_AGENT"
ln -sf "$AGENT_DIR/nebula-agent.mjs" /usr/local/bin/nebula-node

TMP_ENV=$(mktemp)
{
  echo "# NebulaVPN node agent settings — generated by setup-free-node.sh v${SCRIPT_VERSION}."
  echo "# Re-run the installer to change them; values here are reused on re-runs."
  for key in NODE_API_SECRET NODE_ID NODE_NAME NODE_CITY NODE_COUNTRY_CODE PUBLIC_HOST CONTROL_PLANE_URL \
             AGENT_EXPOSE NODE_HOSTNAME AGENT_HTTPS_PORT AGENT_PUBLIC_URL ACME_EMAIL ACME_CA ACME_CA_ROOT WG_PORT WG_SUBNET \
             ENABLE_XRAY VLESS_PORT REALITY_SNI REALITY_DEST REALITY_PRIVATE_KEY REALITY_PUBLIC_KEY \
             REALITY_SHORT_ID CLIENT_DNS USAGE_POLL_SECONDS ADMIN_CLIENT; do
    printf '%s=%s\n' "$key" "${!key}"
  done
  [[ -z $CF_TUNNEL_TOKEN ]] || printf 'CF_TUNNEL_TOKEN=%s\n' "$CF_TUNNEL_TOKEN"
  printf 'XRAY_ENABLED=%s\n' "$ENABLE_XRAY"
  echo "AGENT_LISTEN=127.0.0.1:7070"
  echo "WG_INTERFACE=wg0"
  echo "STATE_FILE=${STATE_DIR}/state.json"
} >"$TMP_ENV"
install -m 600 "$TMP_ENV" "$ENV_FILE"
rm -f "$TMP_ENV"

if [[ $ENABLE_XRAY == true ]]; then
  log "Writing Xray VLESS+Reality config (port ${VLESS_PORT}, SNI ${REALITY_SNI})…"
  # Xray picks the config format from the file extension, so keep .json.
  TMP_XRAY=$(mktemp --suffix=.json)
  NEBULA_AGENT_ENV=$ENV_FILE node "$AGENT_DIR/nebula-agent.mjs" render-xray-config >"$TMP_XRAY"
  if ! XRAY_TEST=$(/usr/local/bin/xray run -test -config "$TMP_XRAY" 2>&1); then
    printf '%s\n' "$XRAY_TEST" >&2
    die "generated Xray config failed validation"
  fi
  install -d -m 755 "$(dirname "$XRAY_CONFIG")"
  # The config holds the Reality private key: readable by root and by the user Xray runs as
  # (recent official installers create an "xray" user; older ones use "nobody").
  XRAY_USER=$(systemctl show -p User --value xray 2>/dev/null) || XRAY_USER=""
  XRAY_GROUP=$(id -gn "${XRAY_USER:-root}" 2>/dev/null) || XRAY_GROUP=root
  install -m 640 -o root -g "$XRAY_GROUP" "$TMP_XRAY" "$XRAY_CONFIG"
  rm -f "$TMP_XRAY"
  systemctl enable xray >/dev/null 2>&1
  systemctl restart xray
fi

cat >/etc/systemd/system/nebula-agent.service <<EOF
[Unit]
Description=NebulaVPN node agent
Documentation=https://github.com/mosesadera777-dev/nebula-vpn
After=network-online.target wg-quick@wg0.service$( [[ $ENABLE_XRAY == true ]] && echo " xray.service")
Wants=network-online.target
Requires=wg-quick@wg0.service

[Service]
Type=simple
EnvironmentFile=${ENV_FILE}
ExecStart=$(command -v node) ${AGENT_DIR}/nebula-agent.mjs serve
Restart=always
RestartSec=3
# Hardening: the agent needs root only for wg(8), the Xray config and systemctl.
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=${STATE_DIR} -$(dirname "$XRAY_CONFIG")
ProtectHome=read-only
PrivateTmp=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
RestrictRealtime=yes
LockPersonality=yes
MemoryMax=256M

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable nebula-agent >/dev/null 2>&1
systemctl restart nebula-agent

for _ in $(seq 1 30); do
  curl -fsS --max-time 2 http://127.0.0.1:7070/healthz >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS --max-time 2 http://127.0.0.1:7070/healthz >/dev/null || die "agent did not start; see: journalctl -u nebula-agent"

# ------------------------------------------------------------------------------------------------
# Expose the agent API over HTTPS
# ------------------------------------------------------------------------------------------------
if [[ $AGENT_EXPOSE == caddy ]]; then
  log "Configuring Caddy (automatic HTTPS) for ${AGENT_PUBLIC_URL}…"
  if ! command -v caddy >/dev/null && ! apt-get install -y -qq caddy >/dev/null 2>&1; then
    # Not in this distro's archive: use Caddy's official (free) apt repository.
    apt-get install -y -qq gnupg debian-keyring debian-archive-keyring apt-transport-https >/dev/null
    curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt -o /etc/apt/sources.list.d/caddy-stable.list
    chmod 644 /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -qq && apt-get install -y -qq caddy >/dev/null
  fi
  cat >/etc/caddy/Caddyfile <<EOF
# Managed by NebulaVPN setup-free-node.sh
{
	http_port 80
	https_port ${AGENT_HTTPS_PORT}
$( [[ -n $ACME_EMAIL ]] && printf '\temail %s\n' "$ACME_EMAIL")
$( [[ -n $ACME_CA ]] && printf '\tacme_ca %s\n' "$ACME_CA")
$( [[ -n $ACME_CA_ROOT ]] && printf '\tacme_ca_root %s\n' "$ACME_CA_ROOT")
}

${NODE_HOSTNAME}:${AGENT_HTTPS_PORT} {
	encode gzip
	header -Server
	request_body {
		max_size 64KB
	}
	reverse_proxy 127.0.0.1:7070
}
EOF
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || die "invalid Caddyfile"
  systemctl enable caddy >/dev/null 2>&1
  systemctl restart caddy
elif [[ $AGENT_EXPOSE == tunnel ]]; then
  log "Installing Cloudflare Tunnel (cloudflared)…"
  if ! command -v cloudflared >/dev/null; then
    curl -fsSL "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${ARCH}.deb" -o /tmp/cloudflared.deb
    dpkg -i /tmp/cloudflared.deb >/dev/null
    rm -f /tmp/cloudflared.deb
  fi
  if ! systemctl is-enabled cloudflared >/dev/null 2>&1; then
    cloudflared service install "$CF_TUNNEL_TOKEN" >/dev/null 2>&1
  fi
  systemctl restart cloudflared
  warn "In the Cloudflare dashboard, route ${AGENT_PUBLIC_URL} → http://localhost:7070 for this tunnel."
fi

# ------------------------------------------------------------------------------------------------
# Register with the control plane
# ------------------------------------------------------------------------------------------------
REGISTERED=no
if [[ -n $CONTROL_PLANE_URL && $AGENT_EXPOSE != none ]]; then
  log "Registering node '${NODE_ID}' with ${CONTROL_PLANE_URL}…"
  for attempt in 1 2 3 4 5; do
    if nebula-node register >/dev/null 2>/tmp/nebula-register.err; then REGISTERED=yes; break; fi
    sleep $((attempt * 3))
  done
  [[ $REGISTERED == yes ]] || warn "registration failed: $(cat /tmp/nebula-register.err). Fix it, then run: nebula-node register"
  rm -f /tmp/nebula-register.err
fi

# ------------------------------------------------------------------------------------------------
# First admin client (once)
# ------------------------------------------------------------------------------------------------
if [[ $ADMIN_CLIENT == wg && ! -f /root/nebula-clients/admin.conf ]]; then
  log "Creating a first WireGuard client for you (scan the QR with the WireGuard app)…"
  nebula-node add-wg admin || warn "could not create the admin client"
elif [[ $ADMIN_CLIENT == vless && ! -f /root/nebula-clients/admin.vless.txt && $ENABLE_XRAY == true ]]; then
  log "Creating a first VLESS+Reality client for you…"
  nebula-node add-vless admin || warn "could not create the admin client"
fi

# ------------------------------------------------------------------------------------------------
# Summary
# ------------------------------------------------------------------------------------------------
cat <<EOF

=====================================================================================
 NebulaVPN node '${NODE_ID}' is ready  (installer v${SCRIPT_VERSION})
-------------------------------------------------------------------------------------
 WireGuard endpoint : ${PUBLIC_HOST}:${WG_PORT}/udp
 WireGuard pubkey   : ${WG_SERVER_PUB}
$( [[ $ENABLE_XRAY == true ]] && printf ' VLESS+Reality      : %s:%s/tcp  (SNI %s, short id %s)\n Reality pubkey     : %s\n' "$PUBLIC_HOST" "$VLESS_PORT" "$REALITY_SNI" "$REALITY_SHORT_ID" "$REALITY_PUBLIC_KEY")
 Agent API          : ${AGENT_PUBLIC_URL:-local only (127.0.0.1:7070)}
 Registered         : ${REGISTERED}
 Settings           : ${ENV_FILE}  (chmod 600)
-------------------------------------------------------------------------------------
 Next steps
  * Oracle Cloud: open these ports in the VCN Security List / NSG (ingress):
      UDP ${WG_PORT}$( [[ $ENABLE_XRAY == true ]] && echo ", TCP ${VLESS_PORT}")$( [[ $AGENT_EXPOSE == caddy ]] && echo ", TCP 80, TCP ${AGENT_HTTPS_PORT}")
  * Manage clients from SSH:  nebula-node add-wg <name> | add-vless <name> | list | remove <id>
EOF
if [[ -n ${GENERATED_SECRET:-} ]]; then
  cat <<EOF
  * A new NODE_API_SECRET was generated. Set the SAME value in the web app
    (wrangler secret put NODE_API_SECRET), then run: nebula-node register
      grep NODE_API_SECRET ${ENV_FILE}
EOF
fi
echo "====================================================================================="
