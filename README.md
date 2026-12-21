# Event Collateral

Hosted Next.js tools for the print jobs every event needs.

| Tool | What it makes |
| --- | --- |
| **Events** (`/events`) | Each event's name, number, date, client and venue, with links to the documents made for it. New documents start with those details filled in. Optional: every tool works without one. |
| **Banqueting documents** (`/banqueting`) | Table plans (by table and A–Z by person), place cards, menu card, service plan, table tent cards and a kitchen summary from one guest list (CSV or Excel). |
| **Buffet menus** (`/buffet-menu`) | Display menu, allergen matrix and A6 / A7 buffet labels from one menu with allergens. |
| **Bar menus** (`/bar-menu`) | One-page A4 bar menus from a shared product bank, with price tiers (e.g. student or corporate) and portions per category. |
| **Event signage** (`/signage`) | A venue's full directional sign pack, one-off signs (one or two events), and general signs with symbols and Wi-Fi QR codes. |
| **Digital signage** (`/signage/digital`) | Show signs on TVs, one or several in turn: each screen has a permanent link, and you change its slides from the app. |
| **Floorplans** (`/floorplans`) | Drag-and-drop table layouts with seat counts, guest-list checks and scaled printing. |
| **Logo library** (`/logo-library`) | Venue and client logos shared by every tool. |
| **Settings** (`/settings`) | Menu card contact lines, allergen statement and display menu backgrounds. |

## Events

- Start with the event (name, number, date, client, venue and rooms) and make its documents from its page, or open a saved document and choose **Add to an event**.
- A new floorplan started from an event opens with its rooms drawn and its guest list linked.
- Each event has a running order, team and notes, and prints a **function sheet** that pulls in its guest numbers, dietary needs, menus, venue details and floorplans.
- See [docs/events.md](docs/events.md) for how it works.

## Banqueting documents

- CSV / Excel upload with automatic column mapping (first sheet only for Excel)
- Guest lists with a table column, or with "Table 4" heading rows above each table
- Validation report: missing tables, duplicates, missing choices, skipped and uneven rows
- Dietary requirements kept as written (only obvious spellings such as GF / DF are unified)
- Set menu for 1-1-1 dinners, dish short / long names and menu merge groups
- Last-minute edits: change, add, remove and move guests, with a headcount per table
- Re-upload a revised guest list and review what was added, removed and changed; manual edits are kept
- Menu card: drag dishes into order and add (v) / (ve) / (gf) keys
- A–Z plan by first name or by surname with letter headings
- Live preview beside the settings, with the same layout warnings as an export
- Kitchen summary as a PDF and as a CSV
- Saved projects (whole workspace) and profiles (reusable colours and print settings)
- Export as PDF or PNG, as a ZIP or a single file; layout problems are reported after export

Place cards use the Word-export sheet (595.44×846.24 pt): six guests per page on rows 2/4/6 with logo
backs on rows 1/3/5. The menu card is two A4 landscape sheets for duplex printing.

## Digital signage

- Add a screen for each TV in Signage › Digital signage. Each one gets a permanent link such as
  `/screen/k7m2-x9pq-4trw` (short enough to type with a remote; case and dashes don't matter).
- Open the link once in the TV's browser (or on a streaming stick). Click or press OK for full screen.
- **Add to screen** on the sign pack, single sign and general sign tabs draws the sign as a 16:9 picture
  (up to 4K) and adds it to the chosen screens as a slide, or replaces their slides. Several signs from a
  pack can go at once. Screens can also show an uploaded PNG or JPEG.
- A screen with several slides shows each in turn (10 seconds each by default). **Slides** on a screen
  lets you drag them into order, take any off and change the timing. Slides change on the clock, so TVs
  showing the same slides change together.
- The TV checks for changes every 30 seconds and fades each new picture in: no refresh needed. It
  reloads itself when a new version of the app is deployed. If the
  Wi-Fi drops it keeps showing the last picture. It reports in every 2 minutes, which the management
  page shows as online or offline.
- A screen can be set to turn its picture 90° for a TV hung on its side.
- **New link** replaces a screen's code: the old link stops working at once.

The screen page (`/screen/…`) and the endpoints it polls (`/api/live/…`) don't ask for the app's
sign-in, since TVs can't sign in: the code in the link is what protects them. If the app sits behind
your host's own access protection, allow those two paths through it too.

## Run locally

```bash
npm install
npm run dev
```

Then open [http://localhost:3000](http://localhost:3000). Use `examples/sample-client.csv` for a quick
test import.

Other scripts:

```bash
npm run typecheck
npm run lint
npm run build
```

## Storage

Copy `.env.example` to `.env.local` and fill in the Cloudflare R2 values to store everything in R2
and enable the logo library.

Without R2 the app still works: events, projects, profiles, venue signage profiles, floorplans, buffet menus, the bar product bank and bar menus,
sign templates and settings are saved as JSON under `data/` on the server. Only the logo library needs R2.

## Sign-in

The app has no accounts. To keep a hosted copy private, either put it behind your host's access
protection, or set `APP_USERNAME` and `APP_PASSWORD` (see `.env.example`): every page and API then asks
for that username and password, except digital signage screen links (see above).
