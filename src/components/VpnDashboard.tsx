"use client";
import React, { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { ShieldCheck, Download, QrCode, Plus, Trash2, KeyRound, Server, Check, Copy, LogOut, UserPlus, LogIn } from "lucide-react";
import { DEMO_NODES, VpnNode, generateWireGuardKeypair } from "@/lib/wireguard";

const h = React.createElement;

interface SavedPeer {
  id: string;
  deviceName: string;
  publicKey: string;
  assignedIp: string;
  nodeId: string;
}

interface Subscription {
  plan_id: string;
  max_devices: number;
  status: string;
  expires_at: string;
}

export default function VpnDashboard() {
  const [nodes, setNodes] = useState<VpnNode[]>(DEMO_NODES);
  const [selectedNode, setSelectedNode] = useState<VpnNode>(DEMO_NODES[1]);
  const [user, setUser] = useState<{ userId: string; email: string } | null>(null);
  const [sub, setSub] = useState<Subscription | null>(null);
  const [peers, setPeers] = useState<SavedPeer[]>([]);
  const [localConfigs, setLocalConfigs] = useState<Record<string, string>>({});
  const [authMode, setAuthMode] = useState<"signup" | "login">("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [loading, setLoading] = useState(false);
  const [deviceName, setDeviceName] = useState("iPhone 15 Pro");
  const [peerError, setPeerError] = useState("");
  const [activeQrId, setActiveQrId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadState = async () => {
    try {
      const [authRes, peersRes] = await Promise.all([fetch("/api/auth"), fetch("/api/peers")]);
      const authData = await authRes.json();
      const peersData = await peersRes.json();
      setUser(authData.user || null);
      setSub(authData.subscription || null);
      if (Array.isArray(peersData.nodes) && peersData.nodes.length > 0) {
        setNodes(peersData.nodes);
        setSelectedNode(peersData.nodes[0]);
      }
      setPeers(peersData.peers || []);
    } catch {}
  };

  useEffect(() => {
    try { setLocalConfigs(JSON.parse(localStorage.getItem("nebula_local_configs") || "{}")); } catch {}
    loadState();
  }, []);

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError("");
    setLoading(true);
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: authMode, email, password }),
      });
      const data = await res.json();
      if (!res.ok) setAuthError(data.error || "Authentication failed");
      else { setEmail(""); setPassword(""); await loadState(); }
    } catch { setAuthError("Network error"); }
    finally { setLoading(false); }
  };

  const handleLogout = async () => {
    await fetch("/api/auth", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "logout" }) });
    setUser(null); setSub(null); setPeers([]);
  };

  const handleCreatePeer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deviceName.trim()) return;
    setPeerError(""); setLoading(true);
    try {
      const { privateKey, publicKey } = generateWireGuardKeypair();
      const res = await fetch("/api/peers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceName: deviceName.trim(), publicKey, nodeId: selectedNode.id }),
      });
      const data = await res.json();
      if (!res.ok) { setPeerError(data.error || "Could not create tunnel"); return; }
      const peer: SavedPeer = data.peer;
      const cfg = [
        "[Interface]",
        `# Device: ${peer.deviceName}`,
        `PrivateKey = ${privateKey}`,
        `Address = ${peer.assignedIp}`,
        "DNS = 1.1.1.1, 9.9.9.9",
        "",
        "[Peer]",
        `# Node: ${selectedNode.city}, ${selectedNode.country} (${selectedNode.protocol})`,
        `PublicKey = ${selectedNode.serverPublicKey}`,
        `Endpoint = ${selectedNode.endpoint}`,
        "AllowedIPs = 0.0.0.0/0, ::/0",
        "PersistentKeepalive = 25",
      ].join("\n");
      const updated = { ...localConfigs, [peer.id]: cfg };
      setLocalConfigs(updated);
      try { localStorage.setItem("nebula_local_configs", JSON.stringify(updated)); } catch {}
      setPeers([peer, ...peers]);
      setActiveQrId(peer.id);
      setDeviceName("");
    } catch { setPeerError("Failed to register device"); }
    finally { setLoading(false); }
  };

  const handleDeletePeer = async (id: string) => {
    await fetch(`/api/peers?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    setPeers((prev) => prev.filter((p) => p.id !== id));
    if (activeQrId === id) setActiveQrId(null);
  };

  const handleDownload = (peer: SavedPeer, cfg: string) => {
    const blob = new Blob([cfg], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `nebulavpn-${peer.nodeId}-${peer.deviceName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.conf`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopy = async (cfg: string, id: string) => {
    await navigator.clipboard.writeText(cfg);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };
  if (!user) {
    return h("div", { className: "mx-auto max-w-md rounded-2xl border border-slate-800 bg-slate-900/80 p-6 space-y-5" },
      h("div", { className: "text-center space-y-1.5" },
        h("h3", { className: "text-lg font-bold text-white" }, authMode === "signup" ? "Create Account & Start 24h Free Trial" : "Sign In to NebulaVPN"),
        h("p", { className: "text-xs text-slate-400" }, "Stored securely in Neon PostgreSQL · Instant WireGuard provisioning")
      ),
      h("div", { className: "grid grid-cols-2 gap-2 rounded-xl bg-slate-950 p-1" },
        h("button", { type: "button", onClick: () => setAuthMode("signup"), className: `rounded-lg py-2 text-xs font-bold ${authMode === "signup" ? "bg-cyan-500 text-slate-950" : "text-slate-400 hover:text-white"}` }, "Sign Up (Free 24h)"),
        h("button", { type: "button", onClick: () => setAuthMode("login"), className: `rounded-lg py-2 text-xs font-bold ${authMode === "login" ? "bg-cyan-500 text-slate-950" : "text-slate-400 hover:text-white"}` }, "Log In")
      ),
      h("form", { onSubmit: handleAuth, className: "space-y-3" },
        h("input", { type: "email", required: true, value: email, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setEmail(e.target.value), placeholder: "you@example.com", className: "w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none" }),
        h("input", { type: "password", required: true, minLength: 6, value: password, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setPassword(e.target.value), placeholder: "Password (min 6 characters)", className: "w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none" }),
        authError && h("p", { className: "text-xs font-medium text-rose-400" }, authError),
        h("button", { type: "submit", disabled: loading, className: "inline-flex w-full items-center justify-center gap-2 rounded-xl bg-cyan-500 py-2.5 text-sm font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-50" },
          h(authMode === "signup" ? UserPlus : LogIn, { className: "h-4 w-4" }),
          loading ? "Please wait..." : authMode === "signup" ? "Activate 24h Free Trial" : "Sign In"
        )
      )
    );
  }

  const maxDevices = sub?.max_devices ?? 1;
  const expiresLabel = sub?.expires_at ? new Date(sub.expires_at).toLocaleString() : "Active";

  return h("div", { className: "space-y-6" },
    h("div", { className: "flex flex-col justify-between gap-4 rounded-2xl border border-emerald-500/30 bg-emerald-950/20 p-5 sm:flex-row sm:items-center" },
      h("div", { className: "flex items-center gap-3.5" },
        h("div", { className: "flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400" }, h(ShieldCheck, { className: "h-6 w-6" })),
        h("div", null,
          h("div", { className: "flex flex-wrap items-center gap-2" },
            h("span", { className: "text-sm font-bold text-white" }, sub?.plan_id === "trial_24h" ? "24-Hour Free Trial" : `${sub?.plan_id || "Active"} Plan`),
            h("span", { className: "rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300" }, `Expires: ${expiresLabel}`)
          ),
          h("p", { className: "mt-0.5 text-xs text-slate-400" }, `${user.email} · ${peers.length} of ${maxDevices} devices used`)
        )
      ),
      h("button", { type: "button", onClick: handleLogout, className: "inline-flex items-center gap-1.5 self-start rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-300 hover:text-white sm:self-auto" }, h(LogOut, { className: "h-3.5 w-3.5" }), "Sign Out")
    ),
    h("form", { onSubmit: handleCreatePeer, className: "rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4" },
      h("div", { className: "flex items-center justify-between" },
        h("h2", { className: "flex items-center gap-2 text-base font-bold text-white" }, h(Server, { className: "h-4 w-4 text-cyan-400" }), "Provision New VPN Device"),
        h("span", { className: "text-xs text-slate-400" }, "Saved to Neon PostgreSQL")
      ),
      h("div", { className: "grid gap-3 sm:grid-cols-3" },
        nodes.map((node) => h("button", {
          key: node.id, type: "button", onClick: () => setSelectedNode(node),
          className: `flex items-center justify-between rounded-xl border p-3.5 text-left transition-all ${selectedNode.id === node.id ? "border-cyan-400 bg-cyan-500/10 text-white" : "border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700"}`,
        },
          h("div", null, h("div", { className: "text-sm font-semibold" }, `${node.flag} ${node.city}`), h("div", { className: "mt-0.5 text-[11px] text-slate-400" }, `${node.country} · ${node.protocol}`)),
          h("span", { className: "rounded-lg bg-slate-900 px-2 py-1 font-mono text-[11px] text-emerald-400" }, `${node.latencyMs}ms`)
        ))
      ),
      peerError && h("p", { className: "text-xs font-medium text-rose-400" }, peerError),
      h("div", { className: "flex flex-col gap-3 sm:flex-row" },
        h("input", { type: "text", value: deviceName, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setDeviceName(e.target.value), placeholder: "Device name (e.g., iPhone, MacBook)", className: "flex-1 rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none" }),
        h("button", { type: "submit", disabled: loading || !deviceName.trim() || peers.length >= maxDevices, className: "inline-flex items-center justify-center gap-2 rounded-xl bg-cyan-500 px-5 py-2.5 text-sm font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-40" }, h(Plus, { className: "h-4 w-4" }), "Create & Save Tunnel")
      )
    ),
    peers.length === 0
      ? h("p", { className: "rounded-2xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-400" }, "No devices provisioned yet. Create your first WireGuard device above!")
      : h("div", { className: "space-y-3" },
          peers.map((p) => {
            const node = nodes.find((n) => n.id === p.nodeId) || nodes[0];
            const cfg = localConfigs[p.id] || `[Interface]\n# Private key stored only on original browser\nAddress = ${p.assignedIp}\nDNS = 1.1.1.1\n\n[Peer]\nPublicKey = ${node.serverPublicKey}\nEndpoint = ${node.endpoint}\nAllowedIPs = 0.0.0.0/0`;
            return h("div", { key: p.id, className: "rounded-2xl border border-slate-800 bg-slate-900/70 p-5" },
              h("div", { className: "flex flex-col justify-between gap-4 sm:flex-row sm:items-center" },
                h("div", null,
                  h("div", { className: "flex flex-wrap items-center gap-2" },
                    h("span", { className: "text-base font-bold text-white" }, `${node.flag} ${p.deviceName}`),
                    h("span", { className: "rounded-md bg-slate-800 px-2 py-0.5 font-mono text-xs text-cyan-300" }, p.assignedIp),
                    h("span", { className: "rounded-md bg-indigo-500/15 px-2 py-0.5 text-[11px] font-medium text-indigo-300" }, `${node.city} (${node.protocol})`)
                  ),
                  h("p", { className: "mt-1.5 flex items-center gap-1.5 font-mono text-[11px] text-slate-400 break-all" }, h(KeyRound, { className: "h-3.5 w-3.5 shrink-0 text-slate-500" }), `Public Key: ${p.publicKey}`)
                ),
                h("div", { className: "flex flex-wrap items-center gap-2" },
                  h("button", { type: "button", onClick: () => setActiveQrId(activeQrId === p.id ? null : p.id), className: "inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-700" }, h(QrCode, { className: "h-3.5 w-3.5 text-cyan-400" }), activeQrId === p.id ? "Hide QR" : "Mobile QR"),
                  h("button", { type: "button", onClick: () => handleDownload(p, cfg), className: "inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400" }, h(Download, { className: "h-3.5 w-3.5" }), "Download .conf"),
                  h("button", { type: "button", onClick: () => handleDeletePeer(p.id), "aria-label": "Revoke", className: "rounded-xl border border-rose-500/30 bg-rose-500/10 p-2 text-rose-400 hover:bg-rose-500/20" }, h(Trash2, { className: "h-4 w-4" }))
                )
              ),
              activeQrId === p.id && h("div", { className: "mt-4 grid gap-4 border-t border-slate-800 pt-4 sm:grid-cols-[180px_1fr]" },
                h("div", { className: "flex flex-col items-center justify-center rounded-xl bg-white p-3" },
                  h(QRCodeSVG, { value: cfg, size: 148 }),
                  h("span", { className: "mt-1.5 text-[10px] font-semibold text-slate-800" }, "Scan in WireGuard / Amnezia")
                ),
                h("div", { className: "flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950 p-3.5" },
                  h("div", { className: "flex items-center justify-between" },
                    h("span", { className: "text-xs font-semibold text-slate-300" }, "Client Configuration (.conf)"),
                    h("button", { type: "button", onClick: () => handleCopy(cfg, p.id), className: "inline-flex items-center gap-1 text-xs font-medium text-cyan-400 hover:text-cyan-300" }, h(copiedId === p.id ? Check : Copy, { className: "h-3.5 w-3.5" }), copiedId === p.id ? "Copied" : "Copy")
                  ),
                  h("pre", { className: "mt-2 overflow-x-auto font-mono text-[11px] leading-relaxed text-emerald-300" }, cfg)
                )
              )
            );
          })
        )
  );
}
