"use client";

import React, { useState, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useRouter } from "next/navigation";
import { useClerk } from "@clerk/nextjs";
import { useOrganization } from "@/modules/app/hooks/useOrganization";
import { OnboardingLayout } from "./OnboardingLayout";
import { WelcomeStep } from "./steps/WelcomeStep";
import { NotificationStep } from "./steps/NotificationStep";
import { CreateOrganizationStep } from "./steps/CreateOrganizationStep";
import { usePlanPermissions } from "@/modules/core/hooks/usePlanPermissions";
import { useSubscription } from "@/modules/core/providers/SubscriptionProvider";

export enum OnboardingStep {
  WELCOME = "welcome",
  NOTIFICATIONS = "notifications",
  CREATE_ORGANIZATION = "create_organization",
}

interface NotificationSettings {
  emailReportAssigned: boolean;
  emailReportStatusChanged: boolean;
  emailReportComment: boolean;
  inAppReportAssigned: boolean;
  inAppReportStatusChanged: boolean;
  inAppReportComment: boolean;
  enableDailyDigest: boolean;
  enableWeeklyDigest: boolean;
}

export interface OnboardingContextType {
  currentStep: OnboardingStep;
  notificationSettings: NotificationSettings;
  setCurrentStep: (step: OnboardingStep) => void;
  setNotificationSettings: (settings: NotificationSettings) => void;
  goToNextStep: () => void;
  goToPreviousStep: () => void;
  isCreatingOrganization: boolean;
  setIsCreatingOrganization: (loading: boolean) => void;
  organizationData: {
    organizationName: string;
    description?: string;
    organizationType: string;
    teamSize: string;
  } | null;
  setOrganizationData: (data: {
    organizationName: string;
    description?: string;
    organizationType: string;
    teamSize: string;
  }) => void;
  availableSteps: OnboardingStep[];
}

const stepOrder = [
  OnboardingStep.WELCOME,
  OnboardingStep.NOTIFICATIONS,
  OnboardingStep.CREATE_ORGANIZATION,
];

