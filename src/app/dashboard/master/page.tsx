import { requirePagePermission } from "@/lib/page-auth";
import { loadInitialMasterBrands } from "@/lib/dashboard-loaders";
import { MasterDataClient } from "@/components/master/master-data-client";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function MasterDataPage() {
  const session = await requirePagePermission("master:read");
  const initialBrands = await loadInitialMasterBrands();

  return (
    <MasterDataClient role={session.user.role} initialBrands={initialBrands} />
  );
}
