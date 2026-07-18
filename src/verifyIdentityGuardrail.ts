// Consumer side of the plugin (DX_Spec.md §6.2, D5). Verified in Fase 2
// (new/Analisis/OpenAI_SDK_Plugin_Mechanism.md Parte 1.c): InputGuardrails
// never see raw HTTP headers, only the model input and a developer-supplied
// `context`. So this guardrail reads a field the OPERATOR must populate
// themselves from their own HTTP layer before calling run(agent, input,
// {context}) — that wiring can't be hidden by the SDK, and is documented in
// the README, not silently assumed. The guardrail itself is still one line
// to register (Parte 5 of the findings doc: this is the one place D5's
// "zero config" framing doesn't hold, and it's a property of the SDK's
// architecture, not a shortcut taken here.
//
// Verification is always LIVE (verify() from the SDK core, never trusting
// the attached document's own claims about its current state) — this is
// what makes a stale cached header harmless: by the time it's checked, an
// intervening suspension/transfer is already reflected in the live result.

import { verify, BindAgtError } from "bindagt";
import type { InputGuardrail, InputGuardrailFunctionArgs, GuardrailFunctionOutput } from "@openai/agents";
import { decodeIdentityHeader } from "./header.js";

export interface VerifyIdentityGuardrailOptions {
  /**
   * Field name on the object passed as run()'s `context` option that holds
   * the raw AGT-Identity header value. Default: "agtIdentityHeader".
   */
  contextField?: string;
  /**
   * Reject the request outright when no header is present. Default: false
   * — an absent header passes through as an unidentified/anonymous caller
   * (outputInfo.verified === false), matching how most of the web treats a
   * missing optional auth header; set true to require identification.
   */
  required?: boolean;
  /** Passed through to verify() — override the BindAgt API base URL. */
  apiUrl?: string;
}

/**
 * Verifies the AGT-9303 identity of an inbound caller. Register it on
 * `inputGuardrails: [verifyIdentityGuardrail()]` — one line. The operator
 * must separately extract the AGT-Identity header from their own HTTP
 * layer and pass it into run()'s context under the same field name (see
 * this package's README).
 */
export function verifyIdentityGuardrail(opts: VerifyIdentityGuardrailOptions = {}): InputGuardrail {
  const contextField = opts.contextField ?? "agtIdentityHeader";
  const required = opts.required ?? false;

  return {
    name: "bindagt-identity",
    execute: async (args: InputGuardrailFunctionArgs): Promise<GuardrailFunctionOutput> => {
      const contextValue = args.context.context;
      const raw =
        typeof contextValue === "object" && contextValue !== null
          ? (contextValue as Record<string, unknown>)[contextField]
          : undefined;

      if (raw === undefined || raw === null) {
        if (required) {
          return { tripwireTriggered: true, outputInfo: { reason: "missing_header" } };
        }
        return { tripwireTriggered: false, outputInfo: { verified: false, reason: "no_header" } };
      }
      if (typeof raw !== "string") {
        return { tripwireTriggered: true, outputInfo: { reason: "invalid_header_type" } };
      }

      let attached;
      try {
        attached = decodeIdentityHeader(raw);
      } catch (err) {
        return {
          tripwireTriggered: true,
          outputInfo: { reason: "malformed_header", error: err instanceof Error ? err.message : String(err) },
        };
      }

      // §4.4: an agent_type this system doesn't recognise/support is
      // rejected by default, not accepted implicitly. "ephemeral" is a
      // defined AGT-9303 value but deferred to v2 (SEC-04) — not
      // verifiable by this v1 plugin, so it's rejected on its face,
      // before ever calling out to verify().
      if (attached.identity.agent_type !== "public" && attached.identity.agent_type !== "private") {
        return {
          tripwireTriggered: true,
          outputInfo: { reason: "unsupported_agent_type", agentType: attached.identity.agent_type },
        };
      }

      // Live verification always overrides the attached document — never
      // trust the caller's own claim about current status.
      const agentIdForVerify = attached.identity.agent_id ?? attached.verification.onchain_hash;
      let live;
      try {
        live = await verify(agentIdForVerify, opts.apiUrl !== undefined ? { apiUrl: opts.apiUrl } : {});
      } catch (err) {
        const reason = err instanceof BindAgtError ? err.code : "unknown";
        return { tripwireTriggered: true, outputInfo: { reason: "verification_failed", cause: reason } };
      }

      if (!live.valid) {
        return { tripwireTriggered: true, outputInfo: { reason: "not_valid", domainStatus: live.domainStatus } };
      }

      return { tripwireTriggered: false, outputInfo: { verified: true, identity: live } };
    },
  };
}
