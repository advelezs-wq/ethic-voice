import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { currentUser } from "@/lib/auth/current-user";
import { getOrganizationPlanInfo } from "@/modules/core/utils/subscription.utils";
import { resolveOrgId } from "@/modules/core/utils/org-resolver";
import { EmailAccountService } from "@/modules/app/services/email-account.service";
import { userEmailOf } from "@/modules/core/utils/super-admin";

export async function GET() {
  try {
    const { userId } = await auth();
    const orgId = await resolveOrgId();
    const user = await currentUser();
    const userEmail = userEmailOf(user);

    if (!userId || !orgId) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }

    // Enforce plan: Starter cannot access email channel
    const planInfo = await getOrganizationPlanInfo(orgId);
    const emailService = new EmailAccountService();
    await emailService.enforceEmailChannelPlanCompliance(orgId);
    if (!planInfo?.features?.hasEmailChannel) {
      return NextResponse.json({
        config: null,
        restriction: {
          feature: "email_channel",
          message:
            "Tu plan actual no incluye canal de correo. Actualiza tu plan para activar esta función.",
        },
      });
    }

    const config = await emailService.getOrganizationEmailConfiguration(
      orgId,
      userId,
      userEmail
    );

    return NextResponse.json({
      config,
      activationAllowed: Boolean(
        planInfo?.hasActivePlan && planInfo?.features?.hasEmailChannel
      ),
    });
  } catch {
    return NextResponse.json(
      { error: "Error obteniendo configuración" },
      { status: 500 }
    );
  }
}
