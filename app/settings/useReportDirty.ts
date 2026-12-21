import { useEffect } from "react";

export type ReportDirty = (section: string, dirty: boolean) => void;

/** Tells the Settings page whether a section has unsaved changes, so leaving can ask first. */
export function useReportDirty(section: string, dirty: boolean, report: ReportDirty) {
  useEffect(() => {
    report(section, dirty);
    return () => report(section, false);
  }, [section, dirty, report]);
}
