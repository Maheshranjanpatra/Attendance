/**
 * ui.js — all DOM rendering. Talks to App (state/actions) and AttendanceEngine
 * (math) but never touches IndexedDB directly.
 */

const UI = (() => {
    const APP_VERSION = `v.${APP_CONFIG.version}`;
  const viewRoot = () => document.getElementById('view-root');
  const modalRoot = () => document.getElementById('modal-root');
  const toastRoot = () => document.getElementById('toast-root');

  // ------------------------------------------------------------- Utilities
  function el(html) {
    const t = document.createElement('template');
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  }

  /** Prevent XSS when interpolating user/import strings into HTML. */
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Subject colours are user/import-controlled. Only accept hex colours before
  // placing them in CSS declarations; fall back to the app accent otherwise.
  function safeCssColor(value, fallback = APP_CONFIG.color || '#6366f1') {
    const color = String(value || '').trim();
    return /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color) ? color : fallback;
  }

  function severityBadge(severity, size = 'md') {
    return `<span class="badge badge-${severity.level.toLowerCase()} badge-${size}">
      <span class="badge-icon">${Icons[toCamel(severity.icon)] || ''}</span>
      <span>${severity.label}</span>
    </span>`;
  }

  function toCamel(kebab) {
    return kebab.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  }

  function pct(n) {
    if (!isFinite(n)) return '—';
    return `${AttendanceEngine.round(n, 1)}%`;
  }

  function circularIndicator(percentage, size = 92, severityLevel = '') {
    const r = (size / 2) - 8;
    const c = 2 * Math.PI * r;
    const offset = c - (Math.min(100, Math.max(0, percentage)) / 100) * c;
    const sevCls = severityLevel ? ` sev-${String(severityLevel).toLowerCase()}` : '';
    return `
    <svg class="ring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      <circle class="ring-bg" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-width="8" fill="none"/>
      <circle class="ring-fg${sevCls}" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-width="8" fill="none"
        stroke-dasharray="${c}" stroke-dashoffset="${offset}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
      <text x="50%" y="50%" class="ring-text" dominant-baseline="middle" text-anchor="middle">${AttendanceEngine.round(percentage, 1)}%</text>
    </svg>`;
  }

  function progressBar(percentage, severityLevel) {
    const w = Math.min(100, Math.max(0, percentage));
    return `<div class="progress"><div class="progress-fill sev-${severityLevel.toLowerCase()}" style="width:${w}%"></div></div>`;
  }

  function toast(message, opts = {}) {
    const style = opts.style || 'pill'; // pill | utility
    if (style === 'utility') {
      const node = el(`<div class="notif-utility" role="status">
        <span class="notif-utility-icon" aria-hidden="true">${Icons.bell || ''}</span>
        <div class="notif-utility-text">
          <strong>${escapeHtml(opts.title || 'Reminder')}</strong>
          <span>${escapeHtml(message)}</span>
        </div>
      </div>`);
      toastRoot().appendChild(node);
      requestAnimationFrame(() => node.classList.add('show'));
      setTimeout(() => { node.classList.remove('show'); setTimeout(() => node.remove(), 320); }, opts.duration || 4500);
      return;
    }
    // Style 2 — bottom pill
    const node = el(`<div class="notif-pill" role="status">
      <span class="notif-pill-dot" aria-hidden="true"></span>
      <span class="notif-pill-text">${escapeHtml(message)}</span>
      ${opts.actionLabel ? `<button type="button" class="notif-pill-action">${escapeHtml(opts.actionLabel)}</button>` : ''}
    </div>`);
    if (opts.actionLabel && opts.onAction) {
      node.querySelector('.notif-pill-action').addEventListener('click', () => {
        opts.onAction();
        node.remove();
      });
    }
    toastRoot().appendChild(node);
    requestAnimationFrame(() => node.classList.add('show'));
    setTimeout(() => { node.classList.remove('show'); setTimeout(() => node.remove(), 280); }, opts.duration || 3500);
  }

  function showUpdateCard({ title, body, buttonLabel, onConfirm }) {
    if (document.getElementById('notif-update-card')) return;
    const defaultBody = 'Fresh features and fixes are ready. Takes under a second — your attendance data stays on this device.';
    const wrap = el(`<div class="notif-update-backdrop" id="notif-update-card">
      <div class="notif-update-card neon-update" role="dialog" aria-modal="true">
        <div class="notif-update-icon">${Icons.rocketUp || Icons.download || Icons.bell || ''}</div>
        <h3 class="notif-update-title">${escapeHtml(title || 'A new version is available!')}</h3>
        <p class="notif-update-body">${escapeHtml(body || defaultBody)}</p>
        <button type="button" class="notif-update-btn" id="notif-update-btn">${escapeHtml(buttonLabel || 'Update now')}</button>
      </div>
    </div>`);
    document.body.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add('show'));
    wrap.querySelector('#notif-update-btn').onclick = () => {
      wrap.classList.remove('show');
      setTimeout(() => wrap.remove(), 280);
      if (onConfirm) onConfirm();
    };
  }

  function openModal(innerHtml, { title = '', wide = false } = {}) {
    modalRoot().innerHTML = `
      <div class="modal-backdrop">
        <div class="modal-sheet ${wide ? 'modal-wide' : ''}">
          <div class="modal-header">
            <h3>${escapeHtml(title)}</h3>
            <button class="icon-btn modal-close" aria-label="Close">${Icons.close}</button>
          </div>
          <div class="modal-body">${innerHtml}</div>
        </div>
      </div>`;
    modalRoot().querySelector('.modal-close').addEventListener('click', closeModal);
    modalRoot().querySelector('.modal-backdrop').addEventListener('click', (e) => {
      if (e.target.classList.contains('modal-backdrop')) closeModal();
    });
    requestAnimationFrame(() => modalRoot().querySelector('.modal-sheet').classList.add('show'));
  }
  function closeModal() { modalRoot().innerHTML = ''; }

  function confirmDialog(message, onConfirm, confirmLabel = 'Delete') {
    openModal(`
      <p class="confirm-text">${message}</p>
      <div class="modal-actions">
        <button class="btn btn-ghost" data-action="cancel">Cancel</button>
        <button class="btn btn-danger" data-action="confirm">${escapeHtml(confirmLabel)}</button>
      </div>
    `, { title: 'Please confirm' });
    modalRoot().querySelector('[data-action="cancel"]').addEventListener('click', closeModal);
    modalRoot().querySelector('[data-action="confirm"]').addEventListener('click', () => {
      closeModal();
      onConfirm();
    });
  }

  // -------------------------------------------------------------- Nav / Router
  const VIEWS = ['dashboard', 'calendar', 'statistics', 'subjects', 'settings'];

  function repositionNavIndicator(animate = true) {
    const cutout = document.getElementById('nav-cutout');
    const activeBtn = document.querySelector('.nav-btn.active');
    const nav = document.getElementById('bottom-nav');
    if (!cutout || !activeBtn || !nav) return;
    const navRect = nav.getBoundingClientRect();
    const rect = activeBtn.getBoundingClientRect();
    const centerLeft = (rect.left - navRect.left) + (rect.width / 2);
    const half = cutout.offsetWidth / 2 || 32;
    cutout.style.transition = animate
      ? 'transform 0.5s cubic-bezier(0.5, 1.5, 0.4, 1)'
      : 'none';
    cutout.style.transform = `translate3d(${centerLeft - half}px, 0, 0)`;
  }

  async function navigate(view, { animateNav = true } = {}) {
    closeSideMenu();
    App.state.currentView = view;
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    const activeBtn = document.querySelector('.nav-btn.active');
    if (activeBtn && animateNav) {
      activeBtn.classList.remove('nav-pop');
      void activeBtn.offsetWidth; // restart animation on rapid re-taps
      activeBtn.classList.add('nav-pop');
    }
    repositionNavIndicator(animateNav);
    await render();
  }

  async function render() {
    const view = App.state.currentView;
    if (view === 'dashboard') return renderDashboard();
    if (view === 'calendar') return renderCalendar();
    if (view === 'statistics') return renderStatistics();
    if (view === 'subjects') return renderSubjects();
    if (view === 'settings') return renderSettings();
  }

  // -------------------------------------------------------------- Dashboard
  function greeting() {
    const name = (App.state.settings?.userName || '').trim();
    const first = name ? name.split(/\s+/)[0] : '';
    const h = new Date().getHours();
    const lines = first ? [
      h < 12 ? `Good morning, ${first}. Let’s make today a steady start.` :
      h < 17 ? `Hi ${first}. I’m here to help you stay on top of things.` :
               `Good evening, ${first}. Let’s check in on your progress.`
    ] : [
      h < 12 ? 'Good morning. Ready for a fresh start?' :
      h < 17 ? 'A quick check-in can make the week easier.' :
               'Good evening. Let’s see how things are going.'
    ];
    return lines[0];
  }

  function partnerLine() {
    const opts = [
      'A thoughtful study partner for keeping track, planning ahead, and getting back on course.',
      'No pressure or judgement. We’ll take your classes one day at a time.',
      'Your progress is yours; I’m here to help make it easier to follow.'
    ];
    return opts[Math.floor(Date.now() / 86400000) % opts.length];
  }

  function overallStats() {
    // Semester-scoped + per-subject startDate/endDate (same rules as subjectStats).
    const settings = App.state.settings;
    const today = DateUtils.todayStr();
    const sem = DateUtils.semesterForDate(today, settings.semesters);
    let rangeLabel = 'All time';
    if (sem) rangeLabel = sem.name;

    // Union of each subject's scoped records so pre-startDate noise is excluded.
    const seen = new Set();
    const records = [];
    for (const s of App.state.subjects) {
      for (const r of App.recordsForStats(s)) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        records.push(r);
      }
    }
    // Orphan attendance (subject deleted) still excluded — by design.

    const odFlag = settings.odCountsAsPresent;
    const agg = AttendanceEngine.aggregateRecords(records, odFlag);
    let weightSum = 0, targetWeighted = 0;
    for (const s of App.state.subjects) {
      const st = App.subjectStats(s);
      if (st.conducted > 0) { weightSum += st.conducted; targetWeighted += st.target * st.conducted; }
    }
    const target = weightSum > 0 ? targetWeighted / weightSum : settings.defaultTarget;
    const needed = AttendanceEngine.calculateClassesNeeded(agg.present, agg.absent, agg.od, target, odFlag);
    const severity = agg.hasData ? AttendanceEngine.getSeverity(agg.percentage, target, needed) : { level: 'WARNING', label: 'Waiting on you', icon: 'alert-triangle' };
    return { ...agg, target, severity, rangeLabel };
  }

  function renderDashboard() {
    const overall = overallStats();
    const today = DateUtils.todayStr();
    const todaySlots = App.state.subjects.flatMap(subject =>
      App.slotsForSubjectDate(subject.id, today).map(classTime => ({
        subject,
        classTime,
        status: App.recordFor(subject.id, today, classTime)?.status || ''
      }))
    );
    const todayIsHoliday = App.isHoliday(today);
    const needsMark = !todayIsHoliday && App.todayNeedsPresentMark(today);
    const actionableCount = todaySlots.filter(s => !s.status).length;

    // Box 1 — attendance alerts (full width)
    const lowSubjects = App.state.subjects
      .map(s => ({ subject: s, st: App.subjectStats(s) }))
      .filter(({ st }) => st.hasData && (st.percentage < st.target || !st.needed.reachable)
        && st.needed.classesNeeded !== 0);

    const box1 = lowSubjects.length === 0 ? '' : `
      <section class="home-box home-box-alert" role="status">
        <div class="home-box-head">
          <span class="home-box-icon warn">${Icons.alertTriangle}</span>
          <span class="home-box-title">Attendance recovery (${lowSubjects.length})</span>
        </div>
        <div class="home-recovery-list">${lowSubjects.map(({ subject, st }) => {
          const n = st.needed.classesNeeded;
          const advice = st.needed.reachable
            ? `Attend the next <strong>${n}</strong> class${n === 1 ? '' : 'es'} in a row`
            : (Number(st.target) === 100 ? 'Target can no longer be reached' : 'Invalid target. Edit this subject');
          return `<button type="button" class="home-recovery-row" data-goto-subject="${subject.id}" style="--accent:${safeCssColor(subject.color)}">
            <span class="home-recovery-top">
              <strong>${escapeHtml(subject.name)}</strong>
              <span>${pct(st.percentage)} / target ${escapeHtml(st.target)}%</span>
            </span>
            <span class="home-recovery-need">${advice}</span>
          </button>`;
        }).join('')}</div>
      </section>`;

    // Box 2 — semester check (full width)
    const box2 = `
      <section class="home-box home-box-semester">
        <div class="home-sem-left">
          ${circularIndicator(overall.hasData ? overall.percentage : 0, 72, overall.severity?.level)}
          <div class="home-sem-meta">
            <strong>Semester check</strong>
            <span>${escapeHtml(overall.rangeLabel || 'All time')} · aim ${AttendanceEngine.round(overall.target, 1)}%</span>
          </div>
        </div>
        <div class="home-sem-right">${severityBadge(overall.severity, 'sm')}</div>
      </section>`;

    // Box 3 — your subjects (left square in pair)
    const subjectsHtml = App.state.subjects.length === 0
      ? `<p class="detail-note" style="margin:0">No subjects yet.</p>`
      : App.state.subjects.map(s => {
          const st = App.subjectStats(s);
          return `<button type="button" class="home-subj-row" data-goto-subject="${s.id}" style="--accent:${safeCssColor(s.color)}">
            <span class="subject-dot"></span>
            <span class="home-subj-name">${escapeHtml(s.name)}</span>
            <span class="home-subj-pct">${st.hasData ? pct(st.percentage) : '—'}</span>
          </button>`;
        }).join('');

    const box3 = `
      <section class="home-box home-box-square home-box-subjects">
        <div class="home-sq-head">
          <span>Subjects</span>
          <span>${App.state.subjects.length}</span>
        </div>
        <div class="home-subj-list home-sq-scroll">${subjectsHtml}</div>
        <button type="button" class="btn btn-secondary full-width home-sq-btn" id="home-goto-subjects">All subjects</button>
      </section>`;

    // Box 4 — upcoming exams (right square)
    const upcoming = App.upcomingExams(today).slice(0, 3);
    const examPreview = upcoming.length
      ? upcoming.map(exam => {
          const subject = App.state.subjects.find(s => s.id === exam.subjectId);
          return `<div class="home-exam-chip" style="--accent:${safeCssColor(subject?.color)}">
            <strong>${escapeHtml(subject?.name || 'Subject')}</strong>
            <span>${escapeHtml(DateUtils.relativeLabel(exam.date))}</span>
          </div>`;
        }).join('')
      : `<p class="detail-note" style="margin:0">No exams lined up.</p>`;

    const box4 = `
      <section class="home-box home-box-square home-box-exams">
        <div class="home-sq-kicker">UPCOMING EXAMS</div>
        <div class="home-exam-icon">${Icons.flag || Icons.calendar || ''}</div>
        <div class="home-exam-preview home-sq-scroll">${examPreview}</div>
        <button type="button" class="btn btn-secondary full-width home-sq-btn" id="upcoming-exams-calendar">Open calendar</button>
      </section>`;

    // Box 5 — today's classes (full width) + mark-all button
    const todayPreview = todaySlots.map(({ subject, classTime, status }) => `
      <div class="home-today-row">
        <span class="subject-dot" style="background:${safeCssColor(subject.color)}"></span>
        <span class="home-today-name">${escapeHtml(subject.name)}</span>
        <span class="home-today-time">${classTime === '00:00' ? 'Flex' : escapeHtml(classTime)}</span>
        <span class="home-today-st ${status ? 'st-' + status.toLowerCase() : 'st-none'}">${status ? statusLabel(status) : 'Not marked'}</span>
      </div>`).join('') || `<p class="detail-note" style="margin:0">${todayIsHoliday ? 'Holiday. No classes scheduled.' : 'No classes scheduled today.'}</p>`;

    const markButton = needsMark
      ? `<button type="button" class="btn btn-primary full-width" id="mark-all-present" style="margin-top:12px">
          ${Icons.check}<span>Mark all present (${actionableCount})</span>
        </button>`
      : '';

    const box5 = `
      <section class="home-box home-box-today">
        <div class="home-sq-head">
          <span>${todayIsHoliday ? 'Holiday &middot; manual records' : 'Today&rsquo;s classes'}</span>
          <span>${todaySlots.length} class${todaySlots.length === 1 ? '' : 'es'}</span>
        </div>
        <div class="home-today-list">${todayPreview}</div>
        ${markButton}
      </section>`;

    viewRoot().innerHTML = `
      <header class="page-header home-header">
        <p class="greeting">${greeting()}</p>
        <h1>${App.state.subjects.length ? 'Your day, scored' : 'Let’s set this up'}</h1>
      </header>
      <div class="home-grid">
        ${box1}
        ${box2}
        <div class="home-grid-pair">
          ${box3}
          ${box4}
        </div>
        ${box5}
      </div>
    `;

    viewRoot().querySelectorAll('[data-goto-subject]').forEach(row => {
      row.addEventListener('click', () => openSubjectDetail(Number(row.dataset.gotoSubject)));
    });

    document.getElementById('mark-all-present')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      if (button.disabled) return;
      if (!App.todayNeedsPresentMark(today)) {
        toast('Everything for today is already marked.');
        return;
      }
      button.disabled = true;
      try {
        const marked = await App.markAllClassesPresent(today);
        toast(marked ? `${marked} class${marked === 1 ? '' : 'es'} marked present.` : 'Nothing to mark — cancelled classes were left alone.');
        renderDashboard();
      } catch (err) {
        button.disabled = false;
        toast(err.message || 'Could not mark classes present.');
      }
    });

    document.getElementById('upcoming-exams-calendar')?.addEventListener('click', () => {
      App.state.calendarCursor = today;
      navigate('calendar');
    });
    document.getElementById('home-goto-subjects')?.addEventListener('click', () => navigate('subjects'));
  }

  function statusLabel(status) {
    return { PRESENT: 'Present', ABSENT: 'Absent', OD: 'OD', CANCELLED: 'Cancelled' }[status] || status;
  }

  function markToast(status) {
    return {
      PRESENT: 'Marked present.',
      ABSENT: 'Absence recorded.',
      OD: 'OD recorded.',
      CANCELLED: 'Class marked as cancelled.'
    }[status] || `Marked ${statusLabel(status)}`;
  }

  // --------------------------------------------------------------- Subjects
  function renderSubjects() {
    const cards = App.state.subjects.map(s => {
      const st = App.subjectStats(s);
      const skipOrNeed = st.hasData
        ? (st.percentage >= st.target
            ? (st.canSkip > 0
                ? `You can miss <strong>${isFinite(st.canSkip) ? st.canSkip : '∞'}</strong> more class${st.canSkip === 1 ? '' : 'es'} and stay on target`
                : `You’re on target. Keep an eye on upcoming classes`)
            : (st.needed.reachable
                ? `Attend the next <strong>${st.needed.classesNeeded}</strong> class${st.needed.classesNeeded === 1 ? '' : 'es'} to reach your target`
                : `Consider adjusting your target or attending more classes`))
        : 'No classes recorded yet. Mark one to get started.';

      return `
      <div class="card subject-card" style="--accent:${safeCssColor(s.color)}">
        <div class="subject-card-top">
          <div>
            <div class="subject-card-name">${escapeHtml(s.name)}</div>
            <div class="subject-card-sub">${s.classesPerWeek || 0} classes/week · target ${s.targetPercentage ?? App.state.settings.defaultTarget}%</div>
          </div>
          <div class="subject-card-pct sev-${(st.severity.level || 'warning').toLowerCase()}">${st.hasData ? pct(st.percentage) : '—'}</div>
        </div>
        ${progressBar(st.hasData ? st.percentage : 0, st.severity.level)}
        <div class="subject-card-bottom">
          ${severityBadge(st.severity, 'sm')}
          <span class="subject-card-hint">${skipOrNeed}</span>
        </div>
        <div class="subject-card-actions">
          <button class="btn btn-ghost btn-sm" data-detail="${s.id}">Details</button>
          <button class="icon-btn" data-edit="${s.id}">${Icons.edit}</button>
          <button class="icon-btn" data-delete="${s.id}">${Icons.trash}</button>
        </div>
      </div>`;
    }).join('');

    viewRoot().innerHTML = `
      <header class="page-header page-header-row">
        <h1>Your subjects</h1>
        <button class="btn btn-primary btn-sm" id="add-subject-btn">${Icons.plus}<span>Add</span></button>
      </header>
      <div class="subject-cards">${cards || `<div class="empty-note card">Add a subject to start tracking your attendance.</div>`}</div>
    `;

    document.getElementById('add-subject-btn').addEventListener('click', () => openSubjectForm());
    viewRoot().querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => openSubjectForm(Number(b.dataset.edit))));
    viewRoot().querySelectorAll('[data-detail]').forEach(b => b.addEventListener('click', () => openSubjectDetail(Number(b.dataset.detail))));
    viewRoot().querySelectorAll('[data-delete]').forEach(b => b.addEventListener('click', () => {
      const id = Number(b.dataset.delete);
      const subject = App.state.subjects.find(s => s.id === id);
      confirmDialog(`Delete "${escapeHtml(subject.name)}" and all its attendance records? This cannot be undone.`, async () => {
        await AttendanceDB.deleteSubject(id);
        await App.loadAll();
        renderSubjects();
        toast('Subject gone. One less thing on the plate.');
      });
    }));
  }

  const SWATCHES = ['#6366f1', '#ec4899', '#10b981', '#f59e0b', '#06b6d4', '#8b5cf6', '#ef4444', '#84cc16'];

  /** Prefer a color no other subject is using so calendar chips stay unique. */
  function usedSubjectColors(exceptId = null) {
    return new Set(
      App.state.subjects
        .filter(s => exceptId == null || s.id !== exceptId)
        .map(s => (s.color || '').toLowerCase())
    );
  }

  function nextUniqueColor(exceptId = null) {
    const used = usedSubjectColors(exceptId);
    const free = SWATCHES.find(c => !used.has(c.toLowerCase()));
    return free || SWATCHES[App.state.subjects.length % SWATCHES.length];
  }

  function isSubjectNameTaken(name, exceptId = null) {
    const n = (name || '').trim().toLowerCase();
    if (!n) return false;
    return App.state.subjects.some(s => (exceptId == null || s.id !== exceptId) && (s.name || '').trim().toLowerCase() === n);
  }

  function isSubjectColorTaken(color, exceptId = null) {
    const c = (color || '').toLowerCase();
    return usedSubjectColors(exceptId).has(c);
  }

  function openSubjectForm(subjectId = null) {
    const existing = subjectId ? App.state.subjects.find(s => s.id === subjectId) : null;
    const existingTimetable = subjectId ? App.state.timetable.filter(t => t.subjectId === subjectId) : [];
    const defaultColor = existing?.color || nextUniqueColor(subjectId);

    openModal(`
      <form id="subject-form" class="form">
        <label>Subject name<input required name="name" value="${escapeHtml(existing?.name || '')}" placeholder="e.g. Mathematics" autocomplete="off"></label>
        <div class="form-row">
          <label>Classes / week<input required type="number" min="0" max="20" name="classesPerWeek" value="${existing?.classesPerWeek ?? 5}"></label>
          <label>Target %<input required type="number" min="1" max="100" name="targetPercentage" value="${existing?.targetPercentage ?? App.state.settings.defaultTarget}"></label>
        </div>
        <label>Color <span class="section-sub">unique colors make the calendar clearer</span>
          <div class="swatches">
            ${SWATCHES.map(c => {
              const taken = isSubjectColorTaken(c, subjectId) && defaultColor !== c;
              return `<button type="button" class="swatch ${defaultColor === c ? 'selected' : ''} ${taken ? 'is-taken' : ''}" data-color="${c}" style="background:${c}" ${taken ? 'disabled title="Already used"' : ''}></button>`;
            }).join('')}
          </div>
          <input type="hidden" name="color" value="${defaultColor}">
        </label>

        <div class="timetable-editor">
          <div class="section-title" style="margin-top:8px">Weekly schedule <span class="section-sub">optional · powers Today&rsquo;s lineup</span></div>
          <div class="tt-quick card-inset">
            <p class="detail-note" style="margin:0 0 8px">Tap the days this subject meets, set a time, then Save Changes. Add custom slots below if a day meets at multiple times.</p>
            <div class="tt-day-chips" id="tt-day-chips">
              ${DateUtils.DAY_SHORT.map((d, i) => {
                const on = existingTimetable.some(t => t.dayOfWeek === i);
                return `<button type="button" class="tt-day-chip ${on ? 'on' : ''}" data-day="${i}">${d}</button>`;
              }).join('')}
            </div>
            <div class="form-row" style="margin-top:8px">
              <label>Shared time<input type="time" id="tt-shared-time" value="${existingTimetable[0]?.time || '09:00'}"></label>
            </div>
          </div>
          <div id="timetable-rows">
            ${existingTimetable.map(t => timetableRowHtml({ ...t, chipDriven: true })).join('')}
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="add-timetable-row">${Icons.plus}<span>Add custom slot</span></button>
        </div>

        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="cancel-subject">Cancel</button>
          <button type="submit" class="btn btn-primary">${existing ? 'Save Changes' : 'Create Subject'}</button>
        </div>
      </form>
    `, { title: existing ? 'Edit Subject' : 'New Subject' });

    modalRoot().querySelectorAll('.swatch').forEach(sw => sw.addEventListener('click', () => {
      modalRoot().querySelectorAll('.swatch').forEach(s => s.classList.remove('selected'));
      sw.classList.add('selected');
      modalRoot().querySelector('input[name="color"]').value = sw.dataset.color;
    }));

    document.getElementById('add-timetable-row').addEventListener('click', () => {
      const row = el(timetableRowHtml({}));
      document.getElementById('timetable-rows').appendChild(row);
      wireTimetableRow(row);
    });
    modalRoot().querySelectorAll('.timetable-row').forEach(wireTimetableRow);

    /**
     * Sync #timetable-rows from the current chip selection + shared time.
     * - Rows created by chips are tagged data-chip-day="N" so we know which
     *   rows are chip-driven and can be safely replaced when the user toggles
     *   a chip or changes the shared time.
     * - User-added custom rows (no data-chip-day) are preserved.
     */
    const syncChipRows = () => {
      const time = document.getElementById('tt-shared-time')?.value || '09:00';
      const container = document.getElementById('timetable-rows');
      if (!container) return;
      const selectedDays = [...modalRoot().querySelectorAll('.tt-day-chip.on')]
        .map(c => Number(c.dataset.day))
        .sort((a, b) => a - b);
      // Drop old chip-driven rows; keep custom ones.
      [...container.querySelectorAll('.timetable-row')].forEach(row => {
        if (row.dataset.chipDay !== undefined) row.remove();
      });
      // Recreate one row per selected day.
      for (const day of selectedDays) {
        const row = el(timetableRowHtml({ dayOfWeek: day, time, chipDriven: true }));
        row.dataset.chipDay = String(day);
        container.appendChild(row);
        wireTimetableRow(row);
      }
    };

    modalRoot().querySelectorAll('.tt-day-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        chip.classList.toggle('on');
        syncChipRows();
      });
    });

    document.getElementById('tt-shared-time')?.addEventListener('input', syncChipRows);

    document.getElementById('cancel-subject').addEventListener('click', closeModal);
    document.getElementById('subject-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const name = String(fd.get('name') || '').trim();
      const color = String(fd.get('color') || '').trim();
      if (name.length < 1) {
        toast('Give this subject a name.');
        return;
      }
      if (isSubjectNameTaken(name, subjectId)) {
        toast('That subject name is already used. Pick a unique name.');
        return;
      }
      if (isSubjectColorTaken(color, subjectId)) {
        toast('That color is already taken. Pick a free swatch.');
        return;
      }
      const payload = {
        name,
        code: existing?.code || '',
        teacher: existing?.teacher || '',
        classesPerWeek: Number(fd.get('classesPerWeek')),
        targetPercentage: Number(fd.get('targetPercentage')),
        startDate: existing?.startDate || DateUtils.todayStr(),
        endDate: existing?.endDate || null,
        color
      };

      const rows = modalRoot().querySelectorAll('.timetable-row');
      const timetableEntries = [];
      const seen = new Set();
      for (const row of rows) {
        const day = Number(row.querySelector('[name="ttDay"]').value);
        const time = row.querySelector('[name="ttTime"]').value;
        if (!time) continue;
        const key = `${day}|${time}`;
        if (seen.has(key)) continue;
        seen.add(key);
        timetableEntries.push({ dayOfWeek: day, time });
      }

      // Save the subject and its timetable as one IndexedDB transaction. A
      // failed timetable write can no longer leave a half-updated subject.
      await AttendanceDB.saveSubjectWithTimetable(
        existing ? { ...existing, ...payload } : payload,
        timetableEntries
      );

      await App.loadAll();
      closeModal();
      toast(existing ? 'Subject updated.' : 'Subject added.');
      render();
    });
  }

  function timetableRowHtml(t) {
    const days = DateUtils.DAY_SHORT;
    // `chipDriven: true` marks rows that came from the chip UI so they can be
    // safely replaced/removed by syncChipRows. User-added rows stay untagged.
    const chipAttr = t && t.chipDriven ? ` data-chip-day="${t.dayOfWeek}"` : '';
    return `<div class="timetable-row"${chipAttr}>
      <select name="ttDay">
        ${days.map((d, i) => `<option value="${i}" ${t.dayOfWeek === i ? 'selected' : ''}>${d}</option>`).join('')}
      </select>
      <input type="time" name="ttTime" value="${t.time || '09:00'}">
      <button type="button" class="icon-btn remove-row">${Icons.x}</button>
    </div>`;
  }
  function wireTimetableRow(row) {
    row.querySelector('.remove-row')?.addEventListener('click', () => row.remove());
  }

  function openSubjectDetail(subjectId) {
    const subject = App.state.subjects.find(s => s.id === subjectId);
    if (!subject) return;
    const st = App.subjectStats(subject);

    const bunkHtml = !st.hasData
      ? `<p class="detail-note">No classes logged yet. Add a few records to see your attendance guidance.</p>`
      : st.percentage >= st.target
        ? `<p class="detail-note">You&rsquo;re at <strong>${pct(st.percentage)}</strong> (target <strong>${st.target}%</strong>).<br>${
            st.canSkip > 0
              ? `You can miss <strong>${isFinite(st.canSkip) ? st.canSkip : '∞'}</strong> more class${st.canSkip === 1 ? '' : 'es'} and stay on target.`
              : `You&rsquo;re on target. Keep an eye on upcoming classes.`
          }</p>`
        : `<p class="detail-note">You&rsquo;re at <strong>${pct(st.percentage)}</strong> (target <strong>${st.target}%</strong>).<br>${st.needed.reachable
            ? `Attend the next <strong>${st.needed.classesNeeded}</strong> class${st.needed.classesNeeded === 1 ? '' : 'es'} in a row to reach around <strong>${st.needed.projected}%</strong>.`
            : `Reaching ${st.target}% may take time. You can review your target or keep attending classes.`}</p>`;

    // Simple future projection: next 8 weeks default, using classesPerWeek.
    const weeksAhead = 8;
    const futureClasses = (subject.classesPerWeek || 0) * weeksAhead;
    const scenarios = [0, 2, 5].map(miss => {
      const proj = AttendanceEngine.calculateProjectedAttendance(st.present, st.absent, st.od, futureClasses, miss, 0, App.state.settings.odCountsAsPresent);
      return { miss, pct: proj.hasData ? proj.percentage : 0 };
    });

    openModal(`
      <div class="detail-top">
        ${circularIndicator(st.hasData ? st.percentage : 0, 84, st.severity?.level)}
        <div>
          ${severityBadge(st.severity)}
          <div class="detail-counts">
            <span>Present ${st.present}</span><span>Absent ${st.absent}</span><span>OD ${st.od}</span>
          </div>
        </div>
      </div>

      <div class="detail-section">
        <div class="section-title">Attendance guidance</div>
        ${bunkHtml}
      </div>

      <div class="detail-section">
        <div class="section-title">What if&hellip; <span class="section-sub">next ${weeksAhead} weeks · ${subject.classesPerWeek || 0}/wk</span></div>
        <table class="projection-table">
          <tr><th>Scenario</th><th>You&rsquo;d be at</th></tr>
          <tr><td>Show up every time</td><td>${pct(scenarios[0].pct)}</td></tr>
          <tr><td>Miss 2 (life happens)</td><td>${pct(scenarios[1].pct)}</td></tr>
          <tr><td>Miss 5 classes</td><td>${pct(scenarios[2].pct)}</td></tr>
        </table>
      </div>

      <div class="modal-actions">
        <button class="btn btn-ghost" id="detail-close">Close</button>
        <button class="btn btn-primary" id="detail-edit">Edit Subject</button>
      </div>
    `, { title: subject.name, wide: true });

    document.getElementById('detail-close').addEventListener('click', closeModal);
    document.getElementById('detail-edit').addEventListener('click', () => openSubjectForm(subject.id));
  }

  // --------------------------------------------------------------- Calendar
  function subjectColor(subject) {
    return safeCssColor(subject && subject.color);
  }

  /** Build a date -> non-cancelled attendance records index once per render. */
  function buildAttendanceByDate() {
    const map = new Map();
    for (const r of App.state.attendance) {
      if (r.status === 'CANCELLED') continue;
      let bucket = map.get(r.date);
      if (!bucket) { bucket = []; map.set(r.date, bucket); }
      bucket.push(r);
    }
    return map;
  }

  /** Dots for one day: attendance chips + exam chips in that subject's color.
   *  `byDate` is optional — pass a prebuilt index to avoid re-scanning all
   *  attendance on every calendar cell. */
  function daySubjectDotsHtml(dateStr, holiday, byDate = null) {
    const exams = App.examsForDate(dateStr);
    const examChips = exams.map(e => {
      const sub = App.state.subjects.find(s => s.id === e.subjectId);
      const color = subjectColor(sub);
      const title = escapeHtml((sub ? sub.name + ' · ' : '') + (e.title || 'Exam'));
      return `<i class="cal-chip cal-chip-exam${e.done ? ' is-done' : ''}" style="--chip:${color}" title="${title}${e.done ? ' (done)' : ''}"></i>`;
    }).join('');
    const holidayChip = holiday ? '<i class="cal-chip cal-chip-holiday" title="Holiday"></i>' : '';
    const records = byDate
      ? (byDate.get(dateStr) || [])
      : App.state.attendance.filter(r => r.date === dateStr && r.status !== 'CANCELLED');
    const bySubject = new Map();
    for (const r of records) {
      const prev = bySubject.get(r.subjectId);
      if (!prev || r.status === 'ABSENT') bySubject.set(r.subjectId, r);
    }
    const chips = [...bySubject.entries()].map(([sid, r]) => {
      const sub = App.state.subjects.find(s => s.id === sid);
      const color = subjectColor(sub);
      const absent = r.status === 'ABSENT';
      const name = escapeHtml(sub ? sub.name : 'Subject');
      return `<i class="cal-chip ${absent ? 'is-absent' : 'is-present'}" style="--chip:${color}" title="${escapeHtml(name)}: ${escapeHtml(r.status)}"></i>`;
    }).join('');
    if (!holidayChip && !chips && !examChips) return '';
    return `<span class="cal-dots">${holidayChip}${chips}${examChips}</span>`;
  }

  function openAddExamModal(prefillDate = '') {
    if (!App.state.subjects.length) {
      toast('Add a subject first, then we can pin an exam.');
      return;
    }
    const today = DateUtils.todayStr();
    const dateVal = prefillDate || today;
    const opts = App.state.subjects.map(s =>
      `<option value="${s.id}">${escapeHtml(s.name)}</option>`
    ).join('');
    openModal(`
      <div class="form exam-quick-form">
        <label>Date <input type="date" id="quick-exam-date" value="${dateVal}"></label>
        <label>Subject
          <select id="quick-exam-subject">${opts}</select>
        </label>
        <label>Label (optional)
          <input type="text" id="quick-exam-title" maxlength="80" placeholder="e.g. Mid-sem, Unit test 2">
        </label>
        <button type="button" class="btn btn-primary full-width" id="quick-exam-save">Save exam</button>
      </div>
    `, { title: 'Add exam' });
    document.getElementById('quick-exam-save').onclick = async () => {
      const dateStr = document.getElementById('quick-exam-date').value;
      const subjectId = Number(document.getElementById('quick-exam-subject').value);
      const title = document.getElementById('quick-exam-title').value || '';
      if (!dateStr || !subjectId) {
        toast('Date and subject are required.');
        return;
      }
      try {
        await App.addExam(subjectId, dateStr, title);
        toast('Exam pinned. Subject color marks that day.');
        closeModal();
        renderCalendar();
      } catch (err) {
        toast(err.message || 'Could not save exam.');
      }
    };
  }

  /** Classes for a calendar day cell. Yellow exam glow ONLY while an exam is still pending.
   *  `byDate` optional — pass the prebuilt index during full calendar render. */
  function calendarCellClass(dateStr, byDate = null) {
    const dayRecords = byDate
      ? (byDate.get(dateStr) || [])
      : App.state.attendance.filter(r => r.date === dateStr && r.status !== 'CANCELLED');
    let cls = 'cal-cell';
    if (dateStr === DateUtils.todayStr()) cls += ' is-today';
    if (App.isHoliday(dateStr)) cls += ' is-holiday';
    else if (dayRecords.some(r => r.status === 'ABSENT')) cls += ' has-absent';
    else if (dayRecords.length) cls += ' has-present';
    if (App.pendingExamsForDate(dateStr).length > 0) cls += ' has-exam';
    else if (App.examsForDate(dateStr).length > 0) cls += ' exam-done';
    return cls;
  }

  /** Re-draw one calendar cell in place (keeps the day sheet open). */
  function refreshCalendarCell(dateStr) {
    const cell = viewRoot().querySelector(`.cal-grid [data-date="${dateStr}"]`);
    if (!cell) return;
    // Single-cell redraw — cheap enough to filter inline; no need to build
    // the full index for one date.
    cell.className = calendarCellClass(dateStr);
    cell.querySelector('.cal-dots')?.remove();
    const html = daySubjectDotsHtml(dateStr, App.isHoliday(dateStr));
    if (html) cell.insertAdjacentHTML('beforeend', html);
  }

  function renderCalendar() {
    const cursor = DateUtils.fromISO(App.state.calendarCursor);
    const year = cursor.getFullYear(), month = cursor.getMonth();
    const { start } = DateUtils.monthRange(year, month);
    const firstDow = DateUtils.fromISO(start).getDay();
    const totalDays = DateUtils.daysInMonth(year, month);
    const today = DateUtils.todayStr();

    // Build the date -> records index once instead of scanning all attendance
    // for every cell (O(n·days) → O(n + days)).
    const byDate = buildAttendanceByDate();

    let cells = '';
    for (let i = 0; i < firstDow; i++) cells += `<div class="cal-cell empty"></div>`;
    for (let day = 1; day <= totalDays; day++) {
      const dateStr = DateUtils.toISODate(new Date(year, month, day));
      const holiday = App.isHoliday(dateStr);
      const cls = calendarCellClass(dateStr, byDate);
      cells += `<button class="${cls}" data-date="${dateStr}"><span class="cal-day-num">${day}</span>${daySubjectDotsHtml(dateStr, holiday, byDate)}</button>`;
    }

    const subjectLegend = App.state.subjects.length
      ? `<div class="cal-subject-legend">
          <div class="cal-legend-title">Subject colors</div>
          <div class="cal-legend-chips">
            ${App.state.subjects.map(s => `
              <span class="cal-legend-item">
                <i class="cal-chip is-present" style="--chip:${subjectColor(s)}"></i>
                <span>${escapeHtml(s.name)}</span>
              </span>`).join('')}
          </div>
          <div class="cal-legend-hint">Filled = present / OD · Hollow = absent · Purple = holiday · Diamond = exam (subject color) · Yellow glow = exam still to come, fades once marked done</div>
        </div>`
      : `<div class="cal-subject-legend"><p class="detail-note">Add subjects and we&rsquo;ll color-code the month for you.</p></div>`;

    // Exams in this month with subject name + color
    const monthStart = DateUtils.toISODate(new Date(year, month, 1));
    const monthEnd = DateUtils.toISODate(new Date(year, month, totalDays));
    const monthExams = (App.state.exams || [])
      .filter(e => e.date >= monthStart && e.date <= monthEnd)
      .sort((a, b) => a.date.localeCompare(b.date) || String(a.subjectId).localeCompare(String(b.subjectId)));

    const examListBlock = monthExams.length
      ? monthExams.map(e => {
          const sub = App.state.subjects.find(s => s.id === e.subjectId);
          const color = subjectColor(sub);
          const subName = escapeHtml(sub?.name || 'Subject');
          const label = escapeHtml(e.title || 'Exam');
          const dayNum = Number(e.date.slice(8, 10));
          return `<div class="cal-exam-row ${e.done ? 'is-done' : ''}" style="--accent:${color}">
            <button type="button" class="cal-exam-item" data-exam-date="${e.date}">
              <span class="cal-exam-dot"></span>
              <span class="cal-exam-text"><strong>${subName}</strong> · ${label}${e.done ? ' <em class="exam-done-tag">Done</em>' : ''}</span>
              <span class="cal-exam-day">${dayNum}</span>
            </button>
            <button type="button" class="cal-exam-check ${e.done ? 'on' : ''}" data-exam-done="${e.id}" aria-label="${e.done ? 'Mark exam as not done' : 'Mark exam as done'}" aria-pressed="${e.done ? 'true' : 'false'}">${Icons.check}</button>
          </div>`;
        }).join('')
      : `<p class="detail-note" style="margin:0">No exams this month yet. Pin one below.</p>`;

    viewRoot().innerHTML = `
      <header class="page-header page-header-row">
        <button class="icon-btn" id="cal-prev">${Icons.chevronLeft}</button>
        <h1>${DateUtils.MONTH_NAMES[month]} ${year}</h1>
        <button class="icon-btn" id="cal-next">${Icons.chevronRight}</button>
      </header>
      <div class="card">
        <div class="cal-weekdays">${DateUtils.DAY_SHORT.map(d => `<span>${d}</span>`).join('')}</div>
        <div class="cal-grid">${cells}</div>
      </div>
      <div class="card" style="margin-top:12px">${subjectLegend}</div>
      <div class="card cal-exams-card" style="margin-top:12px">
        <div class="section-title">Exams this month</div>
        <div class="cal-exam-list">${examListBlock}</div>
        <button type="button" class="btn btn-primary full-width" id="cal-add-exam" style="margin-top:12px">
          ${Icons.plus || ''}<span>Add exam</span>
        </button>
      </div>
    `;

    document.getElementById('cal-prev').addEventListener('click', () => {
      App.state.calendarCursor = DateUtils.toISODate(new Date(year, month - 1, 1));
      renderCalendar();
    });
    document.getElementById('cal-next').addEventListener('click', () => {
      App.state.calendarCursor = DateUtils.toISODate(new Date(year, month + 1, 1));
      renderCalendar();
    });
    viewRoot().querySelectorAll('.cal-cell[data-date]').forEach(cell => {
      cell.addEventListener('click', () => openDayDetail(cell.dataset.date));
    });
    document.getElementById('cal-add-exam')?.addEventListener('click', () => openAddExamModal(today));
    viewRoot().querySelectorAll('.cal-exam-item').forEach(btn => {
      btn.addEventListener('click', () => openDayDetail(btn.dataset.examDate));
    });
    viewRoot().querySelectorAll('.cal-exam-check').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.examDone);
        const ex = App.state.exams.find(x => x.id === id);
        if (!ex) return;
        await App.setExamDone(id, !ex.done);
        toast(ex.done ? 'Exam done. Yellow line gone — breathe.' : 'Back on the radar.');
        renderCalendar();
      });
    });
  }

  function openDayDetail(dateStr) {
    const holiday = App.isHoliday(dateStr);

    const statusBtn = (sid, status, label, cls, active, classTime) =>
      `<button type="button" class="day-status-btn ${cls} ${active ? 'active' : ''}" data-subject="${sid}" data-status="${status}" data-time="${classTime}">${label}</button>`;

    const rows = App.state.subjects.map(s => {
      const scheduled = App.slotsForSubjectDate(s.id, dateStr);
      // Nothing scheduled or recorded: still offer a manual entry.
      const slots = scheduled.length ? scheduled : ['00:00'];
      const slotBlocks = slots.map(ct => {
        const found = App.recordFor(s.id, dateStr, ct);
        const st = found?.status || '';
        const timeLabel = !scheduled.length
          ? '<span class="day-slot-time">Not scheduled (manual entry)</span>'
          : ct === '00:00' && slots.length === 1 ? '' : `<span class="day-slot-time">${ct === '00:00' ? 'Flex' : escapeHtml(ct)}</span>`;
        return `<div class="day-slot" data-row-subject="${s.id}" data-time="${ct}">
          ${timeLabel}
          <div class="day-status-grid">
            ${statusBtn(s.id, 'PRESENT', 'Present', 'qa-present', st === 'PRESENT', ct)}
            ${statusBtn(s.id, 'ABSENT', 'Absent', 'qa-absent', st === 'ABSENT', ct)}
            ${statusBtn(s.id, 'OD', 'OD', 'qa-od', st === 'OD', ct)}
            ${statusBtn(s.id, 'CANCELLED', 'Cancel', 'qa-cancel', st === 'CANCELLED', ct)}
          </div>
        </div>`;
      }).join('');
      return `<div class="day-subject-card" style="--accent:${safeCssColor(s.color)}" data-row-subject="${s.id}">
        <div class="day-subject-name"><span class="subject-dot"></span>${escapeHtml(s.name)}</div>
        ${slotBlocks}
      </div>`;
    }).join('');

    const dayExams = App.examsForDate(dateStr);
    const examListHtml = dayExams.length
      ? dayExams.map(ex => {
          const sub = App.state.subjects.find(s => s.id === ex.subjectId);
          const color = safeCssColor(sub?.color, '#f59e0b');
          const label = escapeHtml(ex.title || 'Exam');
          const subName = escapeHtml(sub?.name || 'Subject');
          return `<div class="exam-row ${ex.done ? 'is-done' : ''}" data-exam-id="${ex.id}">
            <span class="subject-dot" style="background:${color}"></span>
            <div class="exam-row-meta">
              <strong>${subName}</strong>
              <span>${label}${ex.done ? ' · Done' : ''}</span>
            </div>
            <button type="button" class="btn btn-sm exam-done-btn ${ex.done ? 'btn-ghost' : 'btn-primary'}" data-exam-id="${ex.id}">${ex.done ? 'Undo' : 'Mark done'}</button>
            <button type="button" class="icon-btn exam-remove" data-exam-id="${ex.id}" aria-label="Remove exam">${Icons.trash}</button>
          </div>`;
        }).join('')
      : `<p class="detail-note exam-empty">No exams on this day yet.</p>`;

    const subjectOptions = App.state.subjects.map(s =>
      `<option value="${s.id}">${escapeHtml(s.name)}</option>`
    ).join('');

    openModal(`
      <div class="day-holiday-toggle card-inset">
        <label class="holiday-label"><input type="checkbox" id="holiday-toggle" ${holiday ? 'checked' : ''}> <span>Whole day off (holiday)</span></label>
      </div>
      ${holiday ? '<p class="detail-note">Holiday: no classes are scheduled. You can still record attendance manually.</p>' : ''}
      <div id="day-subjects">
        ${App.state.subjects.length ? rows : `<p class="detail-note">No subjects yet. Add one first — then we can mark the day together.</p>`}
      </div>
      <section class="day-exams-section">
        <div class="section-title" style="margin-top:16px">Exams this day</div>
        <div class="card card-inset exam-list" id="exam-list">${examListHtml}</div>
        <div class="card card-inset exam-add-form" style="margin-top:10px">
          <div class="section-title" style="margin-bottom:8px">Add exam</div>
          <label class="exam-field">Subject
            <select id="exam-subject" ${App.state.subjects.length ? '' : 'disabled'}>
              ${subjectOptions || '<option value="">No subjects</option>'}
            </select>
          </label>
          <label class="exam-field">Label (optional)
            <input type="text" id="exam-title" maxlength="80" placeholder="e.g. Mid-sem, Unit test 2">
          </label>
          <button type="button" class="btn btn-primary full-width" id="exam-add-btn" ${App.state.subjects.length ? '' : 'disabled'}>Save exam on this date</button>
        </div>
      </section>
    `, { title: DateUtils.relativeLabel(dateStr), wide: true });

    document.getElementById('holiday-toggle').addEventListener('change', async (e) => {
      if (e.target.checked) {
        await App.setHoliday(dateStr);
        toast('Holiday saved.');
      } else {
        await App.removeHolidayByDate(dateStr);
        toast('Holiday cleared. Back to the grind.');
      }
      closeModal();
      renderCalendar();
    });

    document.getElementById('exam-add-btn')?.addEventListener('click', async () => {
      const subjectId = Number(document.getElementById('exam-subject')?.value);
      const title = document.getElementById('exam-title')?.value || '';
      if (!subjectId) {
        toast('Pick a subject for the exam first.');
        return;
      }
      try {
        await App.addExam(subjectId, dateStr, title);
        toast('Exam locked on the calendar. Study mode: unlocked.');
        closeModal();
        openDayDetail(dateStr);
        renderCalendar();
      } catch (err) {
        toast(err.message || 'Could not save exam.');
      }
    });

    modalRoot().querySelectorAll('.exam-done-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.examId);
        const ex = App.state.exams.find(x => x.id === id);
        if (!ex) return;
        await App.setExamDone(id, !ex.done);
        toast(ex.done ? 'Exam done. Yellow line gone — breathe.' : 'Back on the radar.');
        closeModal();
        openDayDetail(dateStr);
        if (App.state.currentView === 'calendar') renderCalendar();
      });
    });

    modalRoot().querySelectorAll('.exam-remove').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.examId);
        await App.removeExam(id);
        toast('Exam removed.');
        closeModal();
        openDayDetail(dateStr);
        renderCalendar();
      });
    });

    modalRoot().querySelectorAll('.day-status-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (btn.disabled) return;
        const subjectId = Number(btn.dataset.subject);
        const value = btn.dataset.status;
        const classTime = btn.dataset.time || '00:00';
        // Every status button lives inside exactly one .day-slot; fall back
        // to the subject card only if the DOM shape ever changes.
        const row = btn.closest('.day-slot') || btn.closest('.day-subject-card');
        if (!row) return;
        // Guard against rapid re-taps while a write is in flight.
        if (row.dataset.saving === '1') return;
        row.dataset.saving = '1';

        const buttons = row.querySelectorAll('.day-status-btn');
        buttons.forEach(b => { b.disabled = true; });
        // Optimistic UI: highlight immediately (this slot only)
        buttons.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        btn.classList.add('pulse');
        setTimeout(() => btn.classList.remove('pulse'), 280);

        try {
          await App.markAttendance(subjectId, dateStr, classTime, value);
          // Soft-refresh color chips on that day without closing the sheet.
          // No-op if the date isn't in the currently visible month grid.
          refreshCalendarCell(dateStr);
        } catch (err) {
          toast(err.message || 'Could not mark this class.');
          // Revert to the canonical state from memory.
          const cur = App.recordFor(subjectId, dateStr, classTime)?.status || '';
          buttons.forEach(b => b.classList.toggle('active', b.dataset.status === cur));
        } finally {
          buttons.forEach(b => { b.disabled = false; });
          delete row.dataset.saving;
        }
      });
    });
  }

  // ------------------------------------------------------------ Statistics
  function renderStatistics() {
    const settings = App.state.settings;
    const today = DateUtils.todayStr();
    const sem = DateUtils.semesterForDate(today, settings.semesters);
    const range = sem
      ? DateUtils.semesterRange(sem, today)
      : { start: '0000-01-01', end: '9999-12-31' };
    const label = sem ? sem.name : 'All time (no semester match)';

    const records = App.state.attendance.filter(r => r.date >= range.start && r.date <= range.end && r.status !== 'CANCELLED');
    const agg = AttendanceEngine.aggregateRecords(records, settings.odCountsAsPresent);
    const holidaysInRange = App.state.holidays.filter(h => h.date >= range.start && h.date <= range.end).length;

    const perSubject = App.state.subjects.map(s => {
      const subRecords = records.filter(r => r.subjectId === s.id);
      const a = AttendanceEngine.aggregateRecords(subRecords, settings.odCountsAsPresent);
      return { subject: s, ...a };
    });

    const classCountHtml = App.state.subjects.length === 0
      ? `<div class="empty-note">No subjects yet — nothing to count.</div>`
      : perSubject.map(p => `
          <div class="class-count-row" style="--accent:${safeCssColor(p.subject.color)}">
            <span class="subject-dot"></span>
            <span class="class-count-name">${escapeHtml(p.subject.name)}</span>
            <span class="class-count-fraction" title="(Present + OD) / conducted"><strong>${p.effectivePresent || 0}</strong><span class="class-count-slash">/</span>${p.conducted || 0}</span>
          </div>`).join('');

    viewRoot().innerHTML = `
      <header class="page-header">
        <h1>The numbers</h1>
        <p class="detail-note" style="margin-top:6px">Semester only — the stretch we actually care about right now.</p>
      </header>

      <section class="card stats-summary">
        <div class="stats-summary-label">${label}</div>
        <div class="stats-grid">
          <div><span class="stats-num">${agg.conducted}</span><span class="stats-cap">Classes</span></div>
          <div><span class="stats-num">${agg.present}</span><span class="stats-cap">Present</span></div>
          <div><span class="stats-num">${agg.absent}</span><span class="stats-cap">Absent</span></div>
          <div><span class="stats-num">${agg.od}</span><span class="stats-cap">OD</span></div>
          <div><span class="stats-num">${holidaysInRange}</span><span class="stats-cap">Holidays</span></div>
        </div>
        <div class="stats-pct">${agg.hasData ? pct(agg.percentage) : '— Still waiting on classes'}</div>
      </section>

      <section class="section">
        <div class="section-title">Attended vs conducted</div>
        <p class="detail-note" style="margin:-4px 0 10px">% = (Present + OD) ÷ conducted × 100. Cancelled classes are not counted.</p>
        <div class="card class-count-list">${classCountHtml}</div>
      </section>

      <section class="section">
        <div class="section-title">Per subject</div>
        <div class="card">
          ${perSubject.length ? perSubject.map(p => `
            <div class="stat-subject-row">
              <span>${escapeHtml(p.subject.name)}</span>
              <div class="stat-subject-right">
                ${progressBar(p.hasData ? p.percentage : 0, AttendanceEngine.getSeverity(p.hasData ? p.percentage : 0, p.subject.targetPercentage ?? settings.defaultTarget, AttendanceEngine.calculateClassesNeeded(p.present || 0, p.absent || 0, p.od || 0, p.subject.targetPercentage ?? settings.defaultTarget, settings.odCountsAsPresent)).level)}
                <span>${p.hasData ? pct(p.percentage) : '—'}</span>
              </div>
            </div>`).join('')             : `<div class="empty-note">Add subjects to see a per-subject attendance breakdown.</div>`}
        </div>
      </section>
    `;
  }

  // -------------------------------------------------------------- Settings
  function renderSettings() {
    const s = App.state.settings;
    viewRoot().innerHTML = `
      <header class="page-header"><h1>Preferences</h1></header>

      <section class="section">
        <div class="section-title">Attendance</div>
        <div class="card form">
          <label>Default target %<input type="number" min="1" max="100" id="set-target" value="${s.defaultTarget}"></label>
          <label class="switch-row"><span>OD counts as Present</span>
            <input type="checkbox" id="set-od" ${s.odCountsAsPresent ? 'checked' : ''}></label>
        </div>
      </section>

      <section class="section">
        <div class="section-title">Appearance</div>
        <div class="card">
          <div class="theme-switcher">
            <button class="theme-opt ${s.theme === 'light' ? 'active' : ''}" data-theme="light">${Icons.sun}<span>Light</span></button>
            <button class="theme-opt ${s.theme === 'dark' ? 'active' : ''}" data-theme="dark">${Icons.moon}<span>Dark</span></button>
            <button class="theme-opt ${s.theme === 'system' ? 'active' : ''}" data-theme="system">${Icons.settings}<span>System</span></button>
          </div>
        </div>
      </section>

      <section class="section">
        <div class="section-title">Semesters</div>
        <div class="card">
          <p class="detail-note" style="margin-bottom:12px">Pick a preset, or tweak months below. Odd = Jul–Dec, Even = Jan–May by default.</p>
          <div class="sem-presets">
            <button type="button" class="btn btn-secondary btn-sm sem-preset" data-preset="odd-even">Odd / Even (Jul–Dec · Jan–May)</button>
            <button type="button" class="btn btn-secondary btn-sm sem-preset" data-preset="jan-jun">Jan–Jun · Jul–Dec</button>
          </div>
          <label style="margin-top:14px">Academic year starts
            <select id="set-ay-month">
              ${DateUtils.MONTH_NAMES.map((m, i) => `<option value="${i + 1}" ${s.academicYearStartMonth === i + 1 ? 'selected' : ''}>${m}</option>`).join('')}
            </select>
          </label>
          <div id="semester-rows" class="semester-list">
            ${s.semesters.map((sem, i) => semesterRowHtml(sem, i)).join('')}
          </div>
          <button class="btn btn-ghost btn-sm" id="add-semester" style="margin-top:8px">${Icons.plus}<span>Add semester</span></button>
        </div>
      </section>


      <section class="section">
        <div class="section-title">Backup</div>
        <div class="card">
          <button class="btn btn-secondary full-width" id="export-btn">${Icons.download}<span>Export backup (JSON)</span></button>
          <p class="detail-note" style="margin-top:10px">Download a JSON of everything — subjects, attendance, holidays, timetable, settings. Keep it somewhere safe.</p>
                    <p class="detail-note">${APP_CONFIG.name} will remind you every ${APP_CONFIG.backupReminderDays} days until you export a backup or choose to be reminded later.</p>
          <button class="btn btn-secondary full-width" id="import-btn" style="margin-top:12px">${Icons.upload}<span>Import Backup (JSON)</span></button>
          <input type="file" id="import-file-input" accept="application/json,.json" style="display:none">
          <p class="detail-note" style="margin-top:10px">Restoring on a new install or after an upgrade? Import your last export here — no need to re-enter your attendance.</p>
        </div>
      </section>

      <section class="section">
        <div class="section-title">Nuclear option</div>
        <div class="card">
          <button class="btn btn-danger full-width" id="wipe-btn">${Icons.trash}<span>Wipe everything</span></button>
        </div>
      </section>
    `;

    document.getElementById('set-target').addEventListener('change', async (e) => {
      const v = Math.round(Number(e.target.value));
      if (!isFinite(v) || v < 1 || v > 100) {
        e.target.value = App.state.settings.defaultTarget;
        toast('Target must be between 1 and 100.');
        return;
      }
      e.target.value = v;
      await AttendanceDB.updateSettings({ defaultTarget: v });
      await App.loadAll();
      toast('Default target updated.');
    });
    document.getElementById('set-od').addEventListener('change', async (e) => {
      await AttendanceDB.updateSettings({ odCountsAsPresent: e.target.checked });
      await App.loadAll();
      toast('OD policy updated. We count what you told us to.');
    });
    viewRoot().querySelectorAll('.theme-opt').forEach(btn => btn.addEventListener('click', async () => {
      await AttendanceDB.updateSettings({ theme: btn.dataset.theme });
      await App.loadAll();
      applyTheme();
      renderSettings();
    }));
    document.getElementById('set-ay-month').addEventListener('change', async (e) => {
      await AttendanceDB.updateSettings({ academicYearStartMonth: Number(e.target.value) });
      await App.loadAll();
      toast('Academic year start updated.');
    });

    const PRESETS = {
      'odd-even': {
        academicYearStartMonth: 7,
        semesters: [
          { name: 'Odd Semester', startMonth: 7, startDay: 1, endMonth: 12, endDay: 31 },
          { name: 'Even Semester', startMonth: 1, startDay: 1, endMonth: 5, endDay: 31 }
        ]
      },
      'jan-jun': {
        academicYearStartMonth: 1,
        semesters: [
          { name: 'Semester 1', startMonth: 1, startDay: 1, endMonth: 6, endDay: 30 },
          { name: 'Semester 2', startMonth: 7, startDay: 1, endMonth: 12, endDay: 31 }
        ]
      }
    };
    viewRoot().querySelectorAll('.sem-preset').forEach(btn => btn.addEventListener('click', async () => {
      const preset = PRESETS[btn.dataset.preset];
      if (!preset) return;
      await AttendanceDB.updateSettings(preset);
      await App.loadAll();
      toast('Semester layout applied.');
      renderSettings();
    }));

    document.getElementById('add-semester').addEventListener('click', async () => {
      const newSemesters = [...s.semesters, {
        name: `Semester ${s.semesters.length + 1}`,
        startMonth: 7, startDay: 1, endMonth: 12, endDay: 31
      }];
      await AttendanceDB.updateSettings({ semesters: newSemesters });
      await App.loadAll();
      renderSettings();
    });
    wireSemesterRows();

    document.getElementById('export-btn').addEventListener('click', async () => {
      await doExport();
      if (App.state.currentView === 'settings') renderSettings();
    });
    document.getElementById('import-btn').addEventListener('click', () => {
      document.getElementById('import-file-input').click();
    });
    document.getElementById('import-file-input').addEventListener('change', onImportFileSelected);
    document.getElementById('wipe-btn').addEventListener('click', () => {
      confirmDialog('This wipes every subject, attendance mark, holiday and timetable. No undo after this. Export a backup first if you care about the data.', async () => {
        await AttendanceDB.wipeAllData();
        await App.loadAll();
        toast('Clean slate. Fresh semester energy.');
        navigate('dashboard');
      }, 'Wipe everything');
    });
  }

  function monthOptions(selected) {
    return DateUtils.MONTH_NAMES.map((m, i) =>
      `<option value="${i + 1}" ${selected === i + 1 ? 'selected' : ''}>${m}</option>`
    ).join('');
  }

  function semesterRowHtml(sem, i) {
    return `<div class="semester-card" data-index="${i}">
      <div class="semester-card-top">
        <input type="text" class="sem-name" value="${escapeHtml(sem.name)}" placeholder="e.g. Odd Semester">
        <button type="button" class="icon-btn remove-sem" aria-label="Remove">${Icons.x}</button>
      </div>
      <div class="sem-range">
        <label>From
          <select class="sem-sm">${monthOptions(sem.startMonth)}</select>
        </label>
        <span class="sem-arrow">→</span>
        <label>To
          <select class="sem-em">${monthOptions(sem.endMonth)}</select>
        </label>
      </div>
      <input type="hidden" class="sem-sd" value="${sem.startDay || 1}">
      <input type="hidden" class="sem-ed" value="${sem.endDay || 31}">
    </div>`;
  }

  function wireSemesterRows() {
    const save = async () => {
      const rows = [...document.querySelectorAll('.semester-card')];
      const semesters = rows.map(r => ({
        name: r.querySelector('.sem-name').value.trim() || 'Semester',
        startMonth: Number(r.querySelector('.sem-sm').value),
        startDay: Number(r.querySelector('.sem-sd').value) || 1,
        endMonth: Number(r.querySelector('.sem-em').value),
        endDay: Number(r.querySelector('.sem-ed').value) || 31
      }));
      await AttendanceDB.updateSettings({ semesters });
      await App.loadAll();
    };
    document.querySelectorAll('.semester-card input, .semester-card select').forEach(el => {
      el.addEventListener('change', save);
    });
    document.querySelectorAll('.remove-sem').forEach(btn => btn.addEventListener('click', async (e) => {
      const card = e.target.closest('.semester-card');
      if (document.querySelectorAll('.semester-card').length <= 1) {
        toast('Keep at least one semester — we need a timeline.');
        return;
      }
      card.remove();
      await save();
      renderSettings();
    }));
  }

    const BACKUP_REMINDER_INTERVAL = APP_CONFIG.backupReminderDays * 24 * 60 * 60 * 1000;
  let backupReminderShown = false;

  async function doExport() {
    let url = null;
    try {
      const data = await AttendanceDB.exportAllData();
      const backedUpAt = new Date().toISOString();
      data.settings = {
        ...data.settings,
        lastBackupAt: backedUpAt,
        backupReminderStartedAt: backedUpAt,
        backupReminderSnoozedUntil: null,
        marksSinceBackup: 0
      };
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `myattendance-backup-${DateUtils.todayStr()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      await AttendanceDB.updateSettings({
        lastBackupAt: backedUpAt,
        backupReminderStartedAt: backedUpAt,
        backupReminderSnoozedUntil: null,
        marksSinceBackup: 0
      });
      await App.loadAll();
      backupReminderShown = false;
      toast('Backup downloaded successfully.');
      return true;
    } catch (err) {
      toast(err.message || 'Could not create the backup. Please try again.');
      return false;
    } finally {
      if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  async function checkBackupReminder() {
    const settings = App.state.settings;
    if (!settings || backupReminderShown || document.getElementById('backup-reminder')) return;
    // The install gate blocks the app at a higher z-index (400). Don't open
    // the reminder beneath it — that would silently consume the "show once"
    // flag while never being visible to the user.
    const installGate = document.getElementById('install-gate-root');
    if (installGate && installGate.childElementCount) return;
    if (document.getElementById('name-onboard-root')?.childElementCount) return;
    if (modalRoot().childElementCount) return;

    if (!settings.backupReminderStartedAt) {
      const startedAt = new Date().toISOString();
      await AttendanceDB.updateSettings({ backupReminderStartedAt: startedAt });
      await App.loadAll();
      return;
    }

    const now = Date.now();
    const snoozedUntil = settings.backupReminderSnoozedUntil
      ? Date.parse(settings.backupReminderSnoozedUntil)
      : NaN;
    const reminderAnchor = Date.parse(settings.lastBackupAt || settings.backupReminderStartedAt);
    const dueAt = Number.isFinite(snoozedUntil)
      ? snoozedUntil
      : reminderAnchor + BACKUP_REMINDER_INTERVAL;
    if (!Number.isFinite(dueAt) || now < dueAt) return;

    backupReminderShown = true;
    openModal(`
      <div id="backup-reminder">
        <p class="confirm-text">${settings.lastBackupAt
        ? `It has been ${APP_CONFIG.backupReminderDays} days since your last backup.`
        : `You have been using ${APP_CONFIG.name} for ${APP_CONFIG.backupReminderDays} days without a backup.`}</p>
        <div class="backup-reminder-actions">
          <button type="button" class="btn btn-primary full-width" id="backup-reminder-now">${Icons.download}<span>Back up now</span></button>
                    <button type="button" class="btn btn-secondary full-width" id="backup-reminder-later">Remind me in ${APP_CONFIG.backupReminderDays} days</button>
        </div>
      </div>
    `, { title: 'A quick backup reminder' });

    document.getElementById('backup-reminder-now').addEventListener('click', async (event) => {
      event.currentTarget.disabled = true;
      if (await doExport()) closeModal();
      else event.currentTarget.disabled = false;
    });
    document.getElementById('backup-reminder-later').addEventListener('click', async () => {
      const nextReminderAt = new Date(Date.now() + BACKUP_REMINDER_INTERVAL).toISOString();
      await AttendanceDB.updateSettings({ backupReminderSnoozedUntil: nextReminderAt });
      await App.loadAll();
      closeModal();
    });
  }

  /** Multi-file portal screenshot import → analyze → confirm → apply (append). */
  async function onScreenshotFilesSelected(e) {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (!files.length) return;
    if (typeof ScreenshotImport === 'undefined') {
      toast('Screenshot import module missing. Redeploy the latest build.');
      return;
    }

    openModal(`
      <div class="ss-progress ss-progress-card">
        <div class="neon-spinner-wrap">
          <div class="neon-spinner" aria-hidden="true"></div>
          <p class="neon-spinner-title">Reading your attendance screenshot</p>
          <p class="neon-spinner-sub" id="ss-status">Checking the calendar and attendance marks.</p>
        </div>
        <div class="ss-bar"><div class="ss-bar-fill" id="ss-bar-fill" style="width:8%"></div></div>
      </div>
    `, { title: 'Self Attendance import', wide: true });

    const results = [];
    const statusEl = () => document.getElementById('ss-status');
    const barEl = () => document.getElementById('ss-bar-fill');

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      try {
        if (statusEl()) statusEl().textContent = `(${i + 1}/${files.length}) ${file.name}`;
        if (barEl()) barEl().style.width = `${Math.round(((i) / files.length) * 100)}%`;
        const parsed = await ScreenshotImport.analyzeFile(file, (msg) => {
          if (statusEl()) statusEl().textContent = `(${i + 1}/${files.length}) ${msg}`;
        });
        results.push({ ok: true, parsed, fileName: file.name });
      } catch (err) {
        results.push({ ok: false, error: err.message || String(err), fileName: file.name });
      }
    }
    if (barEl()) barEl().style.width = '100%';

    closeModal();
    showScreenshotConfirm(results);
  }

  function showScreenshotConfirm(results) {
    const okOnes = results.filter(r => r.ok);
    const failOnes = results.filter(r => !r.ok);

    if (!okOnes.length) {
      openModal(`
        <p class="detail-note">Couldn&rsquo;t read those images.</p>
        <ul class="ss-fail-list">${failOnes.map(f => `<li><strong>${escapeHtml(f.fileName)}</strong> — ${escapeHtml(f.error)}</li>`).join('')}</ul>
        <p class="detail-note">Tip: full-screen portal calendar, green present / red absent, good lighting.</p>
        <button class="btn btn-primary full-width" id="ss-close">OK</button>
      `, { title: 'Import failed' });
      document.getElementById('ss-close').addEventListener('click', closeModal);
      return;
    }

    const cards = okOnes.map((r, idx) => {
      const p = r.parsed;
      const subj = p.subjectName || '';
      const matched = ScreenshotImport.findSubjectByName(App.state.subjects, subj);
      const badgeCls = p.mismatch ? 'ss-badge ss-badge-bad' : (p.verified ? 'ss-badge ss-badge-ok' : 'ss-badge');
      const verifyCls = p.mismatch ? 'ss-verify ss-verify-bad' : (p.verified ? 'ss-verify ss-verify-ok' : 'ss-verify');
      return `<div class="ss-card ${p.mismatch ? 'ss-card-warn' : ''}" data-idx="${idx}">
        <div class="ss-card-head">
          <strong>${escapeHtml(r.fileName)}</strong>
          <span class="${badgeCls}">${p.presentDays.length}P · ${p.absentDays.length}A</span>
        </div>
        <label>Subject
          <input type="text" class="ss-subject" value="${escapeHtml(subj)}" placeholder="e.g. Real Analysis">
        </label>
        ${matched ? `<p class="detail-note ss-match">Will append to existing &ldquo;${escapeHtml(matched.name)}&rdquo;</p>` : `<p class="detail-note ss-match">New subject will be created</p>`}
        <div class="form-row">
          <label>Month
            <select class="ss-month">
              ${DateUtils.MONTH_NAMES.map((name, i) =>
                `<option value="${i + 1}" ${p.month === i + 1 ? 'selected' : ''}>${name}</option>`
              ).join('')}
            </select>
          </label>
          <label>Year
            <input type="number" class="ss-year" min="2020" max="2100" value="${p.year || new Date().getFullYear()}">
          </label>
        </div>
        <p class="detail-note">Green → present: ${p.presentDays.join(', ') || '—'}</p>
        <p class="detail-note">Red → absent: ${p.absentDays.join(', ') || '—'}</p>
        <p class="${verifyCls}">${p.verifyMessage || ''}</p>
        ${p.mismatch ? `<p class="detail-note ss-warn">Tip: full-screen calendar, no crop, good light — then re-upload.</p>` : ''}
        <label class="switch-row ss-include"><span>Include this screenshot${p.mismatch ? ' anyway' : ''}</span>
          <input type="checkbox" class="ss-use" ${p.verified ? 'checked' : ''}></label>
      </div>`;
    }).join('');

    openModal(`
      <p class="detail-note" style="margin-bottom:12px">Green = present, red = absent. White / holiday / weekly off ignored. Review every screenshot; only results verified against portal totals are selected by default.</p>
      ${failOnes.length ? `<p class="detail-note ss-warn">${failOnes.length} file(s) failed and were skipped.</p>` : ''}
      <div class="ss-cards">${cards}</div>
      <button class="btn btn-primary full-width" id="ss-apply">Apply to calendar</button>
      <button class="btn btn-ghost full-width" id="ss-cancel" style="margin-top:8px">Cancel</button>
    `, { title: 'Confirm import', wide: true });

    document.getElementById('ss-cancel').addEventListener('click', closeModal);
    document.getElementById('ss-apply').addEventListener('click', async () => {
      const btn = document.getElementById('ss-apply');
      btn.disabled = true;
      btn.textContent = 'Saving…';
      let totalAdded = 0;
      let totalUpdated = 0;
      let totalSkip = 0;
      try {
        const cardNodes = [...modalRoot().querySelectorAll('.ss-card')];
        for (const card of cardNodes) {
          if (!card.querySelector('.ss-use').checked) continue;
          const idx = Number(card.dataset.idx);
          const parsed = okOnes[idx].parsed;
          const subjectName = card.querySelector('.ss-subject').value.trim();
          const month = Number(card.querySelector('.ss-month').value);
          const year = Number(card.querySelector('.ss-year').value);
          if (!subjectName) {
            toast('Subject name required for each included screenshot.');
            btn.disabled = false;
            btn.textContent = 'Apply to calendar';
            return;
          }
          const res = await ScreenshotImport.applyToApp(parsed, { subjectName, month, year });
          totalAdded += res.added;
          totalUpdated += res.updated;
          totalSkip += res.skippedHoliday;
        }
        closeModal();
        toast(`Imported: ${totalAdded} new, ${totalUpdated} already marked (kept)${totalSkip ? `, ${totalSkip} holiday days skipped` : ''}.`);
        if (App.state.currentView === 'calendar' || App.state.currentView === 'dashboard' || App.state.currentView === 'subjects') {
          render();
        } else {
          navigate('calendar');
        }
      } catch (err) {
        toast(err.message || 'Import failed');
        btn.disabled = false;
        btn.textContent = 'Apply to calendar';
      }
    });
  }

  /** Triggered by the hidden file input. Reads, validates, then confirms before touching the DB. */
  function onImportFileSelected(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = ''; // allow re-selecting the same file later
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      let data;
      try {
        data = JSON.parse(reader.result);
      } catch (err) {
        toast('That doesn\'t look like a valid backup file.');
        return;
      }
      if (!data || (!data.subjects && !data.attendance)) {
        toast('This file doesn\'t look like an attendance backup.');
        return;
      }
      showImportModeModal(data);
    };
    reader.onerror = () => toast('Couldn\'t read that file. Try again.');
    reader.readAsText(file);
  }

  function showImportModeModal(data) {
    const subjCount = (data.subjects || []).length;
    const attCount = (data.attendance || []).length;
    openModal(`
      <p class="confirm-text">Backup found: <strong>${subjCount}</strong> subject${subjCount === 1 ? '' : 's'},
        <strong>${attCount}</strong> attendance record${attCount === 1 ? '' : 's'}.
        ${data.meta?.exportedAt ? `Exported ${DateUtils.humanDate(data.meta.exportedAt.slice(0, 10))}.` : ''}</p>
      <p class="confirm-text" style="margin-top:10px">How should this be applied?</p>
      <div class="import-mode-options">
        <button type="button" class="btn btn-primary full-width" data-mode="replace">Replace everything on this device</button>
        <button type="button" class="btn btn-secondary full-width" data-mode="merge" style="margin-top:8px">Merge with what&rsquo;s already here</button>
      </div>
      <p class="detail-note" style="margin-top:10px">Setting up a fresh install after an upgrade? Use <strong>Replace</strong>. Combining two devices? Use <strong>Merge</strong>.</p>
      <div class="modal-actions">
        <button class="btn btn-ghost" data-action="cancel">Cancel</button>
      </div>
    `, { title: 'Import Backup' });

    modalRoot().querySelector('[data-action="cancel"]').addEventListener('click', closeModal);
    modalRoot().querySelectorAll('[data-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode;
        const goAhead = () => runImport(data, mode);
        if (mode === 'replace') {
          closeModal();
          confirmDialog('This replaces every subject, attendance mark, holiday and timetable currently on this device with the backup\'s data. This cannot be undone.', goAhead, 'Replace everything');
        } else {
          closeModal();
          goAhead();
        }
      });
    });
  }

  async function runImport(data, mode) {
    try {
      await AttendanceDB.importData(data, mode);
      await App.loadAll();
      toast(mode === 'replace' ? 'Backup restored. You\'re all set.' : 'Backup merged in.');
      navigate('dashboard');
      refreshSideMenu();
      if (typeof Installer === 'undefined' || Installer.isStandalone()) maybeAskName();
      await checkBackupReminder();
    } catch (err) {
      toast(err.message || 'Import failed. Check the file and try again.');
    }
  }

  // ----------------------------------------------------------------- Theme
  function applyTheme() {
    const theme = App.state.settings?.theme || 'system';
    const root = document.documentElement;
    if (theme === 'system') {
      root.removeAttribute('data-theme');
    } else {
      root.setAttribute('data-theme', theme);
    }
  }

  // ------------------------------------------------ Side menu & profile
  function refreshSideMenu() {
    const s = App.state.settings || {};
    const name = (s.userName || '').trim();
    const first = name.split(/\s+/)[0] || '';
    const avatar = document.getElementById('side-avatar');
    const nameEl = document.getElementById('side-name');
    const vibeEl = document.getElementById('side-vibe');
    const metaEl = document.getElementById('side-meta');
    if (avatar) avatar.textContent = (first || '?').charAt(0).toUpperCase();
    if (nameEl) nameEl.textContent = name ? `Hey, ${name}` : 'Hey, mystery human';
    if (vibeEl) {
      vibeEl.textContent = s.userBio?.trim()
        || (name
          ? 'Your study partner for keeping attendance organized.'
          : 'Add your name to personalize your attendance dashboard.');
    }
    if (metaEl) {
      const bits = [];
      if (s.userDept?.trim()) bits.push(`Dept: ${s.userDept.trim()}`);
      if (s.userRegNo?.trim()) bits.push(`Reg: ${s.userRegNo.trim()}`);
      metaEl.textContent = bits.join(' · ');
      metaEl.style.display = bits.length ? '' : 'none';
    }
    const verEl = document.getElementById('side-version');
    if (verEl) verEl.textContent = APP_VERSION;
  }


  function openUserManual() {
    closeSideMenu();
    openModal(`
      <div class="user-manual">
        <p class="detail-note">Quick guide so you are not guessing.</p>
        <ol class="manual-list">
          <li><strong>Subjects</strong> — Add each course, pick a unique color, set target %, and optional weekly times.</li>
          <li><strong>Weekly schedule</strong> — Use day chips + shared time, then Save. Home only shows those times for that weekday.</li>
          <li><strong>Home</strong> — See shortfalls, semester %, subjects, exams, and today&rsquo;s classes. Mark all present skips cancelled slots.</li>
          <li><strong>Calendar</strong> — Tap a day to mark Present / Absent / OD / Cancelled per slot. Add exams from the calendar page.</li>
          <li><strong>Stats</strong> — Semester attendance, attended vs conducted, bunk room.</li>
          <li><strong>Import</strong> — Side menu → Import from Self Attendance for portal screenshots.</li>
          <li><strong>Backup</strong> — Settings → Export JSON. Data lives on this device (IndexedDB), not in the app update cache.</li>
          <li><strong>Updates</strong> — When a new version is ready, tap Update now. Records stay put.</li>
        </ol>
      </div>
    `, { title: 'User manual' });
  }

  function openSideMenu() {
    refreshSideMenu();
    document.getElementById('side-menu')?.classList.add('open');
    document.getElementById('side-menu-overlay')?.classList.add('open');
    document.getElementById('side-menu')?.setAttribute('aria-hidden', 'false');
  }
  function closeSideMenu() {
    document.getElementById('side-menu')?.classList.remove('open');
    document.getElementById('side-menu-overlay')?.classList.remove('open');
    document.getElementById('side-menu')?.setAttribute('aria-hidden', 'true');
  }

  function openProfileEditor() {
    closeSideMenu();
    const s = App.state.settings || {};
    openModal(`
      <form class="profile-form" id="profile-form">
        <label>Your name (required)
          <input name="userName" required maxlength="60" value="${escapeHtml(s.userName || '')}" placeholder="What should I call you?">
        </label>
        <label>Department (optional)
          <input name="userDept" maxlength="80" value="${escapeHtml(s.userDept || '')}" placeholder="e.g. Computer Science">
        </label>
        <label>Reg number (optional)
          <input name="userRegNo" maxlength="40" value="${escapeHtml(s.userRegNo || '')}" placeholder="e.g. CS-20261908">
        </label>
        <label>Profile note (optional)
          <textarea name="userBio" maxlength="160" placeholder="Add a short note">${escapeHtml(s.userBio || '')}</textarea>
        </label>
        <button type="submit" class="btn btn-primary full-width">Save us</button>
      </form>
    `, { title: 'Edit profile' });
    document.getElementById('profile-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const userName = String(fd.get('userName') || '').trim();
      if (userName.length < 2) {
        toast('Please enter a name with at least 2 characters.');
        return;
      }
      await AttendanceDB.updateSettings({
        userName,
        userDept: String(fd.get('userDept') || '').trim(),
        userRegNo: String(fd.get('userRegNo') || '').trim(),
        userBio: String(fd.get('userBio') || '').trim()
      });
      await App.loadAll();
      closeModal();
      refreshSideMenu();
      toast('Profile saved.');
      if (App.state.currentView === 'dashboard') renderDashboard();
    });
  }

  function maybeAskName() {
    const name = (App.state.settings?.userName || '').trim();
    if (name) return;
    const root = document.getElementById('name-onboard-root');
    if (!root || root.innerHTML.trim()) return;
    root.innerHTML = `
      <div class="name-onboard">
        <div class="name-onboard-card">
          <h2>Let’s set up your profile</h2>
          <p>Your <strong>name</strong> is required to personalize the app. Everything else is optional.</p>
          <form id="name-onboard-form">
            <input name="userName" required minlength="2" maxlength="60" autocomplete="name" placeholder="Your name">
            <button type="submit" class="btn btn-primary full-width">Save my name</button>
          </form>
        </div>
      </div>`;
    setTimeout(() => root.querySelector('input')?.focus(), 50);
    document.getElementById('name-onboard-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const userName = String(new FormData(e.target).get('userName') || '').trim();
      if (userName.length < 2) {
        toast('Please enter your name (at least 2 characters).');
        return;
      }
      await AttendanceDB.updateSettings({ userName });
      await App.loadAll();
      root.innerHTML = '';
      refreshSideMenu();
      toast('Your profile is ready.');
      if (App.state.currentView === 'dashboard') renderDashboard();
      checkBackupReminder();
    });
  }

  function initChrome() {
    const openBtn = document.getElementById('open-side-menu');
    const overlay = document.getElementById('side-menu-overlay');
    openBtn?.addEventListener('click', openSideMenu);
    overlay?.addEventListener('click', closeSideMenu);
    document.getElementById('side-edit-profile')?.addEventListener('click', openProfileEditor);
    document.getElementById('side-user-manual')?.addEventListener('click', () => openUserManual());
    document.getElementById('side-goto-settings')?.addEventListener('click', () => {
      closeSideMenu();
      navigate('settings');
    });
    document.getElementById('side-import-portal')?.addEventListener('click', () => {
      document.getElementById('screenshot-file-input')?.click();
    });
    document.getElementById('screenshot-file-input')?.addEventListener('change', onScreenshotFilesSelected);
    refreshSideMenu();
    // Step 1: app must be installed. Step 2: name is mandatory. Both block the app.
    const gated = typeof Installer !== 'undefined' && Installer.showGateIfNeeded();
    if (!gated) maybeAskName();
    // Cutout position after layout
    requestAnimationFrame(() => repositionNavIndicator(false));
  }

  return {
    showUpdateCard, navigate, render, applyTheme, toast, openModal, closeModal, VIEWS,
    repositionNavIndicator, initChrome, refreshSideMenu, openSideMenu, closeSideMenu,
    checkBackupReminder
  };
})();
