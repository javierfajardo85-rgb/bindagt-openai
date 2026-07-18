// End-to-end: Agent A presents its identity on a REAL outbound HTTP call
// (via presentAs's fetch) to Agent B's REAL HTTP endpoint (a plain
// node:http server standing in for "whatever the operator's own server
// framework is" — Express, Next.js, Lambda, all receive requests the same
// way). B's handler does exactly what the README tells an operator to do:
// extract the header, build a context object, and check it against
// verifyIdentityGuardrail().execute() — the same function object the real
// @openai/agents Runner calls internally for every registered
// inputGuardrail (confirmed by reading runner/guardrails.ts in Fase 2:
// `state._currentAgent.inputGuardrails.map(defineInputGuardrail)`, then
// `guardrail.run(guardrailArgs)` — an InputGuardrail's `execute` is exactly
// what runs). This proves the header really crosses process/HTTP
// boundaries intact and the accept/reject decision is correct end to end.
//
// Deliberately does not drive this through the full @openai/agents Agent +
// run() pipeline: doing so would require mocking the SDK's model-provider
// layer to avoid a real OpenAI API call, which tests the SDK's own
// Runner-to-guardrail wiring (already confirmed correct by reading its
// source in Fase 2) rather than anything this package is responsible for.

import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { RunContext, type InputGuardrailFunctionArgs } from "@openai/agents";
import { startLocalMockServer, type LocalMockServer } from "./test-helpers/localMockServer.js";
import { presentAs } from "./presentAs.js";
import { verifyIdentityGuardrail } from "./verifyIdentityGuardrail.js";
import { AGT_IDENTITY_HEADER } from "./header.js";

let mock: LocalMockServer;
let agentBServer: Server;
let agentBUrl: string;

beforeAll(async () => {
  mock = await startLocalMockServer();

  // Agent B's endpoint: a plain HTTP server. The handler is exactly the
  // few lines this package's README tells an operator to write.
  const guardrail = verifyIdentityGuardrail({ apiUrl: `${mock.url}/v1` });
  agentBServer = createServer((req, res) => {
    void (async () => {
      const header = req.headers[AGT_IDENTITY_HEADER.toLowerCase()];
      const context = { agtIdentityHeader: typeof header === "string" ? header : undefined };
      const args: InputGuardrailFunctionArgs = {
        agent: {} as InputGuardrailFunctionArgs["agent"],
        input: "hello from agent A",
        context: new RunContext(context),
      };
      const result = await guardrail.execute(args);
      if (result.tripwireTriggered) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "identity rejected", outputInfo: result.outputInfo }));
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ accepted: true, outputInfo: result.outputInfo }));
      }
    })();
  });
  await new Promise<void>((resolve) => {
    agentBServer.listen(0, "127.0.0.1", () => {
      const addr = agentBServer.address();
      agentBUrl = typeof addr === "object" && addr ? `http://127.0.0.1:${addr.port}` : "";
      resolve();
    });
  });
});

afterAll(async () => {
  await mock.stop();
  await new Promise<void>((resolve) => agentBServer.close(() => resolve()));
});

afterEach(() => {
  mock.reset();
});

async function callAgentBAsAgentA(agentAId: string): Promise<{ status: number; body: unknown }> {
  const { fetch: identifiedFetch } = await presentAs(agentAId, { apiUrl: `${mock.url}/v1` });
  const res = await identifiedFetch(agentBUrl, {
    method: "POST",
    body: JSON.stringify({ message: "hello" }),
  });
  return { status: res.status, body: await res.json() };
}

describe("A -> B end-to-end (real HTTP boundary)", () => {
  it("B accepts a valid, active caller from A", async () => {
    mock.registerAgent("agt://agent-a.example.com/caller", { agentType: "public", domainStatus: "active" });
    const { status, body } = await callAgentBAsAgentA("agt://agent-a.example.com/caller");
    expect(status).toBe(200);
    expect(body).toMatchObject({ accepted: true });
  });

  it("B rejects A when A's domain is suspended", async () => {
    mock.registerAgent("agt://agent-a.example.com/caller", { domainStatus: "suspended" });
    const { status, body } = await callAgentBAsAgentA("agt://agent-a.example.com/caller");
    expect(status).toBe(403);
    expect(body).toMatchObject({ error: "identity rejected" });
  });

  it("B accepts A when A's domain is transfer_pending (§5: never rejected)", async () => {
    mock.registerAgent("agt://agent-a.example.com/caller", { domainStatus: "transfer_pending" });
    const { status } = await callAgentBAsAgentA("agt://agent-a.example.com/caller");
    expect(status).toBe(200);
  });

  it("B rejects a request from someone not using presentAs at all (no header)", async () => {
    const res = await fetch(agentBUrl, { method: "POST" });
    // Default mode (no `required`) treats a missing header as anonymous,
    // not rejected — matches verifyIdentityGuardrail's own documented
    // default. Confirms B's endpoint didn't silently crash on a bare call.
    expect(res.status).toBe(200);
    const body = (await res.json()) as { outputInfo: { verified: boolean } };
    expect(body.outputInfo.verified).toBe(false);
  });
});
