# Venues

Venues are shared by every tool. A venue has rooms; both carry details that aren't any one tool's, and each tool keeps its own data about a venue or room in a named section of its own.

## Data model (`types/venues.ts`)

```
Venue
  id, name, logoKey, address, phone, email, website, notes
  fields: { id, label, value }[]          custom details, e.g. "Fire alarm test" → "Tuesdays, 11am"
  rooms: VenueRoom[]
    id, name, notes, fields
    floorplan?    Floorplans tool: the room's template (walls, doors, fixtures, version)
  signage?        Signage tool: the venue's sign pack
```

Nothing is required apart from names. Custom fields are free label/value pairs; the Venues page suggests labels already used on other venues, then a short built-in list (`lib/venues/client.ts`).

## Storage

`lib/venues/store.ts`: one JSON file per venue, in R2 under `venues/<id>.json` or on disk in `data/venues/`. New venues get a UUID; venues that came from signage profiles keep their old id.

The first time venues are read, the older stores are brought in once (`lib/venues/migrate.ts`): signage profiles (`signage/venues/`) become venues with a sign pack, and floorplan venues (`floorplan-venues/`) become venues whose rooms carry their templates. A signage profile and a floorplan venue with the same name become one venue. The old files are left where they are, and `venues/__migrated.json` records that the move happened.

## Who saves what

| What | Route | Changes |
|---|---|---|
| Venue and room details | `PATCH /api/venues/[id]` | name, logo, contact details, notes, custom fields, rooms (add, rename, remove, order). Tool sections are kept as stored. |
| Sign pack | `PUT` / `DELETE /api/signage/venues/[id]` | `venue.signage` only |
| A room's floor plan | `PUT /api/floorplans/venues/[id]/rooms` | `room.floorplan` (plus the room's name and notes), with versioning |

Each route reads the stored venue, changes its own part and writes it back (`updateVenue`), so one tool never overwrites another's section with a stale copy.

## Adding a tool that uses venues

1. Read venues with `listVenues` / `getVenue` (server) or `fetchVenues` / `fetchVenue` (browser).
2. If the tool keeps its own data per venue or room, add an optional section to `Venue` or `VenueRoom` in `types/venues.ts`, normalise it in `normalizeVenue`, and save it through the tool's own API route with `updateVenue`.
3. Show it on the venue page (`app/venues/[venueId]/page.tsx`) as its own card, as the sign pack and floor plans are.
