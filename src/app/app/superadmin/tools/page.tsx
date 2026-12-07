import { isSuperAdmin } from "@/modules/core/utils/permissions";
import { currentUser } from "@/lib/auth/current-user";
import SuperAdminTools from "@/modules/app/components/dashboard/super-admin/SuperAdminTools";
import { redirect } from "next/navigation";
import { SuperAdminPanelShell } from "@/modules/app/components/dashboard/super-admin/SuperAdminPanelShell";
import { userEmailOf } from "@/modules/core/utils/super-admin";

export default async function SuperAdminToolsPage() {
  const me = await currentUser();
  const email = userEmailOf(me) || "";
  if (!email || !isSuperAdmin(email)) redirect("/app");
  return (
    <SuperAdminPanelShell
      title="Herramientas Operativas"
      subtitle="Acciones internas para ejecución de procesos y mantenimiento."
    >
      <SuperAdminTools />
    </SuperAdminPanelShell>
  );
}


