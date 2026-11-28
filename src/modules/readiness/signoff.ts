import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { auditTimestamp, getEvaluationDate } from "@/lib/clock";
import { GATE_IDS, GATE_LABEL, type GateId } from "@/domain/types";
import { audit, type Actor } from "@/modules/audit";
import { recomputeCase } from "@/modules/case/recompute";
import { DecisionError } from "@/modules/detective/decisions";
import { assertAllowed, type Principal } from "@/modules/permissions";

/**
 * The project's Technical Lead can tick a readiness check off ("mark done") with a short note, or undo that tick.
 * A tick is the Technical Lead's own statement: stored verbatim as evidence with an approved claim `gate.<ID>` =
 * DONE / UNDONE, audited, and shown as "Marked done by …". The technical sign-off check itself is not tickable — it is
 * the validation decision.
 */
export const SIGNABLE_GATES = GATE_IDS.filter((g) => g !== "TECH_VALIDATION_APPROVED");
export const SignoffSchema = z.object({
  employeeId: z.string().min(1),
  gateId: z.enum(SIGNABLE_GATES as [GateId, ...GateId[]]),
  done: z.boolean(),
  note: z.string().trim().min(3, "Add a short note (at least 3 characters)").max(500),
});

const actorOf = (p: Principal): Actor => ({ userId: p.userId, label: p.name, role: p.role });

export async function signOffGate(raw: unknown, principal: Principal, db: PrismaClient = prisma): Promise<void> {
  const input = SignoffSchema.parse(raw);
  await assertAllowed(principal, "gate.signoff", { employeeId: input.employeeId }, db);
  const c = await db.onboardingCase.findUnique({ where: { employeeId: input.employeeId }, include: { employee: true } });
  if (!c) throw new DecisionError("Unknown case.");
  const label = GATE_LABEL[input.gateId];
  const content = input.done ? `Marked "${label}" as done: ${input.note}` : `Undid the sign-off of "${label}": ${input.note}`;
  const evidenceId = `EV-${Date.now().toString(36).toUpperCase()}`;
  const at = auditTimestamp();
  await db.evidence.create({
    data: {
      id: evidenceId, title: `${input.done ? "Marked done" : "Sign-off undone"}: ${label}`, sourceType: "GATE_SIGNOFF", author: principal.name, senderRole: "TECH_LEAD", authorityLevel: "AUTHORITATIVE",
      recipients: "[]", timestamp: getEvaluationDate(), content, employeeId: input.employeeId, projectId: c.employee.projectId, caseId: c.id, reviewStatus: "APPROVED",
      ingestedAt: at, ingestedBy: principal.userId, sourceRef: "Readiness check ticked off by the Technical Lead in OnboardIQ",
    },
  });
  await db.evidenceClaim.create({
    data: { evidenceId, entity: input.employeeId, field: `gate.${input.gateId}`, extractedValue: input.done ? "DONE" : "UNDONE", excerpt: content, excerptVerified: true, effectiveDate: getEvaluationDate(), origin: "HUMAN", reviewStatus: "APPROVED", reviewerId: principal.userId, reviewedAt: at, reviewReason: "Technical Lead sign-off" },
  });
  await audit({
    actor: actorOf(principal), action: input.done ? "GATE_SIGNED_OFF" : "GATE_SIGNOFF_UNDONE", entityType: "OnboardingCase", entityId: c.id, employeeId: input.employeeId,
    before: { gate: input.gateId }, after: { gate: input.gateId, done: input.done }, evidenceIds: [evidenceId], details: `${c.employee.name}: ${content}`,
  }, db);
  await recomputeCase(input.employeeId, `${label} ${input.done ? "marked done" : "sign-off undone"}`, actorOf(principal), db);
}
