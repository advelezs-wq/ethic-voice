import { cookies } from "next/headers";
import prisma from "@/modules/prisma/lib/prisma";
import { auth } from "@clerk/nextjs/server";
import { currentUser } from "@/lib/auth/current-user";
import type { FormSubmission } from "@prisma/client";
import { isSuperAdmin } from "@/modules/core/utils/permissions";
import { userEmailOf } from "@/modules/core/utils/super-admin";

/**
 * Resolve active organization id for the authenticated user.
 * Priority:
 * 1) Cookie 'ev_org'
 * 2) First organization membership in DB (ascending by createdAt)
 */
export async function resolveOrgId(): Promise<string | null> {
  try {
    const { userId } = await auth();
    if (!userId) return null;

    const jar = await cookies();
    const fromCookie = jar.get("ev_org")?.value || null;
    if (fromCookie) {
      const looksLikeUuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          fromCookie
        );

      if (looksLikeUuid) {
        const user = await currentUser();
        const email = userEmailOf(user) || "";
        if (email && isSuperAdmin(email)) {
          return fromCookie;
        }

        const hasMembership = await prisma.organizationMembership.findUnique({
          where: {
            userId_orgId: {
              userId,
              orgId: fromCookie,
            },
          },
          select: { orgId: true },
        });
        if (hasMembership) return fromCookie;
      }
    }

    const membership = await prisma.organizationMembership.findFirst({
      where: { userId },
      orderBy: { createdAt: "asc" },
      select: { orgId: true },
    });
    return membership?.orgId ?? null;
  } catch {
    return null;
  }
}

/**
 * Use for server actions/API routes that accept a caller-supplied `orgId`
 * directly (superadmin "browse any org" panels, analytics functions called
 * with `organization.id` from a details view, etc.) instead of deriving it
 * from resolveOrgId()'s cookie/session. Without this, any authenticated user
 * — or in a Server Action reachable from a client component, potentially any
 * visitor — could pass an arbitrary orgId and read that organization's data.
 */
export async function assertUserCanAccessOrg(orgId: string): Promise<void> {
  const { userId } = await auth();
  if (!userId) {
    throw new Error("No autorizado");
  }

  const membership = await prisma.organizationMembership.findUnique({
    where: { userId_orgId: { userId, orgId } },
  });
  if (membership) return;

  const userEmail = userEmailOf(await currentUser());
  if (userEmail && isSuperAdmin(userEmail)) return;

  throw new Error("No autorizado");
}

/**
 * Use for report-scoped server actions (chat, etc.). Resolves org from the
 * submission row and checks membership, so a mismatched `ev_org` cookie cannot
 * make the action think the report does not exist while the user is viewing it.
 */
// Confidential cases are hidden from ordinary MEMBER accounts that aren't
// assigned to them — ADMIN and VIEWER (oversight) still see everything, as
// does an assigned investigator. Shared by both assert functions below so
// chat, edits, and reads all respect the same restriction.
async function assertConfidentialityAllows(
  reportId: number,
  userId: string,
  role: string
): Promise<void> {
  const submission = await prisma.formSubmission.findUnique({
    where: { id: reportId },
    select: {
      isConfidential: true,
      assignments: { select: { userId: true } },
    },
  });
  if (!submission?.isConfidential) return;
  if (role === "ADMIN" || role === "VIEWER") return;

  const isAssigned = submission.assignments.some((a) => a.userId === userId);
  if (!isAssigned) {
    const userEmail = userEmailOf(await currentUser());
    if (userEmail && isSuperAdmin(userEmail)) return;
    throw new Error(
      "Este caso es confidencial — solo los investigadores asignados y administradores pueden verlo"
    );
  }
}

export async function assertUserCanAccessReport(
  reportId: number
): Promise<Pick<FormSubmission, "orgId" | "status">> {
  const { userId } = await auth();
  if (!userId) {
    throw new Error("No autorizado");
  }

  const submission = await prisma.formSubmission.findUnique({
    where: { id: reportId },
    select: { orgId: true, status: true },
  });

  if (!submission) {
    throw new Error("Report not found");
  }

  const membership = await prisma.organizationMembership.findUnique({
    where: {
      userId_orgId: { userId, orgId: submission.orgId },
    },
  });

  // A superadmin browsing "por org" (via the ev_org cookie) has no
  // OrganizationMembership row for that org — resolveOrgId() already
  // bypasses the membership lookup for them, so this check must match or
  // the chat/messages tab breaks for every org a superadmin isn't a member
  // of, even though the rest of the report page loads fine.
  let role = membership?.role;
  if (!membership) {
    const userEmail = userEmailOf(await currentUser());
    if (!userEmail || !isSuperAdmin(userEmail)) {
      throw new Error("No autorizado");
    }
    role = "ADMIN";
  }

  await assertConfidentialityAllows(reportId, userId, role!);

  return submission;
}

/**
 * Same access check as assertUserCanAccessReport, plus a block on the
 * VIEWER role — for any action that writes into a case's investigation
 * record (chat messages, attachments, tasks, notes). A read-only oversight
 * account shouldn't be able to insert itself into the record it's meant to
 * be auditing.
 */
export async function assertUserCanWriteToReport(
  reportId: number
): Promise<Pick<FormSubmission, "orgId" | "status">> {
  const { userId } = await auth();
  if (!userId) {
    throw new Error("No autorizado");
  }

  const submission = await prisma.formSubmission.findUnique({
    where: { id: reportId },
    select: { orgId: true, status: true },
  });

  if (!submission) {
    throw new Error("Report not found");
  }

  const membership = await prisma.organizationMembership.findUnique({
    where: {
      userId_orgId: { userId, orgId: submission.orgId },
    },
  });

  let role = membership?.role;
  if (!membership) {
    const userEmail = userEmailOf(await currentUser());
    if (!userEmail || !isSuperAdmin(userEmail)) {
      throw new Error("No autorizado");
    }
    role = "ADMIN";
  }

  if (role === "VIEWER") {
    throw new Error(
      "Tu rol es de solo lectura — no puedes escribir en este caso"
    );
  }

  await assertConfidentialityAllows(reportId, userId, role!);

  return submission;
}

/**
 * Org-level write access: the user must be a member of `orgId` with a role
 * other than VIEWER, or a superadmin. (assertRoleCanWrite in permissions.ts
 * only blocked VIEWERs, so a signed-in user from another organization could
 * write to reports they had no membership in.)
 */
export async function assertUserCanWriteToOrg(orgId: string): Promise<void> {
  const { userId } = await auth();
  if (!userId) {
    throw new Error("No autorizado");
  }

  const membership = await prisma.organizationMembership.findUnique({
    where: { userId_orgId: { userId, orgId } },
    select: { role: true },
  });

  if (!membership) {
    const userEmail = userEmailOf(await currentUser());
    if (userEmail && isSuperAdmin(userEmail)) return;
    throw new Error("No tienes acceso a esta organización");
  }

  if (membership.role === "VIEWER") {
    throw new Error("Tu rol es de solo lectura — no puedes realizar esta acción");
  }
}
