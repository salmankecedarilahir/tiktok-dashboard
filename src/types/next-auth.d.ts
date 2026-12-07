import type { Role } from "@prisma/client";
import type { DefaultSession } from "next-auth";

declare module "next-auth" {
  interface User {
    id?: string;
    role: Role;
    mustChangePassword?: boolean;
    tokenVersion?: number;
  }

  interface Session {
    user: {
      id: string;
      role: Role;
      mustChangePassword?: boolean;
    } & DefaultSession["user"];
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id?: string;
    role?: Role;
    mustChangePassword?: boolean;
    tokenVersion?: number;
    validatedAt?: number;
    revoked?: boolean;
  }
}
