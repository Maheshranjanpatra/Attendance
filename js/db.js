/**
 * db.js
 * ---------------------------------------------------------------------------
 * IndexedDB wrapper. This is the ONLY module allowed to talk to IndexedDB.
 * Everything is promise-based. No network calls anywhere in this file —
 * the app must be fully usable with the device offline.
 * ---------------------------------------------------------------------------
 */

const DB_NAME = 'attendanceTrackerDB';
const DB_VERSION = 2;

const AttendanceDB = (() => {
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = (e) => {
        const db = e.target.result;

        if (!db.objectStoreNames.contains('subjects')) {
          const s = db.createObjectStore('subjects', { keyPath: 'id', autoIncrement: true });
          s.createIndex('name', 'name', { unique: false });
        }

        if (!db.objectStoreNames.contains('attendance')) {
          const a = db.createObjectStore('attendance', { keyPath: 'id', autoIncrement: true });
          a.createIndex('subjectId', 'subjectId', { unique: false });
          a.createIndex('date', 'date', { unique: false });
          a.createIndex('subjectId_date', ['subjectId', 'date'], { unique: false });
          // Prevents duplicate attendance for the same subject+date+classTime.
          a.createIndex('unique_slot', ['subjectId', 'date', 'classTime'], { unique: true });
        }

        if (!db.objectStoreNames.contains('holidays')) {
          const h = db.createObjectStore('holidays', { keyPath: 'id', autoIncrement: true });
          h.createIndex('date', 'date', { unique: true });
        }

        if (!db.objectStoreNames.contains('timetable')) {
          const t = db.createObjectStore('timetable', { keyPath: 'id', autoIncrement: true });
          t.createIndex('subjectId', 'subjectId', { unique: false });
          t.createIndex('dayOfWeek', 'dayOfWeek', { unique: false });
        }

        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });
        }

        if (!db.objectStoreNames.contains('exams')) {
          const x = db.createObjectStore('exams', { keyPath: 'id', autoIncrement: true });
          x.createIndex('date', 'date', { unique: false });
          x.createIndex('subjectId', 'subjectId', { unique: false });
          x.createIndex('subjectId_date', ['subjectId', 'date'], { unique: false });
        }
      };

      req.onsuccess = (e) => resolve(e.target.result);
      req.onerror = (e) => reject(e.target.error);
    });
    return dbPromise;
  }

  async function tx(storeNames, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(storeNames, mode);
      const stores = Array.isArray(storeNames)
        ? Object.fromEntries(storeNames.map(n => [n, t.objectStore(n)]))
        : t.objectStore(storeNames);
      let result;
      Promise.resolve(fn(stores, t))
        .then(r => { result = r; })
        .catch(err => { t.abort(); reject(err); });
      t.oncomplete = () => resolve(result);
      t.onerror = (e) => reject(e.target.error);
      t.onabort = (e) => reject(e.target.error || new Error('Transaction aborted'));
    });
  }

  function reqToPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  /** In replace mode, prefer put() when the record already has its key,
   *  otherwise fall back to add() so IndexedDB auto-assigns an id.
   *  Prevents DataError aborts from incomplete backups. */
  function putOrAdd(store, record) {
    const hasKey = record && record.id !== undefined && record.id !== null;
    return reqToPromise(hasKey ? store.put(record) : store.add(record));
  }

  // ---------------------------------------------------------------- Subjects
  async function addSubject(subject) {
    return tx('subjects', 'readwrite', (store) => reqToPromise(store.add(subject)));
  }
  async function updateSubject(subject) {
    return tx('subjects', 'readwrite', (store) => reqToPromise(store.put(subject)));
  }
  async function deleteSubject(id) {
    return tx(['subjects', 'attendance', 'timetable', 'exams'], 'readwrite', async (stores) => {
      await reqToPromise(stores.subjects.delete(id));
      const idx = stores.attendance.index('subjectId');
      const cursorReq = idx.openCursor(IDBKeyRange.only(id));
      await new Promise((resolve, reject) => {
        cursorReq.onsuccess = (e) => {
          const cursor = e.target.result;
          if (cursor) { cursor.delete(); cursor.continue(); } else resolve();
        };
        cursorReq.onerror = () => reject(cursorReq.error);
      });
      const tIdx = stores.timetable.index('subjectId');
      const tCursorReq = tIdx.openCursor(IDBKeyRange.only(id));
      await new Promise((resolve, reject) => {
        tCursorReq.onsuccess = (e) => {
          const cursor = e.target.result;
          if (cursor) { cursor.delete(); cursor.continue(); } else resolve();
        };
        tCursorReq.onerror = () => reject(tCursorReq.error);
      });
      if (stores.exams) {
        const eIdx = stores.exams.index('subjectId');
        const eCursorReq = eIdx.openCursor(IDBKeyRange.only(id));
        await new Promise((resolve, reject) => {
          eCursorReq.onsuccess = (e) => {
            const cursor = e.target.result;
            if (cursor) { cursor.delete(); cursor.continue(); } else resolve();
          };
          eCursorReq.onerror = () => reject(eCursorReq.error);
        });
      }
    });
  }
  async function getAllSubjects() {
    return tx('subjects', 'readonly', (store) => reqToPromise(store.getAll()));
  }
  async function getSubject(id) {
    return tx('subjects', 'readonly', (store) => reqToPromise(store.get(id)));
  }

  // -------------------------------------------------------------- Attendance
  async function addAttendance(record) {
    return tx('attendance', 'readwrite', (store) => reqToPromise(store.add(record)));
  }
  async function updateAttendance(record) {
    return tx('attendance', 'readwrite', (store) => reqToPromise(store.put(record)));
  }
  async function deleteAttendance(id) {
    return tx('attendance', 'readwrite', (store) => reqToPromise(store.delete(id)));
  }
  async function findAttendanceSlot(subjectId, date, classTime) {
    return tx('attendance', 'readonly', (store) => {
      const idx = store.index('unique_slot');
      return reqToPromise(idx.get([subjectId, date, classTime]));
    });
  }
  async function getAttendanceBySubject(subjectId) {
    return tx('attendance', 'readonly', (store) => {
      const idx = store.index('subjectId');
      return reqToPromise(idx.getAll(IDBKeyRange.only(subjectId)));
    });
  }
  async function getAttendanceByDate(date) {
    return tx('attendance', 'readonly', (store) => {
      const idx = store.index('date');
      return reqToPromise(idx.getAll(IDBKeyRange.only(date)));
    });
  }
  async function getAllAttendance() {
    return tx('attendance', 'readonly', (store) => reqToPromise(store.getAll()));
  }
  /** Inclusive date range, dates as 'YYYY-MM-DD' strings (lexicographically sortable). */
  async function getAttendanceByDateRange(startDate, endDate) {
    const all = await getAllAttendance();
    return all.filter(r => r.date >= startDate && r.date <= endDate);
  }

  // ---------------------------------------------------------------- Holidays
  async function addHoliday(holiday) {
    return tx('holidays', 'readwrite', (store) => reqToPromise(store.add(holiday)));
  }
  async function removeHoliday(id) {
    return tx('holidays', 'readwrite', (store) => reqToPromise(store.delete(id)));
  }
  async function getAllHolidays() {
    return tx('holidays', 'readonly', (store) => reqToPromise(store.getAll()));
  }
  async function getHolidayByDate(date) {
    return tx('holidays', 'readonly', (store) => {
      const idx = store.index('date');
      return reqToPromise(idx.get(date));
    });
  }

  // --------------------------------------------------------------- Timetable
  async function addTimetableEntry(entry) {
    return tx('timetable', 'readwrite', async (store) => {
      const all = await reqToPromise(store.getAll());
      const time = entry.time || '00:00';
      const dup = all.find(t =>
        t.subjectId === entry.subjectId &&
        t.dayOfWeek === entry.dayOfWeek &&
        (t.time || '00:00') === time
      );
      if (dup) return dup.id; // idempotent — no duplicate rows
      return reqToPromise(store.add({ ...entry, time }));
    });
  }
  async function deleteTimetableEntry(id) {
    return tx('timetable', 'readwrite', (store) => reqToPromise(store.delete(id)));
  }
  async function getAllTimetable() {
    return tx('timetable', 'readonly', (store) => reqToPromise(store.getAll()));
  }
  async function getTimetableForDay(dayOfWeek) {
    return tx('timetable', 'readonly', (store) => {
      const idx = store.index('dayOfWeek');
      return reqToPromise(idx.getAll(IDBKeyRange.only(dayOfWeek)));
    });
  }

  // ---------------------------------------------------------------- Settings
  const DEFAULT_SETTINGS = {
    key: 'app-settings',
    defaultTarget: APP_CONFIG.defaultTarget,
    odCountsAsPresent: true,
    theme: 'system', // 'light' | 'dark' | 'system'
    academicYearStartMonth: 7, // July (1-12) — typical Indian academic year
    // Odd semester: Jul–Dec · Even semester: Jan–May
    semesters: [
      { name: 'Odd Semester', startMonth: 7, startDay: 1, endMonth: 12, endDay: 31 },
      { name: 'Even Semester', startMonth: 1, startDay: 1, endMonth: 5, endDay: 31 }
    ],
    notificationsEnabled: false,
    // Profile — only userName is required (onboarding)
    userName: '',
    userDept: '',
    userRegNo: '',
    userBio: '',
    // Backup hygiene
    lastBackupAt: null,
    backupReminderStartedAt: null,
    backupReminderSnoozedUntil: null,
    marksSinceBackup: 0
  };

  async function getSettings() {
    const s = await tx('settings', 'readonly', (store) => reqToPromise(store.get('app-settings')));
    return s ? { ...DEFAULT_SETTINGS, ...s } : { ...DEFAULT_SETTINGS };
  }
  async function updateSettings(partial) {
    const current = await getSettings();
    const merged = { ...current, ...partial, key: 'app-settings' };
    await tx('settings', 'readwrite', (store) => reqToPromise(store.put(merged)));
    return merged;
  }


  // ------------------------------------------------------------------- Exams
  async function addExam(exam) {
    return tx('exams', 'readwrite', (store) => reqToPromise(store.add(exam)));
  }
  async function updateExam(exam) {
    return tx('exams', 'readwrite', (store) => reqToPromise(store.put(exam)));
  }
  async function deleteExam(id) {
    return tx('exams', 'readwrite', (store) => reqToPromise(store.delete(id)));
  }
  async function getAllExams() {
    return tx('exams', 'readonly', (store) => reqToPromise(store.getAll()));
  }
  async function getExamsByDate(date) {
    return tx('exams', 'readonly', (store) => {
      const idx = store.index('date');
      return reqToPromise(idx.getAll(IDBKeyRange.only(date)));
    });
  }

  // ------------------------------------------------------------- Backup/Restore
  async function exportAllData() {
    const [subjects, attendance, holidays, timetable, exams, settings] = await Promise.all([
      getAllSubjects(), getAllAttendance(), getAllHolidays(), getAllTimetable(), getAllExams(), getSettings()
    ]);
    return {
      meta: {
        app: APP_CONFIG.name,,
        exportedAt: new Date().toISOString(),
        version: DB_VERSION
      },
      subjects, attendance, holidays, timetable, exams, settings
    };
  }

  /**
   * Imports a backup. mode: 'replace' wipes existing data first;
   * 'merge' adds records with new auto-generated ids (avoids id collisions).
   * Never called silently — the UI must confirm with the user first.
   */
  async function importData(data, mode = 'replace') {
    if (!data || typeof data !== 'object') throw new Error('Invalid backup file');
    const storeNames = ['subjects', 'attendance', 'holidays', 'timetable', 'exams', 'settings'];

    return tx(storeNames, 'readwrite', async (stores) => {
      if (mode === 'replace') {
        for (const name of storeNames) {
          if (stores[name]) await reqToPromise(stores[name].clear());
        }
      }

      const idMap = { subjects: new Map() };

      for (const subj of (data.subjects || [])) {
        const { id, ...rest } = subj;
        if (mode === 'replace') {
          if (id !== undefined && id !== null) {
            await reqToPromise(stores.subjects.put({ ...subj, id }));
            idMap.subjects.set(id, id);
          } else {
            const newId = await reqToPromise(stores.subjects.add(rest));
            idMap.subjects.set(id, newId);
          }
        } else {
          const newId = await reqToPromise(stores.subjects.add(rest));
          idMap.subjects.set(id, newId);
        }
      }

      for (const rec of (data.attendance || [])) {
        const { id, subjectId, ...rest } = rec;
        const mappedSubjectId = idMap.subjects.get(subjectId) ?? subjectId;
        if (mode === 'replace') {
          await putOrAdd(stores.attendance, { ...rec, subjectId: mappedSubjectId });
        } else {
          // unique_slot index would abort the WHOLE import on a clash — skip dupes instead.
          const clash = await reqToPromise(
            stores.attendance.index('unique_slot').get([mappedSubjectId, rest.date, rest.classTime])
          );
          if (!clash) await reqToPromise(stores.attendance.add({ ...rest, subjectId: mappedSubjectId }));
        }
      }

      for (const h of (data.holidays || [])) {
        const { id, ...rest } = h;
        if (mode === 'replace') await putOrAdd(stores.holidays, h);
        else {
          // holidays.date is a unique index — don't let one repeated date kill the merge.
          const clash = await reqToPromise(stores.holidays.index('date').get(rest.date));
          if (!clash) await reqToPromise(stores.holidays.add(rest));
        }
      }

      for (const te of (data.timetable || [])) {
        const { id, subjectId, ...rest } = te;
        const mappedSubjectId = idMap.subjects.get(subjectId) ?? subjectId;
        if (mode === 'replace') await putOrAdd(stores.timetable, { ...te, subjectId: mappedSubjectId });
        else {
          const all = await reqToPromise(stores.timetable.getAll());
          const time = rest.time || '00:00';
          const dup = all.some(t => t.subjectId === mappedSubjectId && t.dayOfWeek === rest.dayOfWeek && (t.time || '00:00') === time);
          if (!dup) await reqToPromise(stores.timetable.add({ ...rest, subjectId: mappedSubjectId }));
        }
      }

      for (const ex0 of (data.exams || [])) {
        const ex = { done: false, doneAt: null, ...ex0 };
        const { id, subjectId, ...rest } = ex;
        const mappedSubjectId = idMap.subjects.get(subjectId) ?? subjectId;
        if (mode === 'replace') await putOrAdd(stores.exams, { ...ex, subjectId: mappedSubjectId });
        else await reqToPromise(stores.exams.add({ ...rest, subjectId: mappedSubjectId }));
      }

      if (data.settings) {
        const cleaned = { ...DEFAULT_SETTINGS, ...data.settings, key: 'app-settings' };
        // Drop abandoned monetization fields from older backups
        delete cleaned.isPremiumUser;
        delete cleaned.pendingOrderId;
        delete cleaned.pendingOrderAt;
        delete cleaned.unlockedAt;
        delete cleaned.unlockedOrderId;
        if (cleaned.lastBackupAt === undefined) cleaned.lastBackupAt = null;
        if (cleaned.backupReminderStartedAt === undefined) cleaned.backupReminderStartedAt = null;
        if (cleaned.backupReminderSnoozedUntil === undefined) cleaned.backupReminderSnoozedUntil = null;
        if (cleaned.marksSinceBackup === undefined) cleaned.marksSinceBackup = 0;
        await reqToPromise(stores.settings.put(cleaned));
      }

      return true;
    });
  }

  async function wipeAllData() {
    return tx(['subjects', 'attendance', 'holidays', 'timetable', 'exams'], 'readwrite', async (stores) => {
      await reqToPromise(stores.subjects.clear());
      await reqToPromise(stores.attendance.clear());
      await reqToPromise(stores.holidays.clear());
      await reqToPromise(stores.timetable.clear());
      await reqToPromise(stores.exams.clear());
    });
  }

  return {
    open,
    addSubject, updateSubject, deleteSubject, getAllSubjects, getSubject,
    addAttendance, updateAttendance, deleteAttendance, findAttendanceSlot,
    getAttendanceBySubject, getAttendanceByDate, getAllAttendance, getAttendanceByDateRange,
    addHoliday, removeHoliday, getAllHolidays, getHolidayByDate,
    addTimetableEntry, deleteTimetableEntry, getAllTimetable, getTimetableForDay,
    addExam, updateExam, deleteExam, getAllExams, getExamsByDate,
    getSettings, updateSettings, DEFAULT_SETTINGS,
    exportAllData, importData, wipeAllData
  };
})();
