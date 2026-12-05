# My Attendance — Offline-First Attendance PWA

A mobile-first, offline-first student attendance tracker. Vanilla JS, no
build step. The app shell and data work offline; screenshot OCR loads
Tesseract.js from a CDN when first used and therefore needs a network
connection unless the browser has already cached it.

## Run it locally

Any static file server works (service workers require `http://`, not `file://`):

```bash
cd attendance-app
python3 -m http.server 8080
# open http://localhost:8080 on your phone or desktop Chrome
```

On Android Chrome: open the URL → menu → **Add to Home screen**. After the
first load it works with the phone in airplane mode.

## Architecture

```
UI (ui.js)  →  App state/actions (app.js)  →  AttendanceEngine (engine.js, pure math)
                        ↓
                  AttendanceDB (db.js, IndexedDB)
```

- **engine.js** — pure functions, zero dependencies. `calculateAttendance`,
  `calculateClassesCanSkip`, `calculateClassesNeeded`,
  `calculateProjectedAttendance`, `getSeverity`, `getMonthlyStatistics`, etc.
  Every formula is commented with its derivation. Safe to unit-test with
  plain Node (`require('./js/engine.js')`).
- **db.js** — the only file that touches IndexedDB. Stores: `subjects`,
  `attendance`, `holidays`, `timetable`, `exams`, `settings`. A compound unique index
  on `(subjectId, date, classTime)` makes duplicate attendance for the same
  class impossible at the storage layer.
- **app.js** — date utilities (device-local clock only, never hardcoded) and
  the state/action layer that wires the DB to the engine (e.g.
  `subjectStats()`, `markAttendance()`, `undoLastAction()`).
- **ui.js** — all rendering: dashboard, calendar, statistics, subjects,
  settings, modals, toasts. No IndexedDB calls here.
- **service-worker.js** — cache-first app shell so the app opens with zero
  network after first load. Attendance data itself lives in IndexedDB, not
  the cache, so it survives a cache purge/update.

## Attendance math

```
Attendance % = (Present + OD) / (Present + Absent + OD) × 100
```

Holidays and Cancelled classes never enter the conducted-classes count. OD
counts as Present by default; toggle it in Settings. All internal math uses
full floating-point precision — only the last render step rounds to 1–2
decimals.

## Data model (IndexedDB)

- `subjects`: id, name, code, teacher, classesPerWeek, targetPercentage,
  color, startDate, endDate
- `attendance`: id, subjectId, date, classTime, status
  (`PRESENT|ABSENT|OD|CANCELLED`), notes
- `holidays`: id, date, name, notes
- `timetable`: id, subjectId, dayOfWeek (0–6), time — drives "Today's Classes"
- `settings`: defaultTarget, odCountsAsPresent, theme, academicYearStartMonth,
  semesters[], profile and backup-reminder timestamps

## Backup / restore

Settings → **Export Backup** downloads `myattendance-backup-YYYY-MM-DD.json`
(all stores: subjects, attendance, holidays, timetable, exams, and settings).

Myattendance displays an in-app reminder after seven days without an export,
then repeats every seven days until a backup is downloaded. **Remind me in
7 days** snoozes the next reminder. The reminder appears when the app is open;
the browser cannot schedule an offline notification while the app is closed.

Settings → **Import Backup** reads a `.json` file you pick, then asks
which mode to apply it in:
- **Replace everything** — wipes whatever's on this device first. This is
  the one to use when reinstalling/upgrading the app: export before you
  delete the old install, then import on the new one and you're back to
  where you left off, no manual re-entry.
- **Merge with what's already here** — adds the backup's records
  alongside existing data, remapping ids so nothing collides. Useful for
  combining two devices.

Either way, a confirmation dialog is always shown before anything is
written — never a silent overwrite.

## Path to an Android APK

This is a standard installable PWA (manifest + service worker + offline
support), so it can be wrapped without touching app logic:

1. **Quickest**: [PWABuilder](https://www.pwabuilder.com) → point at your
   hosted URL → generates a signed Android package (Trusted Web Activity).
2. **More control**: Google's
   [Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap) CLI, same TWA
   approach, scriptable/CI-friendly.
3. **Full native shell**: Capacitor, if you later want native plugins
   (local push notifications, home-screen widgets) beyond what a TWA offers.

Before submitting to Play Store: replace the placeholder generated icons in
`/icons` with final artwork at the required sizes, and fill in a real privacy
policy URL (the app collects nothing — see below — so this is a short doc).

## Privacy

No account or login is required. Attendance data is stored in IndexedDB on
the device. The optional screenshot OCR downloads Tesseract.js from a CDN;
the screenshot itself is processed locally and is not uploaded.

## Known simplification / next steps

- "Today's Classes" is driven by the per-subject weekly schedule you set in
  the subject editor (day + time). Timetable import from a file isn't built
  yet (listed in Future Expansion).
- Backup reminders are in-app and are checked when the app is opened or
  returned to the foreground; system/background notifications are not used.
- The dashboard can mark every subject's unmarked slots for today as Present in one
  action. Existing attendance statuses (including ABSENT, OD, PRESENT and
  CANCELLED) are preserved; a date marked as a holiday must be cleared before
  attendance can be recorded.
- Upcoming pending exams appear on the dashboard and link to their calendar day.
- OCR imports are checked against portal totals when both totals can be read.
  Unverified results require manual review and are not selected automatically.
- CSV/PDF export are not implemented; `exportAllData()` in db.js already
  returns the full structured dataset a CSV/PDF generator would consume.

## Bottom nav

The nav has a sliding accent-colored indicator under the active tab and a
small pop/bounce on the icon + label whenever a tab is tapped (see
`repositionNavIndicator` in `js/ui.js` and the `.nav-indicator` /
`.nav-pop` rules in `css/style.css`).

## Classes conducted vs attended

The Statistics view lists each subject's raw `attended / conducted` counts
(respecting the OD-counts-as-present setting), separate from the
percentage/target view.

## v21 changes

- **Mandatory install gate** (`js/install.js`): in a normal browser tab a
  full-screen, non-dismissable card asks the user to install the app (native
  install button where the browser supports it, Add-to-Home-Screen steps for
  iOS/others). Once running as an installed app, a **mandatory name** prompt
  follows (min. 2 characters) before the app is usable.
- **Exam done**: exams can be marked done from the calendar list (tick button)
  or the day sheet (Mark done / Undo). The yellow calendar glow shows only
  while an exam is still pending.
- **Fixes**: wrap-around semesters picking the wrong year; merge-import
  aborting on duplicate holidays / class slots; unescaped names in forms,
  toasts and stats; first-install forced reload; invalid default-target input.
- Added dashboard-wide attendance marking, upcoming exam reminders, and
  recurring backup reminders.
- App branding is **Myattendance**.


## Local regression checks

Run the dependency-free attendance-math tests with Node:

```bash
node --test tests/engine.test.js
```

For browser, IndexedDB, backup/restore, install/update, offline, screenshot-import,
and responsive-layout checks, follow `tests/manual-regression.md`.
