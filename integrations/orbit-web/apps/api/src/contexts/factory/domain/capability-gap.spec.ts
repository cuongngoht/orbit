import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { classifyCapabilityGap, validateCapabilityCommands } from "./capability-gap.js";

describe("factory capability gap 6-category classifier & collision guard", () => {
  test("never generates around a permission or credential denial", () => {
    const denied = classifyCapabilityGap({
      transport: "postgres-wire",
      semanticContract: "orbit.state.read",
      hasActiveCompatibleCapability: false,
      hasLivePermission: false,
      hasValidCredentials: true,
      hasTrustedPrimitive: true,
      requiresPrivilegedDriver: false,
      missingEnvironmentDependency: false,
      isInstructionWorkflowOnly: false,
    });
    assert.equal(denied.category, "PERMISSION_OR_CREDENTIAL_GAP");
    assert.equal(denied.canAutoDraft, false);
  });

  test("classifies postgres-wire with trusted primitive as ADAPTER_GAP_WITH_TRUSTED_PRIMITIVE and reuses once active", () => {
    const gap = classifyCapabilityGap({
      transport: "postgres-wire",
      semanticContract: "orbit.state.read",
      hasActiveCompatibleCapability: false,
      hasLivePermission: true,
      hasValidCredentials: true,
      hasTrustedPrimitive: true,
      requiresPrivilegedDriver: false,
      missingEnvironmentDependency: false,
      isInstructionWorkflowOnly: false,
    });
    assert.equal(gap.category, "ADAPTER_GAP_WITH_TRUSTED_PRIMITIVE");
    assert.equal(gap.canAutoDraft, true);

    const reuse = classifyCapabilityGap({
      transport: "postgres-wire",
      semanticContract: "orbit.state.read",
      hasActiveCompatibleCapability: true,
      activeCapabilityId: "cap-1",
      hasLivePermission: true,
      hasValidCredentials: true,
      hasTrustedPrimitive: true,
      requiresPrivilegedDriver: false,
      missingEnvironmentDependency: false,
      isInstructionWorkflowOnly: false,
    });
    assert.equal(reuse.category, "REUSABLE_CAPABILITY");
    assert.equal(reuse.activeCapabilityId, "cap-1");
  });

  test("isolates unsupported privileged drivers and rejects command collisions with built-in or active tools", () => {
    const priv = classifyCapabilityGap({
      transport: "oracle-oci-native",
      semanticContract: "orbit.state.read",
      hasActiveCompatibleCapability: false,
      hasLivePermission: true,
      hasValidCredentials: true,
      hasTrustedPrimitive: false,
      requiresPrivilegedDriver: true,
      missingEnvironmentDependency: false,
      isInstructionWorkflowOnly: false,
    });
    assert.equal(priv.category, "UNSUPPORTED_PRIVILEGED_DRIVER");
    assert.equal(priv.canAutoDraft, false);

    const colBuiltin = validateCapabilityCommands(["read_file"], new Set());
    assert.equal(colBuiltin.ok, false);
    const colActive = validateCapabilityCommands(["pg_state_read"], new Set(["pg_state_read"]));
    assert.equal(colActive.ok, false);
    const ok = validateCapabilityCommands(["pg_quotes_read"], new Set(["pg_state_read"]));
    assert.equal(ok.ok, true);
  });
});