export function OnboardingClient() {
  const router = useRouter();
  const { currentOrganization, organizations } = useOrganization();
  const { planInfo, isLoading: planLoading } = usePlanPermissions();
  const { isLoading: subscriptionLoading } = useSubscription();
  const [currentStep, setCurrentStep] = useState<OnboardingStep>(
    OnboardingStep.WELCOME
  );
  const [notificationSettings, setNotificationSettings] =
    useState<NotificationSettings>({
      emailReportAssigned: true,
      emailReportStatusChanged: true,
      emailReportComment: false,
      inAppReportAssigned: true,
      inAppReportStatusChanged: true,
      inAppReportComment: true,
      enableDailyDigest: false,
      enableWeeklyDigest: true,
    });
  const [isCreatingOrganization, setIsCreatingOrganization] = useState(false);
  const [redirectChecked, setRedirectChecked] = useState(false);
  const { signOut } = useClerk();
  const [expiredInvites, setExpiredInvites] = useState<string[]>([]);

  // Persona invitada cuyo enlace venció: no debe crear otra organización.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/users/org-status", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d || d.dbHasOrganizations) return;
        const names = (d.expiredInvitations || []).map(
          (i: { organizationName: string }) => i.organizationName
        );
        setExpiredInvites(names);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  const [organizationData, setOrganizationData] = useState<{
    organizationName: string;
    description?: string;
    organizationType: string;
    teamSize: string;
  } | null>(null);

  const computedStepOrder: OnboardingStep[] = stepOrder;

  // Helper: scroll onboarding content to top
  const scrollToTop = () => {
    const container = document.getElementById("onboarding-content");
    if (container) {
      container.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  // Enhanced redirect logic - check if user already has organization
  useEffect(() => {
    if (redirectChecked) return;

    const hasExistingOrganization =
      !!currentOrganization || (organizations && organizations.length > 0);

    console.log("🔍 [ONBOARDING] Checking if user needs onboarding:", {
      hasOrganization: !!currentOrganization,
      hasMemberships: !!(organizations && organizations.length > 0),
      hasExistingOrganization,
    });

    if (hasExistingOrganization) {
      console.log(
        "✅ [ONBOARDING] User already has organization, redirecting to app"
      );

      // Get the organization ID
      const orgId = currentOrganization?.id || organizations?.[0]?.id;

      if (orgId) {
        router.push(`/app`);
      } else {
        router.push("/app");
      }
    }

    setRedirectChecked(true);
  }, [currentOrganization, organizations, router, redirectChecked]);

  // Don't render onboarding if user already has organizations
  if (currentOrganization || (organizations && organizations.length > 0)) {
    return (
      <div className="min-h-screen bg-ev-paper flex items-center justify-center">
        <div className="text-center">
          <div className="w-16 h-16 bg-emerald-600 rounded-full flex items-center justify-center mx-auto mb-4">
            <span className="text-white text-2xl">✓</span>
          </div>
          <h2 className="text-xl font-semibold text-ev-night mb-2">
            ¡Ya tienes una organización!
          </h2>
          <p className="text-slate-500">
            Redirigiendo a tu espacio de trabajo...
          </p>
        </div>
      </div>
    );
  }

  if (expiredInvites.length > 0) {
    return (
      <div className="min-h-screen bg-ev-paper flex items-center justify-center px-6">
        <div className="max-w-md text-center">
          <h2 className="text-xl font-semibold text-ev-night mb-3">
            Tu invitación venció
          </h2>
          <p className="text-slate-600 mb-2">
            Te invitaron a <strong>{expiredInvites.join(", ")}</strong>, pero el
            enlace de la invitación ya no es válido.
          </p>
          <p className="text-slate-600 mb-6">
            Pídele a quien te invitó que la reenvíe, o escríbenos a{" "}
            <a className="underline" href="mailto:info@ethicvoice.co">
              info@ethicvoice.co
            </a>{" "}
            y te damos acceso.
          </p>
          <button
            type="button"
            className="rounded-full border border-ev-line px-5 py-2 text-sm text-ev-night hover:bg-white"
            onClick={() => signOut({ redirectUrl: "/auth/sign-in" })}
          >
            Cerrar sesión
          </button>
        </div>
      </div>
    );
  }

  const goToNextStep = () => {
    const currentIndex = computedStepOrder.indexOf(currentStep);
    if (currentIndex < computedStepOrder.length - 1) {
      setCurrentStep(computedStepOrder[currentIndex + 1]);
      scrollToTop();
    }
  };

  const goToPreviousStep = () => {
    const currentIndex = computedStepOrder.indexOf(currentStep);
    if (currentIndex > 0) {
      setCurrentStep(computedStepOrder[currentIndex - 1]);
      scrollToTop();
    }
  };

  const context: OnboardingContextType = {
    currentStep,
    notificationSettings,
    setCurrentStep: (s) => {
      setCurrentStep(s);
      scrollToTop();
    },
    setNotificationSettings,
    goToNextStep,
    goToPreviousStep,
    isCreatingOrganization,
    setIsCreatingOrganization,
    organizationData,
    setOrganizationData,
    availableSteps: computedStepOrder,
  };

  const renderCurrentStep = () => {
    switch (currentStep) {
      case OnboardingStep.WELCOME:
        return <WelcomeStep context={context} />;
      case OnboardingStep.NOTIFICATIONS:
        return <NotificationStep context={context} />;
      case OnboardingStep.CREATE_ORGANIZATION:
        return <CreateOrganizationStep context={context} />;
      default:
        return <WelcomeStep context={context} />;
    }
  };

  const getProgress = () => {
    const currentIndex = computedStepOrder.indexOf(currentStep);
    return ((currentIndex + 1) / computedStepOrder.length) * 100;
  };

  // Show loading while checking organization status or plan
  // When there is no organization, rely on subscription instead of org plan
  const isPlanContextReady = (currentOrganization as { id?: string } | null)?.id
    ? !planLoading && !!planInfo
    : !subscriptionLoading; // do not require subscription to exist; we can default later

  if (!redirectChecked || !isPlanContextReady) {
    return (
      <div className="min-h-screen bg-ev-paper flex items-center justify-center">
        <div className="text-center">
          <div className="w-8 h-8 border-4 border-lime-500 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
          <p className="text-slate-500">Verificando estado y plan...</p>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 overflow-hidden bg-white"
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 9999,
      }}
    >
      <OnboardingLayout context={context} progress={getProgress()}>
        <AnimatePresence mode="wait">
          <motion.div
            key={currentStep}
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
            transition={{ duration: 0.3 }}
            className="w-full"
          >
            {renderCurrentStep()}
          </motion.div>
        </AnimatePresence>
      </OnboardingLayout>
    </div>
  );
}
