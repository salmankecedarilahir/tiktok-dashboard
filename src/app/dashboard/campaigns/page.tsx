import { requirePagePermission } from "@/lib/page-auth";
import { loadInitialCampaigns } from "@/lib/dashboard-loaders";
import { CampaignsClient } from "./campaigns-client";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function CampaignsPage() {
  await requirePagePermission("campaign:read");
  const initialCampaigns = await loadInitialCampaigns();
  return <CampaignsClient initialCampaigns={initialCampaigns} />;
}
