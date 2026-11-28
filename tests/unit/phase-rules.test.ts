import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it } from "vitest";
import type { Principal } from "../../src/modules/permissions";
import { createProject } from "../../src/modules/projects/service";
import { updatePreboardingItem } from "../../src/modules/preboarding/service";
import { recordValidation } from "../../src/modules/validation/recordValidation";
import { createRequirement, setRequirementStatus } from "../../src/modules/requirements/service";
import { recomputeCase } from "../../src/modules/case/recompute";
import { SYSTEM_ACTOR } from "../../src/modules/audit";

const db = new PrismaClient();
afterAll(() => db.$disconnect());
const pmo: Principal = { userId: "demo-pmo", role: "PMO", employeeId: null, name: "Petra Lind" };
const hr: Principal = { userId: "demo-hr", role: "HR", employeeId: null, name: "Hana Ilic" };
const jon: Principal = { userId: "demo-lm-jon", role: "LINE_MANAGER", employeeId: null, name: "Jon Vale" };
const ben: Principal = { userId: "demo-tl", role: "TECH_LEAD", employeeId: null, name: "Ben Okafor" };

describe("phase rules", () => {
  it("a completed pre-boarding checklist moves the person to onboarding automatically", async () => {
    const id = await createProject({ details: { name: "Test Auto Handover", startDate: "2026-11-02" }, additionalManagerId: "P-S-AM-MARCO", lineManagerIds: ["P-LM-JON-VALE"], employees: [{ newName: "Test Auto Person", lineManagerId: "P-LM-JON-VALE" }] }, pmo, db);
    const employee = await db.employee.findFirstOrThrow({ where: { projectId: id } });
    const items = await db.preboardingItem.findMany({ where: { employeeId: employee.id }, orderBy: { sortOrder: "asc" } });
    for (const [n, i] of items.entries()) {
      await updatePreboardingItem({ itemId: i.id, status: n === items.length - 1 ? "NOT_APPLICABLE" : "DONE" }, i.ownerRole === "HR" ? hr : jon, db);
      const phase = (await db.onboardingCase.findUniqueOrThrow({ where: { employeeId: employee.id } })).phase;
      expect(phase).toBe(n === items.length - 1 ? "ONBOARDING" : "PRE_BOARDING");
    }
    expect(await db.auditLog.count({ where: { action: "PHASE_CHANGED", employeeId: employee.id, details: { contains: "Every pre-boarding item is complete" } } })).toBe(1);
  });

  it("independent readiness cannot be validated while other readiness checks are open (Leo is blocked)", async () => {
    await expect(recordValidation({ employeeId: "ONB-002", state: "APPROVED", validatedLevel: "INDEPENDENTLY_READY", evidenceIds: ["EMAIL-002"], comment: "Trying to close onboarding early." }, ben, db)).rejects.toThrow(/is blocked/);
    expect((await db.onboardingCase.findUniqueOrThrow({ where: { employeeId: "ONB-002" } })).phase).toBe("ONBOARDING");
  });

  it("validated readiness moves the person to Ready and adds the skills the project trained to their profile", async () => {
    // A complete, clean case on a test project led by Ben.
    await db.project.create({ data: { id: "TEST-READY", name: "Test Ready", status: "ACTIVE" } });
    await db.projectAssignment.create({ data: { projectId: "TEST-READY", personId: "P-S-TL-BEN", role: "TECH_LEAD", assignedById: "test", assignedAt: "2026-10-01" } });
    await db.person.create({ data: { id: "P-TEST-READY", name: "Test Ready Person", role: "EMPLOYEE" } });
    await db.projectAssignment.create({ data: { projectId: "TEST-READY", personId: "P-TEST-READY", role: "EMPLOYEE", reportsToPersonId: "P-LM-JON-VALE", assignedById: "test", assignedAt: "2026-10-01" } });
    await db.employee.create({ data: { id: "TEST-READY-1", name: "Test Ready Person", personId: "P-TEST-READY", projectId: "TEST-READY", role: "Service desk analyst", startDate: "2026-09-01", movement: "New Hire", trackerStatus: "Ready with Support", lastUpdate: "2026-10-14", lineManagerId: "P-LM-JON-VALE", manager: "Jon Vale", technicalLeadId: "P-S-TL-BEN" } });
    await db.onboardingCase.create({ data: { id: "CASE-TEST-READY-1", employeeId: "TEST-READY-1", phase: "ONBOARDING", ktOwnerId: "P-S-TL-BEN", expectedReadyAt: "2026-10-20" } });
    await db.evidence.create({ data: { id: "TEST-READY-EV", title: "Observed independent work", sourceType: "EMAIL", senderRole: "TECH_LEAD", authorityLevel: "AUTHORITATIVE", timestamp: "2026-10-14", content: "Observed handling incidents independently; access works.", employeeId: "TEST-READY-1", projectId: "TEST-READY", caseId: "CASE-TEST-READY-1", reviewStatus: "APPROVED" } });
    await db.accessRequest.create({ data: { employeeId: "TEST-READY-1", application: "Helix Service Desk", requiredScope: "Service desk", status: "USABLE", owner: "Access support", usableConfirmedAt: "2026-10-10", evidenceId: "TEST-READY-EV", lastUpdate: "2026-10-14" } });
    await recomputeCase("TEST-READY-1", "test setup", SYSTEM_ACTOR, db);
    await createRequirement({ projectId: "TEST-READY", title: "Incident triage", type: "SKILL", skillId: "SK-INCIDENT", requiredLevel: "INTERMEDIATE", completionCriteria: "Handles a P2 incident end to end", mandatory: true }, ben, db);
    const row = await db.employeeRequirementStatus.findFirstOrThrow({ where: { employeeId: "TEST-READY-1" } });
    await setRequirementStatus({ statusId: row.id, status: "DONE" }, ben, db);

    await recordValidation({ employeeId: "TEST-READY-1", state: "APPROVED", validatedLevel: "INDEPENDENTLY_READY", evidenceIds: ["TEST-READY-EV"], comment: "Independent incident handling observed over two weeks." }, ben, db);
    expect((await db.onboardingCase.findUniqueOrThrow({ where: { employeeId: "TEST-READY-1" } })).phase).toBe("READY");
    const skill = await db.employeeSkill.findUniqueOrThrow({ where: { personId_skillId: { personId: "P-TEST-READY", skillId: "SK-INCIDENT" } } });
    expect(skill).toMatchObject({ status: "CONFIRMED", source: "PREVIOUS_PROJECT", level: "INTERMEDIATE", projectId: "TEST-READY" });
  });
});

