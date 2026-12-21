# Events

An event is a few shared details, a place, and links to the documents made for it (`types/events.ts`). Only its name is required, and no tool needs one.

## Decisions

- **The event holds the links.** Documents don't know which events they're in; the tools look it up in the list of events. A document can be in several events, a stale tab saving a document can't undo a link, and deleting an event keeps its documents. A linked document that has since been deleted shows as deleted until it's removed from the event.
- **Details are copied, not live.** Starting a document from an event fills in its details once. Changing the event later doesn't change its documents.
- **Two forms of date.** `date` and `endDate` (YYYY-MM-DD) are for sorting; `dateText` is the printed wording, when it isn't just the date written out (`eventDateText`).
- **Event numbers** are free text. One already in use is pointed out, not refused.
- **Signs aren't saved documents**, so an event doesn't link to them: its page opens Event signage filled in, ready to print again.

## Storage and API

One JSON file per event, in R2 under `events/` or on disk in `data/events/` (`lib/events/store.ts`).

| Route | What it does |
|---|---|
| `GET` / `POST /api/events` | List, add (optionally with links) |
| `GET` / `PATCH` / `DELETE /api/events/[id]` | `PATCH` takes only the details that changed; `null` or `""` clears one |
| `POST` / `DELETE /api/events/[id]/links` | Link or unlink `{ kind, id, name }` |

Rooms keep their ids when venues merge or rooms are combined, so `eventPlace` finds an event's venue and rooms as they are now. Renaming a client logo updates events that use it, and deleting one warns about them.

## Page addresses

- `/<tool>?open=<document id>` opens a saved document. The tools keep it in step with what's open, so reloading returns to it.
- `/<tool>?event=<event id>` starts a new document from an event. It's linked to the event the first time it's saved.
- `/signage?event=<event id>` fills in signs; add `&venue=<pack id>` to choose the pack, or `&tab=single` for a one-off sign.

## Adding a kind of document

1. Add it to `EventDocumentKind`, `eventLinkSchema`, and `DOCUMENT_KINDS` and `fetchDocuments` in `lib/events/client.ts`.
2. In the tool's page, call `useEventLink` with `open` and `start` handlers, call `link.saved(id, name)` after a save and `link.setPending(null)` when another document is opened or started, and show `<EventBar>` under the header.
