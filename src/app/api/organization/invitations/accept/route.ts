import { NextRequest, NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { currentUser } from "@/lib/auth/current-user";
import prisma from "@/modules/prisma/lib/prisma";
import { primaryEmailOf } from "@/modules/core/utils/super-admin";

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const token = url.searchParams.get("token");

  if (!token) return NextResponse.redirect(new URL("/app", req.url));

  // Validate the invite BEFORE sending anyone through sign-up — otherwise a
  // brand-new visitor with an already-expired/used link ends up creating a
  // Clerk account (and an orphan DB user with no membership) only to be
  // told afterward that the link was never valid.
  const invite = await prisma.organizationInvitation.findUnique({
    where: { token },
  });
  const invalidReason = !invite
    ? "invalid"
    : invite.status === "accepted"
      ? "already_accepted"
      : invite.status !== "pending"
        ? "revoked"
        : invite.expiresAt && invite.expiresAt < new Date()
          ? "expired"
          : null;

  // Enlace ya usado por esta misma persona (segundo clic, o el cliente de
  // correo lo abrió antes): la lleva a su organización en vez de mostrar error.
  if (invite && invalidReason === "already_accepted") {
    const { userId: currentUserId } = await auth();
    const member = currentUserId
      ? await prisma.organizationMembership.findUnique({
          where: { userId_orgId: { userId: currentUserId, orgId: invite.orgId } },
          select: { id: true },
        })
      : null;
    if (member) {
      const toApp = NextResponse.redirect(new URL("/app", req.url));
      toApp.cookies.set("ev_org", invite.orgId, { path: "/", maxAge: 60 * 60 * 24 * 30, sameSite: "lax" });
      return toApp;
    }
  }

  if (invalidReason || !invite) {
    return NextResponse.redirect(
      new URL(`/auth/invite-status?reason=${invalidReason || "invalid"}`, req.url)
    );
  }

  const { userId } = await auth();

  if (!userId) {
    const acceptUrl = new URL("/api/organization/invitations/accept", req.url);
    acceptUrl.searchParams.set("token", token);

    // Prefer sign-up so new users are created and then returned here
    const signUp = new URL("/auth/sign-up", req.url);
    signUp.searchParams.set("redirect_url", acceptUrl.toString());
    return NextResponse.redirect(signUp);
  }

  // The invite is only valid for the email it was sent to — without this,
  // anyone who gets hold of the (unguessable, but forwardable) link could
  // accept it under a completely different Clerk account and join with
  // whatever role — including ADMIN — the invite carried.
  const clerkUser = await currentUser();
  const signedInEmail = primaryEmailOf(clerkUser)?.toLowerCase();
  if (!signedInEmail || signedInEmail !== invite.email.toLowerCase()) {
    const mismatch = new URL("/auth/invite-status?reason=email_mismatch", req.url);
    return NextResponse.redirect(mismatch);
  }

  // Ensure user in DB
  await prisma.user.upsert({
    where: { id: userId },
    update: {},
    create: { id: userId, email: invite.email },
  });

  // Add membership (idempotent via upsert unique on userId/orgId)
  const membership = await prisma.organizationMembership.upsert({
    where: { userId_orgId: { userId, orgId: invite.orgId } },
    update: { role: invite.role },
    create: { userId, orgId: invite.orgId, role: invite.role },
  });

  // Ensure member has default department General
  try {
    let defaultDept = await prisma.department.findFirst({
      where: { orgId: invite.orgId, isDefault: true },
    });
    if (!defaultDept) {
      defaultDept = await prisma.department.upsert({
        where: { orgId_slug: { orgId: invite.orgId, slug: "general" } },
        update: { isDefault: true },
        create: { orgId: invite.orgId, name: "General", slug: "general", isDefault: true },
      });
    }
    await prisma.organizationMembership.update({
      where: { id: membership.id },
      data: { departmentId: defaultDept.id },
    });
  } catch {}

  // Mark invite accepted
  await prisma.organizationInvitation.update({
    where: { id: invite.id },
    data: { status: "accepted" },
  });

  // Set active organization cookie to ensure immediate context
  const redirect = NextResponse.redirect(new URL(`/app`, req.url));
  redirect.cookies.set("ev_org", invite.orgId, {
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
    sameSite: "lax",
  });
  return redirect;
}
