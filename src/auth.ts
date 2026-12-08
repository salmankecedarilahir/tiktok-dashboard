import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { z } from "zod";

import authConfig from "@/auth.config";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { createLogger } from "@/lib/logger";
import {
  checkLoginRateLimit,
  extractClientIp,
  recordLoginFailure,
  resetLoginRateLimit,
} from "@/lib/login-rate-limit";
import {
  fetchSessionValidationUserCached,
  revalidateJwtToken,
} from "@/lib/session-validation";

const log = createLogger({ module: "auth" });

// Dummy bcrypt hash (cost 10) untuk mencegah timing side-channel enumerasi akun
// saat user tidak ditemukan atau nonaktif.
const DUMMY_BCRYPT_HASH =
  "$2b$10$CwTycUXWue0Thq9StjUM0uJ8l4G8J5R4gX7jB5d/W6vB9J2M1K0hK";

const credentialsSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(128),
});

/**
 * Verifikasi kredensial login (dipakai oleh Credentials provider dan diuji langsung di unit test).
 * Menolak user tidak ditemukan, user nonaktif (`isActive === false`), password salah, atau rate-limited.
 */
export async function authorizeCredentials(
  credentials: Partial<Record<string, unknown>> | undefined,
  request?: Request
) {
  const ip = request ? extractClientIp(request) : null;
  const rawEmail =
    typeof credentials?.email === "string"
      ? credentials.email.trim().toLowerCase()
      : null;

  const rateLimit = checkLoginRateLimit({ email: rawEmail, ip });
  if (!rateLimit.allowed) {
    log.warn(
      { email: rawEmail, ip, reason: rateLimit.reason },
      "login: rate limited"
    );
    return null;
  }

  const parsed = credentialsSchema.safeParse(credentials);
  if (!parsed.success) {
    recordLoginFailure({ email: rawEmail, ip });
    return null;
  }

  const email = parsed.data.email.toLowerCase();
  const { password } = parsed.data;
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
    log.warn({ email }, "login: user not found");
    recordLoginFailure({ email, ip });
    return null;
  }

  if (!user.isActive) {
    await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
    log.warn({ email, userId: user.id }, "login: inactive user rejected");
    recordLoginFailure({ email, ip });
    return null;
  }

  const ok = await bcrypt.compare(password, user.passwordHash);
  if (!ok) {
    log.warn({ email }, "login: bad password");
    recordLoginFailure({ email, ip });
    return null;
  }

  resetLoginRateLimit({ email });
  log.info({ email, role: user.role }, "login: success");
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    mustChangePassword: user.mustChangePassword,
    tokenVersion: user.tokenVersion,
  };
}

export const { handlers, signIn, signOut, auth } = NextAuth({
  ...authConfig,
  secret: env.NEXTAUTH_SECRET,
  session: {
    strategy: "jwt",
    maxAge: 7 * 24 * 60 * 60, // 7 hari
  },
  providers: [
    Credentials({
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials, request) {
        return authorizeCredentials(credentials, request);
      },
    }),
  ],
  // Warisi callback Edge-safe dari authConfig, lalu tambahkan revalidasi DB
  // pada callback `jwt` khusus Node runtime (proxy tetap memakai authConfig saja).
  callbacks: {
    ...authConfig.callbacks,
    async jwt(params) {
      const baseToken = authConfig.callbacks.jwt
        ? await authConfig.callbacks.jwt(params)
        : params.token;
      if (!baseToken || params.user) {
        return baseToken;
      }

      return revalidateJwtToken({
        token: baseToken,
        trigger: params.trigger,
        fetchUser: (id) =>
          fetchSessionValidationUserCached(
            id,
            (userId) =>
              prisma.user.findUnique({
                where: { id: userId },
                select: {
                  id: true,
                  isActive: true,
                  tokenVersion: true,
                  role: true,
                  name: true,
                  mustChangePassword: true,
                },
              }),
            { forceRefresh: params.trigger === "update" }
          ),
      });
    },
  },
});
