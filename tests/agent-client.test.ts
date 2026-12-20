import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentClient } from "@/lib/agent-client";

const SECRET = "x".repeat(40);

describe("AgentClient", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("calls the global fetch unbound, as the Workers runtime requires", async () => {
    // workerd throws "Illegal invocation" when fetch runs with a foreign `this`.
    const strictFetch = vi.fn(function (this: unknown) {
      if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
      return Promise.resolve(Response.json({ ok: true, nodeId: "n1" }));
    });
    vi.stubGlobal("fetch", strictFetch);
    const status = await new AgentClient("https://node.example", SECRET).status();
    expect(status).toMatchObject({ ok: true });
    expect(strictFetch).toHaveBeenCalledOnce();
    const [url, init] = strictFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://node.example/v1/status");
    expect(new Headers(init.headers).get("x-nebula-signature")).toMatch(/^v1=[0-9a-f]{64}$/);
    // workerd rejects redirect: "error" without a compatibility flag.
    expect(init.redirect).toBe("manual");
  });

  it("refuses to follow redirects", async () => {
    const redirecting = () => Promise.resolve(new Response(null, { status: 302, headers: { location: "https://evil.example/" } }));
    await expect(new AgentClient("https://node.example", SECRET, redirecting).status()).rejects.toMatchObject({
      message: "Node agent error: HTTP 302",
      status: 302,
    });
  });

  it("reports an unreachable agent without leaking the cause", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failing = () => Promise.reject(new TypeError("connect ECONNREFUSED"));
    await expect(new AgentClient("https://node.example", SECRET, failing).status()).rejects.toMatchObject({
      message: "Node agent unreachable",
      status: null,
    });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
