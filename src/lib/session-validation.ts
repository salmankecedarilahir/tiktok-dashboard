import type { Role } from "@prisma/client";
import type { JWT } from "next-auth/jwt";

/**
 * Interval revalidasi JWT terhadap database di Node runtime (60 detik).
 * Perubahan role, penonaktifan user, atau reset/ganti password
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
 * - Mengembalikan `null` jika token sudah dicabut, user tidak ditemukan,
 *   `isActive === false`, atau `tokenVersion` berubah.
 *   Di `@auth/core/lib/actions/session.js`, return `null` dari callback `jwt`
 *   melewati `callbacks.session`, mengembalikan sesi `null`, dan menghapus cookie
 *   sesi secara bersih (mencegah wrapper `{ user, ...session }` NextAuth v5
 *   menyuntikkan kembali raw token ke `session.user`).
 */
export async function revalidateJwtToken({
  token,
  trigger,
  now = Date.now(),
  fetchUser,
}: RevalidateJwtParams): Promise<JWT | null> {
  if (token.revoked) {
    return null;
  }

  if (typeof token.id !== "string" || token.id.length === 0) {
    return null;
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
    return null;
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
