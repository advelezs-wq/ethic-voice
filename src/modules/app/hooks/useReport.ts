/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState, useEffect } from "react";
import { useUser } from "@clerk/nextjs";
import { FormSubmission, ReportContent } from "@/types/reports";
import { parseReportContent } from "../utils/reports";
import {
  getReport,
  updateReportPriority,
  updateReportProcessedAt,
  updateReportStatus,
} from "@/actions/reports.actions";
import { unwrap } from "@/lib/actions/action-result";

export function useReport(reportId: number) {
  const { user } = useUser();
  const [report, setReport] = useState<FormSubmission | null>(null);
  const [parsedContent, setParsedContent] = useState<ReportContent | null>(
    null
  );
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const fetchReport = async () => {
      try {
        setIsLoading(true);
        setError(null);
        const reportData = await unwrap(getReport(reportId));
        setReport(reportData);

        const parsed = parseReportContent(reportData.content);
        setParsedContent(parsed);
      } catch (err) {
        const errorMessage =
          err instanceof Error ? err.message : "No se pudo cargar la denuncia";
        setError(errorMessage);
      } finally {
        setIsLoading(false);
      }
    };

    if (reportId) {
      fetchReport();
    }
  }, [reportId]);

  const updateProcessedAt = async () => {
    if (!report || !user) {
      throw new Error("La denuncia aún no termina de cargar. Intenta de nuevo.");
    }

    const currentDate = new Date();

    try {
      await unwrap(updateReportProcessedAt(reportId, currentDate));
      setReport((prev) =>
        prev ? { ...prev, processedAt: currentDate.toISOString() } : null
      );
    } catch (err) {
      const errorMessage =
        err instanceof Error ? err.message : "No se pudo actualizar la fecha de procesamiento";
      setError(errorMessage);
      throw err; // Re-throw to be caught by the component
    }
  };

  const updateStatus = async (newStatus: string) => {
    if (!report || !user) {
      throw new Error("La denuncia aún no termina de cargar. Intenta de nuevo.");
    }

    try {
      await unwrap(updateReportStatus(reportId, newStatus as any));
      setReport((prev) =>
        prev ? { ...prev, status: newStatus as any } : null
      );
    } catch (err) {
      const errorMessage =
        err instanceof Error ? err.message : "No se pudo cambiar el estado";
      setError(errorMessage);
      throw err; // Re-throw to be caught by the component
    }
  };

  const updatePriority = async (newPriority: string) => {
    if (!report || !user) {
      throw new Error("La denuncia aún no termina de cargar. Intenta de nuevo.");
    }

    try {
      await unwrap(updateReportPriority(reportId, newPriority));
      setReport((prev) =>
        prev ? { ...prev, priority: newPriority as any } : null
      );
    } catch (err) {
      const errorMessage =
        err instanceof Error ? err.message : "No se pudo cambiar la prioridad";
      setError(errorMessage);
      throw err; // Re-throw to be caught by the component
    }
  };

  return {
    report,
    parsedContent,
    isLoading,
    error,
    updateStatus,
    updateProcessedAt,
    updatePriority,
  };
}
