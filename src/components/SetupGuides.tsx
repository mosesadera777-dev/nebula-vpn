"use client";

import { Apple, Laptop, Monitor, Smartphone, Terminal } from "lucide-react";
import { useState } from "react";

type Platform = "android" | "ios" | "windows" | "macos" | "linux";

interface Guide {
  label: string;
  icon: typeof Smartphone;
  wireguard: string[];
  vless: string[];
}

const GUIDES: Record<Platform, Guide> = {
  android: {
    label: "Android",
    icon: Smartphone,
    wireguard: [
      "Install the free WireGuard app from Google Play or F-Droid.",
      "Tap + → Scan from QR code, then scan the QR shown on your device card.",
      "Name the tunnel and toggle it on. Allow the VPN permission prompt.",
    ],
    vless: [
      "Install v2rayNG (Google Play or GitHub) or Hiddify.",
      "Tap + → Import config from QR code (or copy the link and choose Import from clipboard).",
      "Select the profile and tap the ▶ button at the bottom.",
    ],
  },
  ios: {
    label: "iPhone / iPad",
    icon: Apple,
    wireguard: [
      "Install WireGuard from the App Store.",
      "Tap Add a tunnel → Create from QR code and scan your device QR.",
      "Allow adding VPN configurations, then switch the tunnel on.",
    ],
    vless: [
      "Install Streisand, V2Box or Hiddify (all free on the App Store).",
      "Tap + → Scan QR code, or copy the vless:// link and import from clipboard.",
      "Select the server and connect. Approve the VPN profile when asked.",
    ],
  },
  windows: {
    label: "Windows",
    icon: Monitor,
    wireguard: [
      "Download WireGuard for Windows from wireguard.com/install.",
      "Click Import tunnel(s) from file and pick the downloaded .conf.",
      "Click Activate.",
    ],
    vless: [
      "Install Hiddify or v2rayN (free, open source, GitHub releases).",
      "Copy your vless:// link, then use Add profile → From clipboard.",
      "Connect (in v2rayN enable System proxy or TUN mode).",
    ],
  },
  macos: {
    label: "macOS",
    icon: Laptop,
    wireguard: [
      "Install WireGuard from the Mac App Store.",
      "Click Import tunnel(s) from file and choose the .conf you downloaded.",
      "Allow the VPN configuration and click Activate.",
    ],
    vless: [
      "Install Hiddify or FoXray / V2Box (free).",
      "Copy your vless:// link and import it from the clipboard.",
      "Connect and approve the network extension prompt.",
    ],
  },
  linux: {
    label: "Linux",
    icon: Terminal,
    wireguard: [
      "sudo apt install wireguard (or your distro's equivalent).",
      "sudo install -m 600 nb-device.conf /etc/wireguard/nebula.conf",
      "sudo wg-quick up nebula  (and `sudo systemctl enable wg-quick@nebula` to start at boot).",
    ],
    vless: [
      "Install Hiddify, NekoRay/Throne, or run Xray-core / sing-box directly.",
      "Import the vless:// link from the clipboard.",
      "Start the profile in TUN mode to route all traffic.",
    ],
  },
};

export default function SetupGuides() {
  const [platform, setPlatform] = useState<Platform>("android");
  const guide = GUIDES[platform];

  return (
    <section id="guides" aria-labelledby="guides-heading" className="scroll-mt-24 space-y-5">
      <div className="text-center">
        <h2 id="guides-heading" className="text-2xl font-extrabold text-white">
          Connect in under a minute
        </h2>
        <p className="mt-1 text-sm text-slate-400">Every app below is free and open source or free on the official store.</p>
      </div>
      <div role="tablist" aria-label="Platform" className="flex flex-wrap justify-center gap-2">
        {(Object.keys(GUIDES) as Platform[]).map((p) => {
          const Icon = GUIDES[p].icon;
          return (
            <button
              key={p}
              type="button"
              role="tab"
              aria-selected={platform === p}
              onClick={() => setPlatform(p)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition ${
                platform === p ? "bg-cyan-500 text-slate-950" : "border border-slate-800 bg-slate-900 text-slate-300 hover:text-white"
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden /> {GUIDES[p].label}
            </button>
          );
        })}
      </div>
      <div className="grid gap-4 md:grid-cols-2" role="tabpanel">
        {([
          ["WireGuard", "Fastest. Use by default.", guide.wireguard],
          ["VLESS + Reality", "Use when WireGuard is blocked.", guide.vless],
        ] as const).map(([title, hint, steps]) => (
          <div key={title} className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
            <h3 className="text-sm font-bold text-white">{title}</h3>
            <p className="text-xs text-slate-500">{hint}</p>
            <ol className="mt-3 space-y-2">
              {steps.map((s, i) => (
                <li key={s} className="flex gap-3 text-sm text-slate-300">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-cyan-500/15 text-[11px] font-bold text-cyan-300">{i + 1}</span>
                  <span>{s}</span>
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
    </section>
  );
}
