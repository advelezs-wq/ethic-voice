"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  Chip,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Spinner,
  Tab,
  Tabs,
  User,
} from "@heroui/react";
import { SuperAdminPanelShell } from "./super-admin/SuperAdminPanelShell";
import { ConfirmActionModal } from "./super-admin/ConfirmActionModal";
import { showError, showSuccess } from "@/modules/core/utils/safe-toast";
import { PLAN_CONFIGS, PlanType } from "@/types/subscription.types";
import { DashboardData } from "@/types/dashboard.types";
import {
  getChartData,
  getCategoryData,
  getRecentReports,
  getSeverityDistribution,
  getSourceDistribution,
} from "@/actions/reports.actions";
import { getDepartmentsWithStats } from "@/actions/department.actions";
import { StatsCards } from "../analytics/StatsCards";
import { StatisticsChart } from "../dashboard/StatisticsChart";
import { WeeklyTrendChart } from "../dashboard/WeeklyTrendChart";

const SUB_STATUS_LABEL: Record<string, string> = {
  ACTIVE: "Activa",
  TRIALING: "En prueba",
  INACTIVE: "Cobro pausado",
  PAST_DUE: "Pago pendiente",
  CANCELED: "Cancelada",
};
import { SeverityIndicator } from "../dashboard/SeverityIndicator";

import { unwrap } from "@/lib/actions/action-result";
type OrgSection = "resumen" | "denuncias" | "plan" | "miembros" | "analitica";
type MemberRole = "ADMIN" | "MEMBER" | "VIEWER";

const ROLE_LABEL: Record<MemberRole, string> = {
  ADMIN: "Administrador",
  MEMBER: "Investigador",
  VIEWER: "Observador",
};

interface OrgInvitation {
  id: string;
  email: string;
  role: MemberRole;
  expiresAt: string | null;
  isExpired: boolean;
}

/** Credenciales temporales para entregar al cliente (se muestran una sola vez). */
interface IssuedCredentials {
  title: string;
  email: string;
  password: string | null;
  note: string;
}
type BillingCycle = "MONTHLY" | "YEARLY";

interface OrganizationDetailsViewProps {
  data: {
    organization: {
      id: string;
      name: string;
      slug: string;
      isActive: boolean;
      createdAt: string | Date;
      _count?: { forms?: number; complaints?: number; memberships?: number };
    };
    stats: {
      totalReports?: number;
      newReports?: number;
      inProgress?: number;
      closedReports?: number;
      percentageChange?: number;
      anonymousReports?: number;
      averageResolutionTime?: number;
      criticalReports?: number;
    };
    teamPerformance: Array<{
      userId: string;
      userName: string;
      assignedReports: number;
      completedReports: number;
      performanceScore: number;
    }>;
  };
}

interface SubscriptionInfo {
  id: number;
  planType: PlanType;
  planName: string;
  status: string;
  billingCycle: BillingCycle;
  maxUsers: number;
  maxInvestigators: number;
  maxEmployees: number;
}

interface InvoiceItem {
  id: string;
  description: string;
  amount: string;
  currency: string;
  status: string;
  createdAt: string;
}

interface OrgMember {
  id: string;
  role: MemberRole;
  user: {
    email: string;
    firstName?: string | null;
    lastName?: string | null;
  };
}

interface OrgReportRow {
  id: number;
  status: string;
  aiSeverity: string;
  aiSummary: string | null;
  source: string;
  submittedAt: string;
  reporterName: string | null;
  reporterEmail: string | null;
  isAnonymous: boolean;
}

type ReportsFilterTab = "active" | "archived" | "closed";

type PendingAction =
  | { type: "pause-subscription" | "resume-subscription" | "cancel-subscription"; subscriptionId: number }
  | { type: "change-plan"; targetPlan: PlanType }
  | { type: "remove-member"; memberId: string; memberName: string }
  | { type: "reset-password"; memberId: string; memberName: string; memberEmail: string };

