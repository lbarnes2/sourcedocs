# Events

An event is a few shared details, a place, and links to the documents made for it (`types/events.ts`). Only its name is required, and no tool needs one.

## Decisions

- **The event holds the links.** Documents don't know which events they're in; the tools look it up in the list of events. A document can be in several events, a stale tab saving a document can't undo a link, and deleting an event keeps its documents. A linked document that has since been deleted shows as deleted until it's removed from the event.
- **Details are copied, not live.** Starting a document from an event fills in its details once. Changing the event later doesn't change its documents.
- **Two forms of date.** `date` and `endDate` (YYYY-MM-DD) are for sorting; `dateText` is the printed wording, when it isn't just the date written out (`eventDateText`).
- **Event numbers** are free text. One already in use is pointed out, not refused.
- **Signs aren't saved documents**, so an event doesn't link to them: its page opens Event signage filled in, ready to print again.

## Function sheet

The event's running order, team and written sections (room set-up, AV, staffing, catering) are part of the event, edited on its page. **Print function sheet** saves the page first, then makes an A4 PDF (`lib/pdf/functionSheetPdf.ts`) from the event and its linked documents as they're saved now (`lib/events/functionSheet.ts`):

- Banqueting projects: guest and table counts, portions per dish, dietary groups and the guests with requirements, after the project's set menu and dish names are applied.
- Buffet menus with V/VE and allergens; bar menus with prices.
- The venue's address, phone, email, details and notes, and those of the event's rooms.
- Each floorplan's own pages, printed as Floorplans prints them, at the end.

A linked document that's gone is listed under "Not included" rather than stopping the sheet. The team is roles and names only: phone numbers and client contacts wait until the app has user accounts.

## Storage and API

One JSON file per event, in R2 under `events/` or on disk in `data/events/` (`lib/events/store.ts`).

| Route | What it does |
|---|---|
| `GET` / `POST /api/events` | List, add (optionally with links) |
| `GET` / `PATCH` / `DELETE /api/events/[id]` | `PATCH` takes only the details that changed; `null` or `""` clears one |
| `POST` / `DELETE /api/events/[id]/links` | Link or unlink `{ kind, id, name }` |
| `GET /api/events/[id]/function-sheet` | The function sheet PDF |

Rooms keep their ids when venues merge or rooms are combined, so `eventPlace` finds an event's venue and rooms as they are now. Renaming a client logo updates events that use it, and deleting one warns about them.

## Page addresses

- `/<tool>?open=<document id>` opens a saved document. The tools keep it in step with what's open, so reloading returns to it.
- `/<tool>?event=<event id>` starts a new document from an event. It's linked to the event the first time it's saved.
- `/signage?event=<event id>` fills in signs; add `&venue=<pack id>` to choose the pack, or `&tab=single` for a one-off sign.

## Adding a kind of document

1. Add it to `EventDocumentKind`, `eventLinkSchema`, and `DOCUMENT_KINDS` and `fetchDocuments` in `lib/events/client.ts`.
2. In the tool's page, call `useEventLink` with `open` and `start` handlers, call `link.saved(id, name)` after a save and `link.setPending(null)` when another document is opened or started, and show `<EventBar>` under the header.
