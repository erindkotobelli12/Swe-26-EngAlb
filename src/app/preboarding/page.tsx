import { redirect } from "next/navigation";
import { thresholds } from "@/config/thresholds";
import { loadPreboarding } from "@/modules/preboarding/queries";
import { getScope } from "@/server/principal";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatCard } from "@/components/ui/primitives";
import { PreboardingBoard } from "@/components/preboarding/Board";
import { loadCaseRows } from "@/modules/home/queries";
import { Card, PersonChip, StatusPill } from "@/components/ui/primitives";
import Link from "next/link";

/** HR: everyone in pre-boarding. Line Managers: their own employees in pre-boarding. */
export default async function PreboardingPage() {
  const scope = await getScope();
  if (!scope.isHR && !Object.values(scope.cases).some((c) => c.relations.includes("LM"))) redirect("/");
  const rows = await loadPreboarding(scope);
  // HR also follows people blocked in onboarding, so access and logistics problems get fixed.
  const blocked = scope.isHR ? (await loadCaseRows(scope, Object.values(scope.cases).filter((c) => c.phase === "ONBOARDING" && c.relations.includes("HR")).map((c) => c.employeeId))).filter((r) => r.assessed === "BLOCKED") : [];
  const upcoming = rows.filter((r) => r.daysToStart >= 0 && r.daysToStart <= thresholds.UPCOMING_START_DAYS).length;
  return (
    <>
      <PageHeader title="Pre-boarding" subtitle={scope.isHR ? "Everyone who hasn't started onboarding yet." : "Your employees who haven't started onboarding yet."} breadcrumbs={[{ label: "Pre-boarding" }]} />
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="In pre-boarding" value={rows.length} />
        <StatCard label={`Starting in the next ${thresholds.UPCOMING_START_DAYS} days`} value={upcoming} tone={upcoming ? "amber" : "neutral"} />
        <StatCard label="People with blocked items" value={rows.filter((r) => r.blocked.length).length} tone={rows.some((r) => r.blocked.length) ? "red" : "neutral"} />
        <StatCard label="Missing contacts" value={rows.filter((r) => r.missingContacts.length).length} tone={rows.some((r) => r.missingContacts.length) ? "amber" : "neutral"} />
      </div>
      <PreboardingBoard rows={rows} openFirst={rows.length === 1} />
      {blocked.length > 0 && (
        <Card className="mt-6" title="Blocked in onboarding" subtitle="These people finished pre-boarding but are blocked, often by access. Help clear the practical blockers.">
          <ul className="divide-y divide-line" data-testid="blocked-in-onboarding">
            {blocked.map((r) => (
              <li key={r.employeeId} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <PersonChip name={r.name} role={r.projectName ?? "No project recorded"} href={`/employees/${r.employeeId}`} isSample={r.isSample} />
                <span className="min-w-0 flex-1 text-sm text-muted">{r.unblock ?? r.blocker ?? "Blocked"}</span>
                <span className="flex items-center gap-2"><StatusPill tone="red">Blocked</StatusPill><Link href={`/employees/${r.employeeId}?tab=investigation`} data-testid={`fix-blockers-${r.name}`} className="text-sm font-medium text-brand-700 hover:underline">Fix blockers</Link></span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