describe("the Technical Lead ticks readiness checks off and finishes onboarding", () => {
  it("ticks are evidence-backed, undoable, TL-only, and let a validation move the person to Ready", async () => {
    const { signOffGate } = await import("../../src/modules/readiness/signoff");
    const { loadCaseState } = await import("../../src/modules/case/loadCaseState");
    const { evaluateReadiness } = await import("../../src/modules/readiness/evaluate");
    const { PermissionError } = await import("../../src/modules/permissions");
    await db.project.create({ data: { id: "TEST-TICK", name: "Test Tick", status: "ACTIVE" } });
    await db.projectAssignment.create({ data: { projectId: "TEST-TICK", personId: "P-S-TL-BEN", role: "TECH_LEAD", assignedById: "test", assignedAt: "2026-10-01" } });
    await db.person.create({ data: { id: "P-TEST-TICK", name: "Test Tick Person", role: "EMPLOYEE" } });
    await db.projectAssignment.create({ data: { projectId: "TEST-TICK", personId: "P-TEST-TICK", role: "EMPLOYEE", reportsToPersonId: "P-LM-JON-VALE", assignedById: "test", assignedAt: "2026-10-01" } });
    await db.employee.create({ data: { id: "TEST-TICK-1", name: "Test Tick Person", personId: "P-TEST-TICK", projectId: "TEST-TICK", role: "Service desk analyst", startDate: "2026-09-01", movement: "New Hire", trackerStatus: "Onboarding", lastUpdate: "2026-10-14", lineManagerId: "P-LM-JON-VALE", manager: "Jon Vale", technicalLeadId: "P-S-TL-BEN", isSimulated: true } });
    await db.onboardingCase.create({ data: { id: "CASE-TEST-TICK-1", employeeId: "TEST-TICK-1", phase: "ONBOARDING", ktOwnerId: "P-S-TL-BEN" } });
    await db.accessRequest.create({ data: { employeeId: "TEST-TICK-1", application: "Helix Service Desk", requiredScope: "Service desk", status: "REQUESTED", owner: "Access support", requestDate: "2026-10-07", lastUpdate: "2026-10-07" } });
    await recomputeCase("TEST-TICK-1", "test setup", SYSTEM_ACTOR, db);
    const readiness = async () => evaluateReadiness((await loadCaseState("TEST-TICK-1", db))!);
    expect((await readiness()).assessed).toBe("BLOCKED");

    // A "gate." claim from ordinary evidence (or AI) never counts as a tick, even when approved.
    await db.evidence.create({ data: { id: "TEST-TICK-FAKE", title: "Says access is fine", sourceType: "EMAIL", senderRole: "LINE_MANAGER", authorityLevel: "SUPPORTING", timestamp: "2026-10-14", content: "Access is done.", employeeId: "TEST-TICK-1", projectId: "TEST-TICK", caseId: "CASE-TEST-TICK-1", reviewStatus: "APPROVED", ingestedAt: "2026-10-14" } });
    await db.evidenceClaim.create({ data: { evidenceId: "TEST-TICK-FAKE", entity: "TEST-TICK-1", field: "gate.ACCESS_USABLE", extractedValue: "DONE", excerpt: "Access is done.", excerptVerified: true, origin: "HUMAN", reviewStatus: "APPROVED" } });
    expect((await readiness()).gates.find((g) => g.id === "ACCESS_USABLE")!.status).toBe("UNSATISFIED");

    // Only the project's Technical Lead ticks; technical sign-off itself is never tickable.
    await expect(signOffGate({ employeeId: "TEST-TICK-1", gateId: "ACCESS_USABLE", done: true, note: "works" }, hr, db)).rejects.toBeInstanceOf(PermissionError);
    await expect(signOffGate({ employeeId: "TEST-TICK-1", gateId: "ACCESS_USABLE", done: true, note: "works" }, pmo, db)).rejects.toBeInstanceOf(PermissionError);
    await expect(signOffGate({ employeeId: "TEST-TICK-1", gateId: "TECH_VALIDATION_APPROVED", done: true, note: "done" }, ben, db)).rejects.toThrow();
    await expect(recordValidation({ employeeId: "TEST-TICK-1", state: "APPROVED", validatedLevel: "INDEPENDENTLY_READY", comment: "Trying to finish before the checks." }, ben, db)).rejects.toThrow(/blocked|Not ready yet/);

    // Tick, undo, tick again: the latest tick wins, and the records stay visible.
    await signOffGate({ employeeId: "TEST-TICK-1", gateId: "ACCESS_USABLE", done: true, note: "Logged in with them this morning." }, ben, db);
    let gate = (await readiness()).gates.find((g) => g.id === "ACCESS_USABLE")!;
    expect(gate).toMatchObject({ status: "SATISFIED", signedOffBy: "Ben Okafor" });
    expect(gate.reasons.some((r) => r.startsWith("Records still show:"))).toBe(true);
    expect((await readiness()).assessed).not.toBe("BLOCKED");
    await signOffGate({ employeeId: "TEST-TICK-1", gateId: "ACCESS_USABLE", done: false, note: "Ticked by mistake." }, ben, db);
    gate = (await readiness()).gates.find((g) => g.id === "ACCESS_USABLE")!;
    expect(gate.status).toBe("UNSATISFIED");
    expect(gate.signedOffBy).toBeUndefined();

    for (const g of (await readiness()).gates.filter((x) => x.status !== "SATISFIED" && x.id !== "TECH_VALIDATION_APPROVED")) {
      await signOffGate({ employeeId: "TEST-TICK-1", gateId: g.id, done: true, note: `Checked ${g.label} myself.` }, ben, db);
    }
    const before = await readiness();
    expect(before.gates.filter((g) => g.status !== "SATISFIED").map((g) => g.id)).toEqual(["TECH_VALIDATION_APPROVED"]);
    expect(before.assessed).toBe("READY_WITH_SUPPORT");
    expect(await db.evidence.count({ where: { employeeId: "TEST-TICK-1", sourceType: "GATE_SIGNOFF" } })).toBeGreaterThanOrEqual(4);
    expect(await db.auditLog.count({ where: { employeeId: "TEST-TICK-1", action: "GATE_SIGNOFF_UNDONE" } })).toBe(1);
    expect(await db.finding.count({ where: { caseId: "CASE-TEST-TICK-1", category: "CONFLICT", status: "OPEN" } })).toBe(0);

    await recordValidation({ employeeId: "TEST-TICK-1", state: "APPROVED", validatedLevel: "INDEPENDENTLY_READY", comment: "Every check confirmed; working on their own." }, ben, db);
    const c = await db.onboardingCase.findUniqueOrThrow({ where: { employeeId: "TEST-TICK-1" } });
    expect(c).toMatchObject({ phase: "READY", assessedStatus: "INDEPENDENTLY_READY", validatedStatus: "INDEPENDENTLY_READY" });
    expect((await db.employee.findUniqueOrThrow({ where: { id: "TEST-TICK-1" } })).trackerStatus).toBe("Ready");
    // Ticks are for onboarding only.
    await expect(signOffGate({ employeeId: "TEST-TICK-1", gateId: "ACCESS_USABLE", done: false, note: "late change" }, ben, db)).rejects.toBeInstanceOf(PermissionError);
  });
});

