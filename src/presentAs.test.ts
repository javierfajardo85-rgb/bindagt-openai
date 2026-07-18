import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { startLocalMockServer, type LocalMockServer } from "./test-helpers/localMockServer.js";
import { BindAgtError } from "bindagt";
import { presentAs } from "./presentAs.js";
import { decodeIdentityHeader, AGT_IDENTITY_HEADER } from "./header.js";

let mock: LocalMockServer;

beforeAll(async () => {
  mock = await startLocalMockServer();
});

afterAll(async () => {
  await mock.stop();
});

afterEach(() => {
  mock.reset();
});

describe("presentAs()", () => {
  it("one line: resolves to a fetch that attaches a valid AGT-Identity header", async () => {
    mock.registerAgent("agt://example.com/support-bot", { agentType: "public" });

    const { fetch: identifiedFetch, document } = await presentAs("agt://example.com/support-bot", {
      apiUrl: `${mock.url}/v1`,
    });

    expect(document.identity.domain).toBe("example.com");
    expect(document.identity.agent_path).toBe("support-bot");

    // Prove the wrapped fetch actually attaches the header to an outbound call
    // by pointing it at an echo-style endpoint on the mock server itself
    // (any endpoint works — we only inspect what request headers went out).
    const capturedHeaders = captureHeaders();
    globalThis.fetch = capturedHeaders.fetchSpy as typeof fetch;
    try {
      await identifiedFetch(`${mock.url}/v1/health`);
    } finally {
      capturedHeaders.restore();
    }

    const sentHeader = capturedHeaders.lastHeaders?.get(AGT_IDENTITY_HEADER);
    expect(sentHeader).toBeTruthy();
    const decoded = decodeIdentityHeader(sentHeader!);
    expect(decoded.identity.domain).toBe("example.com");
  });

  it("throws BindAgtError(AGENT_NOT_FOUND) for an unregistered agent — never attaches a header for it", async () => {
    await expect(
      presentAs("agt://never-registered.com/agent1", { apiUrl: `${mock.url}/v1` })
    ).rejects.toThrow(expect.objectContaining({ code: "AGENT_NOT_FOUND" }));
  });

  it("throws BindAgtError(INVALID_AGENT_ID) for a malformed agentId", async () => {
    await expect(
      presentAs("not-an-agent-id", { apiUrl: `${mock.url}/v1` })
    ).rejects.toThrow(expect.objectContaining({ code: "INVALID_AGENT_ID" }));
  });

  it("throws BindAgtError(NETWORK_ERROR) when the API is unreachable", async () => {
    await expect(
      presentAs("agt://example.com/agent1", { apiUrl: "http://127.0.0.1:1", timeoutMs: 500 })
    ).rejects.toThrow(expect.objectContaining({ code: "NETWORK_ERROR" }));
  });

  it("error is a real BindAgtError instance", async () => {
    try {
      await presentAs("agt://never-registered.com/agent1", { apiUrl: `${mock.url}/v1` });
      expect.fail("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(BindAgtError);
    }
  });

  it("resolves a private agent (document.identity has no agent_id/agent_path)", async () => {
    mock.registerAgent("agt://private.example.com/secret", { agentType: "private" });
    const { document } = await presentAs("agt://private.example.com/secret", {
      apiUrl: `${mock.url}/v1`,
    });
    expect(document.identity.agent_type).toBe("private");
    expect(document.identity).not.toHaveProperty("agent_id");
  });
});

// ── test helper: capture the headers of the next fetch call ──────────────
function captureHeaders() {
  const realFetch = globalThis.fetch;
  let lastHeaders: Headers | undefined;
  const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    lastHeaders = new Headers(init?.headers);
    return realFetch(input, init);
  });
  return {
    fetchSpy,
    get lastHeaders() {
      return lastHeaders;
    },
    restore() {
      globalThis.fetch = realFetch;
    },
  };
}
