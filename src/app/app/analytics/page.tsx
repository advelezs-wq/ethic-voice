import { auth } from "@clerk/nextjs/server";
import { currentUser } from "@/lib/auth/current-user";
import { redirect } from "next/navigation";
import { getUserPermissions } from "@/modules/core/utils/permissions";
import { AnalyticsContent } from "@/modules/app/components/analytics/AnalyticsContent";
import { resolveOrgId } from "@/modules/core/utils/org-resolver";
import { PageHero } from "@/modules/app/components/ui";
import { userEmailOf } from "@/modules/core/utils/super-admin";

export default async function AnalyticsPage() {
  const { userId } = await auth();
  const user = await currentUser();

  if (!userId) {
    redirect("/auth/sign-in");
  }

  const orgId = await resolveOrgId();
  if (!orgId) {
    redirect("/app/onboarding");
  }

  // Check if user has permission to view analytics
  const permissions = await getUserPermissions(
    userId,
    orgId,
    userEmailOf(user)
  );

  if (!permissions.canViewAllReports) {
    redirect("/app");
  }

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <PageHero
        kicker="Indicadores"
        title="Analíticas e informes"
        description="Indicadores de tu canal de denuncias e informes descargables para el comité."
      />

      <AnalyticsContent organizationId={orgId} />
    </div>
  );
}
