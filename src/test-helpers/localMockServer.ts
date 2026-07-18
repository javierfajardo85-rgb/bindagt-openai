// Standalone-repo test infrastructure standing in for @bindagt/mock-server
// (a workspace-private package in the monorepo, not installable here as a
// dependency). This is a deliberately slimmed port of that package's core
// logic (registerAgent/buildResponse/handleRequest for GET /v1/verify/:hash)
// — same pattern the bindagt SDK's own repo already uses (its verify.test.ts
// hand-rolls a node:http stub rather than depending on the monorepo's mock
// server). Test-only: excluded from the published package (see tsconfig.json
// / vitest.config.ts excludes) and from src/index.ts's public exports.

import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { keccak256, encodePacked } from "viem";
import { AGT9303_PROTOCOL, type AGT9303Document, type Agt9303DomainStatus } from "../types.js";

export interface MockAgentOptions {
  valid?: boolean;
  domainStatus?: Agt9303DomainStatus;
  agentType?: "public" | "private";
  anchoredAt?: string;
  issuer?: string;
  renewedAt?: string;
  expiresAt?: string;
}

interface AgentEntry {
  agentId: string;
  domain: string;
  path: string;
  hash: `0x${string}`;
  opts: Required<MockAgentOptions>;
}

export interface LocalMockServer {
  registerAgent(agentId: string, opts?: MockAgentOptions): void;
  reset(): void;
  stop(): Promise<void>;
  readonly port: number;
  readonly url: string;
}

function computeAgentHash(domain: string, path: string): `0x${string}` {
  const domainHash = keccak256(encodePacked(["string"], [domain]));
  return keccak256(encodePacked(["bytes32", "string"], [domainHash, path]));
}

function parseAgentIdSimple(agentId: string): { domain: string; path: string } | null {
  if (!agentId.startsWith("agt://")) return null;
  const rest = agentId.slice(6);
  const idx = rest.indexOf("/");
  if (idx === -1) return null;
  return { domain: rest.slice(0, idx).toLowerCase(), path: rest.slice(idx + 1).toLowerCase() };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
  res.end(payload);
}

export async function startLocalMockServer(opts: { port?: number } = {}): Promise<LocalMockServer> {
  const agents = new Map<string, AgentEntry>();

  function buildResponse(entry: AgentEntry): AGT9303Document {
    const isPrivate = entry.opts.agentType === "private";
    const registeredAt = Math.floor(new Date(entry.opts.anchoredAt).getTime() / 1_000);
    const renewedAt = Math.floor(new Date(entry.opts.renewedAt).getTime() / 1_000);
    const expiresAt = Math.floor(new Date(entry.opts.expiresAt).getTime() / 1_000);

    return {
      identity: {
        ...(isPrivate ? {} : { agent_id: entry.agentId, agent_path: entry.path }),
        protocol: AGT9303_PROTOCOL,
        issuer: "bindagt.com",
        domain: entry.domain,
        agent_type: entry.opts.agentType,
        registered_at: registeredAt,
      },
      verification: {
        domain_verified: true,
        domain_status: entry.opts.domainStatus,
        onchain_hash: entry.hash,
        onchain_network: "ethereum",
        onchain_url: `https://etherscan.io/tx/${entry.hash}`,
        ...(entry.opts.issuer ? { issuer_address: entry.opts.issuer as `0x${string}` } : {}),
        domain_renewed_at: renewedAt,
        domain_expires_at: expiresAt,
        verify_url: `${baseUrl}/v1/verify/${entry.hash}`,
      },
    };
  }

  function handleRequest(req: IncomingMessage, res: ServerResponse): void {
    res.setHeader("Access-Control-Allow-Origin", "*");
    const url = req.url ?? "/";
    const verifyMatch = url.match(/^\/v1\/verify\/(0x[0-9a-fA-F]{64})$/);
    if (verifyMatch) {
      const hash = verifyMatch[1]!.toLowerCase() as `0x${string}`;
      const entry = agents.get(hash);
      if (!entry || !entry.opts.valid) {
        sendJson(res, 404, { code: "AGENT_NOT_FOUND", message: "Agent not found" });
        return;
      }
      sendJson(res, 200, buildResponse(entry));
      return;
    }
    if (url === "/health" || url === "/v1/health") {
      sendJson(res, 200, { ok: true, mock: true });
      return;
    }
    sendJson(res, 404, { code: "NOT_FOUND", message: `Unknown endpoint: ${url}` });
  }

  const server: Server = createServer(handleRequest);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, "127.0.0.1", resolve);
  });

  const address = server.address();
  const port = typeof address === "object" && address ? address.port : (opts.port ?? 4001);
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    get port() {
      return port;
    },
    get url() {
      return baseUrl;
    },
    registerAgent(agentId: string, agentOpts: MockAgentOptions = {}): void {
      const parsed = parseAgentIdSimple(agentId);
      if (!parsed) throw new Error(`Invalid agent ID: "${agentId}"`);
      const { domain, path } = parsed;
      const hash = computeAgentHash(domain, path);
      const anchoredAt = agentOpts.anchoredAt ?? new Date().toISOString();
      agents.set(hash, {
        agentId,
        domain,
        path,
        hash,
        opts: {
          valid: agentOpts.valid ?? true,
          domainStatus: agentOpts.domainStatus ?? "active",
          agentType: agentOpts.agentType ?? "public",
          anchoredAt,
          issuer: agentOpts.issuer ?? "",
          renewedAt: agentOpts.renewedAt ?? anchoredAt,
          expiresAt:
            agentOpts.expiresAt ??
            new Date(new Date(anchoredAt).getTime() + 365 * 24 * 60 * 60 * 1_000).toISOString(),
        },
      });
    },
    reset(): void {
      agents.clear();
    },
    stop(): Promise<void> {
      return new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
