import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { StaffType } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { can, withAuth } from "@/lib/authz";
import { createLogger } from "@/lib/logger";
import { normalizeMasterName } from "@/lib/master-data-normalize";
import {
  createUserSchema,
  handleUserManagementError,
  MANAGED_USER_SELECT,
  serializeManagedUser,
  UserManagementError,
} from "@/lib/user-management";

const log = createLogger({ module: "api/users" });

export const GET = withAuth(
  "user:list",
  async (_req: NextRequest, { session }) => {
    // ADMIN (punya `user:manage`) menerima daftar lengkap untuk manajemen user (#17).
    if (can(session.user.role, "user:manage")) {
      const users = await prisma.user.findMany({
        select: MANAGED_USER_SELECT,
        orderBy: [{ isActive: "desc" }, { role: "asc" }, { name: "asc" }],
      });

      return NextResponse.json({
        users: users.map(serializeManagedUser),
      });
    }

    // Non-ADMIN dibatasi ke daftar anggota aktif minimal (id, name, role — TC-03b),
    // tanpa email, akun nonaktif, ataupun metadata sensitif lainnya.
    const users = await prisma.user.findMany({
      where: { isActive: true },
      select: {
        id: true,
        name: true,
        role: true,
      },
      orderBy: { name: "asc" },
    });

    return NextResponse.json({ users });
  },
  { log, errorMessage: "Failed to fetch users" }
);

export const POST = withAuth(
  "user:manage",
  async (req: NextRequest, { session }) => {
    try {
      const body = await req.json();
      const parsed = createUserSchema.parse(body);

      const passwordHash = await bcrypt.hash(parsed.password, 10);

      const created = await prisma.$transaction(async (tx) => {
        const existingEmail = await tx.user.findUnique({
          where: { email: parsed.email },
          select: { id: true },
        });
        if (existingEmail) {
          throw new UserManagementError(409, "Email sudah terdaftar");
        }

        if (parsed.staffId) {
          const targetStaff = await tx.staff.findUnique({
            where: { id: parsed.staffId },
            select: { id: true, name: true, userId: true },
          });
          if (!targetStaff) {
            throw new UserManagementError(400, "Staf yang dipilih tidak ditemukan");
          }
          if (targetStaff.userId) {
            throw new UserManagementError(
              409,
              `Staf "${targetStaff.name}" sudah terhubung ke akun user lain`
            );
          }
        }

        const user = await tx.user.create({
          data: {
            email: parsed.email,
            name: parsed.name,
            role: parsed.role,
            passwordHash,
            isActive: true,
            tokenVersion: 0,
            mustChangePassword: parsed.mustChangePassword,
          },
        });

        // Jaga invarian 1:1 User <-> Staff (Epic #4)
        let linkedStaff: {
          id: string;
          name: string;
          type: StaffType;
          isActive: boolean;
        };

        if (parsed.staffId) {
          linkedStaff = await tx.staff.update({
            where: { id: parsed.staffId },
            data: {
              userId: user.id,
              type: StaffType.INTERNAL,
              email: user.email,
              isActive: true,
            },
            select: { id: true, name: true, type: true, isActive: true },
          });
        } else {
          const normalizedName = normalizeMasterName(user.name);
          const existingByName = await tx.staff.findUnique({
            where: { normalizedName },
            select: { id: true, userId: true, email: true },
          });

          if (existingByName && existingByName.userId === null) {
            linkedStaff = await tx.staff.update({
              where: { id: existingByName.id },
              data: {
                name: user.name,
                email: existingByName.email ?? user.email,
                type: StaffType.INTERNAL,
                isActive: true,
                userId: user.id,
              },
              select: { id: true, name: true, type: true, isActive: true },
            });
          } else {
            const uniqueNormalizedName = existingByName
              ? `${normalizedName} (${user.email.toLowerCase()})`
              : normalizedName;
            linkedStaff = await tx.staff.create({
              data: {
                name: user.name,
                normalizedName: uniqueNormalizedName,
                email: user.email,
                type: StaffType.INTERNAL,
                isActive: true,
                userId: user.id,
              },
              select: { id: true, name: true, type: true, isActive: true },
            });
          }
        }

        return {
          ...user,
          staff: linkedStaff,
        };
      }, { maxWait: 10_000, timeout: 20_000 });

      log.info(
        {
          actorId: session.user.id,
          createdUserId: created.id,
          role: created.role,
          staffId: created.staff.id,
        },
        "Admin created user"
      );

      return NextResponse.json(
        { user: serializeManagedUser(created) },
        { status: 201 }
      );
    } catch (err) {
      const handled = handleUserManagementError(err);
      if (handled) return handled;
      throw err;
    }
  },
  {
    log,
    errorMessage: "Failed to create user",
    useFirstZodMessage: true,
  }
);
