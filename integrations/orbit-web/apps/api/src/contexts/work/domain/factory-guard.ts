// PURE SOFTWARE FACTORY ROUTING GUARD (Work domain, ADR 0065 §5):
// Single authoritative rule deciding whether a destination may receive or mutate work.
// A Software Factory destination (either the SOFTWARE_FACTORY department or its single engineer)
// accepts work ONLY via an internal transaction-scoped owner-authorized transfer binding,
// and an existing Factory assignment may never move to or from an ordinary employee via handover.
import { FACTORY_SYSTEM_KIND } from "@orbit-web/contracts";

export interface FactoryDestinationFacts {
  departmentSystemKind: string | null;
  employeeDepartmentSystemKind: string | null;
}

export interface FactoryTransferBinding {
  readonly accountId: string;
  readonly departmentId: string;
  readonly employeeId: string;
  readonly orderId: string;
  readonly transferDecisionId: string;
  readonly transferDigest: string;
  readonly requirementDigest: string;
}

export const isFactoryDestination = (facts: FactoryDestinationFacts): boolean =>
  facts.departmentSystemKind === FACTORY_SYSTEM_KIND || facts.employeeDepartmentSystemKind === FACTORY_SYSTEM_KIND;

export interface FactoryGuardVerdict {
  readonly allowed: boolean;
  readonly code: "factory_transfer_required" | "factory_handover_forbidden" | null;
  readonly message: string | null;
}

export function guardFactoryCreation(
  accountId: string,
  resolved: { departmentId: string | null; employeeId: string },
  facts: FactoryDestinationFacts,
  binding: FactoryTransferBinding | null,
): FactoryGuardVerdict {
  if (!isFactoryDestination(facts)) {
    if (binding !== null) {
      return {
        allowed: false,
        code: "factory_transfer_required",
        message: "A Software Factory transfer binding cannot target a non-Factory destination.",
      };
    }
    return { allowed: true, code: null, message: null };
  }
  if (
    binding === null ||
    binding.accountId !== accountId ||
    binding.employeeId !== resolved.employeeId ||
    (resolved.departmentId !== null && binding.departmentId !== resolved.departmentId)
  ) {
    return {
      allowed: false,
      code: "factory_transfer_required",
      message: "Software Factory accepts work exclusively through an explicit owner-authorized requirement transfer (/api/factory/requirements/:id/transfer).",
    };
  }
  return { allowed: true, code: null, message: null };
}

export function guardFactoryHandover(
  fromFacts: FactoryDestinationFacts,
  toFacts: FactoryDestinationFacts,
): FactoryGuardVerdict {
  if (isFactoryDestination(fromFacts) || isFactoryDestination(toFacts)) {
    return {
      allowed: false,
      code: "factory_handover_forbidden",
      message: "Software Factory assignments cannot be handed over to or from ordinary employees.",
    };
  }
  return { allowed: true, code: null, message: null };
}
