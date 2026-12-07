import { NextResponse } from "next/server";
import { Prisma, type Role, type StaffType } from "@prisma/client";
import { z } from "zod";

import { cleanDisplayName } from "@/lib/master-data-normalize";
import { uuidSchema } from "@/lib/master-data-server";
import { newPasswordSchema } from "@/lib/password-policy";

export const ALL_USER_ROLES = ["ADMIN", "EDITOR", "VIEWER"] as const satisfies readonly Role[];

export const LAST_ACTIVE_ADMIN_ERROR =
  "Tidak dapat menurunkan atau menonaktifkan ADMIN aktif terakhir. Minimal harus ada satu ADMIN aktif.";

export class UserManagementError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "UserManagementError";
    this.status = status;
  }
}

export function handleUserManagementError(err: unknown): NextResponse | null {
  if (err instanceof UserManagementError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  if (
    err instanceof Prisma.PrismaClientKnownRequestError &&
    err.code === "P2002"
  ) {
    return NextResponse.json(
      { error: "Email atau data unik sudah digunakan oleh akun lain" },
      { status: 409 }
    );
  }
  return null;
}

const displayNameSchema = z
  .string()
  .transform((v) => cleanDisplayName(v))
  .refine((v) => v.length >= 1, "Nama wajib diisi")
  .refine((v) => v.length <= 120, "Nama maksimal 120 karakter");

export const createUserSchema = z.object({
  name: displayNameSchema,
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Format email tidak valid")
    .max(254, "Email terlalu panjang"),
  role: z.enum(ALL_USER_ROLES).default("VIEWER"),
  password: newPasswordSchema,
  mustChangePassword: z.boolean().optional().default(true),
  staffId: uuidSchema.nullable().optional(),
});

export const updateUserSchema = z
  .object({
    name: displayNameSchema.optional(),
    role: z.enum(ALL_USER_ROLES).optional(),
    isActive: z.boolean().optional(),
  })
  .refine(
    (d) =>
      d.name !== undefined || d.role !== undefined || d.isActive !== undefined,
    { message: "Minimal satu field (name, role, atau isActive) harus diubah" }
  );

export const resetPasswordSchema = z.object({
  newPassword: newPasswordSchema,
  mustChangePassword: z.boolean().optional().default(true),
});

export interface ManagedUserRecord {
  id: string;
  email: string;
  name: string;
  role: Role;
  isActive: boolean;
  mustChangePassword: boolean;
  tokenVersion: number;
  createdAt: Date | string;
  staff?: {
    id: string;
    name: string;
    type: StaffType;
    isActive: boolean;
  } | null;
}

export interface SerializedManagedUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  isActive: boolean;
  mustChangePassword: boolean;
  tokenVersion: number;
  createdAt: string;
  staff: {
    id: string;
    name: string;
    type: StaffType;
    isActive: boolean;
  } | null;
}

export const MANAGED_USER_SELECT = {
  id: true,
  email: true,
  name: true,
  role: true,
  isActive: true,
  mustChangePassword: true,
  tokenVersion: true,
  createdAt: true,
  staff: {
    select: {
      id: true,
      name: true,
      type: true,
      isActive: true,
    },
  },
} as const;

export function serializeManagedUser(
  user: ManagedUserRecord
): SerializedManagedUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    isActive: user.isActive,
    mustChangePassword: user.mustChangePassword,
    tokenVersion: user.tokenVersion,
    createdAt:
      user.createdAt instanceof Date
        ? user.createdAt.toISOString()
        : String(user.createdAt),
    staff: user.staff
      ? {
          id: user.staff.id,
          name: user.staff.name,
          type: user.staff.type,
          isActive: user.staff.isActive,
        }
      : null,
  };
}
