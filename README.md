# SLPL Power — company website

[![Checks](https://github.com/Parakh20/SLPLpower/actions/workflows/checks.yml/badge.svg)](https://github.com/Parakh20/SLPLpower/actions/workflows/checks.yml)

**Client project.** Built for SLPL Power, live at https://www.slplpower.com.

Marketing site for SLPL (Storeleaf Private Limited, Vadodara), covering its
testing & commissioning, O&M and power system studies work for EHV
substations and transmission lines. Eight content pages plus a 404 page,
hand-written HTML/CSS/JS generated from a single Python script, with two
small Vercel serverless functions behind the contact and careers forms.

> Site content and branding belong to SLPL Power. Code shown with permission as portfolio work.

## At a glance

- **Front end:** static HTML, two shared stylesheets (`assets/css/`), one
  vanilla JS file (`assets/js/base.js`). No framework, no bundler.
- **Templating:** `build.py` (Python 3, standard library only) holds the nav,
  footer, case studies and evidence tables, and writes every page plus
  `sitemap.xml`, `robots.txt` and `404.html`, so pages can't drift apart.
- **Forms:** `api/enquiry.js` and `api/apply.js` are Vercel functions that
  validate input and send mail through Resend's REST API (no npm
  dependencies). The careers form accepts a CV attachment.
- **Employee tools:** `/employees`, a login-protected kits register backed by
  Postgres. See "Employee tools" below.
- **Tests:** Node's built-in test runner. `fetch` is stubbed so Resend is never
  called, and the employee tools run against an in-memory Postgres.
- **CI:** GitHub Actions runs an offline link check over every page
  (lychee: relative links, assets and `#fragments`) and the form handler tests.
- **Hosting:** Vercel (static files served from the repo root, `/api/*` as
  functions). The `RESEND_API_KEY` lives in Vercel project settings, never
  in this repo.

## Preview locally

Pages and assets only (the forms need the Vercel runtime and a Resend key):

    python3 -m http.server 8000
    # open http://localhost:8000

Run the API tests (Node 22+):

    npm ci
    npm test

Run the site with the employee tools and a throwaway in-memory database:

    npm run dev
    # open http://localhost:3000/employees, setup code: local-setup-code

Regenerate pages after editing `build.py`:

    python3 build.py

---

# Maintainer notes

The rest of this file is the hand-off documentation for whoever edits the
site. Eight pages, shared stylesheet, no build step required to deploy.

## Favicons

Generated from `V4_LOGO_TRANSPARENT.png` by a one-off script, not by
build.py — they only need regenerating if the mark itself changes.

The tab icons are a navy rounded tile with the mark reversed out in white,
rather than the bare mark on transparent. The mark's bars are thin: at
16px, navy-on-transparent all but disappears against dark browser chrome.
The filled tile reads at every size on any background.

iOS and Android icons are flat navy with no transparency (iOS ignores it),
and the maskable icon keeps the mark inside a 40% safe zone so circular
launcher crops don't clip it.

`site.webmanifest` uses absolute paths (`/assets/icons/...`), so it assumes
the site sits at the domain root. If you deploy into a subfolder, edit
those paths.

## Before you deploy — one edit

`SITE` at the top of `build.py` sets the canonical URLs, the Open Graph
image path and the sitemap. It is currently:

    SITE = 'https://www.slplpower.com'

If the live site ends up on a different host or without the `www`, change
it there and re-run `python3 build.py`. Canonical tags pointing at the
wrong hostname will quietly hurt search ranking.

Point your 404 handler at `404.html`. On Apache:

    ErrorDocument 404 /404.html

## Deploying

Upload the whole folder to your web root. `index.html` is the home page.
The public pages need no PHP, database or plugin. The employee tools need
Vercel and Postgres (next section).

### Employee tools

`/employees` is a static page (`employees/`, `assets/js/employees/`,
`assets/css/employees.css`) that calls `api/session.js`, `api/users.js`,
`api/kits.js`, `api/passes.js` and `api/photos.js`. Set these in the Vercel
project settings:

    DATABASE_URL   added automatically when you connect a Neon database
    SETUP_CODE     a random secret, 12+ characters, used once
    BLOB_READ_WRITE_TOKEN
                   added automatically when you connect a private Blob store

After deploying, open `/employees`, enter the setup code and create the first
admin login. Then remove `SETUP_CODE`. Tables are created on first use.

| Role     | Can do                                                    |
| -------- | --------------------------------------------------------- |
| Employee | Look up and print gate passes, view kits and history,     |
|          | see the employee list, confirm a transfer arrived         |
| Store    | Also issue, transfer, receive and extend passes, add and  |
|          | edit kits, withdraw a pass that waits for approval        |
| Admin    | Also cancel passes, change settings, delete kits, and     |
|          | manage logins, download backups, set the reminder email   |

**Approval.** A new gate pass or transfer waits for approval, holds its kits, and
cannot be printed until it is approved. An admin ticks "Can approve gate passes"
for any login, whatever its role; one approval is enough. Admins can always
approve. An old paper pass entered by an approver is approved at once. An admin can switch approval off
under Gate passes > Settings.

**Site transfers.** "New site transfer" moves kits that are already out straight to
another site on a pass of their own. They stay on their old pass until the
transfer is approved. Anyone signed in can then confirm that they arrived.

**Photos.** Kits, gate passes, transfers, arrivals and returns take photos. In the
Vercel project open Storage, create a Blob store with **private** access and
connect it. Until then photos are off and nothing asks for them. Once connected
they are compulsory, except when editing a kit, unless an admin changes that in
Settings. The browser shrinks each photo and drops its location data first.

Issuing a gate pass marks its kits as out and records who has them. Receiving
or cancelling puts them back in stock. Passes print on A4 or 80 mm receipt
paper from `employees/print.html`. Numbers restart at 1 each April; an admin
can change the next number under Gate passes > Settings.

**Backup.** An admin downloads everything except passwords and photo files as one JSON file from
"Backup and reminders". To restore it into an empty database, all or nothing:

    DATABASE_URL=... npm run restore -- slpl-backup-2026-12-23.json

Then set `SETUP_CODE` again and re-create the logins.

**Weekly reminder.** `api/weekly-reminder.js` runs every Monday from about 9 am
India time (`schedules` in `vercel.json`). It emails calibration that is overdue
or due within 30 days, and late gate passes, to the address an admin saved. It
uses `RESEND_API_KEY`, like the website forms.

This repository is public. Never commit employee names, serial numbers or the
setup code.

To add a tool, write a `show` function like the one in `kits.js`, list it in
`TOOLS` in `app.js`, and guard its endpoint with `route()` roles.

### Replacing WordPress

If you keep WordPress on the domain, this replaces it — set up 301 redirects
from the old URLs (`/services/`, `/about-us/`, `/service/*`, `/portfolio/*`)
or anything indexed by Google will 404.

## Files

    index.html                          Home
    about.html                          About, history, vision & mission, team
    services.html                       Services hub
    service-testing-commissioning.html  T&C detail
    service-om.html                     O&M detail
    service-power-system-studies.html   Studies detail
    case-studies.html                   Case studies
    careers.html                        Careers
    contact.html                        Contact & offices
    assets/css/base.css                 Layout, glass system, responsive tiers
    assets/css/pages.css                Multi-page components
    assets/js/base.js                   Nav, reveals, dropdown, enquiry form
    assets/img/                         Logo and ISO badges
    404.html                            Not-found page
    sitemap.xml                         Generated — do not edit by hand
    robots.txt                          Generated — do not edit by hand
    assets/img/og-card.png              Social share card (1200x630)
    favicon.ico                         Multi-res tab icon (16/32/48)
    assets/icons/                       PNG favicons, apple-touch, PWA icons
    site.webmanifest                    PWA manifest
    build.py                            Regenerates everything (see below)

## Editing

Nav, footer and repeated sections live in `build.py` so the eight pages
can't drift apart. Change them there and run:

    python3 build.py

Editing an `.html` file directly works too, but the next `build.py` run
overwrites it. For one-off copy edits that's fine; for anything shared,
edit `build.py`.

## Before launch — placeholders

Search the folder for `class="todo"`. Every match is a figure or fact that
needs confirming, and each renders as a loud amber dashed chip so it can't
ship unnoticed. Currently:

  - About / timeline: three years (T&C added, ISO certified, first
    international assignment)
  - Contact: registered office address (delete the card if it's the
    same as the corporate office)

The home metrics band shows two figures only (founded, highest class
commissioned). The km and countries tiles were removed rather than left
as placeholders.

Delete the `<span class="todo">…</span>` wrapper once the real value is in.

## Case studies

The `CASES` table in `build.py` holds three studies. Each has a Situation
(drawn from the company profile), a "What we did", a "Result" and three
outcome tiles. The last three were supplied by SLPL from the job files.

Any change to those figures has to come from the job file, not from a
copywriter. The outcome tiles take only numbers a client could confirm.

If a study can't be filled with real figures, delete it rather than
soften it. Two solid studies beat three vague ones.

## Evidence sections

Three tables in `build.py` drive the material that makes the site
checkable rather than promotional:

  EQUIPMENT   Test instrument inventory -> services.html
  MANPOWER    Engineers by discipline   -> services.html
  DOCUMENTS   Downloadable PDFs         -> contact.html

For DOCUMENTS, drop the PDF into `assets/docs/` using the filename in the
table. A missing file renders as a dashed card naming the file it wants,
and file size is read off disk automatically once it's there.

For EQUIPMENT: list only instruments SLPL actually owns. The entire value
of that table is that it can be verified — an instrument that gets hired
in for a job does not belong on it.

## Gallery (currently off)

Built and working, but disabled. Set `GALLERY_ENABLED = True` in
`build.py` and re-add the nav entry to restore it. Photos go in
`assets/img/gallery/`; read the README.txt there first — it covers PPE,
client-confidential detail and consent.

## Forms

Both forms post JSON to a Vercel function, which sends the mail through
Resend. Nothing depends on the visitor having a mail client.

    api/enquiry.js   Contact page  -> info@slplpower.com
                     ("Careers" chosen as the service -> hr@slplpower.com)
    api/apply.js     Careers page  -> hr@slplpower.com, CV attached
    api/_lib/mail.js Shared validation, rendering and Resend call

The careers form takes a CV as PDF, DOC or DOCX up to 3 MB. That ceiling is
set by Vercel, which refuses request bodies over 4.5 MB; the CV travels as
base64, which adds a third. The server
checks the file's leading bytes against its extension, so a renamed file of
another type is refused.

Environment variables (Vercel project settings):

    RESEND_API_KEY   required
    ENQUIRY_TO       optional, default info@slplpower.com
    CAREERS_TO       optional, default hr@slplpower.com
    MAIL_FROM        optional, default "SLPL Website <website@send.slplpower.com>"

Tests for both handlers, no dependencies:

    node --test 'tests/*.test.js'
