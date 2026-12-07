import { auth } from "@clerk/nextjs/server";
import { currentUser } from "@/lib/auth/current-user";
import { redirect } from "next/navigation";
import { getUserPermissions } from "@/modules/core/utils/permissions";
import { SystemSettingsContent } from "@/modules/app/components/settings/SystemSettingsContent";
import { resolveOrgId } from "@/modules/core/utils/org-resolver";
import { PageHero } from "@/modules/app/components/ui";
import { userEmailOf } from "@/modules/core/utils/super-admin";

export default async function SettingsPage() {
  const { userId } = await auth();
  const user = await currentUser();

  if (!userId) {
    redirect("/auth/sign-in");
  }

  const orgId = await resolveOrgId();
  if (!orgId) {
    redirect("/app/onboarding");
  }

  // Check if user has permission to manage organization
  const permissions = await getUserPermissions(
    userId,
    orgId,
    userEmailOf(user)
  );

  if (!permissions.canManageOrganization) {
    redirect("/app");
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <PageHero
        kicker="Organización"
        title="Configuración"
        description="Personaliza la apariencia y configuración de tu dashboard organizacional"
      />

      <SystemSettingsContent organizationId={orgId} />
    </div>
  );
}
