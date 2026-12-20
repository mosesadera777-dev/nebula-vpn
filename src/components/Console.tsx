"use client";

import { LogOut, Plus, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { api, type DeviceView, type SessionInfo } from "@/lib/api-client";
import { formatBytes } from "@/lib/format";
import { keyStore } from "@/lib/key-store";
import { generateWireGuardKeypair } from "@/lib/wireguard";
import AuthCard from "./AuthCard";
import DeviceCard from "./DeviceCard";
import NodeStatus, { useNodes } from "./NodeStatus";

type Protocol = "wireguard" | "vless";

export default function Console({ turnstileSiteKey }: { turnstileSiteKey?: string }) {
  const nodesState = useNodes();
  const nodes = nodesState.nodes ?? [];
  const keys = useSyncExternalStore(keyStore.subscribe, keyStore.getSnapshot, keyStore.getServerSnapshot);

  const [session, setSession] = useState<SessionInfo | null>(null);
  const [devices, setDevices] = useState<DeviceView[]>([]);
  const [loadError, setLoadError] = useState("");
  const [justCreated, setJustCreated] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [nodeId, setNodeId] = useState("");
  const [protocol, setProtocol] = useState<Protocol>("wireguard");
  const [formError, setFormError] = useState("");
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      const s = await api<SessionInfo>("/api/session");
      setSession(s);
      if (s.user) setDevices((await api<{ devices: DeviceView[] }>("/api/devices")).devices);
      else setDevices([]);
      setLoadError("");
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Could not reach the server");
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(load, 0);
    return () => window.clearTimeout(t);
  }, [load]);

  const selectedNode = nodes.find((n) => n.id === nodeId) ?? nodes.find((n) => n.online) ?? nodes[0];
  const effectiveProtocol: Protocol = selectedNode && !selectedNode.protocols.includes(protocol) ? "wireguard" : protocol;

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedNode) return;
    setFormError("");
    setCreating(true);
    try {
      const keypair = effectiveProtocol === "wireguard" ? generateWireGuardKeypair() : null;
      const { device } = await api<{ device: DeviceView }>("/api/devices", {
        method: "POST",
        json: { name, nodeId: selectedNode.id, protocol: effectiveProtocol, publicKey: keypair?.publicKey },
      });
      if (keypair) keyStore.save(device.id, keypair.privateKey);
      setDevices((d) => [device, ...d]);
      setJustCreated(device.id);
      setName("");
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not create the device");
    } finally {
      setCreating(false);
    }
  };

  const revoke = async (id: string) => {
    try {
      await api(`/api/devices/${id}`, { method: "DELETE" });
      keyStore.forget(id);
      setDevices((d) => d.filter((x) => x.id !== id));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not revoke the device");
    }
  };

  const logout = async (everywhere = false) => {
    await api("/api/auth/logout", { method: "POST", json: { everywhere } }).catch(() => {});
    setSession((s) => (s ? { ...s, user: null } : s));
    setDevices([]);
  };

  const maxDevices = session?.limits.maxDevices ?? 0;
  const atLimit = devices.length >= maxDevices;

  return (
    <div className="space-y-10">
      <NodeStatus {...nodesState} />

      <section id="console" aria-labelledby="console-heading" className="scroll-mt-24 space-y-4">
        <h2 id="console-heading" className="text-2xl font-extrabold text-white">
          Your devices
        </h2>
        {loadError && <p className="rounded-xl border border-rose-500/30 bg-rose-950/30 p-3 text-xs text-rose-300">{loadError}</p>}
        {session === null && !loadError && <div className="mx-auto h-72 max-w-md animate-pulse rounded-2xl border border-slate-800 bg-slate-900/60" />}
        {session && !session.user && <AuthCard onSignedIn={load} turnstileSiteKey={turnstileSiteKey} />}

        {session?.user && (
          <div className="space-y-5">
            <div className="flex flex-col justify-between gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-950/20 p-4 sm:flex-row sm:items-center">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
                  <ShieldCheck className="h-5 w-5" aria-hidden />
                </div>
                <div>
                  <p className="text-sm font-bold text-white">Free plan · forever</p>
                  <p className="text-xs text-slate-400">
                    {session.user.email} · {devices.length} of {maxDevices} devices ·{" "}
                    {session.limits.deviceQuotaBytes > 0 ? `${formatBytes(session.limits.deviceQuotaBytes)}/device/month fair use` : "unmetered"}
                  </p>
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => logout(true)}
                  className="rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-400 hover:bg-slate-800 hover:text-white"
                  title="Sign out of every browser"
                >
                  Sign out everywhere
                </button>
                <button
                  type="button"
                  onClick={() => logout(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:text-white"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden /> Sign out
                </button>
              </div>
            </div>

            <form onSubmit={create} className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
              <h3 className="flex items-center gap-2 text-base font-bold text-white">
                <Plus className="h-4 w-4 text-cyan-400" aria-hidden /> Add a device
              </h3>
              <div className="grid gap-3 md:grid-cols-[1fr_1fr_auto]">
                <label className="space-y-1">
                  <span className="text-xs font-medium text-slate-300">Device name</span>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={40}
                    required
                    placeholder="e.g. Pixel 9, MacBook"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-xs font-medium text-slate-300">Server</span>
                  <select
                    value={selectedNode?.id ?? ""}
                    onChange={(e) => setNodeId(e.target.value)}
                    disabled={nodes.length === 0}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white focus:border-cyan-400 focus:outline-none"
                  >
                    {nodes.length === 0 && <option value="">No servers available</option>}
                    {nodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name}
                        {n.city ? ` — ${n.city}` : ""}
                        {n.online === false ? " (offline)" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <fieldset className="space-y-1">
                  <legend className="text-xs font-medium text-slate-300">Protocol</legend>
                  <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-950 p-1">
                    {(["wireguard", "vless"] as const).map((p) => {
                      const supported = !selectedNode || selectedNode.protocols.includes(p);
                      return (
                        <button
                          key={p}
                          type="button"
                          disabled={!supported}
                          onClick={() => setProtocol(p)}
                          aria-pressed={effectiveProtocol === p}
                          className={`whitespace-nowrap rounded-lg px-3 py-2 text-xs font-bold transition disabled:opacity-30 ${
                            effectiveProtocol === p ? "bg-cyan-500 text-slate-950" : "text-slate-400 hover:text-white"
                          }`}
                        >
                          {p === "wireguard" ? "WireGuard" : "VLESS+Reality"}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
              </div>
              <p className="text-[11px] text-slate-500">
                {effectiveProtocol === "wireguard"
                  ? "Fastest option. Your private key is generated in this browser and never sent to us."
                  : "Looks like normal HTTPS on port 443 — use it on hotel/school/office Wi-Fi or networks that block VPNs."}
              </p>
              {formError && (
                <p role="alert" className="text-xs font-medium text-rose-400">
                  {formError}
                </p>
              )}
              <button
                type="submit"
                disabled={creating || !name.trim() || !selectedNode || atLimit}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-cyan-500 px-5 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-40"
              >
                <Plus className="h-4 w-4" aria-hidden />
                {creating ? "Creating…" : atLimit ? `Device limit reached (${maxDevices})` : "Create device"}
              </button>
            </form>

            {devices.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-400">
                No devices yet. Add your phone or laptop above — it takes about five seconds.
              </p>
            ) : (
              <div className="space-y-3">
                {devices.map((d) => (
                  <DeviceCard key={d.id} device={d} privateKey={keys[d.id]} initiallyOpen={d.id === justCreated} onRevoke={revoke} />
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
