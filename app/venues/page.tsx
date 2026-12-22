"use client";

import { EditOnly } from "@/app/components/CurrentUser";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Building2, LayoutGrid, MapPin, Plus, Signpost } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Callout, Field, Modal, PageHeader, Section, Toasts } from "@/app/components/ui";
import { createVenue, fetchVenues } from "@/lib/venues/client";
import type { Venue } from "@/types";

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Every venue, with what each tool has saved for it. */
export default function VenuesPage() {
  const router = useRouter();
  const [venues, setVenues] = useState<Venue[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [naming, setNaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchVenues()
      .then(setVenues)
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : "Could not load venues.");
        setVenues([]);
      });
  }, []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!venues || !q) return venues;
    return venues.filter((v) =>
      [v.name, v.address ?? "", ...v.rooms.map((r) => r.name)].some((s) => s.toLowerCase().includes(q))
    );
  }, [venues, query]);

  async function add() {
    const name = naming?.trim();
    if (!name) return;
    setBusy(true);
    try {
      const venue = await createVenue(name);
      router.push(`/venues/${encodeURIComponent(venue.id)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the venue.");
      setBusy(false);
    }
  }

  return (
    <main className="page page--wide">
      <PageHeader
        title="Venues"
        description="The places you work: address, contacts and notes, with each venue's rooms, sign pack and floor plans in one place."
        actions={
          <EditOnly>
            <button type="button" className="btn-primary" onClick={() => setNaming("")}>
              <Plus size={15} aria-hidden /> New venue
            </button>
          </EditOnly>
        }
      />

      {venues == null ? (
        <p className="text-muted">Loading…</p>
      ) : venues.length === 0 ? (
        <Section>
          <div className="empty-state">
            <span className="empty-state-icon">
              <Building2 size={20} aria-hidden />
            </span>
            <div>
              <strong>No venues yet</strong>
              <div>Add a venue once, then use it for sign packs and floor plans. Every detail is optional apart from its name.</div>
            </div>
            <EditOnly>
              <button type="button" className="btn-primary" onClick={() => setNaming("")}>
                <Plus size={16} aria-hidden /> New venue
              </button>
            </EditOnly>
          </div>
        </Section>
      ) : (
        <div className="stack">
          {venues.length > 6 ? (
            <input
              type="search"
              className="venue-search"
              placeholder="Find a venue or room"
              aria-label="Find a venue or room"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          ) : null}
          <ul className="room-grid venue-grid">
            {(shown ?? []).map((venue) => {
              const plans = venue.rooms.filter((r) => r.floorplan).length;
              const packs = venue.rooms.filter((r) => r.signage).length + (venue.signage ? 1 : 0);
              const firstLine = venue.address?.split("\n")[0];
              return (
                <li key={venue.id} className="room-card">
                  <Link href={`/venues/${encodeURIComponent(venue.id)}`} className="room-card-main venue-card-main">
                    <span className="room-card-text">
                      <strong>{venue.name}</strong>
                      {firstLine ? (
                        <span className="field-hint venue-card-line">
                          <MapPin size={12} aria-hidden /> {firstLine}
                        </span>
                      ) : null}
                      <span className="field-hint">{venue.rooms.length ? plural(venue.rooms.length, "room") : "No rooms yet"}</span>
                      <span className="venue-card-tags">
                        {packs ? (
                          <span className="badge">
                            <Signpost size={11} aria-hidden /> {plural(packs, "sign pack")}
                          </span>
                        ) : null}
                        {plans ? (
                          <span className="badge">
                            <LayoutGrid size={11} aria-hidden /> {plural(plans, "floor plan")}
                          </span>
                        ) : null}
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {shown && !shown.length ? <p className="text-muted">No venue or room matches “{query.trim()}”.</p> : null}
        </div>
      )}

      {naming != null ? (
        <Modal
          title="New venue"
          size="sm"
          onClose={() => setNaming(null)}
          footer={
            <>
              <button type="button" onClick={() => setNaming(null)}>
                Cancel
              </button>
              <button type="button" className="btn-primary" disabled={busy || !naming.trim()} onClick={() => void add()}>
                Add venue
              </button>
            </>
          }
        >
          <Field label="Venue name">
            <input
              autoFocus
              value={naming}
              placeholder="e.g. Hartwell House"
              onChange={(e) => setNaming(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void add();
              }}
            />
          </Field>
        </Modal>
      ) : null}

      <Toasts>
        {error ? (
          <Callout tone="error" onDismiss={() => setError("")}>
            {error}
          </Callout>
        ) : null}
      </Toasts>
    </main>
  );
}
