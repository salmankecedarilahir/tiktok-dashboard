import type { NextAuthConfig, Session } from "next-auth";
import type { Role } from "@prisma/client";

// Prefix-prefix yang khusus boleh diakses ADMIN saja.
const ADMIN_ONLY_PREFIXES = [
  "/dashboard/channel",
  "/dashboard/import",
  "/dashboard/users",
];

// File ini Edge-safe: TIDAK boleh import Prisma, bcrypt, atau apapun yang
// pakai Node API. Provider Credentials di-wire di src/auth.ts (Node runtime).
export default {
  pages: {
    signIn: "/login",
  },
  providers: [],
  trustHost: true,
  callbacks: {
    // jwt & session ada di sini (bukan di auth.ts) supaya proxy —
    // yang hanya memuat authConfig — ikut punya id/role di session.
    // Hanya manipulasi token; tanpa Prisma / logger / Node API.
    jwt({ token, user, trigger, session }) {
      if (user) {
        token.id = user.id;
        token.role = user.role;
        token.mustChangePassword = Boolean(user.mustChangePassword);
        token.tokenVersion =
          typeof user.tokenVersion === "number" ? user.tokenVersion : 0;
        token.validatedAt = Date.now();
        token.revoked = false;
      }
      if (
        trigger === "update" &&
        typeof session === "object" &&
        session !== null &&
        "mustChangePassword" in session &&
        (session as { mustChangePassword?: unknown }).mustChangePassword ===
          false
      ) {
        token.mustChangePassword = false;
      }
      return token;
    },
    session({ session, token }) {
      // Defense terhadap token stale atau dicabut (isActive=false / tokenVersion berubah):
      // Return session tanpa user supaya `auth()` & proxy (cek `!!auth?.user`)
      // treat sebagai unauthenticated -> 401 di API / redirect ke /login.
      if (token.revoked === true || typeof token.id !== "string" || !token.role) {
        return { expires: session.expires } as unknown as Session;
      }
      session.user.id = token.id;
      session.user.role = token.role as Role;
      if (typeof token.name === "string") {
        session.user.name = token.name;
      }
      session.user.mustChangePassword = Boolean(token.mustChangePassword);
      return session;
    },
    authorized({ auth, request: { nextUrl } }) {
      const isAuth = !!auth?.user;
      const path = nextUrl.pathname;
      const isOnDashboard = path.startsWith("/dashboard");

      if (!isOnDashboard) return true;
      if (!isAuth) return false; // → redirect ke pages.signIn

      const role = auth.user.role;
      const isAdminOnly = ADMIN_ONLY_PREFIXES.some((p) => path.startsWith(p));
      if (isAdminOnly && role !== "ADMIN") {
        return Response.redirect(new URL("/dashboard/campaigns", nextUrl));
      }
      return true;
    },
  },
} satisfies NextAuthConfig;
