import { cache } from "react";
import { redirect } from "next/navigation";
import type { Session } from "next-auth";

import { auth } from "@/auth";
import { SHOW_OVERVIEW_PAGE } from "@/lib/feature-flags";
import { can, type Permission } from "@/lib/permissions";
import { DEFAULT_LOGIN_REDIRECT } from "@/lib/safe-callback-url";

/**
 * Deduplikasi pemanggilan `auth()` dalam satu siklus render Server Component
 * (misalnya antara `DashboardLayout` dan `page.tsx` anak).
 */
export const getRequestSession = cache(async (): Promise<Session | null> => {
  return auth();
});

/**
 * Server-side page/layout guard untuk Next.js App Router.
 * - Belum login -> redirect ke `/login`
 * - Tidak punya permission -> redirect ke `redirectTo` (default `/dashboard`)
 *
 * Mencegah halaman/komponen klien sempat dirender untuk role yang tidak berhak.
 */
export async function requirePagePermission(
  permission: Permission,
  redirectTo = SHOW_OVERVIEW_PAGE ? "/dashboard" : DEFAULT_LOGIN_REDIRECT
): Promise<Session> {
  const session = await getRequestSession();
  if (!session?.user?.id || !session.user.role) {
    redirect("/login");
  }
  if (!can(session.user.role, permission)) {
    redirect(redirectTo);
  }
  return session;
}