describe("fixing a blocker", () => {
  it("HR follows a blocked person, records an access update, and access findings clear themselves", async () => {
    const { updateAccessStatus } = await import("../../src/modules/access/updateStatus");
    const { resolveFinding } = await import("../../src/modules/detective/decisions");
    const { resolveScope } = await import("../../src/modules/permissions");
    await db.employee.create({ data: { id: "TEST-BLOCKED-1", name: "Test Blocked Person", projectId: "NIMBUS", startDate: "2026-10-01", movement: "New Hire", trackerStatus: "Access Pending", lastUpdate: "2026-10-14", isSimulated: true } });
    await db.onboardingCase.create({ data: { id: "CASE-TEST-BLOCKED-1", employeeId: "TEST-BLOCKED-1", phase: "ONBOARDING" } });
    const access = await db.accessRequest.create({ data: { employeeId: "TEST-BLOCKED-1", application: "Helix Service Desk", requiredScope: "Service desk", status: "REQUESTED", requestDate: "2026-10-07", lastUpdate: "2026-10-07" } });
    await recomputeCase("TEST-BLOCKED-1", "test setup", SYSTEM_ACTOR, db);
    expect((await resolveScope(hr, db)).cases["TEST-BLOCKED-1"]?.relations).toContain("HR");

    const finding = await db.finding.findFirstOrThrow({ where: { caseId: "CASE-TEST-BLOCKED-1", type: "ACCESS_NOT_USABLE", status: "OPEN" } });
    await expect(resolveFinding({ findingId: finding.id, resolutionType: "NOT_AN_ISSUE", note: "fixed it" }, hr, db)).rejects.toThrow(/Update access/);

    await updateAccessStatus({ accessId: access.id, status: "PROVISIONED", owner: "Access support", note: "Account created today." }, hr, db);
    const after = await db.accessRequest.findUniqueOrThrow({ where: { id: access.id } });
    expect(after).toMatchObject({ status: "PROVISIONED", owner: "Access support" });
    expect((await db.finding.findUniqueOrThrow({ where: { id: finding.id } })).status).toBe("RESOLVED");
    expect(await db.finding.count({ where: { caseId: "CASE-TEST-BLOCKED-1", type: "ACCESS_OWNER_UNKNOWN", status: "OPEN" } })).toBe(0);
    const ev = await db.evidence.findFirstOrThrow({ where: { employeeId: "TEST-BLOCKED-1", sourceType: "STATUS_UPDATE" } });
    expect(ev.content).toContain("Account created today.");
    await expect(updateAccessStatus({ accessId: access.id, status: "APPROVED", note: "nope" }, pmo, db)).rejects.toThrow(/permission/);
  });
});

