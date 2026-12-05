# Manual regression checklist

Run these checks in a fresh browser profile and, where noted, against a copy of
an existing profile containing real attendance data. Do not test restore on the
only copy of important data; export a backup first.

## Core attendance behaviour

- [ ] Create two subjects with different targets and timetable slots.
- [ ] Mark one slot PRESENT, one ABSENT, one OD and one CANCELLED.
- [ ] Confirm percentage follows the OD-counts-as-present setting.
- [ ] Confirm CANCELLED and holidays are excluded from conducted classes.
- [ ] Confirm a subject with no conducted classes shows a no-data state.
- [ ] Confirm the per-subject severity uses recovery information (a recoverable
      subject below target should not be labelled Critical).
- [ ] Confirm target 100% with existing absences is shown as unreachable.
- [ ] Mark all today's classes Present; verify only unmarked slots are filled
      and every existing status remains unchanged.
- [ ] Confirm the bulk-mark action is unavailable when there are no unmarked
      slots, including when the remaining slots have saved ABSENT statuses.
- [ ] Edit a subject and its timetable; verify the new subject details and all
      timetable rows appear together after save.
- [ ] Simulate an invalid timetable row in developer tools; verify the subject
      and its previous timetable remain unchanged after the failed save.
- [ ] Delete a subject and confirm its attendance, timetable and exams are
      removed as before.

## Backup and restore

- [ ] Export a backup and inspect that subjects, attendance, holidays,
      timetable, exams and settings are present.
- [ ] Restore the backup in Replace mode; verify all records and settings.
- [ ] Import the same backup in Merge mode; verify duplicate attendance slots,
      holiday dates and timetable slots are not duplicated.
- [ ] Merge a backup containing exams already present; verify duplicates are
      not introduced.
- [ ] Try malformed JSON, a non-list `attendance` field, an invalid status,
      an invalid date, a missing subject reference, and malformed settings.
      Each must fail before existing data is cleared or changed.
- [ ] Import a legacy backup with omitted `classTime` / timetable `time`;
      verify it remains compatible and defaults to `00:00`.
- [ ] After every failed import, verify existing records are still present.

## Security and rendering

- [ ] Use subject names containing `<`, `>`, quotes and ampersands; verify they
      render as text in headings, modals, toasts and statistics.
- [ ] Import a subject with a malformed colour value; verify it falls back to
      the app accent and does not inject CSS.
- [ ] Verify exam titles and attendance chip tooltips remain readable.
- [ ] Navigate and operate all dialogs using keyboard only; focus indicators
      should remain visible.
- [ ] Enable the operating system's reduced-motion preference; animations
      should be substantially reduced.

## PWA, offline and compatibility

- [ ] Install/update the PWA; confirm the update prompt and user-controlled
      update flow still work.
- [ ] Confirm the new cache is created and only old `myattendance-*` caches are
      removed. A separately named cache belonging to another app must remain.
- [ ] Load the app, go offline, navigate between all main tabs and edit records.
- [ ] Reload while offline; verify the app shell and IndexedDB data remain.
- [ ] Confirm screenshot import still works when online and when its OCR library
      has already been cached.
- [ ] Check mobile and desktop widths, light and dark themes, install prompt,
      calendar, exams, profile, backup reminder and bottom navigation.

## Automated checks

```bash
node --check js/ui.js
node --check js/db.js
node --check js/app.js
node --check service-worker.js
node --test tests/engine.test.js
```
