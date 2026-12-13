export const dynamic = "force-dynamic";
import React from "react";
import { Shield, Zap, Lock, Globe, CheckCircle2, ArrowRight } from "lucide-react";
import VpnDashboard from "@/components/VpnDashboard";
import PricingSection from "@/components/PricingSection";

const h = React.createElement;

const PLANS = [
  { name: "24h Free Trial", price: "$0", period: "/24 hrs", desc: "Test full speed & zero-knowledge setup risk-free.", features: ["1 active device for 24 hours", "All global nodes included", "WireGuard & AmneziaWG", "Auto-expires cleanly"], hot: false },
  { name: "Starter", price: "$0.99", period: "/mo", desc: "Affordable encrypted access for everyday browsing.", features: ["2 simultaneous devices", "Frankfurt & Helsinki nodes", "WireGuard protocol", "Zero-knowledge keys"], hot: false },
  { name: "Multi-Regional", price: "$4", period: "/mo", desc: "Full global routing with obfuscated AmneziaWG.", features: ["5 simultaneous devices", "All global high-speed nodes", "WireGuard + AmneziaWG", "1-click QR & .conf provisioning"], hot: true },
  { name: "Team", price: "$15", period: "/mo", desc: "Shared bandwidth & multi-device team console.", features: ["15 simultaneous devices", "Priority routing & low latency", "Instant key revocation", "Priority 24/7 support"], hot: false },
];

export default function HomePage() {
  return h("div", { className: "min-h-screen bg-slate-950 text-slate-100" },
    h("header", { className: "sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/85 backdrop-blur-md" },
      h("div", { className: "mx-auto flex max-w-6xl items-center justify-between px-4 py-4" },
        h("div", { className: "flex items-center gap-2.5" },
          h("div", { className: "flex h-9 w-9 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-400" }, h(Shield, { className: "h-5 w-5" })),
          h("span", { className: "text-lg font-extrabold tracking-tight text-white" }, "NebulaVPN")
        ),
        h("nav", { className: "flex items-center gap-5 text-xs font-semibold text-slate-300" },
          h("a", { href: "#dashboard", className: "hover:text-cyan-400" }, "Key Console"),
          h("a", { href: "#pricing", className: "hover:text-cyan-400" }, "Pricing"),
          h("a", { href: "#dashboard", className: "rounded-xl bg-cyan-500 px-3.5 py-2 text-slate-950 hover:bg-cyan-400" }, "Start Free 24h")
        )
      )
    ),
    h("main", { className: "mx-auto max-w-6xl px-4 py-12 space-y-16" },
      h("section", { className: "text-center max-w-3xl mx-auto space-y-5" },
        h("span", { className: "inline-flex items-center gap-1.5 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-3.5 py-1 text-xs font-semibold text-cyan-300" }, h(Lock, { className: "h-3.5 w-3.5" }), "Zero-Knowledge Curve25519 Key Provisioning"),
        h("h1", { className: "text-4xl font-extrabold tracking-tight text-white sm:text-5xl" }, "Private, High-Speed WireGuard Tunnels in ", h("span", { className: "text-cyan-400" }, "One Click")),
        h("p", { className: "text-sm leading-relaxed text-slate-400 sm:text-base" }, "Try free for 24 hours, or upgrade from $0.99/mo. Generate cryptographic WireGuard and AmneziaWG keys in your browser and scan on iPhone or Android in seconds."),
        h("div", { className: "flex justify-center gap-3 pt-2" },
          h("a", { href: "#dashboard", className: "inline-flex items-center gap-2 rounded-xl bg-cyan-500 px-6 py-3 text-sm font-bold text-slate-950 hover:bg-cyan-400" }, "Try Free for 24 Hours", h(ArrowRight, { className: "h-4 w-4" })),
          h("a", { href: "#pricing", className: "rounded-xl border border-slate-700 bg-slate-900 px-6 py-3 text-sm font-semibold text-white hover:bg-slate-800" }, "View Plans")
        )
      ),
      h("section", { className: "grid gap-4 sm:grid-cols-3" },
        [
          { icon: Zap, title: "Kernel-Space Speed", body: "Built on WireGuard & AmneziaWG for sub-30ms ping and low battery drain." },
          { icon: Lock, title: "Client-Side Keypairs", body: "Private keys are generated locally in your browser—only your public key goes to the server." },
          { icon: Globe, title: "Instant QR & .conf", body: "Scan once with the official WireGuard or AmneziaVPN app on iOS, Android, Mac, or Windows." },
        ].map((f) => h("div", { key: f.title, className: "rounded-2xl border border-slate-800 bg-slate-900/50 p-5" },
          h("div", { className: "mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-500/10 text-cyan-400" }, h(f.icon, { className: "h-5 w-5" })),
          h("h3", { className: "text-sm font-bold text-white" }, f.title),
          h("p", { className: "mt-1.5 text-xs leading-relaxed text-slate-400" }, f.body)
        ))
      ),
      h("section", { id: "dashboard", className: "space-y-4" },
        h("div", null,
          h("h2", { className: "text-2xl font-extrabold text-white" }, "Customer Tunnel Provisioning Console"),
          h("p", { className: "text-xs text-slate-400" }, "Stage 1 Interactive Build — Test real Curve25519 key generation, QR codes, and .conf downloads locally.")
        ),
        h(VpnDashboard)
      ),
      h(PricingSection)
    )
  );
}
