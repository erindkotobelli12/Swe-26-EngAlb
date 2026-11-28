import type { CaseState } from "@/domain/types";
import { ACCESS_STATUS_LABEL, roleLabel } from "@/lib/labels";

/**
 * What would unblock a case, in plain steps with who acts and where. Pure and deterministic; mirrors the rules in
 * readiness/evaluate.ts (blocked = required access not working with no knowledge transfer under way, or the tracker
 * reports Blocked without a recorded cause).
 */
export type UnblockStep = { what: string; who: string; how: string };

export function unblockSteps(state: CaseState): UnblockStep[] {
  const name = state.employee.name.split(" ")[0];
  const steps: UnblockStep[] = [];
  for (const a of state.access.filter((x) => x.required && x.status !== "USABLE")) {
    const owner = a.owner ?? (a.handlerRole ? roleLabel(a.handlerRole) : "the owner (not recorded yet)");
    if (a.status === "PROVISIONED") {
      steps.push({ what: `${name} confirms ${a.application} works`, who: state.employee.name, how: "My onboarding → Confirm it works" });
    } else if (a.status === "APPROVED") {
      steps.push({ what: `Set up ${a.application} (approved, not set up yet)`, who: owner, how: "Update access → Set up, not yet confirmed; then the employee confirms it works" });
    } else {
      steps.push({ what: `Get ${a.application} approved and set up (now: ${ACCESS_STATUS_LABEL[a.status].toLowerCase()})`, who: owner, how: "Update access as it moves on; then the employee confirms it works" });
    }
  }
  if (!steps.length && /blocked/i.test(state.employee.trackerStatus)) {
    steps.push({ what: "Find out what blocks them: the tracker says Blocked but no cause is recorded", who: state.people.lineManager?.name ?? state.people.lineManagerText ?? "the Line Manager", how: "Follow-ups, then add the answer as evidence" });
  }
  return steps;
}
