import type { Role } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { redactBrief, redactContributionPlan } from "@/lib/redact";
import { formatBrandContactDisplay } from "@/lib/master-data-server";
import { calculateEngagement } from "@/lib/utils";

/**
 * Loader ringan sisi server untuk halaman-halaman utama dashboard.
 * Memastikan data awal langsung tersedia saat SSR tanpa client-side waterfall
 * sambil menjaga redaksi RBAC identik dengan API route terkait.
 */

export async function loadInitialBriefs(role: Role) {
  const briefs = await prisma.brief.findMany({
    select: {
      id: true,
      inquiryDate: true,
      status: true,
      campaignName: true,
      customPrice: true,
      startDate: true,
      endDate: true,
      campaignId: true,
      createdAt: true,
      updatedAt: true,
      brand: { select: { name: true } },
      contact: {
        select: { name: true, position: true, phone: true, email: true },
      },
      leadSource: { select: { name: true } },
      package: { select: { name: true } },
      assignees: {
        select: { staff: { select: { name: true } } },
        orderBy: { createdAt: "asc" },
      },
      campaign: {
        select: {
          id: true,
          campaignName: true,
          brand: { select: { name: true } },
        },
      },
    },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
  });

  return briefs.map((b) =>
    redactBrief(
      {
        id: b.id,
        brandName: b.brand.name,
        brandContact: b.contact ? formatBrandContactDisplay(b.contact) : null,
        inquiryDate: b.inquiryDate.toISOString(),
        source: b.leadSource?.name ?? null,
        status: b.status,
        campaignName: b.campaignName,
        packageType: b.package?.name ?? null,
        customPrice: b.customPrice,
        startDate: b.startDate?.toISOString() ?? null,
        endDate: b.endDate?.toISOString() ?? null,
        assignedTo:
          b.assignees.length > 0
            ? b.assignees.map((a) => a.staff.name).join(", ")
            : null,
        campaignId: b.campaignId,
        campaign: b.campaign
          ? {
              id: b.campaign.id,
              campaignName: b.campaign.campaignName,
              brandName: b.campaign.brand.name,
            }
          : null,
        createdAt: b.createdAt.toISOString(),
        updatedAt: b.updatedAt.toISOString(),
      },
      role
    )
  );
}

