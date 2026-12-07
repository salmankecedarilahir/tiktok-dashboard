import { requirePagePermission } from "@/lib/page-auth";

export default async function UsersLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requirePagePermission("user:manage", "/dashboard/campaigns");
  return <>{children}</>;
}
