import { requirePagePermission } from "@/lib/page-auth";
import { UsersManagementClient } from "./users-management-client";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function UsersPage() {
  const session = await requirePagePermission(
    "user:manage",
    "/dashboard/campaigns"
  );

  return <UsersManagementClient currentUserId={session.user.id} />;
}