export async function loadInitialCampaigns() {
  const campaigns = await prisma.campaign.findMany({
    select: {
      id: true,
      brandLogoUrl: true,
      campaignName: true,
      startDate: true,
      endDate: true,
      notes: true,
      createdAt: true,
      brand: { select: { name: true, logoUrl: true } },
      package: { select: { name: true } },
      _count: { select: { videos: true } },
      contributionPlan: { select: { id: true, title: true, status: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return campaigns.map((c) => ({
    id: c.id,
    brandName: c.brand.name,
    brandLogoUrl: c.brand.logoUrl ?? c.brandLogoUrl,
    campaignName: c.campaignName,
    packageType: c.package?.name ?? null,
    startDate: c.startDate.toISOString(),
    endDate: c.endDate.toISOString(),
    notes: c.notes,
    videoCount: c._count.videos,
    createdAt: c.createdAt.toISOString(),
    contributionPlan: c.contributionPlan,
  }));
}

export async function loadInitialInhouseData(month: number, year: number) {
  const [videos, reports] = await Promise.all([
    prisma.inhouseVideo.findMany({
      where: { month, year },
      orderBy: [{ weekNumber: "asc" }, { createdAt: "asc" }],
    }),
    prisma.inhouseWeeklyReport.findMany({
      where: { month, year },
    }),
  ]);

  const reportByWeek = new Map<
    number,
    {
      id: string;
      weekNumber: number;
      month: number;
      year: number;
      weekSummary: string | null;
      generatedAt: string | null;
    }
  >();
  for (const r of reports) {
    reportByWeek.set(r.weekNumber, {
      id: r.id,
      weekNumber: r.weekNumber,
      month: r.month,
      year: r.year,
      weekSummary: r.weekSummary,
      generatedAt: r.generatedAt ? r.generatedAt.toISOString() : null,
    });
  }

  const serialized = videos.map((v) => {
    const views = Number(v.views);
    const likes = Number(v.likes);
    const comments = Number(v.comments);
    const shares = Number(v.shares);
    return {
      id: v.id,
      tiktokUrl: v.tiktokUrl,
      tiktokVideoId: v.tiktokVideoId,
      caption: v.caption,
      weekNumber: v.weekNumber,
      month: v.month,
      year: v.year,
      views,
      likes,
      comments,
      shares,
      evaluation: v.evaluation,
      postedAt: v.postedAt ? v.postedAt.toISOString() : null,
      weeklyReportId: v.weeklyReportId,
      createdAt: v.createdAt.toISOString(),
      updatedAt: v.updatedAt.toISOString(),
      engagementRate: calculateEngagement(views, likes, comments, shares),
    };
  });

  const weeks: Record<
    string,
    {
      weekNumber: number;
      weeklyReport: {
        id: string;
        weekNumber: number;
        month: number;
        year: number;
        weekSummary: string | null;
        generatedAt: string | null;
      } | null;
      videos: typeof serialized;
    }
  > = {};

  for (const w of [1, 2, 3, 4]) {
    weeks[String(w)] = {
      weekNumber: w,
      weeklyReport: reportByWeek.get(w) ?? null,
      videos: serialized.filter((v) => v.weekNumber === w),
    };
  }

  const totalViews = serialized.reduce((s, v) => s + v.views, 0);
  const totalLikes = serialized.reduce((s, v) => s + v.likes, 0);
  const totalComments = serialized.reduce((s, v) => s + v.comments, 0);
  const totalShares = serialized.reduce((s, v) => s + v.shares, 0);
  const avgEngagement =
    serialized.length === 0
      ? 0
      : serialized.reduce((s, v) => s + v.engagementRate, 0) / serialized.length;

  return {
    month,
    year,
    weeks,
    monthlyTotals: {
      videoCount: serialized.length,
      views: totalViews,
      likes: totalLikes,
      comments: totalComments,
      shares: totalShares,
      avgEngagement,
    },
  };
}

export async function loadInitialContributionPlans(role: Role) {
  const plans = await prisma.contributionPlan.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      title: true,
      brandId: true,
      brand: { select: { name: true } },
      totalAmount: true,
      date: true,
      status: true,
      createdAt: true,
      members: {
        select: {
          id: true,
          staff: { select: { name: true } },
          teamRole: { select: { name: true } },
        },
        orderBy: { staff: { name: "asc" } },
      },
      tasks: {
        select: {
          id: true,
          title: true,
          weight: true,
        },
        orderBy: { orderNumber: "asc" },
      },
    },
  });

  return plans.map((p) =>
    redactContributionPlan(
      {
        id: p.id,
        title: p.title,
        brandId: p.brandId,
        brandName: p.brand?.name ?? null,
        totalAmount: Number(p.totalAmount),
        date: p.date.toISOString(),
        status: p.status,
        members: p.members.map((m) => ({
          id: m.id,
          name: m.staff.name,
          role: m.teamRole?.name ?? null,
        })),
        tasks: p.tasks.map((t) => ({
          id: t.id,
          title: t.title,
          weight: t.weight,
        })),
        createdAt: p.createdAt.toISOString(),
      },
      role
    )
  );
}

export async function loadInitialMasterBrands() {
  const brands = await prisma.brand.findMany({
    include: {
      _count: {
        select: {
          briefs: true,
          campaigns: true,
          contributionPlans: true,
          contacts: true,
        },
      },
    },
    orderBy: [{ isActive: "desc" }, { name: "asc" }],
  });

  return brands.map((b) => ({
    id: b.id,
    name: b.name,
    logoUrl: b.logoUrl,
    industry: b.industry,
    notes: b.notes,
    isActive: b.isActive,
    referenceCount:
      b._count.briefs + b._count.campaigns + b._count.contributionPlans,
    contactCount: b._count.contacts,
  }));
}
