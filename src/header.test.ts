import { describe, it, expect } from "vitest";
import { encodeIdentityHeader, decodeIdentityHeader, AGT_IDENTITY_HEADER } from "./header.js";
import { BindAgtError } from "bindagt";
import type { AGT9303Document } from "./types.js";

const VALID_DOC: AGT9303Document = {
  identity: {
    agent_id: "agt://example.com/agent1",
    protocol: "AGT-9303:1.4",
    issuer: "bindagt.com",
    domain: "example.com",
    agent_path: "agent1",
    agent_type: "public",
    registered_at: 1700000000,
  },
  verification: {
    domain_verified: true,
    domain_status: "active",
    onchain_hash: ("0x" + "aa".repeat(32)) as `0x${string}`,
    onchain_network: "ethereum",
    onchain_url: "https://etherscan.io/tx/0xaaaa",
    issuer_address: ("0x" + "bb".repeat(20)) as `0x${string}`,
    domain_renewed_at: 1700000000,
    domain_expires_at: 1731536000,
    verify_url: "https://api.bindagt.com/v1/verify/0xaaaa",
  },
};

describe("AGT_IDENTITY_HEADER", () => {
  it("is the agreed header name, no deprecated X- prefix", () => {
    expect(AGT_IDENTITY_HEADER).toBe("AGT-Identity");
  });
});

describe("encodeIdentityHeader / decodeIdentityHeader — roundtrip", () => {
  it("decodes exactly what was encoded", () => {
    const encoded = encodeIdentityHeader(VALID_DOC);
    const decoded = decodeIdentityHeader(encoded);
    expect(decoded).toEqual(VALID_DOC);
  });

  it("produces a base64url string (no +, /, or = padding)", () => {
    const encoded = encodeIdentityHeader(VALID_DOC);
    expect(encoded).not.toMatch(/[+/=]/);
  });

  it("decodes a private-agent document (agent_id/agent_path omitted)", () => {
    const privateDoc: AGT9303Document = {
      identity: {
        protocol: "AGT-9303:1.4",
        issuer: "bindagt.com",
        domain: "example.com",
        agent_type: "private",
        registered_at: 1700000000,
      },
      verification: VALID_DOC.verification,
    };
    const decoded = decodeIdentityHeader(encodeIdentityHeader(privateDoc));
    expect(decoded).toEqual(privateDoc);
    expect(decoded.identity).not.toHaveProperty("agent_id");
  });
});

describe("decodeIdentityHeader — rejects malformed input", () => {
  it("throws BindAgtError(INVALID_AGENT_ID) for non-base64url input", () => {
    expect(() => decodeIdentityHeader("not valid base64url!!!")).toThrow(
      expect.objectContaining({ code: "INVALID_AGENT_ID" })
    );
  });

  it("throws BindAgtError(INVALID_AGENT_ID) for base64url that isn't JSON", () => {
    const garbage = Buffer.from("this is not json").toString("base64url");
    expect(() => decodeIdentityHeader(garbage)).toThrow(
      expect.objectContaining({ code: "INVALID_AGENT_ID" })
    );
  });

  it("throws BindAgtError(INVALID_AGENT_ID) for JSON missing the identity block", () => {
    const partial = Buffer.from(JSON.stringify({ verification: VALID_DOC.verification })).toString(
      "base64url"
    );
    expect(() => decodeIdentityHeader(partial)).toThrow(
      expect.objectContaining({ code: "INVALID_AGENT_ID" })
    );
  });

  it("throws BindAgtError(INVALID_AGENT_ID) for JSON missing the verification block", () => {
    const partial = Buffer.from(JSON.stringify({ identity: VALID_DOC.identity })).toString(
      "base64url"
    );
    expect(() => decodeIdentityHeader(partial)).toThrow(
      expect.objectContaining({ code: "INVALID_AGENT_ID" })
    );
  });

  it("throws BindAgtError(INVALID_AGENT_ID) when a required identity field is missing", () => {
    const broken = {
      identity: { protocol: "AGT-9303:1.4", issuer: "bindagt.com" }, // missing domain/agent_type/registered_at
      verification: VALID_DOC.verification,
    };
    const encoded = Buffer.from(JSON.stringify(broken)).toString("base64url");
    expect(() => decodeIdentityHeader(encoded)).toThrow(
      expect.objectContaining({ code: "INVALID_AGENT_ID" })
    );
  });

  it("throws BindAgtError(INVALID_AGENT_ID) when a required verification field is missing", () => {
    const broken = {
      identity: VALID_DOC.identity,
      verification: { domain_verified: true, domain_status: "active" }, // missing the rest
    };
    const encoded = Buffer.from(JSON.stringify(broken)).toString("base64url");
    expect(() => decodeIdentityHeader(encoded)).toThrow(
      expect.objectContaining({ code: "INVALID_AGENT_ID" })
    );
  });

  it("rejects a document with extra root-level fields (§4.1: exactly two blocks)", () => {
    const withExtra = { ...VALID_DOC, extra_field: "not allowed" };
    const encoded = Buffer.from(JSON.stringify(withExtra)).toString("base64url");
    expect(() => decodeIdentityHeader(encoded)).toThrow(
      expect.objectContaining({ code: "INVALID_AGENT_ID" })
    );
  });

  it("error instance is a real BindAgtError (instanceof check)", () => {
    try {
      decodeIdentityHeader("garbage");
      expect.fail("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(BindAgtError);
    }
  });
});
