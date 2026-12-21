"use client";

import { Activity, RefreshCw, Server, Wifi, WifiOff } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, type PublicNode } from "@/lib/api-client";
import { flagEmoji, relativeTime } from "@/lib/format";

/** Measures round-trip time from this browser to a node's public /healthz endpoint. */
async function measurePing(url: string): Promise<number | null> {
  try {
    await fetch(url, { cache: "no-store", mode: "cors" }); // warm-up: DNS + TLS handshake
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      const res = await fetch(url, { cache: "no-store", mode: "cors", signal: AbortSignal.timeout(4000) });
      if (!res.ok) return null;
      best = Math.min(best, performance.now() - t0);
    }
    return Math.round(best);
  } catch {
    return null;
  }
}

function pingTone(ms: number | null | undefined) {
  if (ms == null) return "text-slate-500";
  if (ms < 80) return "text-emerald-400";
  if (ms < 180) return "text-amber-300";
  return "text-rose-400";
}

export function useNodes() {
  const [nodes, setNodes] = useState<PublicNode[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pings, setPings] = useState<Record<string, number | null>>({});

  const refresh = useCallback(async () => {
    try {
      const { nodes } = await api<{ nodes: PublicNode[] }>("/api/nodes");
      setNodes(nodes);
      setError(null);
      const results = await Promise.all(nodes.map(async (n) => [n.id, await measurePing(n.pingUrl)] as const));
      setPings(Object.fromEntries(results));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load servers");
    }
  }, []);

  useEffect(() => {
    const first = window.setTimeout(refresh, 0);
    const id = window.setInterval(refresh, 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [refresh]);

  return { nodes, error, pings, refresh };
}

export default function NodeStatus({ nodes, error, pings, refresh }: ReturnType<typeof useNodes>) {
  const [spinning, setSpinning] = useState(false);
  const onRefresh = async () => {
    setSpinning(true);
    await refresh();
    setSpinning(false);
  };

  return (
    <section aria-labelledby="servers-heading" className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 id="servers-heading" className="flex items-center gap-2 text-lg font-bold text-white">
          <Activity className="h-5 w-5 text-cyan-400" aria-hidden /> Live server status
        </h2>
        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-800 hover:text-white"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${spinning ? "animate-spin" : ""}`} aria-hidden /> Refresh
        </button>
      </div>
      {error && <p className="rounded-xl border border-rose-500/30 bg-rose-950/30 p-3 text-xs text-rose-300">{error}</p>}
      {nodes === null && !error && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-2xl border border-slate-800 bg-slate-900/60" />
          ))}
        </div>
      )}
      {nodes?.length === 0 && (
        <p className="rounded-2xl border border-dashed border-slate-700 p-6 text-center text-sm text-slate-400">
          No servers are registered yet. Run <code className="text-cyan-300">scripts/setup-free-node.sh</code> on a free VPS to add one.
        </p>
      )}
      {nodes && nodes.length > 0 && (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {nodes.map((n) => {
            const ping = pings[n.id];
            return (
              <li key={n.id} className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-white">
                      <span aria-hidden>{flagEmoji(n.countryCode)}</span> {n.name}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-400">{[n.city, n.countryCode].filter(Boolean).join(", ") || "—"}</p>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                      n.online ? "bg-emerald-500/15 text-emerald-300" : n.online === false ? "bg-rose-500/15 text-rose-300" : "bg-slate-700/50 text-slate-300"
                    }`}
                  >
                    {n.online ? <Wifi className="h-3 w-3" aria-hidden /> : <WifiOff className="h-3 w-3" aria-hidden />}
                    {n.online ? "Online" : n.online === false ? "Offline" : "Unknown"}
                  </span>
                </div>
                <dl className="mt-3 grid grid-cols-3 gap-2 text-[11px]">
                  <div>
                    <dt className="text-slate-500">Your ping</dt>
                    <dd className={`font-mono font-semibold ${pingTone(ping)}`}>{ping == null ? (ping === null ? "—" : "…") : `${ping} ms`}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Load</dt>
                    <dd className="font-mono text-slate-300">{n.load ?? "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Checked</dt>
                    <dd className="text-slate-300">{relativeTime(n.checkedAt)}</dd>
                  </div>
                </dl>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {n.protocols.map((p) => (
                    <span key={p} className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                      <Server className="h-3 w-3 text-cyan-400" aria-hidden /> {p === "wireguard" ? "WireGuard" : "VLESS + Reality"}
                    </span>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
