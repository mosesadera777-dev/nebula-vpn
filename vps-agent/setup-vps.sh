#!/usr/bin/env bash
set -euo pipefail

# NebulaVPN — Ubuntu 24.04 WireGuard + Node.js Provisioning Agent Installer
# Run as root on a fresh Ubuntu VPS: sudo bash setup-vps.sh

AGENT_SECRET="${AGENT_SECRET:-$(openssl rand -hex 24)}"
WG_PORT="${WG_PORT:-51820}"
AGENT_PORT="${AGENT_PORT:-4000}"
WAN_IF=$(ip -o -4 route show to default | awk '{print $5}' | head -n1)
PUBLIC_IP=$(curl -4 -s https://ifconfig.me)

echo "==> Installing WireGuard, Node.js, and UFW..."
apt-get update -y
apt-get install -y wireguard wireguard-tools iptables ufw curl nodejs npm

echo "==> Enabling IPv4 forwarding..."
echo "net.ipv4.ip_forward=1" > /etc/sysctl.d/99-nebulavpn.conf
sysctl --system

echo "==> Generating Server WireGuard Keys..."
mkdir -p /etc/wireguard
chmod 700 /etc/wireguard
if [ ! -f /etc/wireguard/server_private.key ]; then
  wg genkey | tee /etc/wireguard/server_private.key | wg pubkey > /etc/wireguard/server_public.key
  chmod 600 /etc/wireguard/server_private.key
fi
SERVER_PRIV=$(cat /etc/wireguard/server_private.key)
SERVER_PUB=$(cat /etc/wireguard/server_public.key)

cat << WGCONF > /etc/wireguard/wg0.conf
[Interface]
Address = 10.8.0.1/24
ListenPort = ${WG_PORT}
PrivateKey = ${SERVER_PRIV}
SaveConfig = true
PostUp = iptables -A FORWARD -i wg0 -j ACCEPT; iptables -t nat -A POSTROUTING -o ${WAN_IF} -j MASQUERADE
PostDown = iptables -D FORWARD -i wg0 -j ACCEPT; iptables -t nat -D POSTROUTING -o ${WAN_IF} -j MASQUERADE
WGCONF

systemctl enable wg-quick@wg0
systemctl restart wg-quick@wg0

echo "==> Setting up NebulaVPN Node Provisioning Agent..."
mkdir -p /opt/nebulavpn-agent
cat << 'AGENTJS' > /opt/nebulavpn-agent/server.js
const http = require("http");
const { execFileSync } = require("child_process");

const SECRET = process.env.AGENT_SECRET || "";
const PORT = Number(process.env.AGENT_PORT || 4000);

function json(res, code, data) {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

function validKey(k) {
  return typeof k === "string" && /^[A-Za-z0-9+/]{42,44}=$/.test(k);
}

function validIp(ip) {
  return typeof ip === "string" && /^10\.8\.0\.\d{1,3}\/32$/.test(ip);
}

const server = http.createServer((req, res) => {
  if (req.headers["x-agent-secret"] !== SECRET) {
    return json(res, 401, { error: "Unauthorized" });
  }

  if (req.method === "GET" && req.url === "/health") {
    return json(res, 200, { ok: true, interface: "wg0" });
  }

  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    try {
      const payload = body ? JSON.parse(body) : {};
      if (req.method === "POST" && req.url === "/peers") {
        const { publicKey, assignedIp } = payload;
        if (!validKey(publicKey) || !validIp(assignedIp)) {
          return json(res, 400, { error: "Invalid publicKey or assignedIp" });
        }
        execFileSync("wg", ["set", "wg0", "peer", publicKey, "allowed-ips", assignedIp]);
        execFileSync("wg-quick", ["save", "wg0"]);
        return json(res, 200, { ok: true, publicKey, assignedIp });
      }

      if (req.method === "DELETE" && req.url === "/peers") {
        const { publicKey } = payload;
        if (!validKey(publicKey)) {
          return json(res, 400, { error: "Invalid publicKey" });
        }
        execFileSync("wg", ["set", "wg0", "peer", publicKey, "remove"]);
        execFileSync("wg-quick", ["save", "wg0"]);
        return json(res, 200, { ok: true, removed: publicKey });
      }

      return json(res, 404, { error: "Not found" });
    } catch (err) {
      return json(res, 500, { error: err.message || "wg command failed" });
    }
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`NebulaVPN Agent listening on port ${PORT}`);
});
AGENTJS

cat << SERVICE > /etc/systemd/system/nebulavpn-agent.service
[Unit]
Description=NebulaVPN WireGuard Provisioning Agent
After=network.target wg-quick@wg0.service

[Service]
Type=simple
Environment=AGENT_SECRET=${AGENT_SECRET}
Environment=AGENT_PORT=${AGENT_PORT}
ExecStart=/usr/bin/node /opt/nebulavpn-agent/server.js
Restart=always

[Install]
WantedBy=multi-user.target
SERVICE

ufw allow 22/tcp
ufw allow ${WG_PORT}/udp
ufw allow ${AGENT_PORT}/tcp
ufw --force enable

systemctl daemon-reload
systemctl enable nebulavpn-agent
systemctl restart nebulavpn-agent

echo ""
echo "========================================================"
echo " NebulaVPN VPS Node Ready!"
echo " Endpoint:          ${PUBLIC_IP}:${WG_PORT}"
echo " Server Public Key: ${SERVER_PUB}"
echo " Agent URL:         http://${PUBLIC_IP}:${AGENT_PORT}"
echo " AGENT_SECRET:      ${AGENT_SECRET}"
echo "========================================================"
