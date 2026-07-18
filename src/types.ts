// AGT-9303 document types — AGT-9303_Standard.md v1.4.2 §4.
// Manually mirrored from @bindagt/types (the monorepo's canonical source
// of truth, packages/types/src/agt9303.ts) — that package is workspace-
// private and can't be a published dependency here, the same reason the
// bindagt SDK's own src/types.ts mirrors its subset instead of importing
// it. Keep this in sync by hand whenever the standard's document shape
// changes; the monorepo's structural contract test (apps/api/src/routes/
// verify.contract.test.ts) only guards the monorepo's own packages, not
// this standalone copy.

export type Agt9303DomainStatus =
  | "active"
  | "transfer_pending"
  | "suspended"
  | "expired"
  | "transferred"
  | "transfer_expired";

export type Agt9303AgentType = "public" | "private" | "ephemeral";

export interface IdentityBlock {
  /** Omitted for private agents (§4.2). */
  agent_id?: string;
  protocol: string; // "AGT-9303:1.4"
  issuer: string;   // "bindagt.com" for BindAgt-issued documents
  domain: string;
  /** Omitted for private agents (§4.2). */
  agent_path?: string;
  agent_type: Agt9303AgentType;
  registered_at: number; // unix seconds
}

export interface VerificationBlock {
  domain_verified: true; // §4.3: false never appears in an emitted document
  domain_status: Agt9303DomainStatus;
  onchain_hash: `0x${string}`;
  onchain_network: "ethereum";
  onchain_url: string;
  /** Optional for BindAgt (§4.3); BindAgt includes it anyway. */
  issuer_address?: `0x${string}`;
  domain_renewed_at: number; // unix seconds
  domain_expires_at: number; // unix seconds
  verify_url: string;
}

export interface AGT9303Document {
  identity: IdentityBlock;
  verification: VerificationBlock;
}

export const AGT9303_PROTOCOL = "AGT-9303:1.4";
