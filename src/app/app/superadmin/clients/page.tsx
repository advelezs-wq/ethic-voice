import { isSuperAdmin } from "@/modules/core/utils/permissions";
import { currentUser } from "@/lib/auth/current-user";
import { redirect } from "next/navigation";
import { ClientsManager } from "@/modules/app/components/dashboard/super-admin/ClientsManager";
import { SuperAdminPanelShell } from "@/modules/app/components/dashboard/super-admin/SuperAdminPanelShell";
import { userEmailOf } from "@/modules/core/utils/super-admin";

export default async function SuperAdminClientsPage() {
  const user = await currentUser();
  const email = userEmailOf(user) || "";
  if (!email || !isSuperAdmin(email)) {
    redirect("/app");
  }

  return (
    <SuperAdminPanelShell
      title="Clientes"
      subtitle="Crea clientes, asígnales un plan y administra su suscripción y su acceso desde un solo lugar."
    >
      <ClientsManager />
    </SuperAdminPanelShell>
  );
}
