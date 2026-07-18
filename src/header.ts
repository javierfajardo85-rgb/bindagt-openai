// Transport of an AGT-9303 document over an HTTP header. Shared by both the
// emitter (presentAs) and consumer (verifyIdentityGuardrail) sides of the
// plugin. Guia_Ejecucion_Fases_AGT9303_Plugin.md Parte 1, decision 2: header
// name is "AGT-Identity" (no "X-" prefix, deprecated by RFC 6648), value is
// base64url of the compact JSON document — avoids control-character/quoting
// issues a raw JSON header value would have.

import { BindAgtError } from "bindagt";
import type { AGT9303Document } from "./types.js";

export const AGT_IDENTITY_HEADER = "AGT-Identity";

const REQUIRED_IDENTITY_FIELDS = [
  "protocol",
  "issuer",
  "domain",
  "agent_type",
  "registered_at",
] as const;

const REQUIRED_VERIFICATION_FIELDS = [
  "domain_verified",
  "domain_status",
  "onchain_hash",
  "onchain_network",
  "onchain_url",
  "domain_renewed_at",
  "domain_expires_at",
  "verify_url",
] as const;

export function encodeIdentityHeader(doc: AGT9303Document): string {
  return Buffer.from(JSON.stringify(doc)).toString("base64url");
}

export function decodeIdentityHeader(value: string): AGT9303Document {
  let json: string;
  try {
    json = Buffer.from(value, "base64url").toString("utf8");
  } catch (err) {
    throw new BindAgtError("INVALID_AGENT_ID", `Malformed AGT-Identity header: not base64url`, {
      cause: String(err),
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    throw new BindAgtError("INVALID_AGENT_ID", `Malformed AGT-Identity header: not valid JSON`, {
      cause: String(err),
    });
  }

  assertAgt9303Shape(parsed);
  return parsed;
}

// Structural validation only (presence + coarse typeof of required fields,
// §4.1's "exactly two root blocks" rule) — not a full schema validator.
// Deliberately doesn't check every field's exact type/format; the consumer
// side always re-verifies live against L1/API (see verifyIdentityGuardrail),
// so a subtly-wrong-but-structurally-valid document fails verification
// there, not here. Exported so presentAs.ts can validate a freshly-fetched
// document without duplicating this check.
export function assertAgt9303Shape(value: unknown): asserts value is AGT9303Document {
  const fail = (reason: string): never => {
    throw new BindAgtError("INVALID_AGENT_ID", `Malformed AGT-9303 document: ${reason}`);
  };

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail("root is not an object");
  }
  const root = value as Record<string, unknown>;
  const rootKeys = Object.keys(root).sort();
  if (rootKeys.length !== 2 || rootKeys[0] !== "identity" || rootKeys[1] !== "verification") {
    fail(`expected exactly {identity, verification}, got {${rootKeys.join(", ")}}`);
  }

  const identity = root["identity"];
  if (typeof identity !== "object" || identity === null || Array.isArray(identity)) {
    fail("identity is not an object");
  }
  for (const field of REQUIRED_IDENTITY_FIELDS) {
    if (!(field in (identity as Record<string, unknown>))) {
      fail(`identity.${field} is missing`);
    }
  }

  const verification = root["verification"];
  if (typeof verification !== "object" || verification === null || Array.isArray(verification)) {
    fail("verification is not an object");
  }
  for (const field of REQUIRED_VERIFICATION_FIELDS) {
    if (!(field in (verification as Record<string, unknown>))) {
      fail(`verification.${field} is missing`);
    }
  }
}
