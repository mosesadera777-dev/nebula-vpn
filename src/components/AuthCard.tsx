"use client";

import { LogIn, ShieldCheck, UserPlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api-client";

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: Record<string, unknown>) => string;
      reset: (id?: string) => void;
      remove: (id: string) => void;
    };
  }
}

const TURNSTILE_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

function useTurnstile(siteKey: string | undefined, container: React.RefObject<HTMLDivElement | null>) {
  const [token, setToken] = useState("");
  const widgetId = useRef<string | null>(null);

  useEffect(() => {
    if (!siteKey || !container.current) return;
    let cancelled = false;
    const mount = () => {
      if (cancelled || !window.turnstile || !container.current || widgetId.current) return;
      widgetId.current = window.turnstile.render(container.current, {
        sitekey: siteKey,
        theme: "dark",
        callback: (t: string) => setToken(t),
        "expired-callback": () => setToken(""),
        "error-callback": () => setToken(""),
      });
    };
    if (window.turnstile) mount();
    else {
      let script = document.querySelector<HTMLScriptElement>(`script[src="${TURNSTILE_SRC}"]`);
      if (!script) {
        script = document.createElement("script");
        script.src = TURNSTILE_SRC;
        script.async = true;
        document.head.appendChild(script);
      }
      script.addEventListener("load", mount);
    }
    return () => {
      cancelled = true;
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [siteKey, container]);

  const reset = () => {
    setToken("");
    if (widgetId.current) window.turnstile?.reset(widgetId.current);
  };
  return { token, reset };
}

export default function AuthCard({ onSignedIn, turnstileSiteKey }: { onSignedIn: () => void; turnstileSiteKey?: string }) {
  const [mode, setMode] = useState<"signup" | "login">("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const turnstileRef = useRef<HTMLDivElement>(null);
  const turnstile = useTurnstile(mode === "signup" ? turnstileSiteKey : undefined, turnstileRef);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await api(`/api/auth/${mode}`, {
        method: "POST",
        json: { email, password, ...(mode === "signup" ? { turnstileToken: turnstile.token } : {}) },
      });
      setPassword("");
      onSignedIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      if (mode === "signup") turnstile.reset();
    } finally {
      setBusy(false);
    }
  };

  const needsCaptcha = mode === "signup" && Boolean(turnstileSiteKey) && !turnstile.token;

  return (
    <div className="mx-auto w-full max-w-md space-y-5 rounded-2xl border border-slate-800 bg-slate-900/80 p-6 shadow-xl shadow-black/30">
      <div className="space-y-1.5 text-center">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-400">
          <ShieldCheck className="h-6 w-6" aria-hidden />
        </div>
        <h3 className="text-lg font-bold text-white">{mode === "signup" ? "Create your free account" : "Welcome back"}</h3>
        <p className="text-xs text-slate-400">No credit card, no trial, no ads. Just an email and a password.</p>
      </div>

      <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-950 p-1" role="tablist" aria-label="Account">
        {(["signup", "login"] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            onClick={() => {
              setMode(m);
              setError("");
            }}
            className={`rounded-lg py-2 text-xs font-bold transition ${mode === m ? "bg-cyan-500 text-slate-950" : "text-slate-400 hover:text-white"}`}
          >
            {m === "signup" ? "Sign up free" : "Log in"}
          </button>
        ))}
      </div>

      <form onSubmit={submit} className="space-y-3">
        <label className="block space-y-1">
          <span className="text-xs font-medium text-slate-300">Email</span>
          <input
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-medium text-slate-300">Password</span>
          <input
            type="password"
            required
            minLength={mode === "signup" ? 10 : 1}
            maxLength={256}
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={mode === "signup" ? "At least 10 characters" : "Your password"}
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
          />
        </label>
        {mode === "signup" && turnstileSiteKey && <div ref={turnstileRef} className="flex justify-center" />}
        {error && (
          <p role="alert" className="text-xs font-medium text-rose-400">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy || needsCaptcha}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-cyan-500 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-50"
        >
          {mode === "signup" ? <UserPlus className="h-4 w-4" aria-hidden /> : <LogIn className="h-4 w-4" aria-hidden />}
          {busy ? "Please wait…" : mode === "signup" ? "Create free account" : "Log in"}
        </button>
      </form>
    </div>
  );
}