describe("unblocking without side effects (same-day updates)", () => {
  it("updates and the employee's confirmation are not conflicts; no-op updates and validating a blocked person are refused", async () => {
    const { updateAccessStatus } = await import("../../src/modules/access/updateStatus");
    const { confirmOwnAccessUsable } = await import("../../src/modules/access/confirmUsable");
    await db.person.create({ data: { id: "P-TEST-UNBLOCK", name: "Test Unblock Person", role: "EMPLOYEE" } });
    await db.employee.create({ data: { id: "TEST-UNBLOCK-1", name: "Test Unblock Person", personId: "P-TEST-UNBLOCK", projectId: "NIMBUS", startDate: "2026-10-01", movement: "New Hire", trackerStatus: "Access Pending", lastUpdate: "2026-10-14", isSimulated: true } });
    await db.onboardingCase.create({ data: { id: "CASE-TEST-UNBLOCK-1", employeeId: "TEST-UNBLOCK-1", phase: "ONBOARDING" } });
    await db.user.create({ data: { id: "test-unblock-user", name: "Test Unblock Person", email: "unblock.test@onboardiq.demo", role: "EMPLOYEE", employeeId: "TEST-UNBLOCK-1", personId: "P-TEST-UNBLOCK" } });
    // Starter-pack-like source recorded at seed time, dated the evaluation day (like EMAIL-002).
    await db.evidence.create({ data: { id: "TEST-UNBLOCK-EV", title: "Delayed account", sourceType: "EMAIL", senderRole: "ACCESS_SUPPORT", authorityLevel: "AUTHORITATIVE", timestamp: "2026-10-14", content: "Helix Service Desk has not yet been provisioned.", employeeId: "TEST-UNBLOCK-1", projectId: "NIMBUS", caseId: "CASE-TEST-UNBLOCK-1", reviewStatus: "APPROVED", ingestedAt: "2026-10-14" } });
    await db.evidenceClaim.create({ data: { evidenceId: "TEST-UNBLOCK-EV", entity: "TEST-UNBLOCK-1", field: "access.Helix Service Desk.status", extractedValue: "REQUESTED", excerpt: "Helix Service Desk has not yet been provisioned.", excerptVerified: true, effectiveDate: "2026-10-14", origin: "SEED", reviewStatus: "APPROVED" } });
    const access = await db.accessRequest.create({ data: { employeeId: "TEST-UNBLOCK-1", application: "Helix Service Desk", requiredScope: "Service desk", status: "REQUESTED", requestDate: "2026-10-07", lastUpdate: "2026-10-14", evidenceId: "TEST-UNBLOCK-EV" } });
    await recomputeCase("TEST-UNBLOCK-1", "test setup", SYSTEM_ACTOR, db);
    const level = async () => (await db.onboardingCase.findUniqueOrThrow({ where: { employeeId: "TEST-UNBLOCK-1" } })).assessedStatus;
    const conflicts = () => db.finding.count({ where: { caseId: "CASE-TEST-UNBLOCK-1", category: "CONFLICT", status: "OPEN" } });
    expect(await level()).toBe("BLOCKED");

    await updateAccessStatus({ accessId: access.id, status: "PROVISIONED", owner: "Access support", note: "Account created today." }, hr, db);
    expect(await conflicts()).toBe(0);
    await expect(updateAccessStatus({ accessId: access.id, status: "PROVISIONED", note: "fixed again" }, hr, db)).rejects.toThrow(/Nothing changed/);
    await expect(recordValidation({ employeeId: "TEST-UNBLOCK-1", state: "APPROVED", validatedLevel: "READY_WITH_SUPPORT", evidenceIds: ["TEST-UNBLOCK-EV"], comment: "Trying to validate while blocked." }, ben, db)).rejects.toThrow(/blocked/);

    const employee: Principal = { userId: "test-unblock-user", role: "EMPLOYEE", employeeId: "TEST-UNBLOCK-1", name: "Test Unblock Person" };
    await confirmOwnAccessUsable(access.id, employee, db);
    expect(await conflicts()).toBe(0);
    expect(await level()).not.toBe("BLOCKED");
  });
});
