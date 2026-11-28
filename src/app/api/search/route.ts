import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { roleLabel } from "@/lib/labels";
import { can } from "@/modules/permissions";
import { getScope } from "@/server/principal";

/** Global search over employees, projects and people the current user can see. */
export async function GET(request: NextRequest) {
  const q = z.string().trim().min(1).max(80).safeParse(request.nextUrl.searchParams.get("q") ?? "");
  if (!q.success) return NextResponse.json({ hits: [] });
  const term = q.data.toLowerCase();
  const scope = await getScope();
  const [employees, projects, people] = await Promise.all([
    prisma.employee.findMany({ include: { project: true }, orderBy: { name: "asc" } }),
    prisma.project.findMany({ orderBy: { name: "asc" } }),
    prisma.person.findMany({ where: { name: { not: null }, employee: null }, orderBy: { name: "asc" } }),
  ]);
  const hits = [
    ...employees
      .filter((e) => e.name.toLowerCase().includes(term) && Boolean(scope.cases[e.id]))
      .slice(0, 6)
      .map((e) => ({ type: "employee" as const, id: e.id, title: e.name, subtitle: e.project?.name ?? "No project recorded", href: `/employees/${e.id}` })),
    ...projects
      .filter((p) => `${p.name} ${p.code ?? ""}`.toLowerCase().includes(term) && can(scope, "project.view", { projectId: p.id }))
      .slice(0, 5)
      .map((p) => ({ type: "project" as const, id: p.id, title: p.name, subtitle: p.code ?? (p.status === "CLOSED" ? "Closed project" : "Project"), href: `/projects/${p.id}` })),
    ...people
      .filter((p) => p.name!.toLowerCase().includes(term) && can(scope, "profile.view", { personId: p.id }))
      .slice(0, 5)
      .map((p) => ({ type: "person" as const, id: p.id, title: p.name!, subtitle: roleLabel(p.role), href: `/people/${p.id}` })),
  ];
  return NextResponse.json({ hits });
}
