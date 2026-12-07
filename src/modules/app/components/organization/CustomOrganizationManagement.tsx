"use client";

import { PLAN_CONFIGS, PlanType } from "@/types/subscription.types";

import React, { useState, useEffect } from "react";
import { Card, CardBody, CardHeader } from "@heroui/card";
import { Tabs, Tab } from "@heroui/tabs";
import { Button } from "@heroui/button";
import { Input } from "@heroui/input";
import { Select, SelectItem } from "@heroui/select";
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
} from "@heroui/modal";
import { Chip } from "@heroui/chip";
import { Avatar } from "@heroui/avatar";
import { Spinner } from "@heroui/spinner";
import { useDisclosure } from "@heroui/use-disclosure";
import { addToast } from "@/modules/core/utils/safe-toast";
import { usePlanPermissions } from "@/modules/core/hooks/usePlanPermissions";
import { useUser } from "@clerk/nextjs";
import { useOrganization as useOrgStore } from "@/modules/app/hooks/useOrganization";
import { OrganizationMember } from "@/types/auth.types";
import { isSuperAdmin } from "@/modules/core/utils/permissions";
import { EnhancedInviteMemberModal } from "./EnhancedInviteMemberModal";
import { OrganizationLogoDropzone } from "./OrganizationLogoDropzone";
import { useUserRole } from "@/modules/core/hooks/useUserRole";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { userEmailOf } from "@/modules/core/utils/super-admin";

interface CustomOrganizationManagementProps {
  className?: string;
}

interface PendingInvitation {
  id: string;
  email: string;
  role: "ADMIN" | "MEMBER" | "VIEWER";
  createdAt: string;
  expiresAt: string | null;
  isExpired: boolean;
}

