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

interface CachedSessionUserEntry {
  user: SessionValidationUser | null;
  expiresAt: number;
}

const sessionUserCache = new Map<string, CachedSessionUserEntry>();
const inFlightSessionUserFetches = new Map<
  string,
  Promise<SessionValidationUser | null>
>();
const MAX_SESSION_USER_CACHE_SIZE = 500;

/**
 * Mengambil snapshot user untuk revalidasi JWT dengan cache in-memory 60 detik
 * dan deduplikasi request konkuren.
 *
 * Alasan: `auth()` yang dipanggil di Server Component dan API Route tidak
 * menulis ulang cookie JWT ke browser, sehingga `token.validatedAt` di cookie
 * tetap memakai timestamp login awal. Tanpa cache singkat ini, setiap navigasi
 * dan setiap API call setelah 60 detik akan memukul DB (`prisma.user.findUnique`).
 *
 * Keamanan tetap identik: TTL <= SESSION_REVALIDATION_INTERVAL_MS (60 detik),
 * bypass saat `forceRefresh` (`trigger === "update"`), dan langsung di-invalidate
 * setiap kali role/status/password user diubah.
 */
export async function fetchSessionValidationUserCached(
  userId: string,
  loader: (id: string) => Promise<SessionValidationUser | null>,
  options?: { forceRefresh?: boolean; now?: number }
): Promise<SessionValidationUser | null> {
  const now = options?.now ?? Date.now();
  const forceRefresh = options?.forceRefresh ?? false;

  if (!forceRefresh) {
    const cached = sessionUserCache.get(userId);
    if (cached && cached.expiresAt > now) {
      return cached.user;
    }

    const inFlight = inFlightSessionUserFetches.get(userId);
    if (inFlight) {
      return inFlight;
    }
  }

  const promise = loader(userId)
    .then((user) => {
      if (sessionUserCache.size >= MAX_SESSION_USER_CACHE_SIZE) {
        const oldestKey = sessionUserCache.keys().next().value;
        if (oldestKey !== undefined) {
          sessionUserCache.delete(oldestKey);
        }
      }
      sessionUserCache.set(userId, {
        user,
        expiresAt: Date.now() + SESSION_REVALIDATION_INTERVAL_MS,
      });
      return user;
    })
    .finally(() => {
      if (inFlightSessionUserFetches.get(userId) === promise) {
        inFlightSessionUserFetches.delete(userId);
      }
    });

  inFlightSessionUserFetches.set(userId, promise);
  return promise;
}

/**
 * Hapus cache validasi sesi untuk user tertentu secara instan
 * (dipanggil saat role, isActive, atau password/tokenVersion berubah).
 */
export function invalidateSessionUserCache(userId: string): void {
  sessionUserCache.delete(userId);
  inFlightSessionUserFetches.delete(userId);
}

/** Reset seluruh cache validasi sesi (untuk keperluan test). */
export function clearSessionUserCache(): void {
  sessionUserCache.clear();
  inFlightSessionUserFetches.clear();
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
