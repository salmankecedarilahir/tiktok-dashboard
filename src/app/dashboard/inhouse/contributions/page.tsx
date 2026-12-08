import { requirePagePermission } from "@/lib/page-auth";
import { loadInitialContributionPlans } from "@/lib/dashboard-loaders";
import { ContributionsClient } from "./contributions-client";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function ContributionsPage() {
  const session = await requirePagePermission("contribution:read");
  const initialPlans = await loadInitialContributionPlans(session.user.role);
  return <ContributionsClient initialPlans={initialPlans} />;
}
