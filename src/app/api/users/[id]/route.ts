import { NextRequest, NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/authz";
import { createLogger } from "@/lib/logger";
import { normalizeMasterName } from "@/lib/master-data-normalize";
import { uuidSchema } from "@/lib/master-data-server";
import { invalidateSessionUserCache } from "@/lib/session-validation";
import {
  handleUserManagementError,
  LAST_ACTIVE_ADMIN_ERROR,
  MANAGED_USER_SELECT,
  serializeManagedUser,
  updateUserSchema,
  UserManagementError,
} from "@/lib/user-management";

const log = createLogger({ module: "api/users/[id]" });

export const GET = withAuth<{ id: string }>(
  "user:manage",
  async (_req: NextRequest, { params }) => {
    const { id } = await params;
    const idCheck = uuidSchema.safeParse(id);
    if (!idCheck.success) {
      return NextResponse.json({ error: "ID user tidak valid" }, { status: 400 });
    }

    const user = await prisma.user.findUnique({
      where: { id },
      select: MANAGED_USER_SELECT,
    });

    if (!user) {
      return NextResponse.json({ error: "User tidak ditemukan" }, { status: 404 });
    }

    return NextResponse.json({ user: serializeManagedUser(user) });
  },
  { log, errorMessage: "Failed to fetch user detail" }
);

export const PATCH = withAuth<{ id: string }>(
  "user:manage",
  async (req: NextRequest, { session, params }) => {
    try {
      const { id } = await params;
      const idCheck = uuidSchema.safeParse(id);
      if (!idCheck.success) {
        return NextResponse.json({ error: "ID user tidak valid" }, { status: 400 });
      }

      const body = await req.json();
      const parsed = updateUserSchema.parse(body);

      const result = await prisma.$transaction(async (tx) => {
        // Kunci transaksi global untuk mencegah write-skew race condition
        // saat 2 request konkuren menurunkan/menonaktifkan 2 ADMIN aktif terakhir.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('active_admin_guard'))`;

        const target = await tx.user.findUnique({
          where: { id },
          select: MANAGED_USER_SELECT,
        });

        if (!target) {
          throw new UserManagementError(404, "User tidak ditemukan");
        }

        const nextRole = parsed.role ?? target.role;
        const nextIsActive = parsed.isActive ?? target.isActive;

        // Pengaman "minimal satu ADMIN aktif" (#17 AC)
        const removesActiveAdmin =
          target.role === "ADMIN" &&
          target.isActive &&
          (nextRole !== "ADMIN" || !nextIsActive);

        if (removesActiveAdmin) {
          const activeAdminCount = await tx.user.count({
            where: { role: "ADMIN", isActive: true },
          });
          if (activeAdminCount <= 1) {
            throw new UserManagementError(400, LAST_ACTIVE_ADMIN_ERROR);
          }
        }

        const roleChanged = nextRole !== target.role;
        const activeChanged = nextIsActive !== target.isActive;
        const shouldRevoke = roleChanged || activeChanged;

        const updatedUser = await tx.user.update({
          where: { id },
          data: {
            ...(parsed.name !== undefined ? { name: parsed.name } : {}),
            ...(parsed.role !== undefined ? { role: parsed.role } : {}),
            ...(parsed.isActive !== undefined ? { isActive: parsed.isActive } : {}),
            ...(shouldRevoke ? { tokenVersion: { increment: 1 } } : {}),
          },
          select: MANAGED_USER_SELECT,
        });

        // Sinkronisasi status/nama pada Staff yang terhubung 1:1 (jika ada)
        let syncedStaff = updatedUser.staff;
        if (target.staff && (parsed.name !== undefined || parsed.isActive !== undefined)) {
          const staffUpdateData: {
            name?: string;
            normalizedName?: string;
            isActive?: boolean;
          } = {};

          if (parsed.isActive !== undefined) {
            staffUpdateData.isActive = parsed.isActive;
          }

          if (parsed.name !== undefined && parsed.name !== target.staff.name) {
            const candidateNorm = normalizeMasterName(parsed.name);
            const conflict = await tx.staff.findFirst({
              where: {
                normalizedName: candidateNorm,
                id: { not: target.staff.id },
              },
              select: { id: true },
            });
            staffUpdateData.name = parsed.name;
            staffUpdateData.normalizedName = conflict
              ? `${candidateNorm} (${target.email.toLowerCase()})`
              : candidateNorm;
          }

          if (Object.keys(staffUpdateData).length > 0) {
            syncedStaff = await tx.staff.update({
              where: { id: target.staff.id },
              data: staffUpdateData,
              select: { id: true, name: true, type: true, isActive: true },
            });
          }
        }

        return {
          user: {
            ...updatedUser,
            staff: syncedStaff,
          },
          sessionRevoked: shouldRevoke,
        };
      }, { maxWait: 10_000, timeout: 20_000 });

      invalidateSessionUserCache(id);

      log.info(
        {
          actorId: session.user.id,
          targetUserId: id,
          role: result.user.role,
          isActive: result.user.isActive,
          sessionRevoked: result.sessionRevoked,
        },
        "Admin updated user"
      );

      return NextResponse.json({
        user: serializeManagedUser(result.user),
        sessionRevoked: result.sessionRevoked,
      });
    } catch (err) {
      const handled = handleUserManagementError(err);
      if (handled) return handled;
      throw err;
    }
  },
  {
    log,
    errorMessage: "Failed to update user",
    notFoundMessage: "User tidak ditemukan",
    useFirstZodMessage: true,
  }
);
