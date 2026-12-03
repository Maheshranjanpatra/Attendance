/**
 * app.js — application state, date utilities, and orchestration between
 * db.js (storage) and engine.js (math). UI rendering lives in ui.js.
 */

// --------------------------------------------------------------- Date utils
const DateUtils = (() => {
  /** Always derives from the DEVICE's real local clock. Never hardcode. */
  function now() { return new Date(); }

  function toISODate(d) {
    // Local-time YYYY-MM-DD (avoids UTC off-by-one on Indian timezones).
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function todayStr() { return toISODate(now()); }

  function fromISO(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function dayOfWeek(dateStr) { return fromISO(dateStr).getDay(); } // 0=Sun..6=Sat

  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];

  function addDays(dateStr, n) {
    const d = fromISO(dateStr);
    d.setDate(d.getDate() + n);
    return toISODate(d);
  }

  function daysInMonth(year, monthIndex0) {
    return new Date(year, monthIndex0 + 1, 0).getDate();
  }

  function humanDate(dateStr) {
    const d = fromISO(dateStr);
    return `${d.getDate()} ${MONTH_NAMES[d.getMonth()].slice(0, 3)} ${d.getFullYear()}`;
  }

  function relativeLabel(dateStr) {
    const today = todayStr();
    if (dateStr === today) return 'Today';
    if (dateStr === addDays(today, -1)) return 'Yesterday';
    if (dateStr === addDays(today, 1)) return 'Tomorrow';
    return humanDate(dateStr);
  }

  function monthRange(year, monthIndex0) {
    const start = toISODate(new Date(year, monthIndex0, 1));
    const end = toISODate(new Date(year, monthIndex0, daysInMonth(year, monthIndex0)));
    return { start, end };
  }

  /** Academic year label like "2026-27" based on a configurable start month. */
  function academicYearLabel(dateStr, startMonth1to12) {
    const d = fromISO(dateStr);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    if (m >= startMonth1to12) {
      return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
    }
    return `${y - 1}-${String(y % 100).padStart(2, '0')}`;
  }

  function academicYearRange(dateStr, startMonth1to12) {
    const d = fromISO(dateStr);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const startYear = m >= startMonth1to12 ? y : y - 1;
    const start = toISODate(new Date(startYear, startMonth1to12 - 1, 1));
    const end = toISODate(new Date(startYear + 1, startMonth1to12 - 1, 0));
    return { start, end };
  }

  /** Finds which configured semester a date falls into, handling wrap-around years. */
  function semesterForDate(dateStr, semesters) {
    const d = fromISO(dateStr);
    const m = d.getMonth() + 1, day = d.getDate();
    for (const sem of semesters) {
      const afterStart = (m > sem.startMonth) || (m === sem.startMonth && day >= sem.startDay);
      const beforeEnd = (m < sem.endMonth) || (m === sem.endMonth && day <= sem.endDay);
      if (sem.startMonth <= sem.endMonth) {
        if (afterStart && beforeEnd) return sem;
      } else {
        // Semester wraps across Dec->Jan
        if (afterStart || beforeEnd) return sem;
      }
    }
    return null;
  }

  function semesterRange(sem, referenceDateStr) {
    const ref = fromISO(referenceDateStr);
    const refYear = ref.getFullYear();
    let startYear = refYear, endYear = refYear;
    if (sem.startMonth > sem.endMonth) {
      // Wrapping semester (e.g. Nov→Feb). If we're already in the new year part
      // (Jan–Feb), the semester started LAST year; otherwise it ends next year.
      if (ref.getMonth() + 1 <= sem.endMonth) startYear = refYear - 1;
      else endYear = refYear + 1;
    }
    const start = toISODate(new Date(startYear, sem.startMonth - 1, sem.startDay));
    const end = toISODate(new Date(endYear, sem.endMonth - 1, sem.endDay));
    return { start, end };
  }

  return {
    now, toISODate, todayStr, fromISO, dayOfWeek,
    DAY_NAMES, DAY_SHORT, MONTH_NAMES,
    addDays, daysInMonth, humanDate, relativeLabel, monthRange,
    academicYearLabel, academicYearRange, semesterForDate, semesterRange
  };
})();

// -------------------------------------------------------------- App State
const App = (() => {
  const state = {
    subjects: [],
    attendance: [],
    holidays: [],
    timetable: [],
    exams: [],
    settings: null,
    currentView: 'dashboard',
    calendarCursor: DateUtils.todayStr(), // any date within the viewed month
    lastAction: null // for undo
  };

  async function loadAll() {
    const [subjects, attendance, holidays, timetable, exams, settings] = await Promise.all([
      AttendanceDB.getAllSubjects(),
      AttendanceDB.getAllAttendance(),
      AttendanceDB.getAllHolidays(),
      AttendanceDB.getAllTimetable(),
      AttendanceDB.getAllExams(),
      AttendanceDB.getSettings()
    ]);
    state.subjects = subjects.sort((a, b) => a.name.localeCompare(b.name));
    state.attendance = attendance;
    state.holidays = holidays;
    state.timetable = timetable;
    state.exams = exams || [];
    state.settings = settings;
  }

  function attendanceFor(subjectId) {
    return state.attendance.filter(r => r.subjectId === subjectId && r.status !== 'CANCELLED');
  }

  /** Active semester date range for "now", or null if no semester matches. */
  function currentSemesterRange() {
    const today = DateUtils.todayStr();
    const sem = DateUtils.semesterForDate(today, state.settings?.semesters || []);
    return sem ? DateUtils.semesterRange(sem, today) : null;
  }

  /**
   * Filter attendance for stats:
   * - exclude CANCELLED
   * - within current semester when one matches
   * Note: subject.startDate is NOT used here — portal imports often predate
   * startDate and students expect % = (Present+OD) / conducted on all marks.
   */
  function recordsForStats(subject) {
    const range = currentSemesterRange();
    return state.attendance.filter(r => {
      if (r.subjectId !== subject.id) return false;
      if (r.status === 'CANCELLED') return false;
      if (range && (r.date < range.start || r.date > range.end)) return false;
      return true;
    });
  }

  /** Full stats bundle for a subject (semester + startDate scoped). */
  function subjectStats(subject) {
    const records = recordsForStats(subject);
    let present = 0, absent = 0, od = 0;
    for (const r of records) {
      if (r.status === 'PRESENT') present++;
      else if (r.status === 'ABSENT') absent++;
      else if (r.status === 'OD') od++;
    }
    const odFlag = state.settings.odCountsAsPresent;
    const target = subject.targetPercentage ?? state.settings.defaultTarget;

    const attendance = AttendanceEngine.calculateAttendance(present, absent, od, odFlag);
    const canSkip = AttendanceEngine.calculateClassesCanSkip(present, absent, od, target, odFlag);
    const needed = AttendanceEngine.calculateClassesNeeded(present, absent, od, target, odFlag);
    const severity = attendance.hasData
      ? AttendanceEngine.getSeverity(attendance.percentage, target, needed)
      : { level: 'WARNING', label: 'No data yet', icon: 'alert-triangle' };

    return { present, absent, od, target, ...attendance, canSkip, needed, severity };
  }

  /**
   * Unique class slots for a subject on a date.
   * Prefer the weekly timetable when it has entries for that weekday.
   * That avoids "Unscheduled" (00:00) + real time duplicates after the user
   * adds a schedule on a day that already had a default mark.
   */
  /**
   * Unique class slots for a subject on a date.
   * Priority:
   *   1. Recorded times on this date (so past marks are always reachable).
   *   2. Timetable times for this weekday.
   *   3. ['00:00'] ONLY if the subject has no timetable rows at all
   *      (legacy/imported subjects without a schedule).
   * If a timetable exists for the subject but today's weekday isn't in it,
   * the subject does not meet that day → return [] (no phantom slots).
   */
  function slotsForSubjectDate(subjectId, dateStr) {
    const dow = DateUtils.dayOfWeek(dateStr);

    // 1. Anything already recorded for this exact subject+date wins,
    //    so historical marks stay visible & editable.
    const recordedTimes = [...new Set(
      state.attendance
        .filter(r => r.subjectId === subjectId && r.date === dateStr)
        .map(r => normClassTime(r.classTime))
    )].sort();
    if (recordedTimes.length) return recordedTimes;

    // 2. Scheduled times for this weekday.
    const subjectTimetable = state.timetable.filter(t => t.subjectId === subjectId);
    const scheduledTimes = [...new Set(
      subjectTimetable
        .filter(t => Number(t.dayOfWeek) === dow)
        .map(t => normClassTime(t.time))
    )].sort();
    if (scheduledTimes.length) return scheduledTimes;

    // 3. Subject has a timetable but not on this weekday → no class.
    if (subjectTimetable.length) return [];

    // 4. Subject has no timetable at all → default single "Flex" slot.
    return ['00:00'];
  }

  function isHoliday(dateStr) {
    return state.holidays.some(h => h.date === dateStr);
  }

  function timetableForDate(dateStr) {
    const dow = DateUtils.dayOfWeek(dateStr);
    return state.timetable
      .filter(t => t.dayOfWeek === dow)
      .sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  }

  /** Empty string and missing times from imports are treated as the default slot. */
  function normClassTime(t) {
    return (!t && t !== 0) || t === '' ? '00:00' : String(t);
  }

  function recordFor(subjectId, dateStr, classTime) {
    const ct = normClassTime(classTime);
    return state.attendance.find(
      r => r.subjectId === subjectId && r.date === dateStr && normClassTime(r.classTime) === ct
    );
  }

  /**
   * Marks (or overwrites) attendance for one scheduled class.
   * Duplicate-safe: same subject+date+classTime updates the existing record
   * instead of creating a second one. Also matches legacy imports that used "".
   */
  async function markAttendance(subjectId, dateStr, classTime, status, notes = '') {
    if (isHoliday(dateStr)) {
      throw new Error('This date is marked as a holiday. Remove the holiday first to mark attendance.');
    }
    const ct = normClassTime(classTime);
    // Prefer in-memory lookup first for speed; fall back to DB only if missing.
    let existing = state.attendance.find(
      r => r.subjectId === subjectId && r.date === dateStr && normClassTime(r.classTime) === ct
    );
    if (!existing) {
      existing = await AttendanceDB.findAttendanceSlot(subjectId, dateStr, ct);
      // Legacy imports used classTime: "" which is a different IndexedDB key than "00:00"
      if (!existing && ct === '00:00') {
        existing = await AttendanceDB.findAttendanceSlot(subjectId, dateStr, '');
      }
    }
    const prevState = existing ? { ...existing } : null;

    let saved;
    if (existing) {
      // Normalize empty classTime so future marks hit the same row
      saved = { ...existing, status, notes, classTime: ct };
      await AttendanceDB.updateAttendance(saved);
      const idx = state.attendance.findIndex(r => r.id === saved.id);
      if (idx >= 0) state.attendance[idx] = saved;
      else state.attendance.push(saved);
      // Drop accidental duplicate slots ("" vs "00:00") for same subject+date
      const dupes = state.attendance.filter(
        r => r.subjectId === subjectId && r.date === dateStr && r.id !== saved.id && normClassTime(r.classTime) === ct
      );
      for (const d of dupes) {
        await AttendanceDB.deleteAttendance(d.id);
        state.attendance = state.attendance.filter(r => r.id !== d.id);
      }
    } else {
      const record = { subjectId, date: dateStr, classTime: ct, status, notes };
      const id = await AttendanceDB.addAttendance(record);
      saved = { ...record, id };
      state.attendance.push(saved);
    }

    state.lastAction = { type: existing ? 'update' : 'create', prevState, newState: saved };
    return saved;
  }

  async function markAllClassesPresent(dateStr) {
    if (isHoliday(dateStr)) {
      throw new Error('This date is marked as a holiday. Remove the holiday first to mark attendance.');
    }

    const slots = state.subjects.flatMap(subject =>
      slotsForSubjectDate(subject.id, dateStr).map(classTime => ({ subject, classTime }))
    );
    let marked = 0;
    for (const { subject, classTime } of slots) {
      const current = recordFor(subject.id, dateStr, classTime);
      // Never overwrite CANCELLED — those stay cancelled
      if (current?.status === 'CANCELLED') continue;
      await markAttendance(subject.id, dateStr, classTime, 'PRESENT', current?.notes || '');
      marked++;
    }
    return marked;
  }

  /** true if every non-empty slot is PRESENT, OD, or CANCELLED (nothing left to mark present). */
  function todayAllSettled(dateStr) {
    const slots = state.subjects.flatMap(subject =>
      slotsForSubjectDate(subject.id, dateStr).map(classTime => ({ subject, classTime }))
    );
    if (!slots.length) return true;
    return slots.every(({ subject, classTime }) => {
      const st = recordFor(subject.id, dateStr, classTime)?.status || '';
      return st === 'PRESENT' || st === 'OD' || st === 'CANCELLED';
    });
  }

  /** true if at least one slot is unmarked or ABSENT (button should be usable). */
  function todayNeedsPresentMark(dateStr) {
    const slots = state.subjects.flatMap(subject =>
      slotsForSubjectDate(subject.id, dateStr).map(classTime => ({ subject, classTime }))
    );
    return slots.some(({ subject, classTime }) => {
      const st = recordFor(subject.id, dateStr, classTime)?.status || '';
      return !st || st === 'ABSENT';
    });
  }

  async function deleteAttendanceRecord(id) {
    const existing = state.attendance.find(r => r.id === id);
    if (!existing) return;
    await AttendanceDB.deleteAttendance(id);
    state.attendance = state.attendance.filter(r => r.id !== id);
    state.lastAction = { type: 'delete', prevState: existing, newState: null };
  }

  /** Reverts the very last attendance action (create/update/delete). */
  async function undoLastAction() {
    const action = state.lastAction;
    if (!action) return false;
    if (action.type === 'create') {
      await AttendanceDB.deleteAttendance(action.newState.id);
    } else if (action.type === 'update') {
      await AttendanceDB.updateAttendance(action.prevState);
    } else if (action.type === 'delete') {
      const { id, ...rest } = action.prevState;
      await AttendanceDB.addAttendance(rest); // gets a new id — acceptable for undo
    }
    state.lastAction = null;
    await loadAll();
    return true;
  }

  async function setHoliday(dateStr, name = 'Holiday', notes = '') {
    const existing = await AttendanceDB.getHolidayByDate(dateStr);
    if (existing) return existing;
    const id = await AttendanceDB.addHoliday({ date: dateStr, name, notes });
    await loadAll();
    return { id, date: dateStr, name, notes };
  }

  async function removeHolidayByDate(dateStr) {
    const existing = state.holidays.find(h => h.date === dateStr);
    if (existing) {
      await AttendanceDB.removeHoliday(existing.id);
      await loadAll();
    }
  }


  function examsForDate(dateStr) {
    return state.exams.filter(e => e.date === dateStr);
  }

  /** An exam still "counts" on the calendar (yellow highlight) until it is marked done. */
  function pendingExamsForDate(dateStr) {
    return state.exams.filter(e => e.date === dateStr && !e.done);
  }

  function upcomingExams(fromDate = DateUtils.todayStr()) {
    return state.exams
      .filter(e => !e.done && e.date >= fromDate)
      .sort((a, b) => a.date.localeCompare(b.date) || String(a.subjectId).localeCompare(String(b.subjectId)));
  }

  async function addExam(subjectId, dateStr, title = '', notes = '') {
    const exam = {
      subjectId: Number(subjectId),
      date: dateStr,
      title: (title || '').trim() || 'Exam',
      notes: (notes || '').trim(),
      done: false,
      doneAt: null
    };
    const id = await AttendanceDB.addExam(exam);
    const saved = { ...exam, id };
    state.exams.push(saved);
    return saved;
  }

  /** Mark an exam as done (or undo). Done exams drop the yellow calendar highlight. */
  async function setExamDone(id, done = true) {
    const exam = state.exams.find(e => e.id === id);
    if (!exam) return null;
    const updated = { ...exam, done: !!done, doneAt: done ? new Date().toISOString() : null };
    await AttendanceDB.updateExam(updated);
    const idx = state.exams.findIndex(e => e.id === id);
    if (idx >= 0) state.exams[idx] = updated;
    return updated;
  }

  async function removeExam(id) {
    await AttendanceDB.deleteExam(id);
    state.exams = state.exams.filter(e => e.id !== id);
  }

  return {
    state, loadAll, attendanceFor, subjectStats, recordsForStats, currentSemesterRange,
    isHoliday, timetableForDate, slotsForSubjectDate,
    recordFor, markAttendance, markAllClassesPresent, todayAllSettled, todayNeedsPresentMark,
    deleteAttendanceRecord, undoLastAction,
    setHoliday, removeHolidayByDate,
    examsForDate, pendingExamsForDate, upcomingExams, addExam, removeExam, setExamDone
  };
})();
