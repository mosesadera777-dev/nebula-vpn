"use client";
import React, { useState } from "react";
import { CheckCircle2, Sparkles } from "lucide-react";

const h = React.createElement;

const PLANS = [
  { id: "trial_24h", name: "24h Free Trial", price: "$0", period: "/24 hrs", desc: "Test full speed & zero-knowledge setup risk-free.", features: ["1 active device for 24 hours", "All global nodes included", "WireGuard & AmneziaWG", "Auto-expires cleanly"], hot: false },
  { id: "starter", name: "Starter", price: "$0.99", period: "/mo", desc: "Affordable encrypted access for everyday browsing.", features: ["2 simultaneous devices", "Frankfurt & Helsinki nodes", "WireGuard protocol", "Zero-knowledge keys"], hot: false },
  { id: "multiregional", name: "Multi-Regional", price: "$4", period: "/mo", desc: "Full global routing with obfuscated AmneziaWG.", features: ["5 simultaneous devices", "All global high-speed nodes", "WireGuard + AmneziaWG", "1-click QR & .conf provisioning"], hot: true },
  { id: "team", name: "Team", price: "$15", period: "/mo", desc: "Shared bandwidth & multi-device team console.", features: ["15 simultaneous devices", "Priority routing & low latency", "Instant key revocation", "Priority 24/7 support"], hot: false },
];

export default function PricingSection() {
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const handleSelectPlan = async (planId: string) => {
    if (planId === "trial_24h") {
      document.getElementById("dashboard")?.scrollIntoView({ behavior: "smooth" });
      return;
    }
    setBusyPlan(planId);
    setMessage(null);
    try {
      const res = await fetch("/api/upgrade", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMessage({ type: "err", text: data.error || "Sign in above first to upgrade." });
        document.getElementById("dashboard")?.scrollIntoView({ behavior: "smooth" });
      } else {
        setMessage({ type: "ok", text: `Upgraded to ${data.planName}! Refreshing your device quota...` });
        window.setTimeout(() => window.location.reload(), 900);
      }
    } catch {
      setMessage({ type: "err", text: "Network error upgrading plan." });
    } finally {
      setBusyPlan(null);
    }
  };

  return h("section", { id: "pricing", className: "space-y-6" },
    h("div", { className: "text-center" },
      h("h2", { className: "text-2xl font-extrabold text-white" }, "Simple, Transparent Plans"),
      h("p", { className: "mt-1 text-xs text-slate-400" }, "Start with a free 24-hour pass, then upgrade your device quota in one click.")
    ),
    message && h("div", {
      className: `mx-auto max-w-xl rounded-xl border px-4 py-3 text-center text-xs font-semibold ${
        message.type === "ok"
          ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-300"
          : "border-rose-500/40 bg-rose-950/40 text-rose-300"
      }`,
    }, message.text),
    h("div", { className: "grid gap-4 sm:grid-cols-2 lg:grid-cols-4" },
      PLANS.map((p) => h("div", { key: p.id, className: `flex flex-col justify-between rounded-2xl border p-5 ${p.hot ? "border-cyan-400 bg-slate-900 shadow-lg shadow-cyan-500/10" : "border-slate-800 bg-slate-900/50"}` },
        h("div", null,
          h("div", { className: "flex items-center justify-between gap-2" },
            h("h3", { className: "text-base font-bold text-white" }, p.name),
            p.hot && h("span", { className: "rounded-full bg-cyan-500/15 px-2.5 py-0.5 text-[10px] font-semibold text-cyan-300" }, "Best Value")
          ),
          h("div", { className: "mt-3 flex items-baseline gap-1" }, h("span", { className: "text-3xl font-extrabold text-white" }, p.price), h("span", { className: "text-xs text-slate-400" }, p.period)),
          h("p", { className: "mt-2 text-xs text-slate-400" }, p.desc),
          h("ul", { className: "mt-4 space-y-2" }, p.features.map((feat) => h("li", { key: feat, className: "flex items-center gap-2 text-xs text-slate-300" }, h(CheckCircle2, { className: "h-3.5 w-3.5 shrink-0 text-emerald-400" }), feat)))
        ),
        h("button", {
          type: "button",
          disabled: busyPlan === p.id,
          onClick: () => handleSelectPlan(p.id),
          className: `mt-6 inline-flex w-full items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-bold transition-colors ${p.hot ? "bg-cyan-500 text-slate-950 hover:bg-cyan-400" : "border border-slate-700 bg-slate-800 text-white hover:bg-slate-700"}`,
        },
          p.id !== "trial_24h" && h(Sparkles, { className: "h-3.5 w-3.5" }),
          busyPlan === p.id ? "Activating..." : p.id === "trial_24h" ? "Start Free 24h" : `Upgrade to ${p.name}`
        )
      ))
    )
  );
}
