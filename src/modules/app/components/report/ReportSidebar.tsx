"use client";

import { FormSubmission } from "@/types/reports";
import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { useReport } from "../../hooks/useReport";
import { addReportNote } from "@/actions/reports.actions";
import { removeAssignmentFromReport } from "@/actions/report-assignments.actions";
import {
  calculateReportDeadline,
  formatDate,
  generateReportReference,
  getSourceLabel,
} from "../../utils/reports";
import {
  getPriorityLabel,
  getStatusColor,
  getStatusLabel,
  getSeverityLabel,
  getSeverityColor,
} from "../../utils/dashboard.utils";
import { REPORT_PRIORITY, REPORT_STATUS } from "../../constants/reports";
import { IRREGULARITY_TYPES as CATEGORY_OPTIONS } from "@/modules/submit/constants/ethicline.constants";
import { ReportStatus } from "@prisma/client";
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  Select,
  SelectItem,
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Textarea,
  Chip,
  Divider,
  useDisclosure,
  User,
  Progress,
  Tooltip,
} from "@heroui/react";
import { useOrganization } from "@/modules/app/hooks/useOrganization";
import { AssignMembersModal } from "../reports/AssignMembersModal";
import { ReportClosureComponent } from "./ReportClosureComponent";
import { EscalateCaseModal } from "./EscalateCaseModal";
import { useUserRole } from "@/modules/core/hooks/useUserRole";
import { useSafeToast } from "../../hooks/useSafeToast";
import { usePlanPermissions } from "@/modules/core/hooks/usePlanPermissions";
import { getDepartments } from "@/actions/department.actions";
import {
  updateReportMetadata,
  updateReportSubject,
  setReportConfidential,
  anonymizeReporterData,
} from "@/actions/reports.actions";
import { DownloadPDFButton } from "../analytics/DownloadPDFButton";
import { format } from "date-fns";
import { es } from "date-fns/locale";

import { unwrap } from "@/lib/actions/action-result";
interface ReportSidebarProps {
  report: FormSubmission;
  reportId: number;
}

/* ─────────── helpers ─────────── */
function SidebarSection({
  title,
  icon,
  children,
  action,
}: {
  title: string;
  icon: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-ev-line bg-white shadow-none">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ev-line bg-ev-paper px-4 py-3">
        <div className="flex items-center gap-2">
          <i className={`${icon} size-4 text-emerald-700`} />
          <span className="text-sm font-semibold text-ev-night">{title}</span>
        </div>
        {action && <div className="flex flex-wrap items-center gap-1.5">{action}</div>}
      </div>
      <div className="p-4">{children}</div>
    </div>
  );
}

function MetaRow({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-3 py-2 border-b border-ev-line last:border-0">
      <span className="text-xs text-slate-400 shrink-0 pt-0.5">{label}</span>
      <span className="text-xs font-medium text-ev-night text-right">
        {value}
      </span>
    </div>
  );
}

