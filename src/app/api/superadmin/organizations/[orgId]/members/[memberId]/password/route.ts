import { NextResponse } from "next/server";
import { clerkClient } from "@clerk/nextjs/server";
import { requireSuperAdmin } from "@/modules/core/utils/superadmin-guard";
import { ClientAdminError } from "@/modules/app/services/client-admin.service";
import { resetMemberPassword, type MemberAccessClerk } from "@/modules/app/services/member-access.service";

type Ctx = { params: Promise<{ orgId: string; memberId: string }> };

/** Asigna una contraseña temporal a un miembro y cierra sus otras sesiones. */
export async function POST(_req: Request, context: Ctx) {
  const guard = await requireSuperAdmin();
  if (!guard.ok) return guard.response;
  const { orgId, memberId } = await context.params;
  try {
    const clerk = (await clerkClient()) as unknown as MemberAccessClerk;
    const result = await resetMemberPassword(orgId, memberId, clerk);
    console.log(`🔑 [SUPERADMIN] ${guard.userId} restableció la contraseña de ${result.email} (org ${orgId})`);
    return NextResponse.json({ success: true, ...result });
  } catch (e) {
    const status = e instanceof ClientAdminError ? e.status : 500;
    if (!(e instanceof ClientAdminError)) console.error("❌ [SUPERADMIN] reset password", e);
    return NextResponse.json(
      { error: e instanceof ClientAdminError ? e.message : "No se pudo cambiar la contraseña" },
      { status },
    );
  }
}
