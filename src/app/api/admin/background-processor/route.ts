/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { currentUser } from "@/lib/auth/current-user";
import { backgroundProcessor } from "@/modules/app/lib/background-processor";
import { isSuperAdmin } from "@/modules/core/utils/permissions";
import { verifyCronOrAdminRequest } from "@/lib/security/cron-auth";
import { userEmailOf } from "@/modules/core/utils/super-admin";

export async function POST(request: NextRequest) {
  try {
    // This retries failed AI jobs across every organization on the
    // platform, not just the caller's — "any logged-in user" was not
    // nearly strict enough. Require the admin key/cron secret, or an
    // actual platform superadmin.
    if (!verifyCronOrAdminRequest(request)) {
      const clerkUser = await currentUser();
      const userEmail = userEmailOf(clerkUser);
      if (!userEmail || !isSuperAdmin(userEmail)) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
    }

    console.log("🎯 Manual background processor trigger requested");

    // Run the background processor
    await backgroundProcessor.processFailedJobs();

    // Get current stats
    const stats = await backgroundProcessor.getStats();

    return NextResponse.json({
      success: true,
      message: "Background processor completed",
      stats,
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    console.error("❌ Background processor API error:", error);
    return NextResponse.json(
      {
        error: "Background processor failed",
        details: error?.message,
      },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  try {
    if (!verifyCronOrAdminRequest(request)) {
      const clerkUser = await currentUser();
      const userEmail = userEmailOf(clerkUser);
      if (!userEmail || !isSuperAdmin(userEmail)) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
    }

    // Get current stats without processing
    const stats = await backgroundProcessor.getStats();

    return NextResponse.json({
      stats,
      isHealthy: true,
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    console.error("❌ Background processor stats error:", error);
    return NextResponse.json(
      {
        error: "Failed to get stats",
        details: error?.message,
        isHealthy: false,
      },
      { status: 500 }
    );
  }
}