/* ─────────── main component ─────────── */
export const ReportSidebar: React.FC<ReportSidebarProps> = ({
  report,
  reportId,
}) => {
  const { updateStatus, updatePriority, updateProcessedAt } =
    useReport(reportId);
  const { currentOrganization } = useOrganization();
  const { permissions } = useUserRole();
  const { showSuccess, showError, showWarning } = useSafeToast();
  const { planInfo } = usePlanPermissions();
  const router = useRouter();

  const [departments, setDepartments] = React.useState<
    { id: string; name: string }[]
  >([]);
  const [metaSaving, setMetaSaving] = React.useState(false);
  const [subjectSaving, setSubjectSaving] = React.useState(false);
  const [subject, setSubject] = React.useState(report.aiSummary || "");
  const [removingUserId, setRemovingUserId] = useState<string | null>(null);
  const [internalNotes, setInternalNotes] = useState(
    report.internalNotes || ""
  );
  const [statusLoading, setStatusLoading] = useState(false);
  const [priorityLoading, setPriorityLoading] = useState(false);
  const [confidentialLoading, setConfidentialLoading] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [anonymizeReason, setAnonymizeReason] = useState("");
  const [anonymizeLoading, setAnonymizeLoading] = useState(false);

  React.useEffect(() => {
    if (!currentOrganization?.id) return;
    unwrap(getDepartments(currentOrganization.id))
      .then((list) =>
        setDepartments(list.map((d: { id: string; name: string }) => ({ id: d.id, name: d.name })))
      )
      .catch(() => {});
  }, [currentOrganization?.id]);

  /* modals */
  const { isOpen: isAssignOpen, onOpen: onAssignOpen, onOpenChange: onAssignOpenChange } = useDisclosure();
  const { isOpen: isNotesOpen, onOpen: onNotesOpen, onOpenChange: onNotesOpenChange } = useDisclosure();
  const { isOpen: isEscalateOpen, onOpen: onEscalateOpen, onClose: onEscalateClose } = useDisclosure();
  const { isOpen: isAnonymizeOpen, onOpen: onAnonymizeOpen, onOpenChange: onAnonymizeOpenChange, onClose: onAnonymizeClose } = useDisclosure();

  /* derived */
  const isClosed = report.status === "CLOSED" || report.status === "RESOLVED";
  const isArchived = report.status === "ARCHIVED";
  const canManage = permissions.canEditReports && !isClosed && !isArchived;
  const hasAi = planInfo?.planType && planInfo.planType !== "STARTER";

  const extractAIAnalysis = () => {
    try {
      const content =
        typeof report.content === "string"
          ? JSON.parse(report.content)
          : report.content;
      return (
        report.metadata?.aiAnalysis ||
        content.aiAnalysis ||
        content.processed ||
        null
      );
    } catch {
      return null;
    }
  };
  const aiAnalysis = extractAIAnalysis();
  const hasAiAnalysis = Boolean(aiAnalysis || report.aiSummary);

  const deadlineInfo = calculateReportDeadline(
    report.submittedAt,
    report.aiSeverity
  );
  const reportRef = generateReportReference(report.id);

  /* handlers */
  const handleStatusChange = async (newStatus: string) => {
    // Volver a elegir el estado actual lo "deselecciona" y llega vacío: se ignora.
    if (!newStatus || newStatus === report.status) return;
    setStatusLoading(true);
    try {
      if (newStatus === ReportStatus.CLOSED) await updateProcessedAt();
      await updateStatus(newStatus);
      showSuccess(`Estado cambiado a ${getStatusLabel(newStatus as ReportStatus)}`);
      router.refresh();
    } catch (e) {
      showError(e instanceof Error ? e.message : "No se pudo cambiar el estado");
    } finally {
      setStatusLoading(false);
    }
  };

  const handlePriorityChange = async (newPriority: string) => {
    if (!newPriority || newPriority === report.priority) return;
    setPriorityLoading(true);
    try {
      await updatePriority(newPriority);
      showSuccess(`Prioridad cambiada a ${getPriorityLabel(newPriority)}`);
      router.refresh();
    } catch (e) {
      showError(e instanceof Error ? e.message : "No se pudo cambiar la prioridad");
    } finally {
      setPriorityLoading(false);
    }
  };

  const handleToggleConfidential = async () => {
    setConfidentialLoading(true);
    try {
      await unwrap(setReportConfidential(reportId, !report.isConfidential));
      showSuccess(
        report.isConfidential
          ? "Caso ya no es confidencial — visible para todo el equipo"
          : "Caso marcado como confidencial — solo investigadores asignados y admins pueden verlo"
      );
      router.refresh();
    } catch (e) {
      showError(
        e instanceof Error ? e.message : "No se pudo cambiar la confidencialidad"
      );
    } finally {
      setConfidentialLoading(false);
    }
  };

  const handleAnonymizeReporter = async () => {
    setAnonymizeLoading(true);
    try {
      await unwrap(anonymizeReporterData(reportId, anonymizeReason.trim() || undefined));
      showSuccess("Datos del denunciante anonimizados");
      onAnonymizeClose();
      router.refresh();
    } catch (e) {
      showError(
        e instanceof Error ? e.message : "No se pudieron anonimizar los datos"
      );
    } finally {
      setAnonymizeLoading(false);
    }
  };

  const handleMetadataSave = async (updates: {
    type?: string | null;
    departmentId?: string | null;
  }) => {
    setMetaSaving(true);
    try {
      await unwrap(updateReportMetadata(reportId, updates));
      showSuccess("Datos actualizados");
      router.refresh();
    } catch (e) {
      showError(e instanceof Error ? e.message : "No se pudo actualizar");
    } finally {
      setMetaSaving(false);
    }
  };

  const handleSubjectSave = async () => {
    setSubjectSaving(true);
    try {
      await unwrap(updateReportSubject(reportId, subject.trim()));
      showSuccess("Asunto actualizado");
      router.refresh();
    } catch (e) {
      showError(e instanceof Error ? e.message : "No se pudo actualizar el asunto");
    } finally {
      setSubjectSaving(false);
    }
  };

  const handleSaveNotes = async () => {
    try {
      await unwrap(addReportNote(reportId, internalNotes));
      showSuccess("Notas guardadas");
      onNotesOpenChange();
      router.refresh();
    } catch (e) {
      showError(e instanceof Error ? e.message : "No se pudieron guardar las notas");
    }
  };

  const handleRemoveAssignment = async (userId: string, userName: string) => {
    setRemovingUserId(userId);
    try {
      await unwrap(removeAssignmentFromReport(reportId, userId));
      showSuccess(`${userName} removido del reporte`);
      router.refresh();
    } catch (error: unknown) {
      showError(
        (error instanceof Error ? error.message : null) ||
          "Error al remover investigador"
      );
    } finally {
      setRemovingUserId(null);
    }
  };

  const handleRunAi = async () => {
    setAiLoading(true);
    try {
      const content =
        typeof report.content === "string"
          ? report.content
          : JSON.stringify(report.content);
      const res = await fetch("/api/ai/process/manual", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content,
          source: report.source,
          metadata: { submissionId: report.id },
          sync: true,
          timeoutMs: 90000,
          fallbackToQueue: true,
        }),
      });
      const payload = await res.json();
      if (!res.ok || payload?.success === false)
        throw new Error(payload?.error || payload?.message || "No se pudo iniciar el análisis de IA");
      if (payload.mode === "sync") {
        showSuccess("Análisis de IA completado");
        router.refresh();
      } else {
        showWarning("Análisis encolado", payload.message);
      }
    } catch (e) {
      showError(e instanceof Error && e.message ? e.message : "No se pudo iniciar el análisis de IA");
    } finally {
      setAiLoading(false);
    }
  };

  /* ──────────────── render ──────────────── */
  return (
    <div className="space-y-4">

      {/* ── 1. Closure / Status of case ──
          Gated on canViewAssignedReports (true for members and admins
          alike), not canEditReports (admin-only) — the whole point of the
          two-stage closure flow is that a regular investigator (ORG_MEMBER)
          can submit a closure request; only approving it is admin-only,
          and that's enforced separately inside the component itself. */}
      {permissions.canViewAssignedReports && (
        <ReportClosureComponent
          report={report}
          reportId={reportId}
          onStatusChange={() => router.refresh()}
        />
      )}

      {/* ── 2. Case management (admin / editor) ── */}
      {canManage && (
        <SidebarSection
          title="Gestión del caso"
          icon="icon-[lucide--settings]"
          action={
            permissions.canAssignReports ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  variant="flat"
                  color="default"
                  onPress={handleToggleConfidential}
                  isLoading={confidentialLoading}
                  startContent={
                    !confidentialLoading && (
                      <i
                        className={`${report.isConfidential ? "icon-[lucide--lock-open]" : "icon-[lucide--lock]"} size-3.5`}
                      />
                    )
                  }
                >
                  {report.isConfidential ? "Quitar confidencial" : "Marcar confidencial"}
                </Button>
                <Button
                  size="sm"
                  variant="flat"
                  color="default"
                  onPress={onEscalateOpen}
                  startContent={
                    <i className="icon-[lucide--arrow-up-circle] size-3.5" />
                  }
                >
                  Escalar
                </Button>
                <Button
                  size="sm"
                  variant="flat"
                  color="default"
                  onPress={onAssignOpen}
                  startContent={
                    <i className="icon-[lucide--user-round-plus] size-3.5" />
                  }
                >
                  Asignar responsable
                </Button>
              </div>
            ) : undefined
          }
        >
          <div className="space-y-3">
            {/* Estado — CLOSED is deliberately excluded here: closing a
                case always goes through the closure card below, which
                requires a findings summary, an outcome, and (for
                non-admins) admin approval. This dropdown skipping straight
                to "Cerrado" would bypass all of that. */}
            <Select
              label="Estado"
              disallowEmptySelection
              size="sm"
              selectedKeys={[report.status]}
              onChange={(e) => handleStatusChange(e.target.value)}
              isLoading={statusLoading}
              isDisabled={statusLoading}
              aria-label="Estado del reporte"
            >
              {Object.values(REPORT_STATUS)
                .filter((s) => s !== "CLOSED")
                .map((s) => (
                  <SelectItem key={s}>{getStatusLabel(s)}</SelectItem>
                ))}
            </Select>
            <p className="text-xs text-slate-400">
              Para cerrar el caso, usa la sección de cierre más arriba.
            </p>

            {/* Prioridad */}
            <Select
              label="Prioridad"
              disallowEmptySelection
              size="sm"
              selectedKeys={[report.priority]}
              onChange={(e) => handlePriorityChange(e.target.value)}
              isLoading={priorityLoading}
              isDisabled={priorityLoading}
              aria-label="Prioridad de la denuncia"
            >
              {Object.values(REPORT_PRIORITY).map((p) => (
                <SelectItem key={p}>{getPriorityLabel(p)}</SelectItem>
              ))}
            </Select>

            {/* Asunto */}
            <div>
              <label className="text-xs font-medium text-slate-600 mb-1 block">
                Asunto / Resumen corto
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  className="flex-1 min-w-0 px-3 py-1.5 text-sm border border-ev-line rounded-lg focus:ring-2 focus:ring-blue-900 focus:border-transparent"
                  placeholder="Escribe un asunto breve…"
                />
                <Button
                  size="sm"
                  variant="flat"
                  color="primary"
                  onPress={handleSubjectSave}
                  isLoading={subjectSaving}
                  isIconOnly
                >
                  <i className="icon-[lucide--save] size-4" />
                </Button>
              </div>
            </div>

            {/* Categoría */}
            <Select
              label="Categoría"
              disallowEmptySelection
              size="sm"
              placeholder="Selecciona categoría"
              selectedKeys={[report.type || ""]}
              onChange={(e) =>
                handleMetadataSave({ type: e.target.value || null })
              }
              isDisabled={metaSaving}
              aria-label="Categoría del reporte"
            >
              {[
                { key: "", label: "Sin categorizar" },
                ...CATEGORY_OPTIONS.map((c) => ({ key: c.id, label: c.title })),
              ].map((opt) => (
                <SelectItem key={opt.key}>{opt.label}</SelectItem>
              ))}
            </Select>

            {/* Departamento */}
            <Select
              label="Departamento"
              disallowEmptySelection
              size="sm"
              placeholder="Asignar departamento"
              selectedKeys={[report.departmentId || ""]}
              onChange={(e) =>
                handleMetadataSave({ departmentId: e.target.value || null })
              }
              isDisabled={metaSaving}
              aria-label="Departamento del reporte"
            >
              {[{ id: "", name: "Sin departamento" }, ...departments].map(
                (d) => (
                  <SelectItem key={d.id}>{d.name}</SelectItem>
                )
              )}
            </Select>

            {/* Derecho al olvido — anonimizar datos del denunciante */}
            {permissions.canAssignReports &&
              (report.reporterName ||
                report.reporterEmail ||
                report.reporterPhone ||
                report.reporterDataAnonymized) && (
              <>
                {report.reporterDataAnonymized ? (
                  <p className="text-xs text-slate-400 flex items-start gap-1.5">
                    <i className="icon-[lucide--user-round-x] size-3.5 mt-0.5 shrink-0" />
                    Datos del denunciante anonimizados
                    {report.reporterDataAnonymizedByName
                      ? ` por ${report.reporterDataAnonymizedByName}`
                      : ""}
                    {report.reporterDataAnonymizedAt
                      ? ` el ${formatDate(report.reporterDataAnonymizedAt)}`
                      : ""}
                  </p>
                ) : (
                  <Tooltip
                    content={
                      report.legalHold
                        ? "No se puede anonimizar mientras el caso tenga retención legal"
                        : "Elimina permanentemente el nombre, correo y teléfono del denunciante identificado. No se puede deshacer."
                    }
                  >
                    <span className="inline-block w-full">
                      <Button
                        size="sm"
                        variant="flat"
                        color="default"
                        fullWidth
                        isDisabled={report.legalHold}
                        onPress={onAnonymizeOpen}
                        startContent={
                          <i className="icon-[lucide--user-round-x] size-3.5" />
                        }
                      >
                        Anonimizar datos del denunciante
                      </Button>
                    </span>
                  </Tooltip>
                )}
              </>
            )}

            {/* AI analysis button */}
            {hasAi && !hasAiAnalysis && (
              <Button
                size="sm"
                color="primary"
                variant="flat"
                fullWidth
                onPress={handleRunAi}
                isLoading={aiLoading}
                startContent={
                  !aiLoading && (
                    <i className="icon-[lucide--sparkles] size-3.5" />
                  )
                }
              >
                Realizar análisis de IA
              </Button>
            )}

            {/* Notes button */}
            <Button
              size="sm"
              color="warning"
              variant="flat"
              fullWidth
              onPress={onNotesOpen}
              startContent={
                <i className="icon-[lucide--notebook-pen] size-3.5" />
              }
            >
              {report.internalNotes ? "Editar notas internas" : "Agregar notas internas"}
            </Button>
          </div>
        </SidebarSection>
      )}

      {/* ── 3. SLA / Deadline ── */}
      <SidebarSection title="Plazo de respuesta" icon="icon-[lucide--timer]">
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm text-ev-night">
              {deadlineInfo.isOverdue
                ? `Vencido hace ${Math.abs(deadlineInfo.daysRemaining)} ${Math.abs(deadlineInfo.daysRemaining) === 1 ? "día" : "días"}`
                : deadlineInfo.daysRemaining === 0
                  ? "Vence hoy"
                  : `Quedan ${deadlineInfo.daysRemaining} ${deadlineInfo.daysRemaining === 1 ? "día" : "días"}`}
            </span>
            <Chip
              size="sm"
              variant="flat"
              color={
                deadlineInfo.isOverdue
                  ? "danger"
                  : deadlineInfo.daysRemaining <= 1
                    ? "warning"
                    : "success"
              }
            >
              {deadlineInfo.isOverdue ? "Vencido" : deadlineInfo.daysRemaining <= 1 ? "Por vencer" : "A tiempo"}
            </Chip>
          </div>
          <Progress
            value={
              deadlineInfo.isOverdue
                ? 100
                : Math.min(100, (deadlineInfo.daysRemaining / 8) * 100)
            }
            color={
              deadlineInfo.isOverdue
                ? "danger"
                : deadlineInfo.daysRemaining <= 2
                  ? "warning"
                  : "primary"
            }
            size="sm"
          />
          {deadlineInfo.isOverdue && (
            <p className="text-xs text-red-600 flex items-center gap-1">
              <i className="icon-[lucide--alert-circle] size-3" />
              Priorízala o deja registrado en las notas por qué se extiende.
            </p>
          )}
        </div>
      </SidebarSection>

      {/* ── 4. Investigators ── */}
      {(permissions.canAssignReports || permissions.canViewAssignedReports) &&
        report.assignments &&
        report.assignments.length > 0 && (
          <SidebarSection
            title="Investigadores asignados"
            icon="icon-[lucide--users]"
          >
            <div className="space-y-2.5">
              {report.assignments.map(
                (assignment: {
                  id: string;
                  userId: string;
                  userName: string;
                  createdAt: string;
                }) => (
                  <div
                    key={assignment.id}
                    className="flex items-center justify-between"
                  >
                    <User
                      name={assignment.userName}
                      description={`Desde ${formatDate(assignment.createdAt)}`}
                      avatarProps={{
                        size: "sm",
                        showFallback: true,
                        name: assignment.userName,
                        classNames: { base: "bg-sky-100 text-sky-800" },
                      }}
                      classNames={{
                        name: "text-sm font-medium",
                        description: "text-xs",
                      }}
                    />
                    {permissions.canAssignReports && (
                      <Tooltip content="Remover investigador" placement="left">
                        <Button
                          isIconOnly
                          color="danger"
                          variant="light"
                          size="sm"
                          onPress={() =>
                            handleRemoveAssignment(
                              assignment.userId,
                              assignment.userName
                            )
                          }
                          isLoading={removingUserId === assignment.userId}
                        >
                          <i className="icon-[lucide--x] size-4" />
                        </Button>
                      </Tooltip>
                    )}
                  </div>
                )
              )}
            </div>
          </SidebarSection>
        )}

      {/* ── 5. Internal notes (visible if exists, regardless of edit permission) ── */}
      {report.internalNotes && (
        <SidebarSection
          title="Notas internas"
          icon="icon-[lucide--notebook]"
          action={
            permissions.canEditReports ? (
              <Button
                size="sm"
                variant="light"
                color="primary"
                onPress={onNotesOpen}
                isIconOnly
              >
                <i className="icon-[lucide--pencil] size-3.5" />
              </Button>
            ) : undefined
          }
        >
          <p className="text-sm text-slate-600 whitespace-pre-wrap leading-relaxed">
            {report.internalNotes}
          </p>
        </SidebarSection>
      )}

      {/* ── 6. AI Analysis summary (sidebar condensed) ── */}
      {aiAnalysis && (
        <SidebarSection
          title="Resumen de IA"
          icon="icon-[lucide--brain]"
        >
          <div className="space-y-3">
            {aiAnalysis.severity && (
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-500">Severidad</span>
                <Chip
                  size="sm"
                  variant="flat"
                  color={getSeverityColor(aiAnalysis.severity)}
                >
                  {getSeverityLabel(aiAnalysis.severity)}
                </Chip>
              </div>
            )}
            {typeof aiAnalysis.confidence === "number" && (
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-500">Confianza</span>
                  <span className="text-xs font-semibold text-ev-night">
                    {aiAnalysis.confidence}%
                  </span>
                </div>
                <Progress
                  value={aiAnalysis.confidence}
                  size="sm"
                  color={
                    aiAnalysis.confidence > 80
                      ? "success"
                      : aiAnalysis.confidence > 60
                        ? "warning"
                        : "danger"
                  }
                />
              </div>
            )}
            {aiAnalysis.summary && (
              <p className="text-xs text-slate-600 leading-relaxed">
                {aiAnalysis.summary}
              </p>
            )}
          </div>
        </SidebarSection>
      )}

      {/* ── 7. Case info ── */}
      <SidebarSection
        title="Información del caso"
        icon="icon-[lucide--info]"
      >
        <div className="space-y-0">
          <MetaRow label="Número" value={<span className="font-mono">{reportRef}</span>} />
          <MetaRow label="Recibida" value={formatDate(report.submittedAt)} />
          <MetaRow
            label="Canal"
            value={
              <Chip size="sm" variant="flat">
                {getSourceLabel(report.source)}
              </Chip>
            }
          />
          <MetaRow
            label="Identidad"
            value={
              <Chip
                size="sm"
                variant="flat"
                color={report.isAnonymous ? "secondary" : "primary"}
              >
                {report.isAnonymous ? "Anónimo" : "Identificado"}
              </Chip>
            }
          />
          {report.department?.name && (
            <MetaRow label="Departamento" value={report.department.name} />
          )}
          {isClosed && report.processedAt && (
            <MetaRow
              label="Fecha de cierre"
              value={format(
                new Date(report.processedAt),
                "dd/MM/yyyy HH:mm",
                { locale: es }
              )}
            />
          )}
        </div>
      </SidebarSection>

      {/* ── 8. PDF download (closed cases) ── */}
      {isClosed && (
        <DownloadPDFButton
          reportType="report_case"
          data={{ ...report } as Record<string, unknown>}
          filename={`caso-${reportRef}-${format(new Date(), "yyyy-MM-dd", { locale: es })}`}
          buttonText="Descargar resumen PDF"
          variant="flat"
          color="default"
        />
      )}

      {/* ── 9. Read-only notice for members ── */}
      {!permissions.canEditReports && !permissions.canAssignReports && (
        <div className="rounded-2xl border border-ev-line bg-emerald-50 p-4 text-center">
          <i className="icon-[lucide--eye] mx-auto mb-2 size-7 text-emerald-600" />
          <p className="text-sm font-semibold text-emerald-900">Vista de solo lectura</p>
          <p className="mt-1 text-xs text-emerald-800">
            Puedes ver los detalles del reporte. Para hacer cambios, contacta a
            un administrador.
          </p>
        </div>
      )}

      {/* ── Modals ── */}
      {currentOrganization && permissions.canAssignReports && (
        <AssignMembersModal
          isOpen={isAssignOpen}
          onClose={() => onAssignOpenChange()}
          reportId={reportId}
          currentAssignments={report.assignments || []}
          onSuccess={() => {
            onAssignOpenChange();
            router.refresh();
          }}
          organizationId={currentOrganization.id}
        />
      )}

      {permissions.canAssignReports && (
        <EscalateCaseModal
          isOpen={isEscalateOpen}
          onClose={onEscalateClose}
          reportId={reportId}
          onSuccess={() => router.refresh()}
        />
      )}

      {permissions.canAssignReports && (
        <Modal isOpen={isAnonymizeOpen} onOpenChange={onAnonymizeOpenChange} size="lg">
          <ModalContent>
            {(onClose) => (
              <>
                <ModalHeader className="flex items-center gap-2">
                  <i className="icon-[lucide--user-round-x] size-5 text-red-500" />
                  Anonimizar datos del denunciante
                </ModalHeader>
                <ModalBody>
                  <p className="text-sm text-slate-600">
                    Esto elimina permanentemente el nombre, correo y teléfono
                    del denunciante de este caso, y de sus mensajes en el chat.
                    El contenido de la denuncia y la investigación se mantienen
                    intactos. <strong>Esta acción no se puede deshacer.</strong>
                  </p>
                  <Textarea
                    label="Motivo (opcional)"
                    placeholder="Ej. solicitud de derecho al olvido del denunciante"
                    value={anonymizeReason}
                    onValueChange={setAnonymizeReason}
                    minRows={2}
                    maxRows={4}
                  />
                </ModalBody>
                <ModalFooter>
                  <Button color="default" variant="light" onPress={onClose}>
                    Cancelar
                  </Button>
                  <Button
                    color="danger"
                    onPress={handleAnonymizeReporter}
                    isLoading={anonymizeLoading}
                    startContent={
                      !anonymizeLoading && (
                        <i className="icon-[lucide--user-round-x] size-4" />
                      )
                    }
                  >
                    Anonimizar permanentemente
                  </Button>
                </ModalFooter>
              </>
            )}
          </ModalContent>
        </Modal>
      )}

      {permissions.canEditReports && (
        <Modal isOpen={isNotesOpen} onOpenChange={onNotesOpenChange} size="lg">
          <ModalContent>
            {(onClose) => (
              <>
                <ModalHeader className="flex items-center gap-2">
                  <i className="icon-[lucide--notebook-pen] size-5 text-slate-500" />
                  Notas internas
                </ModalHeader>
                <ModalBody>
                  <Textarea
                    label="Notas del equipo de investigación"
                    placeholder="Escribe observaciones internas sobre el caso, evidencia recolectada, pasos de investigación, etc."
                    value={internalNotes}
                    onValueChange={setInternalNotes}
                    minRows={6}
                    maxRows={12}
                    description="Estas notas son confidenciales y solo visibles para el equipo."
                  />
                </ModalBody>
                <ModalFooter>
                  <Button color="danger" variant="light" onPress={onClose}>
                    Cancelar
                  </Button>
                  <Button
                    color="primary"
                    onPress={handleSaveNotes}
                    startContent={
                      <i className="icon-[lucide--save] size-4" />
                    }
                  >
                    Guardar notas
                  </Button>
                </ModalFooter>
              </>
            )}
          </ModalContent>
        </Modal>
      )}
    </div>
  );
};
