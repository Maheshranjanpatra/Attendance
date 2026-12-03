/**
 * Portal calendar screenshot → subject + present/absent days.
 *
 * Expected layout (top → bottom):
 *   1. Subject name (title bar)
 *   2. Month + year (e.g. JUL 2026)
 *   3. Weekday headers SUN…SAT
 *   4. Date cells in a grid
 *        green cell  → PRESENT
 *        red cell    → ABSENT
 *        white / "Holiday" / "Weekly Off" text → IGNORE (no attendance row)
 *   5. Footer "Present: X" / "Absent: Y" used only to VERIFY cell counts
 *
 * Holidays are never written. Only green/red cells become attendance.
 */
const ScreenshotImport = (() => {
  const MONTHS = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
    apr: 4, april: 4, may: 5, jun: 6, june: 6,
    jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
    oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12
  };

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(`script[src="${src}"]`)) return resolve();
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('Could not load OCR engine (need network once)'));
      document.head.appendChild(s);
    });
  }

  async function ensureTesseract() {
    if (window.Tesseract) return window.Tesseract;
    await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js');
    if (!window.Tesseract) throw new Error('OCR engine failed to load');
    return window.Tesseract;
  }

  function loadImageFromFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Could not read image'));
      };
      img.src = url;
    });
  }

  function drawScaled(img, maxW = 1000) {
    const scale = Math.min(1, maxW / img.width);
    const w = Math.round(img.width * scale);
    const h = Math.round(img.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    return { canvas, ctx, w, h };
  }

  /** Crop a vertical band of the full canvas into a new canvas (for focused OCR). */
  function cropBand(srcCanvas, y0Ratio, y1Ratio) {
    const w = srcCanvas.width;
    const h = srcCanvas.height;
    const y0 = Math.floor(h * y0Ratio);
    const y1 = Math.floor(h * y1Ratio);
    const ch = Math.max(1, y1 - y0);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = ch;
    c.getContext('2d').drawImage(srcCanvas, 0, y0, w, ch, 0, 0, w, ch);
    return c;
  }

  /**
   * Green = present, red = absent.
   * White / light gray / pink "Holiday" text backgrounds stay "none".
   */
  function pixelClass(r, g, b) {
    // Near-white / light gray UI
    if (r > 225 && g > 225 && b > 225) return 'none';
    if (Math.abs(r - g) < 20 && Math.abs(g - b) < 20 && r > 170) return 'none';

    // Portal green cells (bright filled)
    if (g > 110 && g > r + 25 && g > b + 15) return 'green';
    if (g > 140 && g >= r && g >= b && (g - Math.min(r, b)) > 35) return 'green';

    // Portal red cells
    if (r > 150 && r > g + 35 && r > b + 25) return 'red';
    if (r > 170 && r > g + 20 && r > b + 15 && g < 120) return 'red';

    return 'none';
  }

  /**
   * Map green/red cells → dates for college-portal calendars.
   *
   * WHY earlier builds shifted dates (e.g. 3–12 became 17–26):
   * Fitting the grid only around coloured cells skipped empty weeks, so row
   * indices jumped. The portal table always has the same structure: full
   * month grid including white weekly-offs.
   *
   * Algorithm:
   * 1. Assume a full calendar table in the upper-mid part of the screenshot
   *    (same UI chrome on every subject screen).
   * 2. Search a small range of top/bottom/left/right ratios of the image.
   * 3. For each candidate grid: 7 columns × month-rows; sample ~inner 60%
   *    of each cell → green PRESENT / red ABSENT / else ignore.
   * 4. Pick the grid whose Present/Absent counts best match the footer.
   * 5. On ties, prefer earlier day numbers (correct week, not shifted down).
   */
  function detectDayColors(ctx, w, h, year, month, ocrPresent, ocrAbsent) {
    const data = ctx.getImageData(0, 0, w, h).data;
    const step = Math.max(2, Math.floor(Math.min(w, h) / 280));

    const firstDow = new Date(year, month - 1, 1).getDay();
    const daysInMonth = new Date(year, month, 0).getDate();
    const theoRows = Math.ceil((firstDow + daysInMonth) / 7);

    function sampleCell(left, right, yTop, yBot, col, row) {
      const cellW = (right - left) / 7;
      const cellH = (yBot - yTop) / theoRows;
      const cx = left + (col + 0.5) * cellW;
      const cy = yTop + (row + 0.5) * cellH;
      const hw = cellW * 0.28;
      const hh = cellH * 0.28;
      let gN = 0, rN = 0, tot = 0;
      const x0 = Math.max(0, Math.floor(cx - hw));
      const x1 = Math.min(w - 1, Math.floor(cx + hw));
      const y0 = Math.max(0, Math.floor(cy - hh));
      const y1 = Math.min(h - 1, Math.floor(cy + hh));
      const s = Math.max(2, Math.floor(step * 0.85));
      for (let y = y0; y <= y1; y += s) {
        for (let x = x0; x <= x1; x += s) {
          const i = (y * w + x) * 4;
          const kind = pixelClass(data[i], data[i + 1], data[i + 2]);
          tot++;
          if (kind === 'green') gN++;
          else if (kind === 'red') rN++;
        }
      }
      if (tot < 5) return null;
      const pg = gN / tot;
      const pr = rN / tot;
      if (pr >= 0.32 && pr >= pg) return 'ABSENT';
      if (pg >= 0.32 && pg > pr) return 'PRESENT';
      return null;
    }

    function classify(left, right, yTop, yBot) {
      const presentDays = [];
      const absentDays = [];
      const days = [];
      for (let day = 1; day <= daysInMonth; day++) {
        const idx = firstDow + day - 1;
        const row = Math.floor(idx / 7);
        const col = idx % 7;
        const status = sampleCell(left, right, yTop, yBot, col, row);
        if (status === 'PRESENT') {
          presentDays.push(day);
          days.push({ day, status: 'PRESENT' });
        } else if (status === 'ABSENT') {
          absentDays.push(day);
          days.push({ day, status: 'ABSENT' });
        }
      }
      return { days, presentDays, absentDays };
    }

    function score(result) {
      const p = result.presentDays.length;
      const a = result.absentDays.length;
      let s = 0;
      if (ocrPresent != null) {
        s -= Math.abs(p - ocrPresent) * 40;
        if (p === ocrPresent) s += 120;
      }
      if (ocrAbsent != null) {
        s -= Math.abs(a - ocrAbsent) * 40;
        if (a === ocrAbsent) s += 120;
      }
      // Prefer the alignment that puts marks on earlier days (not shifted +2 weeks)
      const daySum = result.presentDays.reduce((x, d) => x + d, 0)
        + result.absentDays.reduce((x, d) => x + d, 0);
      s -= daySum * 0.01;
      return s;
    }

    // Full calendar table sits in the upper-mid band of these portal screenshots
    // (below title/month, above "Attendance for this month"). Search ratios.
    const yTopRatios = [];
    for (let r = 0.13; r <= 0.22; r += 0.01) yTopRatios.push(r);
    const yBotRatios = [];
    for (let r = 0.48; r <= 0.60; r += 0.01) yBotRatios.push(r);
    const xLeftRatios = [0.0, 0.02, 0.04];
    const xRightRatios = [0.94, 0.96, 0.98, 1.0];

    let best = null;
    let bestScore = -1e9;

    for (const yt of yTopRatios) {
      for (const yb of yBotRatios) {
        if (yb - yt < 0.28) continue;
        for (const xl of xLeftRatios) {
          for (const xr of xRightRatios) {
            if (xr - xl < 0.85) continue;
            const left = xl * w;
            const right = xr * w;
            const yTop = yt * h;
            const yBot = yb * h;
            const result = classify(left, right, yTop, yBot);
            const sc = score(result);
            if (sc > bestScore) {
              bestScore = sc;
              best = { ...result, left, right, yTop, yBot };
            }
          }
        }
      }
    }

    if (!best || best.days.length < 1) {
      // Still allow zero-absent months if footer says 0
      if (best && ocrPresent != null && best.presentDays.length === ocrPresent) {
        return {
          days: best.days,
          presentDays: best.presentDays,
          absentDays: best.absentDays,
          confidence: 'ok',
          grid: { left: best.left, right: best.right, yTop: best.yTop, yBot: best.yBot }
        };
      }
      return {
        days: [], presentDays: [], absentDays: [],
        confidence: 'low',
        reason: 'Could not read the calendar grid. Use a full-screen portal screenshot.'
      };
    }

    return {
      days: best.days,
      presentDays: best.presentDays,
      absentDays: best.absentDays,
      confidence: best.days.length >= 1 ? 'ok' : 'low',
      grid: { left: best.left, right: best.right, yTop: best.yTop, yBot: best.yBot }
    };
  }

  function parseMonthYear(text) {
    const t = text.replace(/\s+/g, ' ');
    const m1 = t.match(/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s*[.,]?\s*(20\d{2})\b/i);
    if (m1) {
      const key = m1[1].toLowerCase().replace(/\./g, '');
      const month = MONTHS[key] || MONTHS[key.slice(0, 3)];
      return { month, year: Number(m1[2]) };
    }
    const m2 = t.match(/\b(0?[1-9]|1[0-2])[\/\-](20\d{2})\b/);
    if (m2) return { month: Number(m2[1]), year: Number(m2[2]) };
    return { month: null, year: null };
  }

  /** Footer verification counts only — Present: X / Absent: Y */
  function parseFooterCounts(text) {
    const present = text.match(/Present\s*[:=]?\s*(\d+)/i);
    const absent = text.match(/Absent\s*[:=]?\s*(\d+)/i);
    return {
      presentCount: present ? Number(present[1]) : null,
      absentCount: absent ? Number(absent[1]) : null
    };
  }

  function parseSubjectName(text) {
    const lines = text.split(/\n+/).map(l => l.trim()).filter(Boolean);
    const skip = /^(prev|next|sun|mon|tue|wed|thu|fri|sat|attendance|present|absent|half|percentage|more\s*info|weekly|holiday|ot\b|for this month)/i;
    for (const line of lines.slice(0, 12)) {
      if (line.length < 3 || line.length > 50) continue;
      if (skip.test(line)) continue;
      if (/^20\d{2}$/.test(line)) continue;
      if (parseMonthYear(line).month) continue;
      if (/^\d+$/.test(line)) continue;
      if (/[a-zA-Z]{3,}/.test(line)) {
        // Strip OCR junk: leading symbols, trailing single letters like "H"
        let s = line.replace(/^[^A-Za-z]+/, '').replace(/[^\w\s.&+\-]/g, ' ');
        s = s.replace(/\s+/g, ' ').trim();
        s = s.replace(/\s+[A-Z]$/i, '').trim(); // drop trailing "H" from "Real Analysis H"
        if (s.length >= 3) return s;
      }
    }
    return null;
  }

  /**
   * Verify detected green/red counts against footer Present:X / Absent:Y.
   * mismatch → user should retake a clearer photo or fix on confirm.
   */
  function verifyCounts(presentDays, absentDays, ocrPresent, ocrAbsent) {
    const detectedP = presentDays.length;
    const detectedA = absentDays.length;
    const hasFooter = ocrPresent != null || ocrAbsent != null;
    if (!hasFooter) {
      return {
        verified: false,
        mismatch: false,
        message: 'Could not read Present/Absent numbers from the footer. Double-check the days below.'
      };
    }
    const pOk = ocrPresent == null || ocrPresent === detectedP;
    const aOk = ocrAbsent == null || ocrAbsent === detectedA;
    if (!pOk || !aOk) {
      return {
        verified: false,
        mismatch: true,
        message:
          `Count mismatch — portal says ${ocrPresent ?? '?'}P / ${ocrAbsent ?? '?'}A, ` +
          `but we counted ${detectedP} green / ${detectedA} red. ` +
          `Upload a clearer full-screen photo, or fix the days before applying.`
      };
    }
    if (ocrPresent == null || ocrAbsent == null) {
      return {
        verified: false,
        mismatch: false,
        message: 'Only one portal total was readable. Double-check the detected days before applying.'
      };
    }
    return {
      verified: true,
      mismatch: false,
      message: `Verified: ${detectedP} present, ${detectedA} absent match the portal footer.`
    };
  }

  async function analyzeFile(file, onProgress) {
    if (onProgress) onProgress('Reading image…');
    const img = await loadImageFromFile(file);
    const { canvas, ctx, w, h } = drawScaled(img);

    if (onProgress) onProgress('Reading subject & month (OCR)…');
    const Tesseract = await ensureTesseract();

    // Full page for month/year + footer counts
    const full = await Tesseract.recognize(canvas, 'eng', {
      logger: m => {
        if (m.status === 'recognizing text' && onProgress) {
          onProgress(`Reading text… ${Math.round((m.progress || 0) * 100)}%`);
        }
      }
    });
    const rawText = full?.data?.text || '';

    // Extra pass on top band for subject title (less noise from calendar numbers)
    let subjectName = parseSubjectName(rawText);
    let headerText = '';
    try {
      const topBand = cropBand(canvas, 0.02, 0.24);
      const top = await Tesseract.recognize(topBand, 'eng');
      headerText = top?.data?.text || '';
      const topSubject = parseSubjectName(headerText);
      if (topSubject && topSubject.length >= 3) subjectName = topSubject;
    } catch (err) {
      console.warn('Focused OCR pass failed; using full-page text.', err);
    }

    const { month, year } = parseMonthYear(`${headerText}\n${rawText}`);
    const { presentCount, absentCount } = parseFooterCounts(rawText);

    if (!month || !year) {
      return {
        subjectName,
        year: year || new Date().getFullYear(),
        month: month || (new Date().getMonth() + 1),
        monthLabel: null,
        days: [],
        presentDays: [],
        absentDays: [],
        ocrPresent: presentCount,
        ocrAbsent: absentCount,
        rawText,
        confidence: 'low',
        verified: false,
        mismatch: true,
        verifyMessage: 'Could not read month/year (e.g. JUL 2026). Upload a clearer screenshot.',
        fileName: file.name || 'screenshot'
      };
    }

    if (onProgress) onProgress('Colouring green = present, red = absent…');
    const color = detectDayColors(ctx, w, h, year, month, presentCount, absentCount);
    const verify = verifyCounts(color.presentDays, color.absentDays, presentCount, absentCount);

    let confidence = 'low';
    if (verify.mismatch) confidence = 'mismatch';
    else if (verify.verified) confidence = 'verified';

    return {
      subjectName,
      year,
      month,
      monthLabel: ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][month],
      days: color.days,
      presentDays: color.presentDays,
      absentDays: color.absentDays,
      ocrPresent: presentCount,
      ocrAbsent: absentCount,
      rawText,
      confidence,
      verified: verify.verified,
      mismatch: verify.mismatch,
      verifyMessage: verify.message,
      reason: color.reason || null,
      fileName: file.name || 'screenshot'
    };
  }

  function normalizeName(name) {
    return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  }

  function findSubjectByName(subjects, name) {
    const n = normalizeName(name);
    if (!n) return null;
    return subjects.find(s => normalizeName(s.name) === n)
      || subjects.find(s => normalizeName(s.name).includes(n) || n.includes(normalizeName(s.name)))
      || null;
  }

  /**
   * Apply only PRESENT / ABSENT rows. Skips holidays. Appends by subject name.
   */
  async function applyToApp(parsed, { subjectId, subjectName, year, month } = {}) {
    const yearNumber = Number(year || parsed.year);
    const monthNumber = Number(month || parsed.month);
    if (!Number.isInteger(yearNumber) || yearNumber < 2000 || yearNumber > 2100
      || !Number.isInteger(monthNumber) || monthNumber < 1 || monthNumber > 12) {
      throw new Error('Choose a valid month and year on the confirm screen.');
    }
    if (!Array.isArray(parsed.days)) throw new Error('No readable attendance days were found.');
    const lastDay = DateUtils.daysInMonth(yearNumber, monthNumber - 1);
    const invalidDay = parsed.days.find(({ day, status }) =>
      (status === 'PRESENT' || status === 'ABSENT')
      && (!Number.isInteger(day) || day < 1 || day > lastDay)
    );
    if (invalidDay) throw new Error(`Day ${invalidDay.day} is not valid for the selected month.`);

    let sid = subjectId;
    if (!sid) {
      const name = (subjectName || parsed.subjectName || '').trim();
      if (!name) throw new Error('Subject name missing');
      const existing = findSubjectByName(App.state.subjects, name);
      if (existing) {
        sid = existing.id;
      } else {
        const color = [APP_CONFIG.color, '#ec4899', '#10b981', '#f59e0b', '#06b6d4', '#8b5cf6'][
          App.state.subjects.length % 6
        ];
        sid = await AttendanceDB.addSubject({
          name,
          code: '',
          teacher: '',
          classesPerWeek: 4,
          targetPercentage: App.state.settings?.defaultTarget || APP_CONFIG.defaultTarget,
          startDate: `${yearNumber}-${String(monthNumber).padStart(2, '0')}-01`,
          endDate: null,
          color
        });
        await App.loadAll();
      }
    }

    let added = 0;
    let updated = 0;
    let skippedHoliday = 0;
    const classTime = '00:00';

    for (const { day, status } of parsed.days) {
      if (status !== 'PRESENT' && status !== 'ABSENT') continue;
      const dateStr = `${yearNumber}-${String(monthNumber).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

      // Holiday days are never written. Count them once, skip.
      if (App.isHoliday && App.isHoliday(dateStr)) {
        skippedHoliday++;
        continue;
      }

      const existing = App.state.attendance.find(
        r => r.subjectId === sid && r.date === dateStr && (r.classTime === classTime || !r.classTime)
      );

      try {
        await App.markAttendance(sid, dateStr, classTime, status);
        if (existing) updated++;
        else added++;
      } catch (err) {
        // Only treat a genuine holiday block as a skip; anything else is a
        // real failure that the caller must see (no silent data loss).
        if (App.isHoliday && App.isHoliday(dateStr)) {
          skippedHoliday++;
        } else {
          throw err;
        }
      }
    }

    await App.loadAll();
    return { subjectId: sid, added, updated, skippedHoliday };
  }

  return {
    analyzeFile,
    applyToApp,
    findSubjectByName,
    normalizeName,
    parseMonthYear,
    parseFooterCounts,
    parseSubjectName,
    pixelClass,
    detectDayColors,
    verifyCounts
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = ScreenshotImport;
}
