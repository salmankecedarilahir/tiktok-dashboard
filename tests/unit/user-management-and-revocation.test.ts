import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Role } from "@prisma/client";
import type { Session } from "next-auth";
import type { JWT } from "next-auth/jwt";

const {
  mockAuth,
  mockPrisma,
  mockBcryptCompare,
  mockBcryptHash,
} = vi.hoisted(() => ({
  mockAuth: vi.fn<() => Promise<Session | null>>(),
  mockPrisma: {
    user: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
    },
    staff: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
  },
  mockBcryptCompare: vi.fn(),
  mockBcryptHash: vi.fn(),
}));

vi.mock("next-auth", () => ({
  default: vi.fn(() => ({
    auth: mockAuth,
    handlers: { GET: vi.fn(), POST: vi.fn() },
    signIn: vi.fn(),
    signOut: vi.fn(),
  })),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

vi.mock("bcryptjs", () => ({
  default: {
    compare: mockBcryptCompare,
    hash: mockBcryptHash,
  },
}));

import authConfig from "@/auth.config";
import { authorizeCredentials } from "@/auth";
import { clearAllLoginRateLimits } from "@/lib/login-rate-limit";
import {
  revalidateJwtToken,
  SESSION_REVALIDATION_INTERVAL_MS,
  type SessionValidationUser,
} from "@/lib/session-validation";
import { LAST_ACTIVE_ADMIN_ERROR } from "@/lib/user-management";
import { GET as usersGet, POST as usersPost } from "@/app/api/users/route";
import {
  GET as userByIdGet,
  PATCH as userByIdPatch,
} from "@/app/api/users/[id]/route";
import { POST as userResetPasswordPost } from "@/app/api/users/[id]/reset-password/route";

const USER_ID_ADMIN = "11111111-1111-4111-8111-111111111111";
const USER_ID_EDITOR = "22222222-2222-4222-8222-222222222222";
const STAFF_ID_1 = "33333333-3333-4333-8333-333333333333";

function makeSession(role: Role, id = USER_ID_ADMIN): Session {
  return {
    expires: new Date(Date.now() + 60_000).toISOString(),
    user: {
      id,
      name: `Test ${role}`,
      email: `${role.toLowerCase()}@cautools.com`,
      role,
    },
  };
}

function jsonReq(url: string, method: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method,
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

describe("Session revocation & Edge-safe auth callbacks (#17)", () => {
  const baseUser: SessionValidationUser = {
    id: USER_ID_EDITOR,
    isActive: true,
    tokenVersion: 1,
    role: "EDITOR",
    name: "Juan",
    mustChangePassword: false,
  };

  it("keeps src/auth.config.ts Edge-safe (no Prisma or bcryptjs imports)", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/auth.config.ts"),
      "utf8"
    );
    expect(src).not.toContain("@/lib/prisma");
    expect(src).not.toContain("bcryptjs");
    expect(src).toContain("/dashboard/users");
  });

  it("enforces /dashboard/users as ADMIN-only in proxy authorized callback", () => {
    const authorized = authConfig.callbacks.authorized!;
    const req = { nextUrl: new URL("http://localhost:3000/dashboard/users") };

    expect(authorized({ auth: makeSession("ADMIN"), request: req } as never)).toBe(true);

    const editorRes = authorized({ auth: makeSession("EDITOR"), request: req } as never);
    expect(editorRes).toBeInstanceOf(Response);
    expect((editorRes as Response).headers.get("location")).toContain("/dashboard/campaigns");

    const viewerRes = authorized({ auth: makeSession("VIEWER"), request: req } as never);
    expect(viewerRes).toBeInstanceOf(Response);
    expect((viewerRes as Response).headers.get("location")).toContain("/dashboard/campaigns");
  });

  it("skips DB query before revalidation interval elapses, then revokes immediately once interval passes after deactivation", async () => {
    const t0 = 1_700_000_000_000;
    const fetchUser = vi.fn<() => Promise<SessionValidationUser | null>>();

    const initialToken: JWT = {
      id: USER_ID_EDITOR,
      role: "EDITOR",
      name: "Juan",
      mustChangePassword: false,
      tokenVersion: 1,
      validatedAt: t0,
      revoked: false,
    };

    // Within 60s window -> does not hit DB yet
    const withinWindow = await revalidateJwtToken({
      token: initialToken,
      now: t0 + SESSION_REVALIDATION_INTERVAL_MS - 1,
      fetchUser,
    });
    expect(fetchUser).not.toHaveBeenCalled();
    expect(withinWindow).not.toBeNull();
    expect(withinWindow?.revoked).toBe(false);
    expect(withinWindow?.id).toBe(USER_ID_EDITOR);

    // Admin deactivates user -> after 60s interval, jwt callback returns null so NextAuth wipes session & cookie
    fetchUser.mockResolvedValueOnce({ ...baseUser, isActive: false, tokenVersion: 2 });
    const afterInterval = await revalidateJwtToken({
      token: initialToken,
      now: t0 + SESSION_REVALIDATION_INTERVAL_MS,
      fetchUser,
    });
    expect(fetchUser).toHaveBeenCalledTimes(1);
    expect(afterInterval).toBeNull();

    // Defense in depth: session callback explicitly sets `user: undefined` for revoked/incomplete tokens
    // even when NextAuth v5 wraps it with `{ user: fallbackUser, ...sessionOut }`
    const legacyRevokedToken: JWT = {
      revoked: true,
      id: undefined,
      role: undefined,
    };
    const sessionOut = await authConfig.callbacks.session!({
      session: {
        user: { id: "", role: "EDITOR", name: "Juan", email: "juan@cautools.com" },
        expires: "2099-01-01",
      },
      token: legacyRevokedToken,
      user: undefined as never,
      newSession: undefined,
      trigger: "getSession",
    } as never);
    expect("user" in (sessionOut as object)).toBe(true);
    expect((sessionOut as { user?: unknown }).user).toBeUndefined();
    const mergedLikeNextAuthV5 = {
      user: { id: USER_ID_EDITOR, role: "EDITOR" },
      ...(sessionOut as object),
    };
    expect(mergedLikeNextAuthV5.user).toBeUndefined();

    // Subsequent call on an already-revoked token returns null without hitting DB again
    const subsequent = await revalidateJwtToken({
      token: legacyRevokedToken,
      now: t0 + SESSION_REVALIDATION_INTERVAL_MS * 2,
      fetchUser,
    });
    expect(fetchUser).toHaveBeenCalledTimes(1);
    expect(subsequent).toBeNull();
  });

  it("revokes active session when role changes (tokenVersion bumped) and refreshes when valid", async () => {
    const t0 = 1_700_000_000_000;
    const fetchUser = vi.fn<() => Promise<SessionValidationUser | null>>();

    const token: JWT = {
      id: USER_ID_EDITOR,
      role: "EDITOR",
      name: "Juan",
      mustChangePassword: true,
      tokenVersion: 1,
      validatedAt: t0,
      revoked: false,
    };

    // trigger: "update" with matching tokenVersion refreshes mustChangePassword from DB
    fetchUser.mockResolvedValueOnce({ ...baseUser, mustChangePassword: false });
    const refreshed = await revalidateJwtToken({
      token,
      trigger: "update",
      now: t0 + 5_000,
      fetchUser,
    });
    expect(refreshed).not.toBeNull();
    expect(refreshed?.revoked).toBe(false);
    expect(refreshed?.mustChangePassword).toBe(false);
    expect(refreshed?.validatedAt).toBe(t0 + 5_000);

    // Role changed from EDITOR -> VIEWER (bumps tokenVersion 1 -> 2)
    fetchUser.mockResolvedValueOnce({
      ...baseUser,
      role: "VIEWER",
      tokenVersion: 2,
    });
    const revokedOnRoleChange = await revalidateJwtToken({
      token: refreshed!,
      now: t0 + 5_000 + SESSION_REVALIDATION_INTERVAL_MS,
      fetchUser,
    });
    expect(revokedOnRoleChange).toBeNull();
  });
});

describe("Inactive user login rejection (#17)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearAllLoginRateLimits();
  });

  it("rejects login for inactive user even with valid password", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: USER_ID_EDITOR,
      email: "inactive@cautools.com",
      name: "Inactive User",
      role: "EDITOR",
      isActive: false,
      tokenVersion: 3,
      mustChangePassword: false,
      passwordHash: "valid-hash",
    });
    mockBcryptCompare.mockResolvedValue(true);

    const result = await authorizeCredentials({
      email: "inactive@cautools.com",
      password: "valid-password",
    });

    expect(result).toBeNull();
    // Runs constant-time dummy bcrypt compare (never against user's real hash) to prevent account enumeration
    expect(mockBcryptCompare).toHaveBeenCalledTimes(1);
    expect(mockBcryptCompare).not.toHaveBeenCalledWith("valid-password", "valid-hash");
  });

  it("allows login for active user and propagates tokenVersion", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: USER_ID_EDITOR,
      email: "juan@cautools.com",
      name: "Juan",
      role: "EDITOR",
      isActive: true,
      tokenVersion: 4,
      mustChangePassword: false,
      passwordHash: "valid-hash",
    });
    mockBcryptCompare.mockResolvedValue(true);

    const result = await authorizeCredentials({
      email: "  JUAN@cautools.com ",
      password: "valid-password",
    });

    expect(result).toEqual({
      id: USER_ID_EDITOR,
      email: "juan@cautools.com",
      name: "Juan",
      role: "EDITOR",
      mustChangePassword: false,
      tokenVersion: 4,
    });
  });
});

