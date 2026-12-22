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

Every page and API route needs a signed-in account, except the sign-in and setup pages and digital signage
screen links (see above), which TVs open without signing in. Accounts live in R2 at `auth/users.json`
(or `data/users.json` when R2 is not configured), with passwords hashed using scrypt. Each account
belongs to an organisation; there is only one for now.

Roles:

- **Viewer**: view everything, open saved items and print PDFs
- **Editor**: everything a viewer can do, plus save, change and delete events, venues, documents, logos, screens and templates
- **Admin**: everything, including Settings and managing accounts

Setup:

1. Set `AUTH_SECRET` (at least 32 random characters, e.g. `openssl rand -base64 48`) in `.env.local` and in the Vercel project settings. Changing it signs everyone out.
2. Create the first admin from your machine:

   ```bash
   npm run create-admin -- you@example.com "Your Name"
   ```

   Running it again for an existing email resets that account's password and makes it an admin, which is the way back in if every admin is locked out. With R2 configured in `.env.local`, this writes to the same bucket the live site uses.

   To choose the password in a browser instead (on a phone, say), add `--link` and the site's address. It prints a link to `/setup` that works once, for that account only, within 30 minutes; making another replaces it. Anyone who has the link can become that admin, so keep it private:

   ```bash
   npm run create-admin -- you@example.com "Your Name" --link https://your-site.example
   ```

Admins add and manage everyone else under **Settings → Users**. A new account, or a password reset, gets a temporary password that's shown once; the user must replace it when they first sign in. Admins can change roles, deactivate, reactivate or delete accounts, but not their own, and there is always at least one active admin. Anyone can change their own password from their name in the sidebar.

Sessions end 12 hours after they were last used, and 7 days after signing in at the latest. If one ends while someone is working, the page keeps their unsaved changes and offers sign-in in a new tab. Five wrong passwords within 15 minutes lock an account until 15 minutes after the first of them (a password reset clears it; wrong guesses on the change-password form count too), and twenty failed sign-ins from one network address in 15 minutes block that address for the rest of the 15 minutes, whichever accounts were tried. The sign-in page gives the same answer for a locked account, a wrong password and an unknown email. Addresses are stored only as a keyed hash. The address comes from `x-real-ip` / `x-forwarded-for`, which Vercel sets itself; on another host, make sure the proxy overwrites them. Every request checks the live account, so a role change or deactivation takes effect within about 30 seconds.

Changing your password, an admin resetting it, or deactivating an account signs that account out on every device. Anyone can also choose **Sign out of other devices** on their account page.

Viewers see a "View only" note at the top of each tool. Save, delete, upload, template and screen buttons are hidden, and forms are locked. Saved buffet and bar menus open as saved, so viewers print them unchanged. Viewers can still make one-off documents and print them: banqueting documents from a guest list, signs, and floorplans (nothing they make is saved). The server checks the role on every change, so hiding buttons is only for clarity.

Saved documents, events and venues record who last saved them. The Open lists and the event and venue pages show it as "Saved … by Name". Anything saved before accounts existed shows the time only.

Admins can see an activity log under **Settings → Activity**: sign-ins (and failed ones), every change, prints (function sheets included), and opened guest lists, with who, when, from which address, and whether it was refused or didn't work. A route is logged by wrapping its handler in `logged()` from `lib/audit/logged.ts`: do that for any new one that changes something, prints or opens personal data. Entries are kept for 90 days, in R2 under `audit/` (or `data/audit/`).

Every page is sent with security headers (a content security policy that only allows this site, no framing by other sites, HSTS in production); they're set in `next.config.ts`. Role rules are in `lib/auth/permissions.ts`: a new API route is editor-only for changes unless listed there.
