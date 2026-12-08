import { requirePagePermission } from "@/lib/page-auth";
import { loadInitialInhouseData } from "@/lib/dashboard-loaders";
import { InhouseClient } from "./inhouse-client";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function InhousePage() {
  await requirePagePermission("inhouse:read");
  const now = new Date();
  const initialMonth = now.getMonth() + 1;
  const initialYear = now.getFullYear();
  const initialData = await loadInitialInhouseData(initialMonth, initialYear);
  return (
    <InhouseClient
      initialMonth={initialMonth}
      initialYear={initialYear}
      initialData={initialData}
    />
  );
}
