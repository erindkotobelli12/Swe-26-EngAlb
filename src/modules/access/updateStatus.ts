import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { auditTimestamp, getEvaluationDate } from "@/lib/clock";
import { evidenceAuthority } from "@/domain/authority";
import { ACCESS_STATUS_LABEL, roleLabel } from "@/lib/labels";
import { audit, type Actor } from "@/modules/audit";
import { recomputeCase, type RecomputeSummary } from "@/modules/case/recompute";
import { applyClaim } from "@/modules/evidence/fieldMapper";
import { PipelineError } from "@/modules/evidence/pipeline";
import { assertAllowed, type Principal } from "@/modules/permissions";

/**
 * A person who handles a case (phase owner, Line Manager, or HR for someone blocked) records how an access request
 * stands now — e.g. "Helix Service Desk is set up" — and who handles the next step. The statement is stored verbatim as
 * evidence and applied through the whitelisted field mapper, exactly like an approved claim. "Working" is not offered:
 * only the employee confirms successful use (My onboarding → Confirm it works).
 */
export const ACCESS_UPDATE_STATUSES = ["REQUESTED", "APPROVAL_PENDING", "APPROVED", "PROVISIONED", "REJECTED"] as const;
export const AccessUpdateSchema = z.object({
  accessId: z.string().min(1),
  status: z.enum(ACCESS_UPDATE_STATUSES),
  owner: z.string().trim().max(120).optional(),
  note: z.string().trim().min(3, "Say what changed (at least 3 characters)").max(500),
});

const actorOf = (p: Principal): Actor => ({ userId: p.userId, label: p.name, role: p.role });

export async function updateAccessStatus(raw: unknown, principal: Principal, db: PrismaClient = prisma): Promise<RecomputeSummary | null> {
  const input = AccessUpdateSchema.parse(raw);
  const access = await db.accessRequest.findUnique({ where: { id: input.accessId }, include: { employee: { include: { case: true } } } });
  if (!access?.employee.case) throw new PipelineError("Unknown access request.");
  await assertAllowed(principal, "access.update", { employeeId: access.employeeId }, db);
  if (access.status === "USABLE") throw new PipelineError(`${access.application} already works (confirmed by the employee).`);
  if (access.status === input.status && (!input.owner || input.owner === access.owner)) {
    throw new PipelineError(`Nothing changed: ${access.application} is already "${ACCESS_STATUS_LABEL[input.status].toLowerCase()}". ${input.status === "PROVISIONED" ? `${access.employee.name} now needs to confirm it works (My onboarding).` : "Choose the new status."}`);
  }

  const date = getEvaluationDate();
  const owner = input.owner || null;
  const statusText = ACCESS_STATUS_LABEL[input.status].toLowerCase();
  const content = `${access.application}: ${statusText}.${owner ? ` Next step handled by ${owner}.` : ""} ${input.note}`;
  const evidenceId = `EV-${Date.now().toString(36).toUpperCase()}`;
  await db.evidence.create({
    data: {
      id: evidenceId, title: `Access update: ${access.application}`, sourceType: "STATUS_UPDATE", author: principal.name, senderRole: principal.role,
      authorityLevel: evidenceAuthority(principal.role), recipients: "[]", timestamp: date, content, employeeId: access.employeeId, projectId: access.employee.projectId,
      caseId: access.employee.case.id, reviewStatus: "APPROVED", ingestedAt: auditTimestamp(), ingestedBy: principal.userId, sourceRef: `Recorded by ${principal.name} (${roleLabel(principal.role)}) in OnboardIQ`,
    },
  });
  const field = `access.${access.application}.status`;
  const change = await applyClaim(db, { employeeId: access.employeeId, caseId: access.employee.case.id, field, value: input.status, evidenceId, evidenceDate: date, senderRole: principal.role });
  await db.accessRequest.update({
    where: { id: access.id },
    data: { blockerReason: input.status === "PROVISIONED" ? "Set up; waiting for the employee to confirm it works" : input.note, ...(owner ? { owner } : {}), ...(access.requestDate || input.status === "REQUESTED" ? {} : { requestDate: date }) },
  });
  await db.evidenceClaim.create({
    data: { evidenceId, entity: access.employeeId, field, extractedValue: input.status, excerpt: content, excerptVerified: true, effectiveDate: date, origin: "HUMAN", reviewStatus: "APPROVED", reviewerId: principal.userId, reviewedAt: auditTimestamp(), reviewReason: "Access update recorded by a person handling the case", appliedChange: JSON.stringify(change) },
  });
  await audit({
    actor: actorOf(principal), action: "ACCESS_STATUS_UPDATED", entityType: "AccessRequest", entityId: access.id, employeeId: access.employeeId,
    before: { status: access.status, owner: access.owner }, after: { status: input.status, owner: owner ?? access.owner }, evidenceIds: [evidenceId],
    details: `${access.employee.name}: ${access.application} ${ACCESS_STATUS_LABEL[access.status].toLowerCase()} → ${statusText}${owner ? `; next step: ${owner}` : ""}. ${input.note}`,
  }, db);
  return recomputeCase(access.employeeId, `${access.application} updated to ${statusText}`, actorOf(principal), db);
}