describe("Admin User Management API & Last-Active-ADMIN guard (#17)", () => {
  const now = new Date("2026-12-07T08:00:00Z");

  beforeEach(() => {
    vi.clearAllMocks();
    mockBcryptHash.mockResolvedValue("hashed-new-pw");
    mockPrisma.$executeRaw.mockResolvedValue(1);
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma)
    );
  });

  it("GET /api/users returns full list for ADMIN and minimal active-only list for EDITOR/VIEWER", async () => {
    mockAuth.mockResolvedValue(makeSession("ADMIN"));
    mockPrisma.user.findMany.mockResolvedValueOnce([
      {
        id: USER_ID_ADMIN,
        email: "salman@cautools.com",
        name: "Salman",
        role: "ADMIN",
        isActive: true,
        mustChangePassword: false,
        tokenVersion: 0,
        createdAt: now,
        staff: { id: STAFF_ID_1, name: "Salman", type: "INTERNAL", isActive: true },
      },
    ]);

    const adminRes = await usersGet(new NextRequest("http://localhost/api/users"));
    expect(adminRes.status).toBe(200);
    const adminBody = await adminRes.json();
    expect(adminBody.users[0].email).toBe("salman@cautools.com");
    expect(adminBody.users[0].staff.id).toBe(STAFF_ID_1);
    expect(adminBody.users[0].passwordHash).toBeUndefined();

    // Non-ADMIN receives strictly active minimal directory without email/isActive
    mockAuth.mockResolvedValue(makeSession("VIEWER"));
    mockPrisma.user.findMany.mockResolvedValueOnce([
      { id: USER_ID_ADMIN, name: "Salman", role: "ADMIN" },
    ]);

    const viewerRes = await usersGet(new NextRequest("http://localhost/api/users"));
    expect(viewerRes.status).toBe(200);
    expect(mockPrisma.user.findMany).toHaveBeenLastCalledWith({
      where: { isActive: true },
      select: { id: true, name: true, role: true },
      orderBy: { name: "asc" },
    });
    const viewerBody = await viewerRes.json();
    expect(viewerBody.users).toEqual([
      { id: USER_ID_ADMIN, name: "Salman", role: "ADMIN" },
    ]);
  });

  it("returns 403 for EDITOR and VIEWER on POST /api/users, GET/PATCH /api/users/[id], and POST /api/users/[id]/reset-password", async () => {
    for (const role of ["EDITOR", "VIEWER"] as const) {
      mockAuth.mockResolvedValue(makeSession(role));

      const createRes = await usersPost(
        jsonReq("http://localhost/api/users", "POST", {
          name: "New User",
          email: "new@cautools.com",
          role: "VIEWER",
          password: "password123",
        })
      );
      expect(createRes.status).toBe(403);

      const getRes = await userByIdGet(
        new NextRequest(`http://localhost/api/users/${USER_ID_EDITOR}`),
        { params: Promise.resolve({ id: USER_ID_EDITOR }) }
      );
      expect(getRes.status).toBe(403);

      const patchRes = await userByIdPatch(
        jsonReq(`http://localhost/api/users/${USER_ID_EDITOR}`, "PATCH", {
          role: "ADMIN",
        }),
        { params: Promise.resolve({ id: USER_ID_EDITOR }) }
      );
      expect(patchRes.status).toBe(403);

      const resetRes = await userResetPasswordPost(
        jsonReq(`http://localhost/api/users/${USER_ID_EDITOR}/reset-password`, "POST", {
          newPassword: "newpassword123",
        }),
        { params: Promise.resolve({ id: USER_ID_EDITOR }) }
      );
      expect(resetRes.status).toBe(403);
    }
  });

  it("POST /api/users creates user + 1:1 Staff for ADMIN and rejects duplicate email with 409", async () => {
    mockAuth.mockResolvedValue(makeSession("ADMIN"));
    mockPrisma.user.findUnique.mockResolvedValueOnce(null);
    mockPrisma.user.create.mockResolvedValueOnce({
      id: USER_ID_EDITOR,
      email: "budi@cautools.com",
      name: "Budi Santoso",
      role: "EDITOR",
      isActive: true,
      tokenVersion: 0,
      mustChangePassword: true,
      createdAt: now,
    });
    mockPrisma.staff.findUnique.mockResolvedValueOnce(null);
    mockPrisma.staff.create.mockResolvedValueOnce({
      id: STAFF_ID_1,
      name: "Budi Santoso",
      type: "INTERNAL",
      isActive: true,
    });

    const res = await usersPost(
      jsonReq("http://localhost/api/users", "POST", {
        name: "  Budi   Santoso ",
        email: "BUDI@cautools.com",
        role: "EDITOR",
        password: "securepassword",
      })
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.user.email).toBe("budi@cautools.com");
    expect(body.user.name).toBe("Budi Santoso");
    expect(body.user.staff).toEqual({
      id: STAFF_ID_1,
      name: "Budi Santoso",
      type: "INTERNAL",
      isActive: true,
    });
    expect(mockPrisma.staff.create).toHaveBeenCalledTimes(1);

    // Duplicate email -> 409
    mockPrisma.user.findUnique.mockResolvedValueOnce({ id: USER_ID_EDITOR });
    const dupRes = await usersPost(
      jsonReq("http://localhost/api/users", "POST", {
        name: "Budi Lain",
        email: "budi@cautools.com",
        role: "VIEWER",
        password: "securepassword",
      })
    );
    expect(dupRes.status).toBe(409);
  });

  it("PATCH /api/users/[id] refuses demoting or deactivating the last active ADMIN", async () => {
    mockAuth.mockResolvedValue(makeSession("ADMIN"));
    const lastAdminRecord = {
      id: USER_ID_ADMIN,
      email: "salman@cautools.com",
      name: "Salman",
      role: "ADMIN" as Role,
      isActive: true,
      mustChangePassword: false,
      tokenVersion: 0,
      createdAt: now,
      staff: { id: STAFF_ID_1, name: "Salman", type: "INTERNAL" as const, isActive: true },
    };

    // Demote last active ADMIN -> 400
    mockPrisma.user.findUnique.mockResolvedValueOnce(lastAdminRecord);
    mockPrisma.user.count.mockResolvedValueOnce(1);
    const demoteRes = await userByIdPatch(
      jsonReq(`http://localhost/api/users/${USER_ID_ADMIN}`, "PATCH", {
        role: "EDITOR",
      }),
      { params: Promise.resolve({ id: USER_ID_ADMIN }) }
    );
    expect(demoteRes.status).toBe(400);
    expect(await demoteRes.json()).toEqual({ error: LAST_ACTIVE_ADMIN_ERROR });
    expect(mockPrisma.user.update).not.toHaveBeenCalled();

    // Deactivate last active ADMIN -> 400
    mockPrisma.user.findUnique.mockResolvedValueOnce(lastAdminRecord);
    mockPrisma.user.count.mockResolvedValueOnce(1);
    const deactivateRes = await userByIdPatch(
      jsonReq(`http://localhost/api/users/${USER_ID_ADMIN}`, "PATCH", {
        isActive: false,
      }),
      { params: Promise.resolve({ id: USER_ID_ADMIN }) }
    );
    expect(deactivateRes.status).toBe(400);
    expect(await deactivateRes.json()).toEqual({ error: LAST_ACTIVE_ADMIN_ERROR });
    expect(mockPrisma.user.update).not.toHaveBeenCalled();

    // When 2 active ADMINs exist, demoting one succeeds & bumps tokenVersion
    mockPrisma.user.findUnique.mockResolvedValueOnce(lastAdminRecord);
    mockPrisma.user.count.mockResolvedValueOnce(2);
    mockPrisma.user.update.mockResolvedValueOnce({
      ...lastAdminRecord,
      role: "EDITOR",
      tokenVersion: 1,
    });
    const okRes = await userByIdPatch(
      jsonReq(`http://localhost/api/users/${USER_ID_ADMIN}`, "PATCH", {
        role: "EDITOR",
      }),
      { params: Promise.resolve({ id: USER_ID_ADMIN }) }
    );
    expect(okRes.status).toBe(200);
    const okBody = await okRes.json();
    expect(okBody.sessionRevoked).toBe(true);
    expect(okBody.user.role).toBe("EDITOR");
    expect(mockPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          role: "EDITOR",
          tokenVersion: { increment: 1 },
        }),
      })
    );
  });

  it("PATCH /api/users/[id] deactivating a non-admin bumps tokenVersion and syncs Staff.isActive", async () => {
    mockAuth.mockResolvedValue(makeSession("ADMIN"));
    const editorRecord = {
      id: USER_ID_EDITOR,
      email: "juan@cautools.com",
      name: "Juan",
      role: "EDITOR" as Role,
      isActive: true,
      mustChangePassword: false,
      tokenVersion: 0,
      createdAt: now,
      staff: { id: STAFF_ID_1, name: "Juan", type: "INTERNAL" as const, isActive: true },
    };

    mockPrisma.user.findUnique.mockResolvedValueOnce(editorRecord);
    mockPrisma.user.update.mockResolvedValueOnce({
      ...editorRecord,
      isActive: false,
      tokenVersion: 1,
    });
    mockPrisma.staff.update.mockResolvedValueOnce({
      id: STAFF_ID_1,
      name: "Juan",
      type: "INTERNAL",
      isActive: false,
    });

    const res = await userByIdPatch(
      jsonReq(`http://localhost/api/users/${USER_ID_EDITOR}`, "PATCH", {
        isActive: false,
      }),
      { params: Promise.resolve({ id: USER_ID_EDITOR }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.sessionRevoked).toBe(true);
    expect(body.user.isActive).toBe(false);
    expect(body.user.staff.isActive).toBe(false);
    expect(mockPrisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: STAFF_ID_1 },
        data: { isActive: false },
      })
    );
  });

  it("POST /api/users/[id]/reset-password hashes password, sets mustChangePassword, and bumps tokenVersion", async () => {
    mockAuth.mockResolvedValue(makeSession("ADMIN"));
    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: USER_ID_EDITOR,
      email: "juan@cautools.com",
    });
    mockPrisma.user.update.mockResolvedValueOnce({
      id: USER_ID_EDITOR,
      email: "juan@cautools.com",
      name: "Juan",
      role: "EDITOR",
      isActive: true,
      mustChangePassword: true,
      tokenVersion: 2,
      createdAt: now,
      staff: null,
    });

    const res = await userResetPasswordPost(
      jsonReq(`http://localhost/api/users/${USER_ID_EDITOR}/reset-password`, "POST", {
        newPassword: "ResetPassword99",
      }),
      { params: Promise.resolve({ id: USER_ID_EDITOR }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.sessionRevoked).toBe(true);
    expect(body.user.mustChangePassword).toBe(true);
    expect(mockPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: USER_ID_EDITOR },
        data: {
          passwordHash: "hashed-new-pw",
          mustChangePassword: true,
          tokenVersion: { increment: 1 },
        },
      })
    );

    // Short password -> 400
    const badRes = await userResetPasswordPost(
      jsonReq(`http://localhost/api/users/${USER_ID_EDITOR}/reset-password`, "POST", {
        newPassword: "short",
      }),
      { params: Promise.resolve({ id: USER_ID_EDITOR }) }
    );
    expect(badRes.status).toBe(400);
  });
});
