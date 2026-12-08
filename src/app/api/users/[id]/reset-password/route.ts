import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";

import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/authz";
import { createLogger } from "@/lib/logger";
import { uuidSchema } from "@/lib/master-data-server";
import { invalidateSessionUserCache } from "@/lib/session-validation";
import {
  handleUserManagementError,
  MANAGED_USER_SELECT,
  resetPasswordSchema,
  serializeManagedUser,
  UserManagementError,
} from "@/lib/user-management";

const log = createLogger({ module: "api/users/[id]/reset-password" });

export const POST = withAuth<{ id: string }>(
  "user:manage",
  async (req: NextRequest, { session, params }) => {
    try {
      const { id } = await params;
      const idCheck = uuidSchema.safeParse(id);
      if (!idCheck.success) {
        return NextResponse.json({ error: "ID user tidak valid" }, { status: 400 });
      }

      const body = await req.json();
      const parsed = resetPasswordSchema.parse(body);

      const existing = await prisma.user.findUnique({
        where: { id },
        select: { id: true, email: true },
      });
      if (!existing) {
        throw new UserManagementError(404, "User tidak ditemukan");
      }

      const passwordHash = await bcrypt.hash(parsed.newPassword, 10);

      const updated = await prisma.user.update({
        where: { id },
        data: {
          passwordHash,
          mustChangePassword: parsed.mustChangePassword,
          tokenVersion: { increment: 1 },
        },
        select: MANAGED_USER_SELECT,
      });

      invalidateSessionUserCache(id);

      log.info(
        {
          actorId: session.user.id,
          targetUserId: id,
          mustChangePassword: updated.mustChangePassword,
          tokenVersion: updated.tokenVersion,
        },
        "Admin reset user password and revoked active sessions"
      );

      return NextResponse.json({
        message:
          "Password berhasil direset dan sesi aktif pengguna telah dicabut",
        user: serializeManagedUser(updated),
        sessionRevoked: true,
      });
    } catch (err) {
      const handled = handleUserManagementError(err);
      if (handled) return handled;
      throw err;
    }
  },
  {
    log,
    errorMessage: "Failed to reset user password",
    notFoundMessage: "User tidak ditemukan",
    useFirstZodMessage: true,
  }
);
