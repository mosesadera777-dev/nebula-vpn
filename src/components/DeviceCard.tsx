"use client";

import { TriangleAlert, ChevronDown, Download, KeyRound, QrCode, Trash2 } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useState } from "react";
import type { DeviceView } from "@/lib/api-client";
import { formatBytes } from "@/lib/format";
import { buildWireGuardConfig, configFileName } from "@/lib/wireguard";
import CopyButton from "./CopyButton";

function UsageBar({ device }: { device: DeviceView }) {
  const used = device.usage?.usedBytes ?? 0;
  const quota = device.usage?.quotaBytes ?? device.quotaBytes;
  const pct = quota > 0 ? Math.min(100, (used / quota) * 100) : 0;
  const tone = device.usage?.suspended ? "bg-rose-500" : pct > 85 ? "bg-amber-400" : "bg-cyan-400";
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-[11px] text-slate-400">
        <span>
          {device.usage
            ? `${formatBytes(used)} ${quota > 0 ? `of ${formatBytes(quota)} used this month` : "used this month · no cap"}`
            : `Usage appears within a minute${quota > 0 ? ` · ${formatBytes(quota)}/month allowance` : ""}`}
        </span>
        {device.usage?.suspended && <span className="font-semibold text-rose-300">Paused until next month</span>}
      </div>
      {quota > 0 && (
        <div className="h-1.5 overflow-hidden rounded-full bg-slate-800" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
          <div className={`h-full rounded-full ${tone}`} style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}

export default function DeviceCard({
  device,
  privateKey,
  initiallyOpen,
  onRevoke,
}: {
  device: DeviceView;
  privateKey?: string;
  initiallyOpen?: boolean;
  onRevoke: (id: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(Boolean(initiallyOpen));
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const wg = device.wireguard;
  const config =
    wg && privateKey
      ? buildWireGuardConfig({
          deviceName: device.name,
          privateKey,
          address: wg.address,
          serverPublicKey: wg.serverPublicKey,
          endpointHost: wg.endpointHost,
          endpointPort: wg.endpointPort,
          nodeLabel: device.nodeName,
        })
      : null;
  const shareText = device.protocol === "vless" ? device.vless?.link ?? null : config;

  const download = () => {
    if (!config) return;
    const url = URL.createObjectURL(new Blob([config], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = configFileName(device.name);
    a.click();
    URL.revokeObjectURL(url);
  };

  const revoke = async () => {
    setBusy(true);
    try {
      await onRevoke(device.id);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <article className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-base font-bold text-white">{device.name}</h3>
            <span
              className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                device.protocol === "wireguard" ? "bg-cyan-500/15 text-cyan-300" : "bg-violet-500/15 text-violet-300"
              }`}
            >
              {device.protocol === "wireguard" ? "WireGuard" : "VLESS + Reality"}
            </span>
            <span className="rounded-md bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">{device.nodeName}</span>
            {wg && <span className="rounded-md bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">{wg.address}</span>}
          </div>
          {wg && (
            <p className="flex items-center gap-1.5 break-all font-mono text-[11px] text-slate-500">
              <KeyRound className="h-3.5 w-3.5 shrink-0" aria-hidden /> {wg.publicKey}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {shareText && (
            <>
              <CopyButton text={shareText} label={device.protocol === "vless" ? "Copy link" : "Copy config"} />
              <button
                type="button"
                onClick={() => setOpen(!open)}
                aria-expanded={open}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700"
              >
                <QrCode className="h-3.5 w-3.5 text-cyan-400" aria-hidden /> QR
                <ChevronDown className={`h-3.5 w-3.5 transition ${open ? "rotate-180" : ""}`} aria-hidden />
              </button>
            </>
          )}
          {config && (
            <button
              type="button"
              onClick={download}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
            >
              <Download className="h-3.5 w-3.5" aria-hidden /> .conf
            </button>
          )}
          {confirming ? (
            <span className="inline-flex items-center gap-1">
              <button
                type="button"
                disabled={busy}
                onClick={revoke}
                className="rounded-lg bg-rose-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-400 disabled:opacity-50"
              >
                {busy ? "Revoking…" : "Revoke"}
              </button>
              <button type="button" onClick={() => setConfirming(false)} className="rounded-lg px-2 py-1.5 text-xs text-slate-400 hover:text-white">
                Cancel
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              aria-label={`Revoke ${device.name}`}
              className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-400 hover:bg-rose-500/20"
            >
              <Trash2 className="h-4 w-4" aria-hidden />
            </button>
          )}
        </div>
      </div>

      <div className="mt-4">
        <UsageBar device={device} />
      </div>

      {device.protocol === "wireguard" && !privateKey && (
        <p className="mt-4 flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-950/20 p-3 text-xs text-amber-200">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          This device&apos;s private key was created in another browser and never leaves it, so the config can&apos;t be shown here. Use the
          original browser, or revoke this device and create a new one.
        </p>
      )}

      {open && shareText && (
        <div className="mt-4 grid gap-4 border-t border-slate-800 pt-4 sm:grid-cols-[200px_1fr]">
          <figure className="flex flex-col items-center justify-center rounded-xl bg-white p-3">
            <QRCodeSVG value={shareText} size={176} level="M" marginSize={1} title={`${device.name} QR code`} />
            <figcaption className="mt-2 text-center text-[10px] font-semibold text-slate-700">
              {device.protocol === "wireguard" ? "Scan in the WireGuard app" : "Scan in v2rayNG · Streisand · Hiddify"}
            </figcaption>
          </figure>
          <div className="min-w-0 rounded-xl border border-slate-800 bg-slate-950 p-3.5">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-300">{device.protocol === "wireguard" ? "WireGuard config" : "VLESS share link"}</span>
              <CopyButton text={shareText} />
            </div>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-emerald-300">{shareText}</pre>
            {device.protocol === "wireguard" && (
              <p className="mt-2 text-[11px] text-slate-500">Your private key is stored only in this browser. Keep the downloaded file private.</p>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
