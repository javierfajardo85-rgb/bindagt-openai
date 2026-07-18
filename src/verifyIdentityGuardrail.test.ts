import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { RunContext, type InputGuardrailFunctionArgs } from "@openai/agents";
import { startLocalMockServer, type LocalMockServer } from "./test-helpers/localMockServer.js";
import { computeAgentHash } from "bindagt";
import { verifyIdentityGuardrail } from "./verifyIdentityGuardrail.js";
import { encodeIdentityHeader } from "./header.js";
import type { AGT9303Document } from "./types.js";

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

// Builds InputGuardrailFunctionArgs the way the real Runner does — the
// guardrail under test never sees a raw HTTP request, only whatever the
// operator put in the run() context (Fase 2 finding: this is the one real
// bridge between HTTP headers and the SDK's guardrail system).
function argsWithContext(contextValue: Record<string, unknown>): InputGuardrailFunctionArgs {
  return {
    agent: {} as InputGuardrailFunctionArgs["agent"],
    input: "irrelevant — this guardrail never reads model input",
    context: new RunContext(contextValue),
  };
}

function hashFor(agentId: string): `0x${string}` {
  const rest = agentId.slice("agt://".length);
  const idx = rest.indexOf("/");
  const domain = rest.slice(0, idx).toLowerCase();
  const path = rest.slice(idx + 1).toLowerCase();
  return computeAgentHash(domain, path);
}

async function headerFor(agentId: string, doc?: Partial<AGT9303Document>): Promise<string> {
  const hash = hashFor(agentId);
  const url = `${mock.url}/v1/verify/${hash}`;
  const res = await fetch(url);
  const fetched = (await res.json()) as AGT9303Document;
  return encodeIdentityHeader({ ...fetched, ...doc } as AGT9303Document);
}

describe("verifyIdentityGuardrail()", () => {
  it("accepts a valid, active public agent", async () => {
    mock.registerAgent("agt://example.com/caller", { agentType: "public", domainStatus: "active" });
    const guardrail = verifyIdentityGuardrail({ apiUrl: `${mock.url}/v1` });

    const header = await headerFor("agt://example.com/caller");
    const result = await guardrail.execute(argsWithContext({ agtIdentityHeader: header }));

    expect(result.tripwireTriggered).toBe(false);
  });

  it("rejects a suspended domain", async () => {
    mock.registerAgent("agt://suspended.com/caller", { domainStatus: "suspended" });
    const guardrail = verifyIdentityGuardrail({ apiUrl: `${mock.url}/v1` });

    const header = await headerFor("agt://suspended.com/caller");
    const result = await guardrail.execute(argsWithContext({ agtIdentityHeader: header }));

    expect(result.tripwireTriggered).toBe(true);
  });

  it("accepts a transfer_pending domain (§5: never rejected)", async () => {
    mock.registerAgent("agt://transferring.com/caller", { domainStatus: "transfer_pending" });
    const guardrail = verifyIdentityGuardrail({ apiUrl: `${mock.url}/v1` });

    const header = await headerFor("agt://transferring.com/caller");
    const result = await guardrail.execute(argsWithContext({ agtIdentityHeader: header }));

    expect(result.tripwireTriggered).toBe(false);
  });

  it("rejects a malformed header", async () => {
    const guardrail = verifyIdentityGuardrail({ apiUrl: `${mock.url}/v1` });
    const result = await guardrail.execute(argsWithContext({ agtIdentityHeader: "not-base64url-json!!" }));
    expect(result.tripwireTriggered).toBe(true);
  });

  it("rejects agent_type: ephemeral (unsupported in v1, SEC-04)", async () => {
    mock.registerAgent("agt://example.com/eph-caller", { agentType: "public", domainStatus: "active" });
    const guardrail = verifyIdentityGuardrail({ apiUrl: `${mock.url}/v1` });

    // Craft a header claiming to be ephemeral — attacker-controlled field,
    // the guardrail must reject on its face value regardless of live status.
    const header = await headerFor("agt://example.com/eph-caller", {
      identity: {
        protocol: "AGT-9303:1.4",
        issuer: "bindagt.com",
        domain: "example.com",
        agent_type: "ephemeral",
        registered_at: 1700000000,
      },
    } as Partial<AGT9303Document>);
    const result = await guardrail.execute(argsWithContext({ agtIdentityHeader: header }));

    expect(result.tripwireTriggered).toBe(true);
  });

  it("live status overrides a stale attached document (solves staleness by design)", async () => {
    mock.registerAgent("agt://stale.com/caller", { agentType: "public", domainStatus: "active" });
    const guardrail = verifyIdentityGuardrail({ apiUrl: `${mock.url}/v1` });

    // Header was minted while the domain was still active...
    const header = await headerFor("agt://stale.com/caller");
    // ...but by the time this request arrives, the domain has since been suspended.
    mock.registerAgent("agt://stale.com/caller", { agentType: "public", domainStatus: "suspended" });

    const result = await guardrail.execute(argsWithContext({ agtIdentityHeader: header }));
    expect(result.tripwireTriggered).toBe(true); // live (suspended) wins, not the attached "active"
  });

  it("passes through as anonymous when no header is present (default mode)", async () => {
    const guardrail = verifyIdentityGuardrail({ apiUrl: `${mock.url}/v1` });
    const result = await guardrail.execute(argsWithContext({}));
    expect(result.tripwireTriggered).toBe(false);
    expect(result.outputInfo).toMatchObject({ verified: false });
  });

  it("rejects when no header is present and required:true", async () => {
    const guardrail = verifyIdentityGuardrail({ apiUrl: `${mock.url}/v1`, required: true });
    const result = await guardrail.execute(argsWithContext({}));
    expect(result.tripwireTriggered).toBe(true);
  });

  it("honours a custom contextField name", async () => {
    mock.registerAgent("agt://example.com/custom-field", { domainStatus: "active" });
    const guardrail = verifyIdentityGuardrail({ apiUrl: `${mock.url}/v1`, contextField: "myCustomField" });

    const header = await headerFor("agt://example.com/custom-field");
    const result = await guardrail.execute(argsWithContext({ myCustomField: header }));

    expect(result.tripwireTriggered).toBe(false);
  });

  it("registers under the AgentConfiguration.inputGuardrails shape (name + execute)", () => {
    const guardrail = verifyIdentityGuardrail();
    expect(typeof guardrail.name).toBe("string");
    expect(typeof guardrail.execute).toBe("function");
  });
});
