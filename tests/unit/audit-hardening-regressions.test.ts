import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Role } from "@prisma/client";
import type { Session } from "next-auth";

const { mockAuth, mockPrisma, mockBcryptCompare, mockBcryptHash } = vi.hoisted(() => ({
  mockAuth: vi.fn<() => Promise<Session | null>>(),
  mockPrisma: {
    user: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    staff: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    brand: {
      findUnique: vi.fn(),
    },
    brief: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    campaign: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    campaignVideo: {
      create: vi.fn(),
    },
    inhouseVideo: {
      create: vi.fn(),
    },
    inhouseWeeklyReport: {
      upsert: vi.fn(),
    },
    teamRole: {
      findMany: vi.fn(),
      count: vi.fn(),
    },
    contributionPlan: {
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    contributionPlanMember: {
      create: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
    contributionTask: {
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    contributionProductionCost: {
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
  mockBcryptCompare: vi.fn(),
  mockBcryptHash: vi.fn(),
}));

vi.mock("@/auth", () => ({ auth: mockAuth }));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("bcryptjs", () => ({
  default: {
    compare: mockBcryptCompare,
    hash: mockBcryptHash,
  },
}));

import { clearAllLoginRateLimits } from "@/lib/login-rate-limit";
import {
  isValidCalendarDateString,
  isValidTikTokVideoUrl,
  MAX_PG_INT4,
  optionalNonNegativeInt4Schema,
} from "@/lib/validation";
import { parseOverviewCsv } from "@/lib/csv-overview-import";
import { calculateContribution } from "@/lib/contribution-template";
import { createDraftContributionPlanForCampaign } from "@/lib/contribution-server";
import { GET as briefsGet } from "@/app/api/briefs/route";
import { POST as convertBriefPost } from "@/app/api/briefs/[id]/convert-to-campaign/route";
import { POST as changePasswordPost } from "@/app/api/auth/change-password/route";
import { GET as staffGet } from "@/app/api/master/staff/route";
import { PATCH as staffPatch } from "@/app/api/master/staff/[id]/route";
import { POST as inhousePost } from "@/app/api/inhouse/route";
import { POST as campaignVideosPost } from "@/app/api/campaigns/[id]/videos/route";
import { POST as contributionsPost } from "@/app/api/inhouse/contributions/route";
import { PUT as contributionPut } from "@/app/api/inhouse/contributions/[id]/route";

const UUID_1 = "11111111-1111-4111-8111-111111111111";
const UUID_2 = "22222222-2222-4222-8222-222222222222";
const UUID_3 = "33333333-3333-4333-8333-333333333333";
const UUID_4 = "44444444-4444-4444-8444-444444444444";

function makeSession(
  role: Role,
  extra?: { mustChangePassword?: boolean; id?: string }
): Session {
  return {
    expires: new Date(Date.now() + 60_000).toISOString(),
    user: {
      id: extra?.id ?? UUID_1,
      name: `User ${role}`,
      email: `${role.toLowerCase()}@cautools.com`,
      role,
      mustChangePassword: extra?.mustChangePassword ?? false,
    },
  };
}

function jsonReq(url: string, method: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Audit hardening regressions (Security, Validation, Logic & P2028)", () => {
  const now = new Date("2026-12-07T08:00:00Z");

  beforeEach(() => {
    vi.clearAllMocks();
    clearAllLoginRateLimits();
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma)
    );
  });

  it("blocks regular API routes with 403 MUST_CHANGE_PASSWORD when session.user.mustChangePassword is true, while allowing change-password", async () => {
    mockAuth.mockResolvedValue(
      makeSession("ADMIN", { mustChangePassword: true })
    );

    const blockedRes = await briefsGet(
      new NextRequest("http://localhost/api/briefs")
    );
    expect(blockedRes.status).toBe(403);
    const blockedBody = await blockedRes.json();
    expect(blockedBody.code).toBe("MUST_CHANGE_PASSWORD");

    // account:changePassword stays allowed
    mockPrisma.user.findUnique.mockResolvedValue({
      id: UUID_1,
      email: "admin@cautools.com",
      passwordHash: "old-hash",
      isActive: true,
    });
    mockBcryptCompare.mockResolvedValue(true);
    mockBcryptHash.mockResolvedValue("new-hash");
    mockPrisma.user.update.mockResolvedValue({});

    const changeRes = await changePasswordPost(
      jsonReq("http://localhost/api/auth/change-password", "POST", {
        currentPassword: "OldPassword123",
        newPassword: "NewPassword456",
        confirmPassword: "NewPassword456",
      })
    );
    expect(changeRes.status).toBe(200);
    const changeBody = await changeRes.json();
    expect(changeBody.sessionRevoked).toBe(true);
    expect(mockPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          mustChangePassword: false,
          tokenVersion: { increment: 1 },
        }),
      })
    );
  });

  it("change-password rejects identical password and rate-limits repeated wrong currentPassword attempts (429)", async () => {
    mockAuth.mockResolvedValue(makeSession("EDITOR"));

    // Reject same password
    const sameRes = await changePasswordPost(
      jsonReq("http://localhost/api/auth/change-password", "POST", {
        currentPassword: "SamePassword123",
        newPassword: "SamePassword123",
        confirmPassword: "SamePassword123",
      })
    );
    expect(sameRes.status).toBe(400);

    // Trigger per-user password-change brute-force limit
    mockPrisma.user.findUnique.mockResolvedValue({
      id: UUID_1,
      email: "editor@cautools.com",
      passwordHash: "real-hash",
      isActive: true,
    });
    mockBcryptCompare.mockResolvedValue(false);

    for (let i = 0; i < 5; i++) {
      const badRes = await changePasswordPost(
        jsonReq("http://localhost/api/auth/change-password", "POST", {
          currentPassword: `wrong-${i}`,
          newPassword: "BrandNewPassword123",
          confirmPassword: "BrandNewPassword123",
        })
      );
      expect(badRes.status).toBe(400);
    }

    const throttledRes = await changePasswordPost(
      jsonReq("http://localhost/api/auth/change-password", "POST", {
        currentPassword: "wrong-6",
        newPassword: "BrandNewPassword123",
        confirmPassword: "BrandNewPassword123",
      })
    );
    expect(throttledRes.status).toBe(429);
    expect(throttledRes.headers.get("retry-after")).toBeTruthy();
  });

  it("gates Staff PII (email, phone, user) in GET/PATCH /api/master/staff on user:manage and blocks User-linked Staff type/isActive desync", async () => {
    const staffRow = {
      id: UUID_1,
      name: "Salman",
      normalizedName: "salman",
      nickname: "Sal",
      email: "salman@private.id",
      phone: "08123456789",
      type: "INTERNAL",
      isActive: true,
      userId: UUID_2,
      user: { id: UUID_2, email: "salman@private.id", role: "ADMIN" },
      _count: { briefAssignments: 1, contributionMembers: 2 },
      createdAt: now,
      updatedAt: now,
    };
    mockPrisma.staff.findMany.mockResolvedValue([staffRow]);

    // VIEWER & EDITOR get nulled PII
    for (const role of ["VIEWER", "EDITOR"] as const) {
      mockAuth.mockResolvedValue(makeSession(role));
      const res = await staffGet(new NextRequest("http://localhost/api/master/staff"));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.items[0].email).toBeNull();
      expect(body.items[0].phone).toBeNull();
      expect(body.items[0].userId).toBeNull();
      expect(body.items[0].user).toBeNull();
    }

    // ADMIN sees full PII
    mockAuth.mockResolvedValue(makeSession("ADMIN"));
    const adminRes = await staffGet(new NextRequest("http://localhost/api/master/staff"));
    const adminBody = await adminRes.json();
    expect(adminBody.items[0].email).toBe("salman@private.id");
    expect(adminBody.items[0].phone).toBe("08123456789");
    expect(adminBody.items[0].user?.role).toBe("ADMIN");

    // PATCH User-linked Staff -> reject switching type to EXTERNAL or toggling isActive
    mockAuth.mockResolvedValue(makeSession("EDITOR"));
    mockPrisma.staff.findUnique.mockResolvedValue({
      id: UUID_1,
      normalizedName: "salman",
      userId: UUID_2,
      type: "INTERNAL",
      isActive: true,
    });
    const badTypeRes = await staffPatch(
      jsonReq(`http://localhost/api/master/staff/${UUID_1}`, "PATCH", {
        type: "EXTERNAL",
      }),
      { params: Promise.resolve({ id: UUID_1 }) }
    );
    expect(badTypeRes.status).toBe(400);

    const badActiveRes = await staffPatch(
      jsonReq(`http://localhost/api/master/staff/${UUID_1}`, "PATCH", {
        isActive: false,
      }),
      { params: Promise.resolve({ id: UUID_1 }) }
    );
    expect(badActiveRes.status).toBe(400);
  });

  it("rejects javascript:/data: and non-TikTok URLs in POST /api/inhouse and POST /api/campaigns/[id]/videos", async () => {
    mockAuth.mockResolvedValue(makeSession("EDITOR"));

    for (const badUrl of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "https://evil.example.com/@u/video/12345",
      "https://vm.tiktok.com/ZM12345/",
    ]) {
      const res = await inhousePost(
        jsonReq("http://localhost/api/inhouse", "POST", {
          tiktokUrl: badUrl,
          weekNumber: 1,
          month: 12,
          year: 2026,
          views: 100,
          likes: 10,
          comments: 1,
          shares: 1,
        })
      );
      expect(res.status).toBe(400);
    }

    mockPrisma.campaign.findUnique.mockResolvedValue({ id: UUID_1 });
    for (const badUrl of ["javascript:alert(1)", "data:text/plain,abc"]) {
      const res = await campaignVideosPost(
        jsonReq(`http://localhost/api/campaigns/${UUID_1}/videos`, "POST", {
          videoTitle: "XSS Video",
          videoUrl: badUrl,
          postedAt: "2026-12-07",
          views: 100,
          likes: 10,
          comments: 1,
          shares: 1,
        }),
        { params: Promise.resolve({ id: UUID_1 }) }
      );
      expect(res.status).toBe(400);
    }
  });

  it("rejects converting ARCHIVED/DONE briefs or inactive Brand/Package and uses 30s transaction timeout", async () => {
    mockAuth.mockResolvedValue(makeSession("EDITOR"));

    // ARCHIVED brief -> 400
    mockPrisma.brief.findUnique.mockResolvedValueOnce({
      id: UUID_1,
      brandId: UUID_2,
      brand: { id: UUID_2, name: "HIPMI", logoUrl: null, isActive: true },
      packageId: null,
      package: null,
      campaignId: null,
      campaignName: "HIPMI Launch",
      startDate: now,
      endDate: now,
      status: "ARCHIVED",
    });
    const archivedRes = await convertBriefPost(
      new NextRequest(`http://localhost/api/briefs/${UUID_1}/convert-to-campaign`, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: UUID_1 }) }
    );
    expect(archivedRes.status).toBe(400);

    // Verify $transaction received extended timeout options (P2028 regression guard)
    expect(mockPrisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ maxWait: 10_000, timeout: 30_000 })
    );

    // Inactive brand -> 400
    mockPrisma.brief.findUnique.mockResolvedValueOnce({
      id: UUID_1,
      brandId: UUID_2,
      brand: { id: UUID_2, name: "Inactive Brand", logoUrl: null, isActive: false },
      packageId: null,
      package: null,
      campaignId: null,
      campaignName: "Launch",
      startDate: now,
      endDate: now,
      status: "CONFIRMED",
    });
    const inactiveBrandRes = await convertBriefPost(
      new NextRequest(`http://localhost/api/briefs/${UUID_1}/convert-to-campaign`, {
        method: "POST",
      }),
      { params: Promise.resolve({ id: UUID_1 }) }
    );
    expect(inactiveBrandRes.status).toBe(400);
  });

  it("creates draft contribution plan with nested tasks in a single contributionPlan.create call (eliminating 13 sequential task queries)", async () => {
    mockPrisma.staff.findMany.mockResolvedValueOnce([
      { id: UUID_1, name: "Juan", userId: UUID_2 },
    ]);
    mockPrisma.contributionPlan.create.mockResolvedValueOnce({
      id: UUID_3,
      title: "Contribution Plan - HIPMI",
      status: "DRAFT",
      totalAmount: BigInt(5_000_000),
      members: [],
    });

    await createDraftContributionPlanForCampaign({
      campaignId: UUID_4,
      brandId: UUID_2,
      brandName: "HIPMI",
      campaignName: "HIPMI",
      totalAmount: 5_000_000,
    });

    expect(mockPrisma.contributionPlan.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.contributionTask.create).not.toHaveBeenCalled();
    const createArg = mockPrisma.contributionPlan.create.mock.calls[0]?.[0];
    expect(createArg.data.tasks.create).toHaveLength(13);
    expect(createArg.data.members.create).toHaveLength(1);
  });

  it("rejects total task weight > 100% on POST/PUT contributions and recomputes productionCost.totalAmount on partial PUT member removal", async () => {
    mockAuth.mockResolvedValue(makeSession("EDITOR"));

    // Total task weights = 120% -> 400 on POST
    const overWeightPost = await contributionsPost(
      jsonReq("http://localhost/api/inhouse/contributions", "POST", {
        title: "Overweight Plan",
        customTasks: [
          { title: "Task A", weight: 60 },
          { title: "Task B", weight: 60 },
        ],
      })
    );
    expect(overWeightPost.status).toBe(400);

    // Partial PUT removing member UUID_2 (without sending productionCosts) recomputes affected cost totalAmount
    mockPrisma.contributionPlan.findUnique
      .mockResolvedValueOnce({
        id: UUID_1,
        brandId: null,
        members: [
          { id: UUID_2, staffId: UUID_3, teamRoleId: null, userId: null },
          { id: UUID_4, staffId: UUID_1, teamRoleId: null, userId: null },
        ],
      })
      .mockResolvedValueOnce({
        id: UUID_1,
        campaignId: null,
        title: "Plan",
        brandId: null,
        brand: null,
        totalAmount: BigInt(1_000_000),
        objective: null,
        planType: null,
        howTo: null,
        notes: null,
        date: now,
        status: "ACTIVE",
        createdAt: now,
        updatedAt: now,
        members: [],
        tasks: [],
        productionCosts: [],
      });
    mockPrisma.staff.findMany.mockResolvedValueOnce([{ id: UUID_1, userId: null }]);
    mockPrisma.contributionPlan.update.mockResolvedValueOnce({});
    mockPrisma.contributionPlanMember.deleteMany.mockResolvedValueOnce({ count: 1 });
    mockPrisma.contributionPlanMember.update.mockResolvedValueOnce({ id: UUID_4 });
    mockPrisma.contributionProductionCost.findMany
      .mockResolvedValueOnce([{ id: "cost-1" }])
      .mockResolvedValueOnce([
        { id: "cost-1", costSplits: [{ amount: BigInt(150_000) }] },
      ]);
    mockPrisma.contributionProductionCost.update.mockResolvedValueOnce({});

    const partialPutRes = await contributionPut(
      jsonReq(`http://localhost/api/inhouse/contributions/${UUID_1}`, "PUT", {
        members: [{ id: UUID_4, staffId: UUID_1, teamRoleId: null }],
      }),
      { params: Promise.resolve({ id: UUID_1 }) }
    );
    expect(partialPutRes.status).toBe(200);
    expect(mockPrisma.contributionProductionCost.update).toHaveBeenCalledWith({
      where: { id: "cost-1" },
      data: { totalAmount: BigInt(150_000) },
    });
  });

  it("validates calendar dates, INT4 limits, TikTok URLs, duplicate members, and Dec-in-Jan CSV year rollover", () => {
    expect(isValidCalendarDateString("2026-02-28")).toBe(true);
    expect(isValidCalendarDateString("2026-02-30")).toBe(false);
    expect(isValidCalendarDateString("2026-99-99")).toBe(false);

    const int4 = optionalNonNegativeInt4Schema();
    expect(int4.parse("")).toBeNull();
    expect(int4.parse("   ")).toBeNull();
    expect(int4.parse(0)).toBe(0);
    expect(int4.parse(MAX_PG_INT4)).toBe(MAX_PG_INT4);
    expect(int4.safeParse(MAX_PG_INT4 + 1).success).toBe(false);
    expect(int4.safeParse(false).success).toBe(false);
    expect(int4.safeParse(true).success).toBe(false);

    expect(isValidTikTokVideoUrl("https://www.tiktok.com/@cau/video/7400000000000000000")).toBe(true);
    expect(isValidTikTokVideoUrl("javascript:alert(1)//tiktok.com/video/123")).toBe(false);

    // Duplicate member.id deduplication
    const dedupCalc = calculateContribution(
      1_000_000,
      [
        { id: "m-1", name: "Juan" },
        { id: "m-1", name: "Juan Duplicate" },
      ],
      [{ title: "All", weight: 100, isAllTeam: true, assigneeMemberIds: [] }]
    );
    expect(dedupCalc.memberResults).toHaveLength(1);
    expect(dedupCalc.memberResults[0]?.percentage).toBe(100);

    // Dec 28–31 imported on Jan 2, 2026 must resolve to year 2025, not 2026!
    const csv = [
      '"Date","Video Views","Profile Views","Likes","Comments","Shares"',
      '"December 28","1000","10","50","5","2"',
      '"December 31","1200","12","60","6","3"',
    ].join("\n");
    const parsed = parseOverviewCsv(csv, new Date("2026-01-02T00:00:00Z"));
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]?.date.getUTCFullYear()).toBe(2025);
    expect(parsed.rows[1]?.date.getUTCFullYear()).toBe(2025);
  });
});
