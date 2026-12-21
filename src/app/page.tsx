import { EyeOff, Gauge, Globe, Heart, Lock, Shield } from "lucide-react";
import Console from "@/components/Console";
import SetupGuides from "@/components/SetupGuides";
import { turnstileSiteKey } from "@/lib/env";

export const dynamic = "force-dynamic";

const FEATURES = [
  { icon: Gauge, title: "WireGuard speed", body: "Modern kernel-space crypto with low latency and low battery drain on phones." },
  { icon: Globe, title: "Works on strict networks", body: "VLESS + Reality on port 443 looks like ordinary HTTPS to firewalls and DPI." },
  { icon: Lock, title: "Keys stay with you", body: "WireGuard private keys are generated in your browser. We only ever see the public key." },
  { icon: EyeOff, title: "No traffic logs", body: "Nodes keep only per-device byte counters for fair-use limits. No browsing history." },
  { icon: Heart, title: "Free forever", body: "No trials, upsells or ads. Runs entirely on free-tier cloud and open-source software." },
  { icon: Shield, title: "Open source", body: "Every line — dashboard, node agent and installer — is public and self-hostable." },
];

const FAQ = [
  {
    q: "How can this be free?",
    a: "The dashboard runs on Cloudflare's free Workers plan with a free Neon/Supabase Postgres database, and VPN servers run on Oracle Cloud's Always Free tier (10 TB of monthly egress). There is no paid service in the stack.",
  },
  {
    q: "Is there a data limit?",
    a: "Each device has a monthly fair-use allowance shown on its card, so one user cannot exhaust a free server for everyone. It resets on the 1st of each month (UTC).",
  },
  {
    q: "Which protocol should I pick?",
    a: "Start with WireGuard. If it does not connect — common on school, hotel, office or mobile networks that block VPNs — create a VLESS + Reality device instead.",
  },
  {
    q: "Can I run my own server?",
    a: "Yes. One command on any Ubuntu VPS installs WireGuard, Xray and the node agent and registers the server with your dashboard. See the README.",
  },
];

export default function HomePage() {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <a href="#console" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-cyan-500 focus:px-3 focus:py-2 focus:text-slate-950">
        Skip to dashboard
      </a>
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4">
          <a href="#" className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-400">
              <Shield className="h-5 w-5" aria-hidden />
            </span>
            <span className="text-lg font-extrabold tracking-tight text-white">NebulaVPN</span>
          </a>
          <nav className="flex items-center gap-4 text-xs font-semibold text-slate-300 sm:gap-5" aria-label="Main">
            <a href="#guides" className="hidden hover:text-cyan-400 sm:inline">
              Setup guides
            </a>
            <a href="#faq" className="hidden hover:text-cyan-400 sm:inline">
              FAQ
            </a>
            <a href="#console" className="rounded-xl bg-cyan-500 px-3.5 py-2 text-slate-950 hover:bg-cyan-400">
              Get free VPN
            </a>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-16 px-4 py-12">
        <section className="mx-auto max-w-3xl space-y-5 text-center">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-3.5 py-1 text-xs font-semibold text-cyan-300">
            <Heart className="h-3.5 w-3.5" aria-hidden /> 100% free · open source · no card required
          </span>
          <h1 className="text-4xl font-extrabold tracking-tight text-white sm:text-5xl">
            A private VPN that&apos;s <span className="text-cyan-400">actually free</span>
          </h1>
          <p className="text-sm leading-relaxed text-slate-400 sm:text-base">
            Create an account, add a device, scan a QR code. WireGuard for speed, VLESS + Reality for networks that block VPNs.
          </p>
          <div className="flex justify-center gap-3 pt-2">
            <a href="#console" className="rounded-xl bg-cyan-500 px-6 py-3 text-sm font-bold text-slate-950 hover:bg-cyan-400">
              Create free account
            </a>
            <a href="#guides" className="rounded-xl border border-slate-700 bg-slate-900 px-6 py-3 text-sm font-semibold text-white hover:bg-slate-800">
              How it works
            </a>
          </div>
        </section>

        <section aria-label="Features" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => (
            <div key={f.title} className="rounded-2xl border border-slate-800 bg-slate-900/50 p-5">
              <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-500/10 text-cyan-400">
                <f.icon className="h-5 w-5" aria-hidden />
              </div>
              <h3 className="text-sm font-bold text-white">{f.title}</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{f.body}</p>
            </div>
          ))}
        </section>

        <Console turnstileSiteKey={turnstileSiteKey()} />

        <SetupGuides />

        <section id="faq" aria-labelledby="faq-heading" className="mx-auto max-w-3xl scroll-mt-24 space-y-3">
          <h2 id="faq-heading" className="text-center text-2xl font-extrabold text-white">
            FAQ
          </h2>
          {FAQ.map((item) => (
            <details key={item.q} className="group rounded-2xl border border-slate-800 bg-slate-900/50 p-4 open:bg-slate-900">
              <summary className="cursor-pointer list-none text-sm font-semibold text-white marker:hidden">
                <span className="mr-2 inline-block text-cyan-400 transition group-open:rotate-90">›</span>
                {item.q}
              </summary>
              <p className="mt-2 pl-5 text-sm leading-relaxed text-slate-400">{item.a}</p>
            </details>
          ))}
        </section>
      </main>

      <footer className="mt-8 border-t border-slate-800 py-8 text-center text-xs text-slate-500">
        NebulaVPN · open source · runs on free tiers · please use responsibly and follow local laws
      </footer>
    </div>
  );
}
