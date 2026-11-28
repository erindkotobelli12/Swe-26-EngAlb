import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { auditTimestamp, getEvaluationDate } from "@/lib/clock";
import { READINESS_LEVELS } from "@/domain/types";
import { audit } from "@/modules/audit";
import { recomputeCase } from "@/modules/case/recompute";
import { DecisionError } from "@/modules/detective/decisions";
import { changePhase } from "@/modules/phase/transition";
import { loadCaseState } from "@/modules/case/loadCaseState";
import { evaluateReadiness } from "@/modules/readiness/evaluate";
import { addTrainedSkills } from "@/modules/requirements/service";
import { GATE_LABEL } from "@/domain/types";
import { assertAllowed, type Principal } from "@/modules/permissions";

/**
 * The only path to a validated readiness level. Human Technical Lead only, with a mandatory comment that is stored as
 * evidence (plus any linked sources), so every validation stays traceable.
 * No AI module imports this file (enforced by tests/unit/permissions.test.ts).
 */
export const ValidationSchema = z.object({
  employeeId: z.string().min(1),
  state: z.enum(["APPROVED", "REJECTED", "NEEDS_MORE_EVIDENCE"]),
  validatedLevel: z.enum(READINESS_LEVELS).optional(),
  /** Optional: sources the decision relies on. When none are given, the comment itself is stored as the evidence. */
  evidenceIds: z.array(z.string().min(1)).default([]),
  comment: z.string().trim().min(10, "Explain the decision (at least 10 characters)").max(2000),
});

export async function recordValidation(input: z.input<typeof ValidationSchema>, principal: Principal, db: PrismaClient = prisma): Promise<string> {
  const data = ValidationSchema.parse(input);
  await assertAllowed(principal, "validation.record", { employeeId: data.employeeId }, db);
  if (data.state === "APPROVED" && !data.validatedLevel) throw new DecisionError("Choose the readiness level you are validating.");
  if (data.state === "APPROVED" && ["UNKNOWN", "PRE_ONBOARDING", "BLOCKED"].includes(data.validatedLevel!)) throw new DecisionError("That level cannot be validated as readiness.");
  const caseRow = await db.onboardingCase.findUnique({ where: { employeeId: data.employeeId }, include: { employee: true } });
  if (!caseRow) throw new DecisionError("Unknown case.");
  // A readiness level can only be validated for someone who is not blocked and has no open conflict; independent
  // readiness additionally needs every other readiness gate (e.g. access working, independent work observed).
  if (data.state === "APPROVED") {
    const state = await loadCaseState(data.employeeId, db);
    const result = state ? evaluateReadiness(state) : null;
    if (result?.assessed === "BLOCKED") throw new DecisionError(`${caseRow.employee.name} is blocked, so no readiness level can be validated yet. ${result.assessedReasons.join(" ")}`);
    if (result?.gates.find((g) => g.id === "NO_MATERIAL_CONFLICT")?.status !== "SATISFIED") throw new DecisionError("Resolve the open conflict first (Findings), then validate.");
    const open = data.validatedLevel === "INDEPENDENTLY_READY" && result ? result.gates.filter((g) => g.id !== "TECH_VALIDATION_APPROVED" && g.status !== "SATISFIED") : [];
    if (open.length) throw new DecisionError(`Not ready yet. Still open: ${open.map((g) => GATE_LABEL[g.id].toLowerCase()).join("; ")}.`);
  }
  const evidence = await db.evidence.findMany({ where: { id: { in: data.evidenceIds } } });
  const belongs = (e: (typeof evidence)[number]) => e.employeeId === data.employeeId || (e.employeeId === null && e.projectId !== null && e.projectId === caseRow.employee.projectId);
  if (evidence.length !== data.evidenceIds.length || !evidence.every(belongs)) {
    throw new DecisionError("Every linked evidence record must exist and belong to this case.");
  }
  // The Technical Lead's own statement is evidence: store it verbatim and link it to the decision.
  const noteId = `EV-${Date.now().toString(36).toUpperCase()}`;
  await db.evidence.create({
    data: {
      id: noteId, title: `Technical validation note: ${caseRow.employee.name}`, sourceType: "VALIDATION_NOTE", author: principal.name, senderRole: "TECH_LEAD", authorityLevel: "AUTHORITATIVE",
      recipients: "[]", timestamp: getEvaluationDate(), content: data.comment, employeeId: data.employeeId, projectId: caseRow.employee.projectId, caseId: caseRow.id,
      reviewStatus: "APPROVED", ingestedAt: auditTimestamp(), ingestedBy: principal.userId, sourceRef: "Recorded with the technical validation decision",
    },
  });
  data.evidenceIds = [noteId, ...data.evidenceIds];
  const v = await db.readinessValidation.create({
    data: {
      caseId: caseRow.id, state: data.state, validatedLevel: data.state === "APPROVED" ? data.validatedLevel : null, reviewerRole: "TECH_LEAD",
      reviewerName: principal.name, reviewerId: principal.userId, evidenceId: data.evidenceIds[0], evidenceIds: JSON.stringify(data.evidenceIds), comment: data.comment, timestamp: auditTimestamp(),
    },
  });
  const actor = { userId: principal.userId, label: principal.name, role: principal.role };
  await audit({
    actor, action: "READINESS_VALIDATION_RECORDED", entityType: "ReadinessValidation", entityId: v.id, employeeId: data.employeeId,
    before: { validatedStatus: caseRow.validatedStatus }, after: { state: data.state, validatedLevel: v.validatedLevel },
    evidenceIds: data.evidenceIds, details: `Technical validation: ${data.state.replaceAll("_", " ").toLowerCase()}${v.validatedLevel ? ` (${v.validatedLevel})` : ""} — ${data.comment}`,
  }, db);
  // READY is reachable only here: a human Technical Lead's approved validation of independent readiness.
  if (data.state === "APPROVED" && data.validatedLevel === "INDEPENDENTLY_READY") {
    const moved = await changePhase(db, { employeeId: data.employeeId, to: "READY", reason: `Technical Lead validated independent readiness: ${data.comment}`, actor, allowedFrom: ["ONBOARDING"] });
    // Finishing onboarding earns the skills the project trained.
    if (moved) await addTrainedSkills(db, data.employeeId, actor);
  }
  await recomputeCase(data.employeeId, `technical validation ${data.state.toLowerCase()}`, actor, db);
  return v.id;
}
