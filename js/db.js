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


  /** Atomically save a subject and replace its timetable rows. */
  async function saveSubjectWithTimetable(subject, entries) {
    if (!subject || typeof subject !== 'object' || !String(subject.name || '').trim()) {
      throw new Error('A subject name is required.');
    }
    if (!Array.isArray(entries)) throw new Error('Invalid timetable entries.');
    for (const entry of entries) {
      if (!entry || !Number.isInteger(Number(entry.dayOfWeek)) || Number(entry.dayOfWeek) < 0 || Number(entry.dayOfWeek) > 6 || !/^\d{2}:\d{2}$/.test(String(entry.time || ''))) {
        throw new Error('Invalid timetable entry.');
      }
    }
    return tx(['subjects', 'timetable'], 'readwrite', async (stores) => {
      let subjectId = subject.id;
      if (subjectId === undefined || subjectId === null) {
        subjectId = await reqToPromise(stores.subjects.add(subject));
      } else {
        await reqToPromise(stores.subjects.put(subject));
      }
      const idx = stores.timetable.index('subjectId');
      const cursorReq = idx.openCursor(IDBKeyRange.only(subjectId));
      await new Promise((resolve, reject) => {
        cursorReq.onsuccess = (event) => {
          const cursor = event.target.result;
          if (cursor) { cursor.delete(); cursor.continue(); } else resolve();
        };
        cursorReq.onerror = () => reject(cursorReq.error);
      });
      const seen = new Set();
      for (const entry of entries) {
        const normalized = { subjectId, dayOfWeek: Number(entry.dayOfWeek), time: String(entry.time) };
        const key = `${normalized.dayOfWeek}|${normalized.time}`;
        if (seen.has(key)) continue;
        seen.add(key);
        await reqToPromise(stores.timetable.add(normalized));
      }
      return subjectId;
    });
  }

  function validateBackup(data, mode) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid backup file.');
    if (!['replace', 'merge'].includes(mode)) throw new Error('Unknown backup import mode.');
    const arrays = ['subjects', 'attendance', 'holidays', 'timetable', 'exams'];
    for (const key of arrays) {
      if (data[key] !== undefined && !Array.isArray(data[key])) throw new Error(`Invalid backup: ${key} must be a list.`);
    }
    const validId = id => Number.isSafeInteger(id) && id > 0;
    for (const [i, subject] of (data.subjects || []).entries()) {
      if (!subject || typeof subject !== 'object' || Array.isArray(subject) || typeof subject.name !== 'string' || !subject.name.trim()) {
        throw new Error(`Invalid backup: subject ${i + 1} has no valid name.`);
      }
      if (subject.id !== undefined && subject.id !== null && !validId(subject.id)) {
        throw new Error(`Invalid backup: subject ${i + 1} has an invalid ID.`);
      }
    }
    const subjectIds = new Set((data.subjects || []).filter(x => x && x.id !== undefined && x.id !== null).map(x => String(x.id)));
    const validDate = value => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const parsed = new Date(`${value}T00:00:00Z`);
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
    };
    for (const [i, rec] of (data.attendance || []).entries()) {
      if (!rec || typeof rec !== 'object' || !validDate(rec.date) || !['PRESENT', 'ABSENT', 'OD', 'CANCELLED'].includes(rec.status)) {
        throw new Error(`Invalid backup: attendance record ${i + 1} is malformed.`);
      }
      if (rec.id !== undefined && rec.id !== null && !validId(rec.id)) throw new Error(`Invalid backup: attendance record ${i + 1} has an invalid ID.`);
      if (!validId(rec.subjectId)) throw new Error(`Invalid backup: attendance record ${i + 1} has no valid subject ID.`);
      if (subjectIds.size && !subjectIds.has(String(rec.subjectId))) throw new Error(`Invalid backup: attendance record ${i + 1} refers to a missing subject.`);
      if (rec.classTime != null && (typeof rec.classTime !== 'string' || (rec.classTime !== '' && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rec.classTime)))) throw new Error(`Invalid backup: attendance record ${i + 1} has an invalid class time.`);
    }
    for (const [i, holiday] of (data.holidays || []).entries()) {
      if (!holiday || typeof holiday !== 'object' || !validDate(holiday.date) || (holiday.id != null && !validId(holiday.id))) throw new Error(`Invalid backup: holiday ${i + 1} is malformed.`);
    }
    for (const [i, entry] of (data.timetable || []).entries()) {
      if (!entry || typeof entry !== 'object' || (entry.id != null && !validId(entry.id)) || !Number.isInteger(Number(entry.dayOfWeek)) || Number(entry.dayOfWeek) < 0 || Number(entry.dayOfWeek) > 6 || (entry.time != null && (typeof entry.time !== 'string' || (entry.time !== '' && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(entry.time))))) {
        throw new Error(`Invalid backup: timetable entry ${i + 1} is malformed.`);
      }
      if (!validId(entry.subjectId)) throw new Error(`Invalid backup: timetable entry ${i + 1} has no valid subject ID.`);
      if (subjectIds.size && !subjectIds.has(String(entry.subjectId))) throw new Error(`Invalid backup: timetable entry ${i + 1} refers to a missing subject.`);
    }
    for (const [i, exam] of (data.exams || []).entries()) {
      if (!exam || typeof exam !== 'object' || (exam.id != null && !validId(exam.id)) || !validDate(exam.date) || (exam.title != null && typeof exam.title !== 'string')) {
        throw new Error(`Invalid backup: exam ${i + 1} is malformed.`);
      }
    }
    if (data.settings !== undefined && (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings))) {
      throw new Error('Invalid backup: settings are malformed.');
    }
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
        app: APP_CONFIG.name,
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
    // Validate everything before opening a write transaction. In particular,
    // never clear existing records before discovering a malformed backup.
    validateBackup(data, mode);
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
          // Reuse a same-named subject so merging never duplicates it.
          const key = subj.name.trim().toLowerCase();
          const all = await reqToPromise(stores.subjects.getAll());
          const match = all.find(s => String(s.name || '').trim().toLowerCase() === key);
          const newId = match ? match.id : await reqToPromise(stores.subjects.add(rest));
          idMap.subjects.set(id, newId);
        }
      }

      for (const rec of (data.attendance || [])) {
        const { id, subjectId, ...rest } = rec;
        if (!rest.classTime) rest.classTime = '00:00';
        const mappedSubjectId = idMap.subjects.get(subjectId) ?? subjectId;
        if (mode === 'replace') {
          await putOrAdd(stores.attendance, { ...rec, classTime: rest.classTime, subjectId: mappedSubjectId });
        } else {
          // unique_slot index would abort the WHOLE import on a clash — skip dupes instead.
          const slotIndex = stores.attendance.index('unique_slot');
          let clash = await reqToPromise(slotIndex.get([mappedSubjectId, rest.date, rest.classTime]));
          if (!clash && rest.classTime === '00:00') { // legacy records use ""
            clash = await reqToPromise(slotIndex.get([mappedSubjectId, rest.date, '']));
          }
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
        if (!rest.time) rest.time = '00:00';
        const mappedSubjectId = idMap.subjects.get(subjectId) ?? subjectId;
        if (mode === 'replace') await putOrAdd(stores.timetable, { ...te, time: rest.time, subjectId: mappedSubjectId });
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
        else {
          const existingExams = await reqToPromise(stores.exams.getAll());
          const duplicate = existingExams.some(item =>
            item.date === ex.date && item.subjectId === mappedSubjectId && (item.title || '') === (ex.title || '')
          );
          if (!duplicate) await reqToPromise(stores.exams.add({ ...rest, subjectId: mappedSubjectId }));
        }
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
    addSubject, updateSubject, saveSubjectWithTimetable, deleteSubject, getAllSubjects, getSubject,
    addAttendance, updateAttendance, deleteAttendance, findAttendanceSlot,
    getAttendanceBySubject, getAttendanceByDate, getAllAttendance, getAttendanceByDateRange,
    addHoliday, removeHoliday, getAllHolidays, getHolidayByDate,
    addTimetableEntry, deleteTimetableEntry, getAllTimetable, getTimetableForDay,
    addExam, updateExam, deleteExam, getAllExams, getExamsByDate,
    getSettings, updateSettings, DEFAULT_SETTINGS,
    exportAllData, importData, wipeAllData
  };
})();