export function OrganizationDetailsView({ data }: OrganizationDetailsViewProps) {
  const { organization, stats } = data;
  // Stats arrive as a server prop whose identity changes on every router
  // refresh (sign-out triggers one); read them through a ref so analytics
  // isn't re-fetched — and doesn't fail — while the session is closing.
  const statsRef = useRef(stats);
  statsRef.current = stats;
  const router = useRouter();
  const searchParams = useSearchParams();
  const [section, setSectionState] = useState<OrgSection>(
    (searchParams.get("section") as OrgSection) || "resumen"
  );

  const [origin, setOrigin] = useState("");
  const [subscription, setSubscription] = useState<SubscriptionInfo | null>(null);
  const [billingItems, setBillingItems] = useState<InvoiceItem[]>([]);
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [loadingPlan, setLoadingPlan] = useState(false);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [invitations, setInvitations] = useState<OrgInvitation[]>([]);
  const [newMember, setNewMember] = useState<{ email: string; name: string; role: MemberRole }>({
    email: "",
    name: "",
    role: "ADMIN",
  });
  const [addingMember, setAddingMember] = useState(false);
  const [credentials, setCredentials] = useState<IssuedCredentials | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [targetBillingCycle, setTargetBillingCycle] = useState<BillingCycle>("MONTHLY");
  const [analytics, setAnalytics] = useState<DashboardData | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [reports, setReports] = useState<OrgReportRow[]>([]);
  const [reportsLoading, setReportsLoading] = useState(false);
  const [reportsTab, setReportsTab] = useState<ReportsFilterTab>("active");
  const [reportsSearch, setReportsSearch] = useState("");

  const membersSummary = useMemo(() => {
    const admins = members.filter((m) => m.role === "ADMIN").length;
    const investigators = members.filter((m) => m.role === "MEMBER").length;
    return { admins, investigators, total: members.length };
  }, [members]);

  // Switching tabs used router.replace(), which — since this route has no
  // local Suspense boundary — forces Next to re-fetch the whole page's RSC
  // tree on every click, flashing the full "Cargando..." fallback each
  // time. Update the URL directly via the History API instead: it stays
  // deep-linkable/refreshable (page.tsx still reads `section` from the URL
  // server-side on a hard load) without triggering that re-fetch.
  const setSection = (next: OrgSection) => {
    setSectionState(next);
    const params = new URLSearchParams(searchParams.toString());
    params.set("section", next);
    window.history.replaceState(
      null,
      "",
      `/app/organizations/${organization.id}?${params.toString()}`
    );
  };

  const loadPlanData = useCallback(async () => {
    setLoadingPlan(true);
    try {
      const [subRes, billRes] = await Promise.all([
        fetch(`/api/organization/${organization.id}/subscription-details`, { cache: "no-store" }),
        fetch(`/api/organization/${organization.id}/billing-history?include=all`, { cache: "no-store" }),
      ]);
      setSubscription(subRes.ok ? (await subRes.json())?.subscription || null : null);
      setBillingItems(billRes.ok ? (await billRes.json())?.invoices || [] : []);
    } catch {
      showError("No se pudo cargar plan y facturación");
    } finally {
      setLoadingPlan(false);
    }
  }, [organization.id]);

  const loadMembers = useCallback(async () => {
    setLoadingMembers(true);
    try {
      const [res, invRes] = await Promise.all([
        fetch(`/api/organization/${organization.id}/members`, { cache: "no-store" }),
        fetch(`/api/organization/${organization.id}/invitations`, { cache: "no-store" }),
      ]);
      if (!res.ok) throw new Error();
      setMembers((await res.json())?.members || []);
      setInvitations(invRes.ok ? (await invRes.json())?.invitations || [] : []);
    } catch {
      showError("No se pudieron cargar los miembros");
      setMembers([]);
      setInvitations([]);
    } finally {
      setLoadingMembers(false);
    }
  }, [organization.id]);

  const loadAnalytics = useCallback(async () => {
    setLoadingAnalytics(true);
    try {
      const [chartData, categoryData, departments, severityDistribution, sourceDistribution, recentReports] =
        await Promise.all([
          unwrap(getChartData(organization.id)),
          unwrap(getCategoryData(organization.id)),
          unwrap(getDepartmentsWithStats(organization.id)),
          unwrap(getSeverityDistribution(organization.id)),
          unwrap(getSourceDistribution(organization.id)),
          unwrap(getRecentReports(organization.id, 10)),
        ]);

      const stats = statsRef.current;
      const totalReports = Math.max(1, stats.totalReports || 0);
      setAnalytics({
        organizationId: organization.id,
        stats: {
          totalReports: stats.totalReports || 0,
          newReports: stats.newReports || 0,
          inProgress: stats.inProgress || 0,
          closedReports: stats.closedReports || 0,
          percentageChange: stats.percentageChange || 0,
          anonymousReports: stats.anonymousReports || 0,
          averageResolutionTime: stats.averageResolutionTime || 0,
          criticalReports: stats.criticalReports || 0,
        },
        recentReports,
        chartData,
        categoryData,
        departmentData: departments.map((d) => ({
          name: d.name,
          count: d.reportCount,
          percentage: (d.reportCount / totalReports) * 100,
        })),
        severityDistribution,
        sourceDistribution,
        weeklyTrend: ["Lun", "Mar", "Mie", "Jue", "Vie", "Sab", "Dom"].map((name, index) => ({
          name,
          reports: Math.max(0, Math.round((stats.totalReports || 0) / 7) + (index % 2 ? -1 : 1)),
        })),
      });
    } catch {
      showError("No se pudo cargar la analítica");
    } finally {
      setLoadingAnalytics(false);
    }
  }, [organization.id]);

  const loadReports = useCallback(async () => {
    setReportsLoading(true);
    try {
      const params = new URLSearchParams({
        tab: reportsTab,
        q: reportsSearch,
        page: "1",
        pageSize: "20",
      });
      const res = await fetch(
        `/api/superadmin/organizations/${organization.id}/reports?${params.toString()}`,
        { cache: "no-store" }
      );
      if (!res.ok) throw new Error();
      const payload = await res.json();
      setReports(payload?.reports || []);
    } catch {
      showError("No se pudieron cargar las denuncias de la organización");
      setReports([]);
    } finally {
      setReportsLoading(false);
    }
  }, [organization.id, reportsSearch, reportsTab]);

  useEffect(() => {
    loadPlanData();
    loadMembers();
    loadAnalytics();
  }, [loadPlanData, loadMembers, loadAnalytics]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const quickOpenReportsWithOrgScope = () => {
    document.cookie = `ev_scope=org; path=/; max-age=${60 * 60 * 24 * 30}`;
    document.cookie = `ev_org=${organization.id}; path=/; max-age=${60 * 60 * 24 * 30}`;
    router.push("/app/reports");
  };

  const openReportDetail = (reportId: number) => {
    document.cookie = `ev_scope=org; path=/; max-age=${60 * 60 * 24 * 30}`;
    document.cookie = `ev_org=${organization.id}; path=/; max-age=${60 * 60 * 24 * 30}`;
    router.push(`/app/reports/${reportId}`);
  };

  const addMember = async (input: { email: string; name?: string; role: MemberRole }) => {
    if (!input.email.trim()) {
      showError("Escribe el correo de la persona");
      return;
    }
    setAddingMember(true);
    try {
      const res = await fetch(`/api/superadmin/organizations/${organization.id}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload?.error || "No se pudo agregar el miembro");
      setNewMember({ email: "", name: "", role: "ADMIN" });
      setCredentials({
        title: payload.alreadyMember ? "Acceso actualizado" : "Acceso creado",
        email: payload.email,
        password: payload.tempPassword ?? null,
        note: payload.tempPassword
          ? "Se creó la cuenta con esta contraseña temporal. Envíasela al cliente: puede cambiarla luego en Perfil."
          : "La persona ya tenía cuenta: entra con su contraseña de siempre. Si no la recuerda, usa “Restablecer contraseña”.",
      });
      await loadMembers();
    } catch (error) {
      showError(error instanceof Error ? error.message : "No se pudo agregar el miembro");
    } finally {
      setAddingMember(false);
    }
  };

  const resendInvitation = async (invitationId: string) => {
    setActionLoading(true);
    try {
      const res = await fetch(`/api/organization/${organization.id}/invitations/${invitationId}/resend`, {
        method: "POST",
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload?.error || "No se pudo reenviar la invitación");
      if (payload.emailSent) showSuccess("Invitación reenviada. El nuevo enlace vence en 7 días.");
      else showError(`No se pudo enviar el correo. Enlace para compartir: ${payload.acceptUrl}`);
      await loadMembers();
    } catch (error) {
      showError(error instanceof Error ? error.message : "No se pudo reenviar la invitación");
    } finally {
      setActionLoading(false);
    }
  };

  const changeMemberRole = async (memberId: string, role: MemberRole) => {
    setActionLoading(true);
    try {
      const res = await fetch(`/api/organization/${organization.id}/members`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberId, role }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload?.error || "No se pudo actualizar rol");
      showSuccess("Rol actualizado");
      await loadMembers();
    } catch (error) {
      showError(error instanceof Error ? error.message : "No se pudo actualizar rol");
    } finally {
      setActionLoading(false);
    }
  };

  const runPendingAction = async () => {
    if (!pendingAction) return;
    setActionLoading(true);
    try {
      if (pendingAction.type === "reset-password") {
        const res = await fetch(
          `/api/superadmin/organizations/${organization.id}/members/${pendingAction.memberId}/password`,
          { method: "POST" },
        );
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(payload?.error || "No se pudo cambiar la contraseña");
        setCredentials({
          title: "Contraseña restablecida",
          email: payload.email,
          password: payload.tempPassword,
          note: "La contraseña anterior dejó de funcionar y se cerraron sus sesiones abiertas. Envíale esta contraseña temporal; puede cambiarla luego en Perfil.",
        });
      } else if (pendingAction.type === "remove-member") {
        const res = await fetch(`/api/organization/${organization.id}/remove-member`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ memberId: pendingAction.memberId }),
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(payload?.error || "No se pudo eliminar miembro");
        showSuccess("Miembro eliminado");
        await loadMembers();
      } else if (pendingAction.type === "change-plan") {
        const res = await fetch(`/api/superadmin/organizations/${organization.id}/plan`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ planType: pendingAction.targetPlan, billingCycle: targetBillingCycle }),
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(payload?.error || "No se pudo cambiar el plan");
        showSuccess(`Plan ${PLAN_CONFIGS[pendingAction.targetPlan]?.displayName ?? pendingAction.targetPlan} aplicado`);
        (payload?.warnings || []).forEach((w: string) => showError(w));
        await loadPlanData();
      } else {
        const endpoint =
          pendingAction.type === "pause-subscription"
            ? "/api/superadmin/subscriptions/pause"
            : pendingAction.type === "resume-subscription"
              ? "/api/superadmin/subscriptions/resume"
              : "/api/superadmin/subscriptions/cancel";
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ subscriptionId: pendingAction.subscriptionId }),
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(payload?.error || "No se pudo ejecutar acción");
        showSuccess("Suscripción actualizada");
        await loadPlanData();
      }
    } catch (error) {
      showError(error instanceof Error ? error.message : "No se pudo completar la acción");
    } finally {
      setActionLoading(false);
      setPendingAction(null);
    }
  };

  const updateReportStatus = async (reportId: number, status: string) => {
    setActionLoading(true);
    try {
      const res = await fetch(`/api/superadmin/organizations/${organization.id}/reports`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reportId, status }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload?.error || "No se pudo actualizar el estado");
      showSuccess("Estado de denuncia actualizado");
      await loadReports();
      await loadAnalytics();
    } catch (error) {
      showError(error instanceof Error ? error.message : "No se pudo actualizar el estado");
    } finally {
      setActionLoading(false);
    }
  };

  const confirmMeta = useMemo(() => {
    if (!pendingAction) return null;
    if (pendingAction.type === "reset-password") {
      return {
        title: "Restablecer contraseña",
        description: `Se generará una contraseña temporal para ${pendingAction.memberName} (${pendingAction.memberEmail}). La actual dejará de funcionar y se cerrarán sus sesiones abiertas. La verás una sola vez para enviársela.`,
        confirmLabel: "Generar contraseña",
        riskLevel: "medium" as const,
      };
    }
    if (pendingAction.type === "remove-member") {
      return {
        title: "Eliminar miembro",
        description: `Vas a eliminar a ${pendingAction.memberName} de la organización.`,
        confirmLabel: "Confirmar eliminación",
        riskLevel: "high" as const,
      };
    }
    if (pendingAction.type === "change-plan") {
      return {
        title: "Cambiar plan",
        description: `El cliente pasará al plan ${PLAN_CONFIGS[pendingAction.targetPlan]?.displayName ?? pendingAction.targetPlan} de inmediato. No se genera ningún cobro adicional; si paga con tarjeta, el próximo cobro usará el precio del nuevo plan. Si el plan permite menos usuarios, los que excedan el cupo quedarán bloqueados.`,
        confirmLabel: "Confirmar cambio",
        riskLevel: "medium" as const,
      };
    }
    if (pendingAction.type === "cancel-subscription") {
      return {
        title: "Cancelar suscripción",
        description: "No se harán más cobros. El cliente conserva el acceso hasta el fin del periodo ya pagado.",
        confirmLabel: "Confirmar cancelación",
        riskLevel: "high" as const,
      };
    }
    return {
      title: pendingAction.type === "pause-subscription" ? "Pausar cobro" : "Reanudar cobro",
      description:
        pendingAction.type === "pause-subscription"
          ? "Se detienen los cobros hasta que los reanudes. El cliente conserva el acceso."
          : "Los cobros vuelven a la normalidad en la próxima fecha de pago.",
      confirmLabel: "Confirmar",
      riskLevel: "medium" as const,
    };
  }, [pendingAction]);

  return (
    <SuperAdminPanelShell
      title={`Organización: ${organization.name}`}
      subtitle="Gestiona todo de la organización desde un solo lugar."
    >
      <Card className="border border-ev-line bg-white mb-5">
        <CardBody className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-xl font-semibold text-ev-night">{organization.name}</h2>
              <Chip color={organization.isActive ? "success" : "danger"} size="sm" variant="flat">
                {organization.isActive ? "Activa" : "Inactiva"}
              </Chip>
            </div>
            <p className="text-sm text-default-500">{organization.slug}</p>
            {origin && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="rounded-md bg-slate-50 px-2 py-1 text-xs text-slate-500 break-all">
                  {origin}/submit/{organization.slug}
                </span>
                <Button
                  size="sm"
                  variant="flat"
                  className="border border-ev-line bg-white"
                  onPress={async () => {
                    try {
                      await navigator.clipboard.writeText(
                        `${origin}/submit/${organization.slug}`
                      );
                      showSuccess("Link copiado al portapapeles");
                    } catch {
                      showError("No se pudo copiar el enlace");
                    }
                  }}
                >
                  Copiar enlace
                </Button>
                <Button
                  size="sm"
                  variant="flat"
                  className="border border-ev-line bg-white"
                  as="a"
                  href={`${origin}/submit/${organization.slug}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Abrir canal
                </Button>
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="flat" className="border border-ev-line bg-white" onPress={quickOpenReportsWithOrgScope}>
              Ver denuncias de esta org
            </Button>
            <Button as={Link} href="/app/organizations" variant="light">
              Volver al listado
            </Button>
          </div>
        </CardBody>
      </Card>

      <Card className="border border-ev-line bg-white mb-5">
        <CardBody className="grid grid-cols-1 gap-3 lg:grid-cols-4">
          <Button variant="flat" className="justify-start border border-ev-line bg-emerald-50 text-ev-night" onPress={() => setSection("denuncias")}>
            Gestionar denuncias de esta org
          </Button>
          <Button variant="flat" className="justify-start border border-ev-line bg-white text-ev-night" onPress={() => setSection("plan")}>
            Ajustar plan y facturación
          </Button>
          <Button variant="flat" className="justify-start border border-ev-line bg-white text-ev-night" onPress={() => setSection("miembros")}>
            Administrar miembros
          </Button>
          <Button variant="flat" className="justify-start border border-ev-line bg-white text-ev-night" onPress={quickOpenReportsWithOrgScope}>
            Abrir módulo completo de reportes
          </Button>
        </CardBody>
      </Card>

      <Tabs selectedKey={section} onSelectionChange={(k) => setSection(String(k) as OrgSection)} variant="underlined">
        <Tab key="resumen" title="Resumen operativo">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mt-5">
            <SummaryKpi label="Miembros" value={membersSummary.total} />
            <SummaryKpi label="Admins" value={membersSummary.admins} tone="primary" />
            <SummaryKpi label="Investigadores" value={membersSummary.investigators} tone="success" />
            <SummaryKpi label="Denuncias" value={organization._count?.complaints || stats.totalReports || 0} tone="warning" />
          </div>
        </Tab>

        <Tab key="denuncias" title="Denuncias">
          <div className="space-y-4 mt-5">
            <Card className="border border-ev-line bg-white">
              <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="font-semibold text-ev-night">Denuncias por organización</h3>
                  <p className="text-xs text-default-500">
                    Gestiona estado y abre cada caso con contexto asegurado de esta organización.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    value={reportsSearch}
                    onChange={(e) => setReportsSearch(e.target.value)}
                    placeholder="Buscar denuncia..."
                    className="h-9 rounded-lg border border-default-200 px-3 text-sm outline-none"
                  />
                  <Button size="sm" variant="flat" onPress={loadReports}>
                    Buscar
                  </Button>
                </div>
              </CardHeader>
              <CardBody className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant={reportsTab === "active" ? "solid" : "flat"}
                    color="primary"
                    onPress={() => setReportsTab("active")}
                  >
                    Activas
                  </Button>
                  <Button
                    size="sm"
                    variant={reportsTab === "closed" ? "solid" : "flat"}
                    color="primary"
                    onPress={() => setReportsTab("closed")}
                  >
                    Cerradas
                  </Button>
                  <Button
                    size="sm"
                    variant={reportsTab === "archived" ? "solid" : "flat"}
                    color="primary"
                    onPress={() => setReportsTab("archived")}
                  >
                    Archivadas
                  </Button>
                </div>

                {reportsLoading ? (
                  <div className="py-10 flex justify-center">
                    <Spinner color="primary" />
                  </div>
                ) : reports.length === 0 ? (
                  <p className="text-sm text-default-500">No hay denuncias para este filtro.</p>
                ) : (
                  <div className="space-y-2">
                    {reports.map((report) => (
                      <div
                        key={report.id}
                        className="flex flex-col gap-3 rounded-xl border border-default-200 p-3 lg:flex-row lg:items-center lg:justify-between"
                      >
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-sm font-semibold text-ev-night">
                              REP-{String(report.id).padStart(6, "0")}
                            </p>
                            <Chip size="sm" variant="flat">
                              {report.status}
                            </Chip>
                            <Chip size="sm" color="danger" variant="flat">
                              {report.aiSeverity || "UNKNOWN"}
                            </Chip>
                            <Chip size="sm" variant="flat">
                              {report.source}
                            </Chip>
                          </div>
                          <p className="mt-1 text-sm text-default-700">
                            {report.aiSummary || "Sin resumen disponible"}
                          </p>
                          <p className="text-xs text-default-500">
                            {report.isAnonymous
                              ? "Denunciante anónimo"
                              : report.reporterName || report.reporterEmail || "Sin datos de denunciante"}{" "}
                            · {new Date(report.submittedAt).toLocaleString("es-ES")}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button size="sm" variant="flat" onPress={() => openReportDetail(report.id)}>
                            Ver caso
                          </Button>
                          <Button
                            size="sm"
                            variant="flat"
                            color="primary"
                            isDisabled={actionLoading}
                            onPress={() =>
                              updateReportStatus(
                                report.id,
                                report.status === "IN_PROGRESS" ? "PENDING" : "IN_PROGRESS"
                              )
                            }
                          >
                            {report.status === "IN_PROGRESS" ? "Marcar pendiente" : "Marcar en progreso"}
                          </Button>
                          <Button
                            size="sm"
                            variant="flat"
                            color="success"
                            isDisabled={actionLoading}
                            onPress={() => updateReportStatus(report.id, "CLOSED")}
                          >
                            Cerrar
                          </Button>
                          <Button
                            size="sm"
                            variant="flat"
                            color="warning"
                            isDisabled={actionLoading}
                            onPress={() => updateReportStatus(report.id, "ARCHIVED")}
                          >
                            Archivar
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardBody>
            </Card>
          </div>
        </Tab>

        <Tab key="plan" title="Plan y facturación">
          <div className="space-y-4 mt-5">
            {loadingPlan ? (
              <div className="py-10 flex justify-center"><Spinner color="primary" /></div>
            ) : (
              <>
                <Card className="border border-ev-line bg-white">
                  <CardHeader className="flex items-center justify-between">
                    <h3 className="font-semibold text-ev-night">Suscripción</h3>
                    <Button size="sm" variant="light" onPress={loadPlanData}>Refrescar</Button>
                  </CardHeader>
                  <CardBody>
                    {!subscription ? (
                      <p className="text-sm text-default-500">No hay suscripción activa.</p>
                    ) : (
                      <div className="space-y-3">
                        <div className="flex flex-wrap gap-2">
                          <Chip color="primary" variant="flat">{subscription.planName}</Chip>
                          <Chip color={subscription.status === "ACTIVE" ? "success" : "warning"} variant="flat">{SUB_STATUS_LABEL[subscription.status] ?? subscription.status}</Chip>
                          <Chip variant="flat">{subscription.billingCycle === "YEARLY" ? "Anual" : "Mensual"}</Chip>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <SummaryKpi label="Admins límite" value={formatPlanLimit(subscription.maxUsers)} />
                          <SummaryKpi label="Investigadores límite" value={formatPlanLimit(subscription.maxInvestigators)} />
                          <SummaryKpi label="Empleados límite" value={formatPlanLimit(subscription.maxEmployees)} />
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" color="warning" variant="flat" isDisabled={subscription.status !== "ACTIVE"} onPress={() => setPendingAction({ type: "pause-subscription", subscriptionId: subscription.id })}>Pausar cobro</Button>
                          <Button size="sm" color="success" variant="flat" isDisabled={subscription.status !== "INACTIVE"} onPress={() => setPendingAction({ type: "resume-subscription", subscriptionId: subscription.id })}>Reanudar cobro</Button>
                          <Button size="sm" color="danger" variant="flat" isDisabled={subscription.status === "CANCELED"} onPress={() => setPendingAction({ type: "cancel-subscription", subscriptionId: subscription.id })}>Cancelar suscripción</Button>
                        </div>
                      </div>
                    )}
                  </CardBody>
                </Card>

                <Card className="border border-ev-line bg-white">
                  <CardHeader className="flex items-center justify-between">
                    <h3 className="font-semibold text-ev-night">Cambio de plan</h3>
                    <div className="flex gap-2">
                      <Button size="sm" variant={targetBillingCycle === "MONTHLY" ? "solid" : "flat"} color="primary" onPress={() => setTargetBillingCycle("MONTHLY")}>Mensual</Button>
                      <Button size="sm" variant={targetBillingCycle === "YEARLY" ? "solid" : "flat"} color="primary" onPress={() => setTargetBillingCycle("YEARLY")}>Anual</Button>
                    </div>
                  </CardHeader>
                  <CardBody className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
                    {(Object.keys(PLAN_CONFIGS) as PlanType[]).map((plan) => {
                      const cfg = PLAN_CONFIGS[plan];
                      const isCurrent = subscription?.planType === plan;
                      return (
                        <Card key={plan} className={`border ${isCurrent ? "border-emerald-300 bg-ev-paper" : "border-default-200 bg-white"}`}>
                          <CardBody className="space-y-2">
                            <p className="font-semibold text-ev-night">{cfg.displayName}</p>
                            <p className="text-sm text-default-500">{targetBillingCycle === "YEARLY" ? cfg.price.yearly : cfg.price.monthly} {cfg.price.currency}</p>
                            <Button size="sm" color={isCurrent ? "success" : "primary"} variant={isCurrent ? "flat" : "solid"} isDisabled={isCurrent} onPress={() => setPendingAction({ type: "change-plan", targetPlan: plan })}>
                              {isCurrent ? "Plan actual" : "Cambiar"}
                            </Button>
                          </CardBody>
                        </Card>
                      );
                    })}
                  </CardBody>
                </Card>

                <Card className="border border-ev-line bg-white">
                  <CardHeader><h3 className="font-semibold text-ev-night">Facturación reciente</h3></CardHeader>
                  <CardBody>
                    {billingItems.length === 0 ? <p className="text-sm text-default-500">Sin movimientos de facturación.</p> : (
                      <div className="space-y-2">
                        {billingItems.slice(0, 8).map((item) => (
                          <div key={item.id} className="flex items-center justify-between rounded-lg border border-default-200 px-3 py-2">
                            <div>
                              <p className="text-sm font-medium text-ev-night">{item.description}</p>
                              <p className="text-xs text-default-500">{new Date(item.createdAt).toLocaleDateString("es-ES")}</p>
                            </div>
                            <div className="text-right">
                              <p className="text-sm font-semibold">{item.amount} {item.currency}</p>
                              <Chip size="sm" variant="flat" color={String(item.status).toLowerCase() === "paid" ? "success" : "warning"}>{item.status}</Chip>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </CardBody>
                </Card>
              </>
            )}
          </div>
        </Tab>

        <Tab key="miembros" title="Miembros y permisos">
          <div className="space-y-4 mt-5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <SummaryKpi label="Total" value={membersSummary.total} />
              <SummaryKpi label="Admins" value={membersSummary.admins} tone="primary" />
              <SummaryKpi label="Investigadores" value={membersSummary.investigators} tone="success" />
            </div>
            <Card className="border border-ev-line bg-white">
              <CardHeader className="flex items-center justify-between">
                <h3 className="font-semibold text-ev-night">Gestión de miembros</h3>
                <Button size="sm" variant="light" onPress={loadMembers}>Refrescar</Button>
              </CardHeader>
              <CardBody>
                {loadingMembers ? <div className="py-10 flex justify-center"><Spinner color="primary" /></div> : (
                  <div className="space-y-2">
                    {members.map((member) => {
                      const name = `${member.user.firstName || ""} ${member.user.lastName || ""}`.trim() || member.user.email;
                      return (
                        <div key={member.id} className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 rounded-xl border border-default-200 p-3">
                          <User name={name} description={member.user.email} avatarProps={{ name: name.charAt(0).toUpperCase(), size: "sm" }} />
                          <div className="flex flex-wrap items-center gap-2">
                            <Chip size="sm" color={member.role === "ADMIN" ? "primary" : "default"} variant="flat">{ROLE_LABEL[member.role] ?? member.role}</Chip>
                            <Button size="sm" variant="flat" onPress={() => changeMemberRole(member.id, member.role === "ADMIN" ? "MEMBER" : "ADMIN")} isDisabled={actionLoading}>
                              Cambiar a {member.role === "ADMIN" ? ROLE_LABEL.MEMBER : ROLE_LABEL.ADMIN}
                            </Button>
                            <Button size="sm" variant="flat" onPress={() => setPendingAction({ type: "reset-password", memberId: member.id, memberName: name, memberEmail: member.user.email })} isDisabled={actionLoading}>
                              Restablecer contraseña
                            </Button>
                            <Button size="sm" color="danger" variant="light" onPress={() => setPendingAction({ type: "remove-member", memberId: member.id, memberName: name })} isDisabled={actionLoading}>
                              Eliminar
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                    {members.length === 0 && <p className="text-sm text-default-500">No hay miembros en esta organización.</p>}
                  </div>
                )}
              </CardBody>
            </Card>

            {invitations.length > 0 && (
              <Card className="border border-ev-line bg-white">
                <CardHeader>
                  <div>
                    <h3 className="font-semibold text-ev-night">Invitaciones sin aceptar</h3>
                    <p className="text-xs text-default-500">
                      Si el enlace venció, reenvíalo o da acceso de inmediato (no depende del correo).
                    </p>
                  </div>
                </CardHeader>
                <CardBody className="space-y-2">
                  {invitations.map((inv) => (
                    <div key={inv.id} className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 rounded-xl border border-default-200 p-3">
                      <div>
                        <p className="text-sm font-medium text-ev-night">{inv.email}</p>
                        <p className="text-xs text-default-500">
                          {ROLE_LABEL[inv.role] ?? inv.role}
                          {inv.expiresAt && ` · ${inv.isExpired ? "venció" : "vence"} el ${new Date(inv.expiresAt).toLocaleDateString("es-CO")}`}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {inv.isExpired && <Chip size="sm" color="danger" variant="flat">Vencida</Chip>}
                        <Button size="sm" variant="flat" onPress={() => resendInvitation(inv.id)} isDisabled={actionLoading}>
                          Reenviar invitación
                        </Button>
                        <Button size="sm" color="primary" onPress={() => addMember({ email: inv.email, role: inv.role })} isLoading={addingMember}>
                          Dar acceso ya
                        </Button>
                      </div>
                    </div>
                  ))}
                </CardBody>
              </Card>
            )}

            <Card className="border border-ev-line bg-white">
              <CardHeader>
                <div>
                  <h3 className="font-semibold text-ev-night">Agregar miembro</h3>
                  <p className="text-xs text-default-500">
                    Da acceso inmediato sin invitación. Si la persona no tiene cuenta, se crea con una contraseña temporal para enviársela.
                  </p>
                </div>
              </CardHeader>
              <CardBody>
                <form
                  className="grid grid-cols-1 md:grid-cols-[2fr_2fr_1fr_auto] gap-3 items-end"
                  onSubmit={(e) => {
                    e.preventDefault();
                    addMember(newMember);
                  }}
                >
                  <Input
                    size="sm"
                    type="email"
                    label="Correo"
                    value={newMember.email}
                    onValueChange={(v) => setNewMember((m) => ({ ...m, email: v }))}
                    isRequired
                  />
                  <Input
                    size="sm"
                    label="Nombre (opcional)"
                    value={newMember.name}
                    onValueChange={(v) => setNewMember((m) => ({ ...m, name: v }))}
                  />
                  <label className="flex flex-col gap-1 text-xs text-default-500">
                    Rol
                    <select
                      className="h-10 rounded-lg border border-default-200 bg-white px-2 text-sm text-ev-night"
                      value={newMember.role}
                      onChange={(e) => setNewMember((m) => ({ ...m, role: e.target.value as MemberRole }))}
                    >
                      <option value="ADMIN">{ROLE_LABEL.ADMIN}</option>
                      <option value="MEMBER">{ROLE_LABEL.MEMBER}</option>
                      <option value="VIEWER">{ROLE_LABEL.VIEWER}</option>
                    </select>
                  </label>
                  <Button type="submit" color="primary" isLoading={addingMember}>
                    Dar acceso
                  </Button>
                </form>
              </CardBody>
            </Card>
          </div>
        </Tab>

        <Tab key="analitica" title="Analítica">
          <div className="space-y-4 mt-5">
            {loadingAnalytics ? (
              <div className="py-10 flex justify-center"><Spinner color="primary" /></div>
            ) : analytics ? (
              <>
                <StatsCards stats={analytics.stats} />
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                  <StatisticsChart chartData={analytics.chartData} totalReports={analytics.stats.totalReports} />
                  <WeeklyTrendChart weeklyData={analytics.weeklyTrend} />
                </div>
                <SeverityIndicator distribution={analytics.severityDistribution} />
              </>
            ) : (
              <Card><CardBody><p className="text-sm text-default-500">No se pudo cargar la analítica.</p></CardBody></Card>
            )}
          </div>
        </Tab>
      </Tabs>

      <Modal isOpen={Boolean(credentials)} onClose={() => setCredentials(null)} isDismissable={false}>
        <ModalContent>
          {credentials && (
            <>
              <ModalHeader>{credentials.title}</ModalHeader>
              <ModalBody className="space-y-3">
                <p className="text-sm text-default-600">{credentials.note}</p>
                <div className="rounded-xl border border-ev-line bg-slate-50 p-3 text-sm">
                  <p><span className="text-default-500">Entrar en:</span> {origin}/auth/sign-in</p>
                  <p><span className="text-default-500">Usuario:</span> {credentials.email}</p>
                  {credentials.password && (
                    <p>
                      <span className="text-default-500">Contraseña temporal:</span>{" "}
                      <code className="font-mono font-semibold">{credentials.password}</code>
                    </p>
                  )}
                </div>
                {credentials.password && (
                  <p className="text-xs text-amber-700">No se volverá a mostrar. Cópiala antes de cerrar.</p>
                )}
              </ModalBody>
              <ModalFooter>
                <Button
                  variant="flat"
                  onPress={async () => {
                    const text = [
                      `Acceso a EthicVoice · ${organization.name}`,
                      `Entrar en: ${origin}/auth/sign-in`,
                      `Usuario: ${credentials.email}`,
                      credentials.password ? `Contraseña temporal: ${credentials.password}` : null,
                      credentials.password ? "Te recomendamos cambiarla en Perfil después de entrar." : null,
                    ]
                      .filter(Boolean)
                      .join("\n");
                    try {
                      await navigator.clipboard.writeText(text);
                      showSuccess("Mensaje copiado");
                    } catch {
                      showError("No se pudo copiar; selecciona el texto manualmente");
                    }
                  }}
                >
                  Copiar mensaje para el cliente
                </Button>
                <Button color="primary" onPress={() => setCredentials(null)}>
                  Listo
                </Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>

      {pendingAction && confirmMeta && (
        <ConfirmActionModal
          isOpen={Boolean(pendingAction)}
          title={confirmMeta.title}
          description={confirmMeta.description}
          confirmLabel={confirmMeta.confirmLabel}
          riskLevel={confirmMeta.riskLevel}
          isLoading={actionLoading}
          onClose={() => setPendingAction(null)}
          onConfirm={runPendingAction}
        />
      )}
    </SuperAdminPanelShell>
  );
}

// -1 is the plan-config sentinel for "unlimited" (see resolveMax in
// subscription.utils.ts) — must never be shown to the user as a raw number.
function formatPlanLimit(value: number): string {
  return value === -1 ? "∞" : String(value);
}

function SummaryKpi({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: number | string;
  tone?: "default" | "primary" | "success" | "warning";
}) {
  const colorMap: Record<string, string> = {
    default: "text-ev-night",
    primary: "text-primary-600",
    success: "text-emerald-600",
    warning: "text-amber-600",
  };
  return (
    <Card className="border border-ev-line bg-white">
      <CardBody>
        <p className="text-xs font-semibold uppercase tracking-wide text-default-500">{label}</p>
        <p className={`mt-2 text-2xl font-semibold ${colorMap[tone]}`}>{value}</p>
      </CardBody>
    </Card>
  );
}

