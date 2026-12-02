import { NextRequest, NextResponse } from "next/server";
import { clerkClient } from "@clerk/nextjs/server";
import { requireSuperAdmin } from "@/modules/core/utils/superadmin-guard";
import { ClientAdminError } from "@/modules/app/services/client-admin.service";
import { addMemberDirect, type MemberAccessClerk } from "@/modules/app/services/member-access.service";

type Ctx = { params: Promise<{ orgId: string }> };

/**
 * Da acceso inmediato a una persona (sin invitación por correo). Si no tiene
 * cuenta, se crea con una contraseña temporal que se devuelve una sola vez.
 */
export async function POST(req: NextRequest, context: Ctx) {
  const guard = await requireSuperAdmin();
  if (!guard.ok) return guard.response;
  const { orgId } = await context.params;
  const body = await req.json().catch(() => ({}));
  try {
    const clerk = (await clerkClient()) as unknown as MemberAccessClerk;
    const result = await addMemberDirect(orgId, body, clerk);
    console.log(`👤 [SUPERADMIN] ${guard.userId} dio acceso a ${result.email} (${result.role}) en org ${orgId}`);
    return NextResponse.json({ success: true, ...result });
  } catch (e) {
    const status = e instanceof ClientAdminError ? e.status : 500;
    if (!(e instanceof ClientAdminError)) console.error("❌ [SUPERADMIN] add member", e);
    return NextResponse.json(
      { error: e instanceof ClientAdminError ? e.message : "No se pudo agregar el miembro" },
      { status },
    );
  }
}
