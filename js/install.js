/**
 * install.js — mandatory "install the app" gate.
 *
 * Loaded FIRST (before the rest of the app) so it can catch the browser's
 * `beforeinstallprompt` event, which can fire very early.
 *
 * Rule: if the app is running in a normal browser tab (not as an installed
 * app) a full-screen, non-dismissable card blocks everything until the user
 * installs it and opens it from the home screen / app drawer.
 */
const Installer = (() => {
  const APP_NAME = APP_CONFIG.name;
  let deferredPrompt = null;
  let justInstalled = false;
  let dismissedNote = false;
  const listeners = [];

  function isStandalone() {
    try {
      const mm = (q) => window.matchMedia && window.matchMedia(q).matches;
      // Reliable signals only:
      // - display-mode: standalone/fullscreen/minimal-ui → installed PWA
      // - navigator.standalone === true → iOS "Add to Home Screen" launch
      // NOTE: do NOT treat `android-app://` referrers as "installed" — that
      // fires when opening a link from a native app (e.g. Gmail), which is
      // still a normal browser tab. Those users must go through the gate.
      return mm('(display-mode: standalone)') ||
             mm('(display-mode: fullscreen)') ||
             mm('(display-mode: minimal-ui)') ||
             window.navigator.standalone === true;
    } catch (_) { return false; }
  }

  function platform() {
    const ua = navigator.userAgent || '';
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isSafari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|Chrome|Android/.test(ua);
    return { isIOS, isSafari, isAndroid: /Android/.test(ua) };
  }

  function emit() { listeners.forEach(fn => { try { fn(); } catch (_) {} }); }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();          // we show our own button instead of the mini-infobar
    deferredPrompt = e;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    justInstalled = true;
    emit();
  });

  async function promptInstall() {
    if (!deferredPrompt) return 'unavailable';
    const p = deferredPrompt;
    deferredPrompt = null;
    try {
      p.prompt();
      const choice = await p.userChoice;
      return choice && choice.outcome === 'accepted' ? 'accepted' : 'dismissed';
    } catch (_) {
      return 'dismissed';
    }
  }

  function stepsHtml() {
    const { isIOS, isSafari } = platform();
    if (isIOS && !isSafari) {
      return `<ol class="install-steps"><li>Open this page in <strong>Safari</strong> (iPhone can only install from Safari).</li><li>Tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>.</li></ol>`;
    }
    if (isIOS) {
      return `<ol class="install-steps"><li>Tap the <strong>Share</strong> button in Safari.</li><li>Choose <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</li><li>Open ${APP_NAME} from your home screen.</li></ol>`;
    }
    return `<ol class="install-steps"><li>Tap the <strong>install</strong> button above, or open the browser menu <strong>&#8942;</strong>.</li><li>Choose <strong>Install app</strong> (or <strong>Add to Home screen</strong>).</li><li>Open ${APP_NAME} from your home screen / app drawer.</li></ol>`;
  }

  /**
   * Shows the blocking gate. Returns true if the gate is up (app must not
   * continue), false if the app is already installed and may proceed.
   */
  function showGateIfNeeded() {
    const root = document.getElementById('install-gate-root');
    if (!root) return false;
    if (isStandalone()) { root.innerHTML = ''; document.body.classList.remove('install-locked'); return false; }

    document.body.classList.add('install-locked');
    const render = () => {
      if (isStandalone()) { root.innerHTML = ''; document.body.classList.remove('install-locked'); return; }
      const canPrompt = !!deferredPrompt;
      root.innerHTML = `
        <div class="install-gate" role="dialog" aria-modal="true" aria-labelledby="install-title">
          <div class="install-card">
            <img class="install-icon" src="icons/icon-192.png" alt="" width="72" height="72">
            <h2 id="install-title">${justInstalled ? `${APP_NAME} is installed` : `Install ${APP_NAME} to continue`}</h2>
            <p class="install-lead">${justInstalled
              ? `Open <strong>${APP_NAME}</strong> from your home screen or app drawer to get started.`
              : dismissedNote
                ? `Installing is required to use ${APP_NAME}. Tap Install again whenever you&rsquo;re ready.`
                : `${APP_NAME} only works as an installed app. It&rsquo;s free, tiny, and works offline.`}</p>
            ${justInstalled ? '' : `
              <button type="button" class="btn btn-primary full-width install-btn" id="install-btn" ${canPrompt ? '' : 'disabled'}>
                ${canPrompt ? `Install ${APP_NAME}` : 'Use the steps below'}
              </button>
              ${stepsHtml()}
              <p class="install-foot">Already installed? Close this tab and open <strong>${APP_NAME}</strong> from your home screen.</p>`}
          </div>
        </div>`;
      document.getElementById('install-btn')?.addEventListener('click', async () => {
        const res = await promptInstall();
        if (res === 'dismissed') { dismissedNote = true; render(); }
      });
    };
    render();
    listeners.push(render);
    return true;
  }

  return { isStandalone, showGateIfNeeded, promptInstall, APP_NAME };
})();
