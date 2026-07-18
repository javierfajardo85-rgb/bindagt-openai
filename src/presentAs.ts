// Emitter side of the plugin (DX_Spec.md §6.2, D5). There is no SDK-level
// hook to intercept a tool's outbound HTTP calls (verified in Fase 2 —
// new/Analisis/OpenAI_SDK_Plugin_Mechanism.md Parte 1.b): a FunctionTool's
// execute() is arbitrary developer JS. presentAs() is therefore a plain
// function the developer calls explicitly inside their own tool, returning
// a fetch wrapper pre-configured with the AGT-Identity header — still one
// line to use, matching D5's wow criterion for this side.

import { computeAgentHash, parseAgentId, BindAgtError } from "bindagt";
import type { AGT9303Document } from "./types.js";
import { AGT_IDENTITY_HEADER, assertAgt9303Shape, encodeIdentityHeader } from "./header.js";

const DEFAULT_API_URL = "https://api.bindagt.com/v1";

export interface PresentAsOptions {
  /** Override the BindAgt API base URL. Falls back to BINDAGT_API_URL, then the public API. */
  apiUrl?: string;
  /** Timeout in ms for fetching the document (default 10_000). */
  timeoutMs?: number;
}

export interface PresentedIdentity {
  /** The AGT-9303 document fetched for this agent. */
  document: AGT9303Document;
  /**
   * A fetch-compatible function that attaches this agent's AGT-Identity
   * header to every outbound call made through it. Use it in place of the
   * global fetch inside a tool's execute() when calling another agent.
   *
   * Does not manage rotation or caching — call presentAs() again for a
   * fresh document; that is the operator's responsibility (DX_Spec §6.2).
   */
  fetch: typeof globalThis.fetch;
}

/**
 * Presents this agent's AGT-9303 identity for outbound HTTP calls.
 * One line: `const { fetch } = await presentAs("agt://mydomain.com/myagent")`.
 */
export async function presentAs(
  agentId: string,
  opts: PresentAsOptions = {}
): Promise<PresentedIdentity> {
  // Reuses the SDK core's own normalization/validation/hashing — never
  // reimplemented here (project rule: reutilizar, no reimplementar).
  const { domain, path } = parseAgentId(agentId);
  const hash = computeAgentHash(domain, path);

  const apiUrl = (opts.apiUrl ?? process.env["BINDAGT_API_URL"] ?? DEFAULT_API_URL).replace(/\/$/, "");
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const url = `${apiUrl}/verify/${hash}`;

  let res: Response;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      res = await fetch(url, { headers: { Accept: "application/json" }, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    throw new BindAgtError(
      "NETWORK_ERROR",
      isAbort ? "Request timed out" : `Network error: ${String(err)}`,
      { cause: String(err) }
    );
  }

  if (res.status === 404) {
    throw new BindAgtError("AGENT_NOT_FOUND", `Agent not found: "${agentId}"`, { status: 404 });
  }
  if (!res.ok) {
    throw new BindAgtError("ORACLE_UNAVAILABLE", `BindAgt API returned HTTP ${res.status}`, {
      status: res.status,
    });
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch (err) {
    throw new BindAgtError("UNKNOWN", "BindAgt API returned a non-JSON response", {
      cause: String(err),
    });
  }
  // Never attach a document that doesn't conform to §4 — throws
  // BindAgtError(INVALID_AGENT_ID) if the API's response is malformed.
  assertAgt9303Shape(body);

  const encoded = encodeIdentityHeader(body);
  const identifiedFetch: typeof globalThis.fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set(AGT_IDENTITY_HEADER, encoded);
    return fetch(input, { ...init, headers });
  };

  return { document: body, fetch: identifiedFetch };
}
