import { requirePagePermission } from "@/lib/page-auth";
import { loadInitialBriefs } from "@/lib/dashboard-loaders";
import { BriefsClient } from "./briefs-client";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function BriefsPage() {
  const session = await requirePagePermission("brief:read");
  const initialBriefs = await loadInitialBriefs(session.user.role);
  return <BriefsClient initialBriefs={initialBriefs} />;
}
