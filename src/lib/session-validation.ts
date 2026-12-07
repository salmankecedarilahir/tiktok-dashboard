import type { Role } from "@prisma/client";
import type { JWT } from "next-auth/jwt";

/**
 * Interval revalidasi JWT terhadap database di Node runtime (60 detik).
 * Perubahan role, penonaktifan user, atau reset password oleh ADMIN
 * menaikkan `tokenVersion` dan akan mencabut sesi aktif maksimal dalam
 * 1 menit (jauh lebih ketat dari masa berlaku JWT 7 hari).
 */
export const SESSION_REVALIDATION_INTERVAL_MS = 60 * 1000;

export interface SessionValidationUser {
  id: string;
  isActive: boolean;
  tokenVersion: number;
  role: Role;
  name: string;
  mustChangePassword: boolean;
}

export interface RevalidateJwtParams {
  token: JWT;
  trigger?: "signIn" | "signUp" | "update";
  now?: number;
  fetchUser: (userId: string) => Promise<SessionValidationUser | null>;
}

/**
 * Memvalidasi ulang token JWT terhadap kondisi terbaru user di DB.
 * - Pure helper (tanpa import Prisma) agar mudah diuji dan terpisah dari Edge proxy.
 * - Jika user tidak ditemukan, `isActive === false`, atau `tokenVersion` berubah,
 *   token ditandai `revoked: true` dan `id`/`role` dihapus sehingga `callbacks.session`
 *   mengembalikan sesi unauthenticated (401 di API, redirect ke /login di halaman).
 */
export async function revalidateJwtToken({
  token,
  trigger,
  now = Date.now(),
  fetchUser,
}: RevalidateJwtParams): Promise<JWT> {
  if (token.revoked) {
    return {
      ...token,
      revoked: true,
      id: undefined,
      role: undefined,
    };
  }

  if (typeof token.id !== "string" || token.id.length === 0) {
    return token;
  }

  const lastValidatedAt =
    typeof token.validatedAt === "number" ? token.validatedAt : 0;
  const shouldRevalidate =
    trigger === "update" ||
    lastValidatedAt === 0 ||
    now - lastValidatedAt >= SESSION_REVALIDATION_INTERVAL_MS;

  if (!shouldRevalidate) {
    return token;
  }

  const dbUser = await fetchUser(token.id);
  const currentVersion =
    typeof token.tokenVersion === "number" ? token.tokenVersion : 0;

  if (!dbUser || !dbUser.isActive || dbUser.tokenVersion !== currentVersion) {
    return {
      ...token,
      revoked: true,
      id: undefined,
      role: undefined,
      validatedAt: now,
    };
  }

  return {
    ...token,
    id: dbUser.id,
    role: dbUser.role,
    name: dbUser.name,
    mustChangePassword: dbUser.mustChangePassword,
    tokenVersion: dbUser.tokenVersion,
    validatedAt: now,
    revoked: false,
  };
}