export function CustomOrganizationManagement({
  className,
}: CustomOrganizationManagementProps) {
  const { currentOrganization } = useOrgStore();
  const { user } = useUser();
  const { permissions: rolePermissions } = useUserRole();
  const {
    planInfo,
    permissions: _planPermissions,
    isLoading: planLoading,
  } = usePlanPermissions();

  // State
  const [members, setMembers] = useState<OrganizationMember[]>([]);
  const [membersLoading, setMembersLoading] = useState(true);
  const [removeMemberConfirm, setRemoveMemberConfirm] = useState<{
    memberId: string;
    memberEmail: string;
  } | null>(null);
  const [updatingRoleMemberId, setUpdatingRoleMemberId] = useState<string | null>(
    null
  );
  const [invitations, setInvitations] = useState<PendingInvitation[]>([]);
  const [invitationsLoading, setInvitationsLoading] = useState(true);
  const [resendingInvitationId, setResendingInvitationId] = useState<
    string | null
  >(null);

  // Modals
  const {
    isOpen: isInviteOpen,
    onOpen: onInviteOpen,
    onClose: onInviteClose,
  } = useDisclosure();
  const {
    isOpen: isOrgSettingsOpen,
    onOpen: onOrgSettingsOpen,
    onClose: onOrgSettingsClose,
  } = useDisclosure();

  // Organization settings form
  const [orgForm, setOrgForm] = useState({
    name: currentOrganization?.name || "",
    logoUrl: currentOrganization?.logoUrl || "",
  });

  // usePlanPermissions() synthesizes an unlimited "Acceso de Super Admin"
  // planInfo for any super admin, regardless of which org they're browsing
  // "por org" — correct for gating features, but wrong for this card, which
  // must show the actual browsed org's plan/limits. Fetch those directly,
  // the same way the billing page sources its plan display.
  const [orgPlanLimits, setOrgPlanLimits] = useState<{
    planType: string;
    maxUsers: number;
    maxInvestigators: number;
  } | null>(null);

  // Load members on component mount
  useEffect(() => {
    if (currentOrganization?.id) {
      loadMembers();
      loadInvitations();
      setOrgForm({
        name: currentOrganization.name || "",
        logoUrl: currentOrganization.logoUrl || "",
      });
      fetch(`/api/organization/${currentOrganization.id}/plan-info`)
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data) {
            setOrgPlanLimits({
              planType: data.planType,
              maxUsers: data.maxUsers,
              maxInvestigators: data.maxInvestigators,
            });
          }
        })
        .catch(() => setOrgPlanLimits(null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentOrganization?.id]);

  const loadInvitations = async () => {
    if (!currentOrganization?.id) return;

    try {
      setInvitationsLoading(true);
      const response = await fetch(
        `/api/organization/${currentOrganization.id}/invitations`
      );
      if (!response.ok) throw new Error("Failed to load invitations");
      const data = await response.json();
      setInvitations(data.invitations || []);
    } catch (error) {
      console.error("Error loading invitations:", error);
    } finally {
      setInvitationsLoading(false);
    }
  };

  const handleResendInvitation = async (invitationId: string, email: string) => {
    if (!currentOrganization?.id) return;

    try {
      setResendingInvitationId(invitationId);
      const response = await fetch(
        `/api/organization/${currentOrganization.id}/invitations/${invitationId}/resend`,
        { method: "POST" }
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data?.error || "No se pudo reenviar la invitación");
      }

      addToast({
        title: "Invitación reenviada",
        description: `Se envió un nuevo enlace de invitación a ${email}`,
        color: "success",
      });
      setInvitations((prev) =>
        prev.map((invite) =>
          invite.id === invitationId ? data.invitation : invite
        )
      );
    } catch (error) {
      addToast({
        title: "Error al reenviar invitación",
        description:
          error instanceof Error
            ? error.message
            : "No se pudo reenviar la invitación",
        color: "danger",
      });
    } finally {
      setResendingInvitationId(null);
    }
  };

  const loadMembers = async () => {
    if (!currentOrganization?.id) return;

    try {
      setMembersLoading(true);
      const response = await fetch(
        `/api/organization/${currentOrganization.id}/members`
      );

      if (!response.ok) {
        throw new Error("Failed to load members");
      }

      const data = await response.json();

      // Filter out super admin from visible members
      const filteredMembers = data.members.filter(
        (member: OrganizationMember) => {
          return !isSuperAdmin(member.user.email);
        }
      );

      setMembers(filteredMembers);
    } catch (error) {
      console.error("Error loading members:", error);
      addToast({
        title: "Error al cargar miembros",
        description: "No se pudieron cargar los miembros de la organización",
        color: "danger",
      });
    } finally {
      setMembersLoading(false);
    }
  };

  const handleInviteSuccess = () => {
    // Reload members after successful invitation
    setTimeout(() => {
      loadMembers();
      loadInvitations();
    }, 1000);
  };

  const handleLogoUpdated = (logoUrl: string) => {
    setOrgForm((prev) => ({ ...prev, logoUrl }));
    // Refresh to show the new logo
    setTimeout(() => window.location.reload(), 500);
  };

  const handleLogoRemoved = () => {
    setOrgForm((prev) => ({ ...prev, logoUrl: "" }));
    // Refresh to remove the logo
    setTimeout(() => window.location.reload(), 500);
  };

  const handleRemoveMember = (memberId: string, memberEmail: string) => {
    if (!currentOrganization?.id) return;
    setRemoveMemberConfirm({ memberId, memberEmail });
  };

  const performRemoveMember = async () => {
    if (!currentOrganization?.id || !removeMemberConfirm) return;
    const { memberId, memberEmail } = removeMemberConfirm;
    setRemoveMemberConfirm(null);

    try {
      const response = await fetch(
        `/api/organization/${currentOrganization.id}/remove-member`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ memberId }),
        }
      );

      if (!response.ok) {
        throw new Error("Failed to remove member");
      }

      addToast({
        title: "Miembro removido",
        description: `${memberEmail} ha sido removido de la organización`,
        color: "success",
      });
      loadMembers();
    } catch (error) {
      console.error("Error removing member:", error);
      addToast({
        title: "Error al remover miembro",
        description: "No se pudo remover al miembro de la organización",
        color: "danger",
      });
    }
  };

  const handleRoleChange = async (
    memberId: string,
    memberEmail: string,
    nextRole: "ADMIN" | "MEMBER"
  ) => {
    if (!currentOrganization?.id) return;

    try {
      setUpdatingRoleMemberId(memberId);

      const response = await fetch(
        `/api/organization/${currentOrganization.id}/members`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            memberId,
            role: nextRole,
          }),
        }
      );

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(data?.error || "No se pudo cambiar el rol");
      }

      addToast({
        title: "Rol actualizado",
        description: `${memberEmail} ahora es ${
          nextRole === "ADMIN" ? "Administrador" : "Investigador"
        }`,
        color: "success",
      });

      setMembers((prev) =>
        prev.map((member) =>
          member.id === memberId ? { ...member, role: nextRole } : member
        )
      );
    } catch (error) {
      addToast({
        title: "Error al actualizar rol",
        description:
          error instanceof Error
            ? error.message
            : "No se pudo actualizar el rol del miembro",
        color: "danger",
      });
    } finally {
      setUpdatingRoleMemberId(null);
    }
  };

  const handleUpdateOrganization = async () => {
    if (!currentOrganization?.id) return;

    try {
      const response = await fetch(
        `/api/organization/${currentOrganization.id}/update`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            name: orgForm.name.trim(),
            logoUrl: orgForm.logoUrl.trim() || null,
          }),
        }
      );

      if (!response.ok) {
        throw new Error("Failed to update organization");
      }

      addToast({
        title: "Organización actualizada",
        description:
          "La información de la organización ha sido actualizada correctamente",
        color: "success",
      });
      onOrgSettingsClose();

      // Refresh the page to reflect changes
      setTimeout(() => window.location.reload(), 1000);
    } catch (error) {
      console.error("Error updating organization:", error);
      addToast({
        title: "Error al actualizar organización",
        description: "No se pudo actualizar la información de la organización",
        color: "danger",
      });
    }
  };

  if (planLoading || !currentOrganization) {
    return (
      <div className="flex items-center justify-center p-12">
        <Spinner size="lg" color="primary" />
      </div>
    );
  }

  return (
    <div className={className}>
      <div className="overflow-x-auto pb-1 -mb-px">
        <Tabs aria-label="Gestión de organización" className="w-full min-w-max">
          <Tab key="members" title="Equipo">
            <div className="space-y-4 sm:space-y-6">
              {/* Plan Limits Info */}
              <Card>
                <CardHeader>
                  <div className="flex justify-between items-center w-full gap-2 flex-wrap">
                    <h3 className="text-base font-semibold text-ev-night">
                      Cupos de tu plan
                    </h3>
                    {orgPlanLimits && (
                      <Chip variant="flat" size="sm">
                        Plan{" "}
                        {PLAN_CONFIGS[orgPlanLimits.planType as PlanType]?.displayName.replace("EthicVoice ", "") ??
                          orgPlanLimits.planType}
                      </Chip>
                    )}
                  </div>
                </CardHeader>
                <CardBody>
                  {/* Wait for the browsed org's real plan-info before rendering
                      numbers: falling back to planInfo (usePlanPermissions()'s
                      synthesized unlimited Premium plan for superadmins) here
                      briefly showed the wrong plan/limits for the org actually
                      being browsed, with a 0 numerator on top since `members`
                      hadn't loaded yet either. */}
                  {orgPlanLimits && !membersLoading ? (
                    <div className="grid grid-cols-2 gap-4">
                      <div className="text-center">
                        <p className="ev-num text-2xl font-semibold text-ev-night">
                          {members.filter((m) => m.role === "ADMIN").length}
                          <span className="text-base font-normal text-ev-mute">
                            {" "}
                            de {orgPlanLimits.maxUsers === -1 ? "ilimitados" : orgPlanLimits.maxUsers}
                          </span>
                        </p>
                        <p className="text-sm text-ev-mute">Administradores</p>
                      </div>
                      <div className="text-center">
                        <p className="ev-num text-2xl font-semibold text-ev-night">
                          {members.filter((m) => m.role === "MEMBER").length}
                          <span className="text-base font-normal text-ev-mute">
                            {" "}
                            de {orgPlanLimits.maxInvestigators === -1 ? "ilimitados" : orgPlanLimits.maxInvestigators}
                          </span>
                        </p>
                        <p className="text-sm text-ev-mute">Investigadores</p>
                      </div>
                    </div>
                  ) : (
                    <div className="flex justify-center py-4">
                      <Spinner size="sm" />
                    </div>
                  )}
                </CardBody>
              </Card>

              {/* Members List */}
              <Card>
                <CardHeader>
                  <div className="flex justify-between items-center w-full gap-2 flex-wrap">
                    <h3 className="text-base sm:text-lg font-semibold">
                      Miembros del Equipo
                    </h3>
                    {rolePermissions.canInviteMembers && (
                      <Button
                        color="primary"
                        onPress={onInviteOpen}
                        startContent={
                          <i className="icon-[lucide--user-plus] size-4" />
                        }
                      >
                        Invitar miembro
                      </Button>
                    )}
                  </div>
                </CardHeader>
                <CardBody className="p-4 sm:p-6">
                  {membersLoading ? (
                    <div className="flex justify-center py-8">
                      <Spinner color="primary" />
                    </div>
                  ) : members.length === 0 ? (
                    <div className="text-center py-8 text-slate-400">
                      No hay miembros en la organización
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {members.map((member) => (
                        <div
                          key={member.id}
                          className="flex items-center justify-between p-3 border rounded-lg gap-2 flex-wrap"
                        >
                          <div className="flex items-center gap-3">
                            <Avatar
                              name={`${member.user.firstName} ${member.user.lastName}`}
                              size="sm"
                            />
                            <div>
                              <p className="font-medium">
                                {member.user.firstName} {member.user.lastName}
                              </p>
                              <p className="text-sm text-slate-500">
                                {member.user.email}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            {rolePermissions.canManageOrganization &&
                            member.user.email !==
                              userEmailOf(user) ? (
                              <Select
                                aria-label={`Rol de ${member.user.email}`}
                                selectedKeys={[member.role]}
                                className="min-w-[170px]"
                                size="sm"
                                onSelectionChange={(keys) => {
                                  const selectedValue = Array.from(
                                    keys
                                  )[0] as "ADMIN" | "MEMBER";
                                  if (
                                    selectedValue &&
                                    selectedValue !== member.role
                                  ) {
                                    handleRoleChange(
                                      member.id,
                                      member.user.email,
                                      selectedValue
                                    );
                                  }
                                }}
                                isDisabled={updatingRoleMemberId === member.id}
                              >
                                <SelectItem key="ADMIN">
                                  Administrador
                                </SelectItem>
                                <SelectItem key="MEMBER">
                                  Investigador
                                </SelectItem>
                              </Select>
                            ) : (
                              <Chip
                                color={
                                  member.role === "ADMIN"
                                    ? "primary"
                                    : "default"
                                }
                                size="sm"
                                variant="flat"
                              >
                                {member.role === "ADMIN"
                                  ? "Admin"
                                  : "Investigador"}
                              </Chip>
                            )}
                            {member.isBlocked && (
                              <Chip
                                color="danger"
                                size="sm"
                                variant="flat"
                                startContent={
                                  <i className="icon-[lucide--shield-x] size-3" />
                                }
                              >
                                Bloqueado
                              </Chip>
                            )}
                            {rolePermissions.canInviteMembers &&
                              member.user.email !==
                                userEmailOf(user) && (
                                <Button
                                  size="sm"
                                  color="danger"
                                  variant="light"
                                  onPress={() =>
                                    handleRemoveMember(
                                      member.id,
                                      member.user.email
                                    )
                                  }
                                >
                                  <i className="icon-[lucide--user-minus] size-4" />
                                </Button>
                              )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardBody>
              </Card>

              {/* Pending Invitations */}
              {rolePermissions.canInviteMembers &&
                (invitationsLoading || invitations.length > 0) && (
                  <Card>
                    <CardHeader>
                      <h3 className="text-base sm:text-lg font-semibold">
                        Invitaciones Pendientes
                      </h3>
                    </CardHeader>
                    <CardBody className="p-4 sm:p-6">
                      {invitationsLoading ? (
                        <div className="flex justify-center py-8">
                          <Spinner color="primary" />
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {invitations.map((invite) => (
                            <div
                              key={invite.id}
                              className="flex items-center justify-between p-3 border rounded-lg gap-2 flex-wrap"
                            >
                              <div>
                                <p className="font-medium">{invite.email}</p>
                                <p className="text-sm text-slate-500">
                                  {invite.role === "ADMIN"
                                    ? "Administrador"
                                    : invite.role === "VIEWER"
                                      ? "Observador"
                                      : "Investigador"}
                                </p>
                              </div>
                              <div className="flex items-center gap-2">
                                <Chip
                                  color={invite.isExpired ? "warning" : "default"}
                                  size="sm"
                                  variant="flat"
                                >
                                  {invite.isExpired ? "Vencida" : "Pendiente"}
                                </Chip>
                                <Button
                                  size="sm"
                                  variant="flat"
                                  color="primary"
                                  isLoading={resendingInvitationId === invite.id}
                                  onPress={() =>
                                    handleResendInvitation(invite.id, invite.email)
                                  }
                                  startContent={
                                    resendingInvitationId === invite.id ? undefined : (
                                      <i className="icon-[lucide--send] size-4" />
                                    )
                                  }
                                >
                                  Reenviar
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </CardBody>
                  </Card>
                )}
            </div>
          </Tab>

          {rolePermissions.canManageOrganization && (
            <Tab key="settings" title="Datos de la organización">
              <Card>
                <CardHeader>
                  <h3 className="text-base sm:text-lg font-semibold">
                    Configuración de la Organización
                  </h3>
                </CardHeader>
                <CardBody>
                  <div className="space-y-4">
                    <div className="flex items-center gap-4">
                      <Avatar
                        name={currentOrganization.name}
                        size="lg"
                      />
                      <div>
                        <h4 className="text-lg sm:text-xl font-semibold">
                          {currentOrganization.name}
                        </h4>
                        <p className="text-slate-500">
                          {currentOrganization.slug}
                        </p>
                      </div>
                    </div>
                    <Button
                      color="primary"
                      variant="flat"
                      onPress={onOrgSettingsOpen}
                      startContent={
                        <i className="icon-[lucide--settings] size-4" />
                      }
                    >
                      Editar Organización
                    </Button>
                  </div>
                </CardBody>
              </Card>
            </Tab>
          )}
        </Tabs>
      </div>

      {/* Enhanced Invite Member Modal */}
      <EnhancedInviteMemberModal
        isOpen={isInviteOpen}
        onClose={onInviteClose}
        onSuccess={handleInviteSuccess}
        currentMembersCount={members.filter((m) => m.role === "MEMBER").length}
        currentAdminsCount={members.filter((m) => m.role === "ADMIN").length}
        // orgPlanLimits (the browsed org's real plan-info) takes priority
        // over planInfo, which usePlanPermissions() synthesizes as an
        // unlimited Premium plan for any superadmin — see the "Límites del
        // Plan" card above, which already made this fix.
        maxUsers={orgPlanLimits?.maxUsers ?? planInfo?.maxUsers ?? 1}
        maxInvestigators={
          orgPlanLimits?.maxInvestigators ?? planInfo?.maxInvestigators ?? 4
        }
        planType={orgPlanLimits?.planType || planInfo?.planType || "STARTER"}
      />

      {/* Organization Settings Modal */}
      <Modal
        isOpen={isOrgSettingsOpen}
        onClose={onOrgSettingsClose}
        size="3xl"
        placement="center"
        scrollBehavior="inside"
      >
        <ModalContent>
          <ModalHeader className="flex flex-col gap-1">
            <h2 className="text-xl font-semibold">
              Configuración de la Organización
            </h2>
            <p className="text-sm text-slate-500 font-normal">
              Actualiza la información y logo de tu organización
            </p>
          </ModalHeader>
          <ModalBody>
            <div className="space-y-6">
              <div>
                <Input
                  label="Nombre de la Organización"
                  value={orgForm.name}
                  onChange={(e) =>
                    setOrgForm((prev) => ({ ...prev, name: e.target.value }))
                  }
                  placeholder="Nombre de la empresa"
                  startContent={
                    <i className="icon-[lucide--building-2] size-4 text-slate-400" />
                  }
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-600 mb-3">
                  Logo de la Organización
                </label>
                <OrganizationLogoDropzone
                  organizationId={currentOrganization?.id || ""}
                  currentLogo={currentOrganization?.logoUrl || ""}
                  onLogoUpdated={handleLogoUpdated}
                  onLogoRemoved={handleLogoRemoved}
                />
              </div>
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="light" onPress={onOrgSettingsClose}>
              Cancelar
            </Button>
            <Button
              color="primary"
              onPress={handleUpdateOrganization}
              isDisabled={!orgForm.name.trim()}
            >
              Guardar Cambios
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <ConfirmDialog
        isOpen={!!removeMemberConfirm}
        onClose={() => setRemoveMemberConfirm(null)}
        onConfirm={performRemoveMember}
        title="Remover miembro"
        message={`¿Estás seguro de que quieres remover a ${removeMemberConfirm?.memberEmail} de la organización?`}
        confirmLabel="Remover"
      />
    </div>
  );
}
