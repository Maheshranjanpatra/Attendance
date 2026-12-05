/**
 * engine.js
 * ---------------------------------------------------------------------------
 * Pure attendance-math module. No DOM, no IndexedDB, no side effects.
 * Every function takes plain numbers/objects and returns plain numbers/objects
 * so it can be unit tested in isolation and reused by both the UI and (later)
 * a notifications/background-sync layer.
 *
 * CORE FORMULA
 *   Attendance % = (Present + OD*) / Total Conducted Classes × 100
 *   * OD counts as Present by default (configurable via odCountsAsPresent)
 *   Total Conducted Classes = Present + Absent + OD   (Holidays & Cancelled
 *   classes are NEVER part of the conducted count).
 *
 * All intermediate math uses full floating point precision. Only the last
 * step before displaying a number to the user should round it.
 * ---------------------------------------------------------------------------
 */

const AttendanceEngine = (() => {

  /** Round only for display. Internal math must never call this early. */
  function round(value, decimals = 2) {
    if (!isFinite(value)) return value;
    const f = Math.pow(10, decimals);
    return Math.round((value + Number.EPSILON) * f) / f;
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  /**
   * Effective "present" count given the OD policy.
   * OD counts as present by default; if disabled, OD is tracked separately
   * and does NOT contribute to the present-equivalent count (but still
   * counts toward classes conducted).
   */
  function effectivePresent(present, od, odCountsAsPresent = true) {
    return odCountsAsPresent ? present + od : present;
  }

  /**
   * Core attendance percentage calculation.
   * @returns {{percentage:number, conducted:number, effectivePresent:number}}
   */
  function calculateAttendance(present, absent, od, odCountsAsPresent = true) {
    present = present || 0; absent = absent || 0; od = od || 0;
    const conducted = present + absent + od;
    const effPresent = effectivePresent(present, od, odCountsAsPresent);

    if (conducted === 0) {
      // Edge case: no classes conducted yet. Percentage is undefined —
      // we report 100% only conceptually as "nothing to worry about yet".
      // UI should treat conducted===0 as a distinct "No data" state rather
      // than displaying a misleading number.
      return { percentage: 0, conducted: 0, effectivePresent: 0, hasData: false };
    }

    const percentage = clamp((effPresent / conducted) * 100, 0, 100);
    return { percentage, conducted, effectivePresent: effPresent, hasData: true };
  }

  /**
   * Maximum number of FUTURE classes that can be missed (absent) while the
   * attendance percentage stays >= target, assuming every other future class
   * is attended.
   *
   * Derivation:
   *   Let P = effective present so far, C = conducted so far, x = future skips.
   *   We require:      P / (C + x) >= target/100
   *              =>    x <= P * 100/target - C
   *
   * If target is 0, any number of skips is "safe" (capped for sanity).
   * Returns 0 (never negative) when already below target.
   */
  function calculateClassesCanSkip(present, absent, od, targetPercentage, odCountsAsPresent = true) {
    const { conducted, effectivePresent: P, hasData } = calculateAttendance(present, absent, od, odCountsAsPresent);
    if (!hasData) return 0;
    if (targetPercentage <= 0) return Infinity;

    const maxTotal = (P * 100) / targetPercentage; // max conducted classes allowed
    const skips = Math.floor(maxTotal - conducted);
    return Math.max(0, skips);
  }

  /**
   * Minimum number of CONSECUTIVE future classes that must be attended
   * (all marked Present, no absences) to reach the target percentage.
   *
   * Derivation:
   *   (P + n) / (C + n) >= target/100
   *   => n >= (target/100 * C - P) / (1 - target/100)     [target < 100]
   *
   * Special case target = 100:
   *   100% is only reachable if there are currently zero non-present
   *   (absent) classes; otherwise it is mathematically impossible to reach
   *   exactly 100% again with a finite number of future classes.
   *
   * @returns {{classesNeeded:number, reachable:boolean, projected:number}}
   */
  function calculateClassesNeeded(present, absent, od, targetPercentage, odCountsAsPresent = true) {
    const { conducted, effectivePresent: P, hasData } = calculateAttendance(present, absent, od, odCountsAsPresent);

    if (!hasData) {
      return { classesNeeded: 0, reachable: true, projected: 0 };
    }

    const currentPct = (P / conducted) * 100;
    if (!(targetPercentage >= 0 && targetPercentage <= 100)) {
      return { classesNeeded: Infinity, reachable: false, projected: round(currentPct) };
    }
    if (currentPct >= targetPercentage) {
      return { classesNeeded: 0, reachable: true, projected: round(currentPct) };
    }

    if (targetPercentage >= 100) {
      const nonPresent = conducted - P;
      if (nonPresent > 0) {
        return { classesNeeded: Infinity, reachable: false, projected: round(currentPct) };
      }
      return { classesNeeded: 0, reachable: true, projected: round(currentPct) };
    }

    const t = targetPercentage / 100;
    const raw = (t * conducted - P) / (1 - t);
    const n = Math.max(0, Math.ceil(raw - 1e-9)); // tiny epsilon guards float noise
    const projected = ((P + n) / (conducted + n)) * 100;
    return { classesNeeded: n, reachable: true, projected: round(projected) };
  }

  /**
   * Projects attendance percentage into the future given a plan:
   * how many classes remain, and how many of those are planned as
   * absent / OD (the rest are assumed present).
   */
  function calculateProjectedAttendance(present, absent, od, futureClasses, plannedAbsences = 0, plannedOD = 0, odCountsAsPresent = true) {
    futureClasses = Math.max(0, futureClasses || 0);
    plannedAbsences = clamp(plannedAbsences || 0, 0, futureClasses);
    plannedOD = clamp(plannedOD || 0, 0, futureClasses - plannedAbsences);
    const plannedPresent = futureClasses - plannedAbsences - plannedOD;

    const newPresent = (present || 0) + plannedPresent;
    const newAbsent = (absent || 0) + plannedAbsences;
    const newOD = (od || 0) + plannedOD;

    const result = calculateAttendance(newPresent, newAbsent, newOD, odCountsAsPresent);
    return { ...result, percentage: round(result.percentage) };
  }

  /**
   * Severity classification. Does not rely on color alone — always paired
   * with a text label + icon key in the UI layer.
   *
   * SAFE      : percentage >= target  (target met or exceeded)
   * WARNING   : percentage within [target - WARNING_MARGIN, target)
   *             i.e. slightly below target — close but not safe yet
   * RECOVERY  : percentage below that band, but reaching target needs a
   *             realistic number of consecutive classes (<= RECOVERY_CAP)
   * CRITICAL  : percentage well below target and NOT realistically recoverable
   *             (e.g. target=100 with existing absences, or classesNeeded
   *             exceeds the recovery cap)
   */
  const SAFE_MARGIN = 0;      // at or above target counts as Safe
  const WARNING_MARGIN = 3;   // within 3 points below target still Warning
  const RECOVERY_CAP = 60;    // classes needed beyond this => critical, not recovery

  function getSeverity(percentage, targetPercentage, classesNeededInfo = null) {
    // Target met or exceeded → Safe
    if (percentage >= targetPercentage) {
      return { level: 'SAFE', label: 'You\'re good', icon: 'shield-check' };
    }
    // Slightly below target → Warning
    if (percentage >= targetPercentage - WARNING_MARGIN) {
      return { level: 'WARNING', label: 'On thin ice', icon: 'alert-triangle' };
    }
    // Further below target → Recovery or Critical
    const needed = classesNeededInfo && classesNeededInfo.reachable
      ? classesNeededInfo.classesNeeded
      : Infinity;

    if (needed <= RECOVERY_CAP) {
      return { level: 'RECOVERY', label: 'Comeback arc', icon: 'trending-up' };
    }
    return { level: 'CRITICAL', label: 'SOS mode', icon: 'alert-octagon' };
  }

  /**
   * Aggregates a flat list of attendance records into totals.
   * records: [{status: 'PRESENT'|'ABSENT'|'OD'|'CANCELLED', date, subjectId, ...}]
   * Holidays are passed separately (as a count) since they live in their own store.
   */
  function aggregateRecords(records, odCountsAsPresent = true) {
    let present = 0, absent = 0, od = 0, cancelled = 0;
    for (const r of records) {
      switch (r.status) {
        case 'PRESENT': present++; break;
        case 'ABSENT': absent++; break;
        case 'OD': od++; break;
        case 'CANCELLED': cancelled++; break;
      }
    }
    const attendance = calculateAttendance(present, absent, od, odCountsAsPresent);
    return { present, absent, od, cancelled, ...attendance };
  }

  function getMonthlyStatistics(records, odCountsAsPresent = true) {
    return aggregateRecords(records, odCountsAsPresent);
  }

  function getSemesterStatistics(records, odCountsAsPresent = true) {
    return aggregateRecords(records, odCountsAsPresent);
  }

  function getAcademicYearStatistics(records, odCountsAsPresent = true) {
    return aggregateRecords(records, odCountsAsPresent);
  }

  /**
   * Estimates classes remaining between two dates for a subject that meets
   * `classesPerWeek` times a week, excluding known holiday dates.
   * Simple model: (whole weeks * classesPerWeek) + partial-week fraction,
   * then subtracts a proportional share of holidays that fall in range.
   */
  function estimateRemainingClasses(fromDate, toDate, classesPerWeek, holidayDatesInRange = []) {
    if (!classesPerWeek || classesPerWeek <= 0) return 0;
    const from = new Date(fromDate);
    const to = new Date(toDate);
    if (to <= from) return 0;

    const msPerDay = 24 * 60 * 60 * 1000;
    const totalDays = Math.round((to - from) / msPerDay);
    const perDayRate = classesPerWeek / 7;
    let estimate = totalDays * perDayRate;

    // Reduce estimate for holidays falling in range, proportionally.
    estimate -= (holidayDatesInRange.length || 0) * perDayRate;

    return Math.max(0, Math.round(estimate));
  }

  return {
    round,
    clamp,
    calculateAttendance,
    calculateClassesCanSkip,
    calculateClassesNeeded,
    calculateProjectedAttendance,
    getSeverity,
    aggregateRecords,
    getMonthlyStatistics,
    getSemesterStatistics,
    getAcademicYearStatistics,
    estimateRemainingClasses,
    SAFE_MARGIN, WARNING_MARGIN, RECOVERY_CAP
  };
})();

// Export for potential future bundling / testing (Node) while staying a
// plain global in the browser (no build step required).
if (typeof module !== 'undefined' && module.exports) {
  module.exports = AttendanceEngine;
}
