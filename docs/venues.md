# Venues

Venues are shared by every tool. A venue has rooms; both carry details that aren't any one tool's, and each tool keeps its own data about a venue or room in a named section of its own.

## Data model (`types/venues.ts`)

```
Venue
  id, name, logoKey, address, phone, email, notes
  fields: { id, label, value }[]          custom details, e.g. "Fire alarm test" → "Tuesdays, 11am"
  photos?: { id, key, caption, width, height, annotations? }[]
  rooms: VenueRoom[]
    id, name, notes, fields, photos?
    floorplan?    Floorplans tool: the room's template (walls, doors, fixtures, version)
    signage?      Signage tool: signs to this room; its room line prints the room's name unless set
  signage?        Signage tool: the venue's own sign pack (for venues signed as a whole)
```

Nothing is required apart from names. Custom fields are free label/value pairs. The Venues page suggests labels from the lists in Settings › Suggested details first, in their order, then labels already used on other venues (most used first). They're only suggestions: each venue and room keeps its own copy of a label, so changing or removing one in Settings never changes a venue. A list never changed (stored as null) uses the built-in one (`lib/venues/fieldLabels.ts`).

## Storage

`lib/venues/store.ts`: one JSON file per venue, in R2 under `venues/<id>.json` or on disk in `data/venues/`. New venues get a UUID; venues that came from signage profiles keep their old id.

The first time venues are read, the older stores are brought in once (`lib/venues/migrate.ts`): signage profiles (`signage/venues/`) become venues with a sign pack, and floorplan venues (`floorplan-venues/`) become venues whose rooms carry their templates. A signage profile and a floorplan venue with the same name become one venue. The old files are left where they are, and `venues/__migrated.json` records that the move happened.

## Photos

Venues and rooms can each have photos, with captions. The page stops adding at 24 and 12, but merged rooms and venues can hold more and still save. The browser shrinks a photo to 1280 px on its longest side as a JPEG before uploading it (`lib/venues/photoFile.ts`): sharp enough for the summary print-out, around 150–300 KB each. `POST /api/venue-photos` stores it (R2 under `venue-photos/`, or `data/venue-photos/` on disk) and returns its key; the venue or room keeps the key when the venue is saved. Saving a venue deletes photos it no longer refers to (a duplicated room shares its original's photos, so they're only deleted once nothing in the venue uses them), and deleting a venue deletes its photos. Merges and combines carry photos across with the notes and details; if two rooms share a photo but marked it up differently, both copies are kept.

### Annotations

Opening a photo lets you draw on it (`app/venues/PhotoAnnotator.tsx`): freehand, circles, boxes, lines, arrows, labels and symbols, in red, black, yellow or a colour of your own. The marks are kept as `annotations` on the photo, in the photo's own pixels, so they stay editable and the image is never changed. A duplicated room gets its own copy of them.

- `lib/venues/annotations.ts` turns each mark into simple shapes, which the page draws as SVG (`AnnotationLayer.tsx`) and the summary draws in the PDF (`lib/pdf/photoAnnotationsDraw.ts`). Change how a mark looks there and both follow.
- Symbols are in `lib/venues/annotationSymbols.ts`. Don't rename or remove an id: photos already using it would lose that mark.
- Photos print 30–36 mm tall however much is drawn on them, on purpose: a summary shouldn't become pages of photos. Marks are big by default instead, and labels and symbols have a smallest size.
- Changes go to the page as they're made, so its unsaved-changes warnings cover them. **Done** saves the whole venue; **Cancel** puts the photo back.
- The eraser takes away whole marks, not parts of them. One swipe undoes in one go.
- Once an Apple Pencil touches the photo, fingers only move and zoom, so a palm leaves no marks. **Draw with finger** turns that off.

## Venue summary

**Print summary** on the venue page downloads an A4 PDF for a duty manager (`POST /api/venues/[id]/summary` with `{ roomIds, photos, plans, map }`, drawn by `lib/pdf/venueSummaryPdf.ts`). It prints the venue as saved (the dialog saves first). The venue's name, address, phone and email are in the header band; its details in a two-column table, notes in a tinted box, then the venue map (each floor one of the picked rooms is on, with every room on it; when only some of a floor's rooms are printed, those are shaded; floors sit two to a row when they keep most of their size), then photos in justified rows. Each room picked gets a card: floor and size in its header, details and notes beside its floor plan (drawn by the floor plan printer, cropped to the room), photos underneath. Rooms with little recorded (four details or fewer, short notes, no photos) print as tiles, three to a row. Cards run onto the next page with a "continued" header; short ones are kept whole.

## Who saves what

| What | Route | Changes |
|---|---|---|
| Venue and room details | `PATCH /api/venues/[id]` | name, logo, contact details, notes, custom fields, photos, rooms (add, rename, remove, order). Tool sections are kept as stored. |
| Sign pack | `PUT` / `DELETE /api/signage/venues/[id]` (add `?room=<roomId>` for a room's pack) | `venue.signage`, or that room's `signage` |
| Merge another venue in | `POST /api/venues/[id]/merge` | moves the other venue's rooms (with their sections) in, fills details this venue lacks, combines notes and custom fields, puts the other venue's own sign pack where asked, then deletes the other venue |
| A room's floor plan | `PUT /api/floorplans/venues/[id]/rooms` | `room.floorplan` (plus the room's name and notes), with versioning |

With `as: "room"` the other venue becomes **one of this venue's rooms** instead (`room: "new"` or `{ roomId }` to fold it into an existing room): its notes and custom fields go onto the room, its address, phone and email become custom fields, and its venue sign pack becomes the room's pack (`keepRoomPack` keeps the existing room's own pack instead). A single room of its own is folded into the same room unless both would bring a floor plan or a sign pack; otherwise its rooms join as rooms named "<venue> – <room>". Its logo isn't kept. See `mergeVenueAsRoom` in `lib/venues/merge.ts`.

Rooms keep their ids when venues merge, and plans look a room's template up by its id if its venue has gone (`findRoomSource`), so plans made from a merged venue's rooms still offer their updates.

The venue page also sends its details as it loaded them (`base`), and only what differs is saved (`lib/venues/mergeEdits.ts`): a venue left open on an iPad doesn't undo what was saved from a laptop since, or delete its photos. If the same thing was changed in both places, the last save wins.

Each route reads the stored venue, changes its own part and writes it back (`updateVenue`), so one tool never overwrites another's section with a stale copy.

## Adding a tool that uses venues

1. Read venues with `listVenues` / `getVenue` (server) or `fetchVenues` / `fetchVenue` (browser).
2. If the tool keeps its own data per venue or room, add an optional section to `Venue` or `VenueRoom` in `types/venues.ts`, normalise it in `normalizeVenue`, and save it through the tool's own API route with `updateVenue`.
3. Show it on the venue page (`app/venues/[venueId]/page.tsx`) as its own card, as the sign pack and floor plans are.
