"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Section } from "@/app/components/ui";
import { readResponseError } from "@/lib/http/readError";
import type { ActivityEntry } from "@/lib/audit/activity";

const RANGES = [
  { days: 1, label: "Today" },
  { days: 7, label: "Last 7 days" },
  { days: 30, label: "Last 30 days" },
  { days: 90, label: "Last 90 days" }
];

const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Admins only: who did what, newest first. Entries are kept for 90 days. */
export function ActivitySection({ onError }: { onError: (message: string) => void }) {
  const [days, setDays] = useState(7);
  const [person, setPerson] = useState("");
  const [data, setData] = useState<{ entries: ActivityEntry[]; truncated: boolean } | null>(null);

  const load = useCallback(async (range: number) => {
    setData(null);
    const res = await fetch(`/api/activity?days=${range}`);
    if (!res.ok) throw new Error(await readResponseError(res, "Could not load activity."));
    setData((await res.json()) as { entries: ActivityEntry[]; truncated: boolean });
  }, []);

  useEffect(() => {
    load(days).catch((e: unknown) => onError(e instanceof Error ? e.message : "Could not load activity."));
  }, [days, load, onError]);

  const people = useMemo(() => [...new Set((data?.entries ?? []).map((e) => e.who))].sort(), [data]);
  const shown = (data?.entries ?? []).filter((e) => !person || e.who === person);

  return (
    <Section
      title="Activity"
      description="Sign-ins, changes, prints and opened guest lists, newest first. Kept for 90 days."
    >
      <div className="stack">
        <div className="row">
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
            {RANGES.map((r) => (
              <option key={r.days} value={r.days}>
                {r.label}
              </option>
            ))}
          </select>
          <select value={person} onChange={(e) => setPerson(e.target.value)} aria-label="Person">
            <option value="">Everyone</option>
            {people.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
        {data === null ? (
          <p className="text-muted">Loading activity…</p>
        ) : shown.length === 0 ? (
          <p className="text-muted">Nothing in this period.</p>
        ) : (
          <div className="users-table activity-table">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Who</th>
                  <th>What</th>
                  <th>From</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((e, i) => (
                  <tr key={`${e.at}-${i}`}>
                    <td className="text-sm">{when.format(new Date(e.at))}</td>
                    <td>{e.who}</td>
                    <td>
                      {e.action}
                      {e.outcome === "denied" ? <span className="badge badge--danger activity-denied">Refused</span> : null}
                      {e.outcome === "failed" ? <span className="badge badge--warning activity-denied">Didn&apos;t work</span> : null}
                    </td>
                    <td className="text-muted text-sm">{e.address}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data?.truncated ? <p className="text-muted text-sm">Showing the latest 1,000 entries. Pick a shorter period to see the rest.</p> : null}
      </div>
    </Section>
  );
}
