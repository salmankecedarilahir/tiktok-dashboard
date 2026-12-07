import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { createLogger } from "@/lib/logger";
import { withAuth } from "@/lib/authz";
import {
  getBriefStatusTransitionError,
  isValidBriefStatusTransition,
  isValidDateRange,
} from "@/lib/brief-status";
import { createDraftContributionPlanForCampaign } from "@/lib/contribution-server";
import { uuidSchema } from "@/lib/master-data-server";

const log = createLogger({ module: "api/briefs/[id]/convert-to-campaign" });

class ConvertBriefError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra?: Record<string, unknown>
  ) {
    super(message);
    this.name = "ConvertBriefError";
  }
}

export const POST = withAuth<{ id: string }>(
  "brief:write",
  async (_req: NextRequest, { params }) => {
    try {
      const { id } = await params;
      uuidSchema.parse(id);

      const result = await prisma.$transaction(async (tx) => {
        const brief = await tx.brief.findUnique({
          where: { id },
          include: {
            brand: { select: { id: true, name: true, logoUrl: true, isActive: true } },
            package: { select: { id: true, name: true, isActive: true } },
          },
        });

        if (!brief) {
          throw new ConvertBriefError(404, "Brief not found");
        }

        if (brief.campaignId) {
          throw new ConvertBriefError(409, "Brief sudah terhubung ke campaign", {
            campaignId: brief.campaignId,
          });
        }

        if (brief.status && !isValidBriefStatusTransition(brief.status, "ACTIVE")) {
          throw new ConvertBriefError(
            400,
            getBriefStatusTransitionError(brief.status, "ACTIVE")
          );
        }

        if (brief.brand.isActive === false) {
          throw new ConvertBriefError(
            400,
            `Brand "${brief.brand.name}" sudah nonaktif dan tidak dapat dikonversi ke campaign`
          );
        }

        if (brief.package && brief.package.isActive === false) {
          throw new ConvertBriefError(
            400,
            `Paket "${brief.package.name}" sudah nonaktif dan tidak dapat dikonversi ke campaign`
          );
        }

        const trimmedCampaignName = brief.campaignName?.trim() ?? "";
        if (!trimmedCampaignName || !brief.startDate || !brief.endDate) {
          throw new ConvertBriefError(
            400,
            "Brief belum lengkap. Wajib ada campaignName, startDate, endDate sebelum convert."
          );
        }

        if (!isValidDateRange(brief.startDate, brief.endDate)) {
          throw new ConvertBriefError(
            400,
            "Tanggal selesai tidak boleh lebih awal dari tanggal mulai"
          );
        }

        const resolvedBrandName = brief.brand.name;
        const resolvedBrandLogo = brief.brand.logoUrl ?? null;
        const resolvedPackageType = brief.package?.name ?? null;

        const campaign = await tx.campaign.create({
          data: {
            brandId: brief.brandId,
            brandLogoUrl: resolvedBrandLogo,
            campaignName: trimmedCampaignName,
            packageId: brief.packageId,
            startDate: brief.startDate,
            endDate: brief.endDate,
            notes: brief.description,
          },
        });

        // Conditional update prevents concurrent requests from attaching duplicate campaigns
        const claim = await tx.brief.updateMany({
          where: { id, campaignId: null, status: { notIn: ["ARCHIVED", "DONE"] } },
          data: {
            campaignId: campaign.id,
            status: "ACTIVE",
          },
        });

        if (claim.count === 0) {
          throw new ConvertBriefError(409, "Brief sudah terhubung ke campaign");
        }

        // Auto-create draft Contribution Plan for this campaign
        const contributionPlan = await createDraftContributionPlanForCampaign({
          campaignId: campaign.id,
          brandId: brief.brandId,
          brandName: resolvedBrandName,
          campaignName: trimmedCampaignName,
          totalAmount: brief.customPrice ?? 0,
          notes: brief.description ? `Brief: ${brief.description}` : null,
          date: brief.startDate,
          tx,
        });

        return {
          campaign,
          contributionPlan,
          brandId: brief.brandId,
          resolvedBrandName,
          resolvedPackageType,
        };
      }, { maxWait: 10_000, timeout: 30_000 });

      log.info(
        {
          briefId: id,
          campaignId: result.campaign.id,
          contributionPlanId: result.contributionPlan.id,
          brandId: result.brandId,
          brand: result.resolvedBrandName,
        },
        "Converted brief to campaign and created draft contribution plan"
      );

      return NextResponse.json({
        success: true,
        campaign: {
          ...result.campaign,
          brandName: result.resolvedBrandName,
          packageType: result.resolvedPackageType,
          startDate: result.campaign.startDate.toISOString(),
          endDate: result.campaign.endDate.toISOString(),
          createdAt: result.campaign.createdAt.toISOString(),
          updatedAt: result.campaign.updatedAt.toISOString(),
        },
        contributionPlan: {
          id: result.contributionPlan.id,
          title: result.contributionPlan.title,
          status: result.contributionPlan.status,
          totalAmount: Number(result.contributionPlan.totalAmount),
        },
      });
    } catch (err) {
      if (err instanceof ConvertBriefError) {
        return NextResponse.json(
          { error: err.message, ...(err.extra ?? {}) },
          { status: err.status }
        );
      }
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        (err.code === "P2002" || err.code === "P2034")
      ) {
        return NextResponse.json(
          { error: "Brief sudah terhubung ke campaign" },
          { status: 409 }
        );
      }
      throw err;
    }
  },
  { log, errorMessage: "Failed to convert brief to campaign" }
);