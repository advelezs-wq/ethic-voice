import { auth } from "@clerk/nextjs/server";
import { currentUser } from "@/lib/auth/current-user";
import { clerkClient, createClerkClient } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import prisma from "@/modules/prisma/lib/prisma";
import { isSuperAdmin } from "@/modules/core/utils/permissions";
import { superAdminEmails } from "@/modules/core/utils/super-admin";
import { userEmailOf } from "@/modules/core/utils/super-admin";

// ✅ Helper function to get Clerk client safely
function getClerkClient() {
  try {
    // Always create a new client for consistency across environments
    console.log("🔄 Creating Clerk client instance...");
    return createClerkClient({
      publishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY!,
      secretKey: process.env.CLERK_SECRET_KEY!,
    });
  } catch (error) {
    console.error("❌ Failed to create Clerk client:", error);
    console.error("❌ Environment variables:", {
      hasPublishableKey: !!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
      hasSecretKey: !!process.env.CLERK_SECRET_KEY,
    });
    return null;
  }
}

export async function GET(req: Request) {
  try {
    const { userId } = await auth();

    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Fast path for the middleware gate (proxy.ts calls this on every
    // protected request, twice per /app page). It only needs to know whether
    // the user exists in the DB with at least one organization; answering
    // that from the DB avoids several Clerk Backend API calls per request,
    // which under load hit Clerk's rate limit (429) and broke pages.
    // Users without an organization fall through to the full check below
    // (pending invitations, superadmin, onboarding).
    if (new URL(req.url).searchParams.get("gate") === "1") {
      const dbUser = await prisma.user.findUnique({
        where: { id: userId },
        select: { _count: { select: { memberships: true } } },
      });
      if (dbUser && dbUser._count.memberships > 0) {
        return NextResponse.json({
          gate: true,
          dbUserExists: true,
          dbHasOrganizations: true,
          hasOrganization: true,
          needsOnboarding: false,
        });
      }
    }

    console.log(
      "🐛 [DEBUG] Starting comprehensive user status check for:",
      userId
    );

    // ✅ Get user from currentUser() which is more reliable than getUser()
    const clerkCurrentUser = await currentUser();
    console.log("🔍 [DEBUG] Current user from Clerk:", {
      id: clerkCurrentUser?.id,
      email: userEmailOf(clerkCurrentUser),
    });

    // ✅ Get Clerk client safely
    const clerk = getClerkClient();
    if (!clerk) {
      console.error("❌ Clerk client is not available");
      return NextResponse.json(
        { error: "Authentication service unavailable" },
        { status: 500 }
      );
    }

    // Initialize response data
    const debugData = {
      timestamp: new Date().toISOString(),
      userId,
      clerkData: null as any,
      clerkOrganizations: [] as Array<{
        id: string;
        name: string;
        slug: string;
        role: string;
        createdAt: number;
      }>,
      clerkError: null as string | null,
      databaseUser: null as {
        id: string;
        email: string;
        hasCompletedOrgSetup: boolean;
        createdAt: Date | null;
        updatedAt: Date | null;
      } | null,
      databaseOrganizations: [] as Array<{
        id: string;
        name: string;
        slug: string;
        role: string;
        joinedAt: Date;
      }>,
      databaseError: null as string | null,
      subscriptions: [] as Array<{
        id: number;
        planType: string;
        status: string;
        isTrialActive: boolean;
        organizationId: string | null;
        organizationName: string | null;
        createdAt: Date;
        paymentCount: number;
      }>,
      subscriptionError: null as string | null,
      adminStatus: {
        isAdmin: false,
        email: null as string | null,
        // Never expose the superadmin list itself: this endpoint answers any signed-in user.
        adminEmails: superAdminEmails().length ? `configurados (${superAdminEmails().length})` : "not_set",
      },
      syncStatus: {
        clerkUserExists: false,
        clerkHasOrgs: false,
        databaseUserExists: false,
        databaseHasOrgs: false,
        hasActiveSubscription: false,
        subscriptionLinkedToOrg: false,
      },
      recommendations: [] as string[],
    };

    // 1. Get user data from currentUser() first (more reliable)
    if (clerkCurrentUser) {
      debugData.clerkData = {
        id: clerkCurrentUser.id,
        email: userEmailOf(clerkCurrentUser),
        firstName: clerkCurrentUser.firstName,
        lastName: clerkCurrentUser.lastName,
        createdAt: clerkCurrentUser.createdAt,
      };
      debugData.syncStatus.clerkUserExists = true;
      debugData.adminStatus.email =
        userEmailOf(clerkCurrentUser) ?? null;

      if (debugData.adminStatus.email) {
        debugData.adminStatus.isAdmin = isSuperAdmin(
          debugData.adminStatus.email
        );
        console.log("🔍 [DEBUG] Super admin check result:", {
          email: debugData.adminStatus.email,
          isAdmin: debugData.adminStatus.isAdmin,
        });
      }
    } else {
      console.error("❌ [DEBUG] currentUser() returned null");
      debugData.clerkError = "currentUser() returned null";
    }

    // 2. Fetch organization memberships from Clerk (with error handling)
    try {
      if (debugData.clerkData && clerk) {
        const orgMemberships = await clerk.users.getOrganizationMembershipList({
          userId,
          limit: 50,
        });

        debugData.clerkOrganizations = orgMemberships.data.map(
          (membership) => ({
            id: membership.organization.id,
            name: membership.organization.name,
            slug: membership.organization.slug,
            role: membership.role,
            createdAt: membership.createdAt,
          })
        );
        debugData.syncStatus.clerkHasOrgs =
          debugData.clerkOrganizations.length > 0;
      } else {
        console.log(
          "🔄 [DEBUG] Skipping org membership fetch - no Clerk client or user data"
        );
        debugData.syncStatus.clerkHasOrgs = false;
      }
    } catch (error) {
      console.error("❌ [DEBUG] Clerk organizations fetch error:", error);
      debugData.clerkError =
        debugData.clerkError ||
        (error instanceof Error ? error.message : "Unknown error");
      debugData.syncStatus.clerkHasOrgs = false;
    }

    // 3. Fetch user data from database (with correct relationship name)
    try {
      const databaseUser = await prisma.user.findUnique({
        where: { id: userId },
        include: {
          memberships: {
            // ✅ Use correct field name from schema
            include: {
              organization: true,
            },
          },
        },
      });

      if (databaseUser) {
        debugData.databaseUser = {
          id: databaseUser.id,
          email: databaseUser.email,
          hasCompletedOrgSetup: databaseUser.hasCompletedOrgSetup,
          createdAt: databaseUser.createdAt,
          updatedAt: databaseUser.updatedAt,
        };
        debugData.syncStatus.databaseUserExists = true;

        // Map organization memberships
        debugData.databaseOrganizations = databaseUser.memberships.map(
          (membership) => ({
            id: membership.organization.id,
            name: membership.organization.name,
            slug: membership.organization.slug,
            role: membership.role,
            joinedAt: membership.createdAt,
          })
        );
        debugData.syncStatus.databaseHasOrgs =
          debugData.databaseOrganizations.length > 0;
      }
    } catch (error) {
      console.error("❌ [DEBUG] Database user fetch error:", error);
      debugData.databaseError =
        error instanceof Error ? error.message : "Unknown error";
    }

    // 3b. Auto-aceptar invitaciones pendientes por email: un usuario invitado
    // que inicia sesión directamente (sin usar el enlace de la invitación)
    // debe obtener su membresía en lugar de caer al onboarding de planes.
    try {
      const userEmail = debugData.adminStatus.email;
      if (!debugData.syncStatus.databaseHasOrgs && userEmail) {
        const pendingInvites = await prisma.organizationInvitation.findMany({
          where: {
            email: { equals: userEmail, mode: "insensitive" },
            status: "pending",
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          },
        });

        for (const invite of pendingInvites) {
          await prisma.user.upsert({
            where: { id: userId },
            update: {},
            create: { id: userId, email: userEmail },
          });
          const membership = await prisma.organizationMembership.upsert({
            where: { userId_orgId: { userId, orgId: invite.orgId } },
            update: { role: invite.role },
            create: { userId, orgId: invite.orgId, role: invite.role },
          });

          try {
            let defaultDept = await prisma.department.findFirst({
              where: { orgId: invite.orgId, isDefault: true },
            });
            if (!defaultDept) {
              defaultDept = await prisma.department.upsert({
                where: { orgId_slug: { orgId: invite.orgId, slug: "general" } },
                update: { isDefault: true },
                create: {
                  orgId: invite.orgId,
                  name: "General",
                  slug: "general",
                  isDefault: true,
                },
              });
            }
            if (!membership.departmentId) {
              await prisma.organizationMembership.update({
                where: { id: membership.id },
                data: { departmentId: defaultDept.id },
              });
            }
          } catch {}

          await prisma.organizationInvitation.update({
            where: { id: invite.id },
            data: { status: "accepted" },
          });

          const org = await prisma.organization.findUnique({
            where: { id: invite.orgId },
          });
          if (org) {
            debugData.databaseOrganizations.push({
              id: org.id,
              name: org.name,
              slug: org.slug,
              role: invite.role,
              joinedAt: new Date(),
            });
          }
          console.log(
            `✅ [ORG-STATUS] Invitación pendiente auto-aceptada para ${userEmail} en org ${invite.orgId}`
          );
        }

        if (pendingInvites.length > 0) {
          debugData.syncStatus.databaseUserExists = true;
          debugData.syncStatus.databaseHasOrgs =
            debugData.databaseOrganizations.length > 0;
        }
      }
    } catch (error) {
      console.error("⚠️ [ORG-STATUS] Auto-accept invitation failed:", error);
    }

    // 3c. Invitaciones vencidas: el onboarding le explica a la persona que debe
    // pedir que se la reenvíen, en vez de ofrecerle crear otra organización.
    let expiredInvitations: Array<{ organizationName: string }> = [];
    try {
      const userEmail = debugData.adminStatus.email;
      if (debugData.databaseOrganizations.length === 0 && userEmail) {
        const expired = await prisma.organizationInvitation.findMany({
          where: {
            email: { equals: userEmail, mode: "insensitive" },
            status: "pending",
            expiresAt: { lte: new Date() },
          },
          select: { organization: { select: { name: true } } },
          take: 5,
        });
        expiredInvitations = expired.map((i) => ({ organizationName: i.organization.name }));
      }
    } catch (error) {
      console.error("⚠️ [ORG-STATUS] Expired invitation lookup failed:", error);
    }

    // 4. Check subscriptions
    try {
      const subscriptions = await prisma.subscription.findMany({
        where: { userId },
        include: {
          organization: true,
          paymentTransactions: true,
        },
        orderBy: { createdAt: "desc" },
      });

      debugData.subscriptions = subscriptions.map((sub) => ({
        id: sub.id,
        planType: sub.planType,
        status: sub.status,
        isTrialActive: sub.isTrialActive,
        organizationId: sub.orgId,
        organizationName: sub.organization?.name || null,
        createdAt: sub.createdAt,
        paymentCount: sub.paymentTransactions.length,
      }));

      // Check for active subscription
      const activeSubscription = subscriptions.find(
        (sub) => sub.status === "ACTIVE"
      );
      debugData.syncStatus.hasActiveSubscription = !!activeSubscription;

      if (activeSubscription) {
        debugData.syncStatus.subscriptionLinkedToOrg = !!activeSubscription.orgId;
      }

      // Cancellation notice. With Wompi every declined checkout attempt and
      // every plan change leaves a CANCELED row behind, so only two cases count:
      // the active plan is set to cancel at period end, or there is no active
      // plan and the latest cancelled one was actually paid (not replaced).
      const metaOf = (s: { metadata: unknown }) => (s.metadata as Record<string, unknown> | null) ?? {};
      const cancelling = activeSubscription && metaOf(activeSubscription).cancelAtPeriodEnd ? activeSubscription : null;
      const cancelled =
        cancelling ??
        (activeSubscription
          ? null
          : subscriptions.find(
              (s) =>
                s.status === "CANCELED" &&
                !metaOf(s).replacedBySubscriptionId &&
                (metaOf(s).gateway !== "WOMPI" || s.paymentTransactions.some((t) => t.status === "SUCCEEDED")),
            ));
      let cancellationInfo: any = null;
      if (cancelled) {
        const periodEnd = metaOf(cancelled).currentPeriodEnd;
        const endsAt = cancelling ? (typeof periodEnd === "string" ? new Date(periodEnd) : null) : cancelled.endDate ?? null;
        let daysRemaining: number | null = null;
        if (endsAt) {
          const diffMs = new Date(endsAt as unknown as string).getTime() - Date.now();
          daysRemaining = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
        }
        cancellationInfo = {
          isCancelled: true,
          endsAt,
          daysRemaining,
          subscriptionId: cancelled.id,
          orgId: cancelled.orgId,
        };
      }
      (debugData as any).cancellation = cancellationInfo;
    } catch (error) {
      console.error("❌ [DEBUG] Subscription fetch error:", error);
      debugData.subscriptionError =
        error instanceof Error ? error.message : "Unknown error";
    }

    // 5. Generate recommendations based on sync status
    const recommendations = [];

    if (!debugData.syncStatus.clerkUserExists) {
      recommendations.push(
        "❌ Clerk user data is missing - auth may be broken"
      );
    }

    if (!debugData.syncStatus.databaseUserExists) {
      recommendations.push(
        "⚠️ Database user record is missing - webhooks may not be working"
      );
    }

    if (
      debugData.syncStatus.clerkHasOrgs &&
      !debugData.syncStatus.databaseHasOrgs
    ) {
      recommendations.push(
        "🔄 Organizations exist in Clerk but not in database - sync needed"
      );
    }

    if (
      !debugData.syncStatus.clerkHasOrgs &&
      debugData.syncStatus.databaseHasOrgs
    ) {
      recommendations.push(
        "🔄 Organizations exist in database but not in Clerk - cleanup needed"
      );
    }

    if (
      debugData.syncStatus.hasActiveSubscription &&
      !debugData.syncStatus.subscriptionLinkedToOrg
    ) {
      recommendations.push(
        "🔗 Active subscription exists but not linked to organization"
      );
    }

    if (
      !debugData.syncStatus.hasActiveSubscription &&
      debugData.syncStatus.clerkHasOrgs
    ) {
      recommendations.push(
        "💳 User has organizations but no active subscription"
      );
    }

    debugData.recommendations = recommendations;

    // 6. Create final response based on current state
    const dbHasOrganizations = debugData.databaseOrganizations.length > 0;
    const hasOrganization = dbHasOrganizations; // ✅ Only trust DB for org presence
    const hasActiveSubscription = debugData.syncStatus.hasActiveSubscription;
    const needsOnboarding = hasActiveSubscription && !hasOrganization;

    console.log("✅ [DEBUG] Comprehensive status check completed:", {
      clerkOrgs: debugData.clerkOrganizations.length,
      dbOrgs: debugData.databaseOrganizations.length,
      subscriptions: debugData.subscriptions.length,
      isAdmin: debugData.adminStatus.isAdmin,
      recommendations: recommendations.length,
    });

    // Resolve organization activity status
    const orgIdResolved = debugData.clerkOrganizations[0]?.id || null;
    let orgIsActive: boolean | null = null;
    if (orgIdResolved) {
      try {
        const org = await prisma.organization.findUnique({ where: { id: orgIdResolved }, select: { isActive: true } });
        orgIsActive = org?.isActive ?? null;
      } catch (e) {
        orgIsActive = null;
      }
    }

    return NextResponse.json({
      hasActiveSubscription,
      hasOrganization,
      hasCompletedOnboarding: hasOrganization, // If they have org in DB, onboarding is complete
      needsOnboarding,
      subscription:
        debugData.subscriptions.find((sub) => sub.status === "ACTIVE") || null,
      organizationId: orgIdResolved,
      orgIsActive,
      cancellation: (debugData as any).cancellation || null,
      isAdmin: debugData.adminStatus.isAdmin,
      isSuperAdmin: debugData.adminStatus.isAdmin,
      // ✅ New flags for middleware/clients to make stricter decisions
      dbUserExists: debugData.syncStatus.databaseUserExists,
      dbHasOrganizations: dbHasOrganizations,
      clerkHasOrganizations: debugData.syncStatus.clerkHasOrgs,
      expiredInvitations,
      debug: debugData,
    });
  } catch (error) {
    console.error("❌ [DEBUG] Comprehensive status check error:", error);
    return NextResponse.json(
      {
        error: "Failed to check user status",
        details: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 }
    );
  }
}
