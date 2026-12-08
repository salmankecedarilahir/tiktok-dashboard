import { requirePagePermission } from "@/lib/page-auth";
import { prisma } from "@/lib/prisma";
import {
  CONTRIBUTION_PLAN_INCLUDE,
  serializeContributionPlan,
} from "@/lib/contribution-server";
import { redactContributionPlan } from "@/lib/redact";
import { uuidSchema } from "@/lib/master-data-server";
import { ContributionEditorClient } from "./contribution-editor-client";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function ContributionDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await requirePagePermission("contribution:read");
  const { id } = await params;

  let initialPlan = undefined;
  let initialTeamRoles = undefined;

  if (uuidSchema.safeParse(id).success) {
    const [plan, teamRoles] = await Promise.all([
      prisma.contributionPlan.findUnique({
        where: { id },
        include: CONTRIBUTION_PLAN_INCLUDE,
      }),
      prisma.teamRole.findMany({
        where: { isActive: true },
        select: { id: true, name: true, isActive: true },
        orderBy: { name: "asc" },
      }),
    ]);

    initialTeamRoles = teamRoles;
    if (plan) {
      initialPlan = redactContributionPlan(
        serializeContributionPlan(plan),
        session.user.role
      );
    }
  }

  return (
    <ContributionEditorClient
      planId={id}
      initialPlan={initialPlan}
      initialTeamRoles={initialTeamRoles}
    />
  );
}
