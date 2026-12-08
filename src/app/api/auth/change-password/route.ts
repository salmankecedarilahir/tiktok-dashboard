import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { createLogger } from "@/lib/logger";
import { withAuth } from "@/lib/authz";
import { newPasswordSchema } from "@/lib/password-policy";
import { invalidateSessionUserCache } from "@/lib/session-validation";
import {
  checkPasswordChangeRateLimit,
  recordPasswordChangeFailure,
  resetPasswordChangeRateLimit,
} from "@/lib/login-rate-limit";

const log = createLogger({ module: "api/auth/change-password" });

const schema = z
  .object({
    currentPassword: z.string().min(1, "Password lama wajib diisi").max(128),
    newPassword: newPasswordSchema,
    confirmPassword: z.string().min(1, "Konfirmasi password wajib diisi"),
  })
  .refine((d) => d.newPassword === d.confirmPassword, {
    message: "Password baru tidak cocok",
    path: ["confirmPassword"],
  })
  .refine((d) => d.newPassword !== d.currentPassword, {
    message: "Password baru harus berbeda dari password lama",
    path: ["newPassword"],
  });

export const POST = withAuth(
  "account:changePassword",
  async (req: NextRequest, { session }) => {
    if (!session.user.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const rateLimit = checkPasswordChangeRateLimit(session.user.id);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Terlalu banyak percobaan salah. Coba lagi nanti." },
        {
          status: 429,
          headers: { "Retry-After": String(rateLimit.retryAfterSeconds) },
        }
      );
    }

    const body = await req.json();
    const parsed = schema.parse(body);

    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, email: true, passwordHash: true, isActive: true },
    });

    if (!user) {
      log.warn({ userId: session.user.id }, "change-password: session user not in DB");
      return NextResponse.json({ error: "User tidak ditemukan" }, { status: 404 });
    }

    if (!user.isActive) {
      log.warn({ userId: user.id }, "change-password: inactive user rejected");
      return NextResponse.json({ error: "Akun tidak aktif" }, { status: 403 });
    }

    const ok = await bcrypt.compare(parsed.currentPassword, user.passwordHash);
    if (!ok) {
      recordPasswordChangeFailure(user.id);
      log.warn({ email: user.email }, "change-password: wrong current password");
      return NextResponse.json(
        { error: "Password lama tidak benar" },
        { status: 400 }
      );
    }

    resetPasswordChangeRateLimit(user.id);

    const newHash = await bcrypt.hash(parsed.newPassword, 10);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: newHash,
        mustChangePassword: false,
        tokenVersion: { increment: 1 },
      },
    });

    invalidateSessionUserCache(user.id);

    log.info({ email: user.email }, "change-password: success and revoked old sessions");
    return NextResponse.json({
      message: "Password berhasil diubah. Silakan login kembali dengan password baru.",
      sessionRevoked: true,
    });
  },
  {
    log,
    errorMessage: "Failed to change password",
    useFirstZodMessage: true,
  }
);
