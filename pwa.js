/* Pansamurai PWA controls — top-right header badge + dedicated update.html page (no bottom-right floating UI). */
(() => {
  'use strict';
  if (window.top !== window || !/^https?:$/.test(location.protocol) || !('serviceWorker' in navigator)) return;

  const base = new URL('./', location.href);
  const scopeHref = base.href;
  const el = id => document.getElementById(id);
  const isUpdatePage = !!el('update-center');
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  let installEvent = null;
  let registration = null;
  let activeInfo = null;
  let waitingInfo = null;
  let serverRelease = null;
  let ready = false;
  let detail = '';
  let updateNote = '';
  let pending = false;
  let checking = false;
  let applying = false;

  function requestSavedUpdate(reg, button, report, complete) {
    if (button?.disabled) return;
    const worker = reg?.waiting;
    if (!worker) { report('대기 중인 업데이트가 없습니다.'); return; }
    const channel = new MessageChannel();
    const old = button ? button.textContent : '';
    if (button) { button.disabled = true; button.textContent = '작업 저장 후 적용 중…'; }
    let finished = false;
    function finish(ok, reason) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      channel.port1.close();
      worker.removeEventListener('statechange', onState);
      if (button) { button.disabled = false; button.textContent = old; }
      if (ok) complete();
      else report('업데이트 보류 · ' + (reason || '저장 완료를 확인할 수 없습니다. 작업창을 그대로 두고 다시 시도해 주세요.'));
    }
    const timer = setTimeout(() => finish(false), 70000);
    const onState = () => { if (worker.state === 'redundant') finish(false, '새 버전을 다시 확인해 주세요.'); };
    worker.addEventListener('statechange', onState);
    channel.port1.onmessage = event => finish(event.data?.ok, event.data?.message);
    channel.port1.onmessageerror = () => finish(false);
    try { worker.postMessage({ type: 'YEONY_SAVE_AND_APPLY' }, [channel.port2]); }
    catch { finish(false); }
  }

  function describeWorker(worker) {
    if (!worker) return Promise.resolve(null);
    return new Promise(resolve => {
      const ch = new MessageChannel();
      const timer = setTimeout(() => { ch.port1.close(); resolve(null); }, 4000);
      ch.port1.onmessage = e => {
        clearTimeout(timer);
        ch.port1.close();
        const d = e.data;
        resolve(d && d.release ? { version: d.version || '', release: d.release } : null);
      };
      ch.port1.onmessageerror = () => { clearTimeout(timer); ch.port1.close(); resolve(null); };
      try { worker.postMessage({ type: 'PANSAMURAI_INFO' }, [ch.port2]); }
      catch { clearTimeout(timer); ch.port1.close(); resolve(null); }
    });
  }

  async function refreshWorkerInfo() {
    if (!registration) return;
    const [act, wait] = await Promise.all([
      describeWorker(registration.active),
      describeWorker(registration.waiting)
    ]);
    activeInfo = act;
    waitingInfo = wait;
    pending = !!registration.waiting && !!registration.active;
    draw();
  }

  async function fetchServerRelease() {
    if (!isUpdatePage || navigator.onLine === false) return null;
    const url = new URL('pwa-release.json', base);
    url.searchParams.set('check', Date.now().toString(36));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch(url, { cache: 'no-store', credentials: 'omit', signal: ctrl.signal });
      if (!res.ok) return null;
      const data = await res.json();
      const rev = data?.release || data?.revision || '';
      if (!/^[0-9a-f]{16}$/.test(rev)) return null;
      return { version: data?.version || '', release: rev };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function changed(reg) {
    registration = reg;
    const check = () => {
      pending = !!reg.waiting && !!reg.active;
      refreshWorkerInfo();
    };
    function follow() {
      reg.installing?.addEventListener('statechange', check);
      check();
    }
    reg.addEventListener('updatefound', follow);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        check();
        updatePWA(reg).catch(() => {});
      }
    });
    follow();
  }

  const pwaJobs = new Map(), pwaScopes = new Map(), pwaUpdates = new WeakMap();
  const pwaDelays = [2000, 8000, 30000];
  function pwaScope(scope) {
    if (!pwaScopes.has(scope)) pwaScopes.set(scope, {});
    return pwaScopes.get(scope);
  }

  navigator.serviceWorker?.addEventListener('message', event => {
    const info = event.data, slot = pwaScopes.get(info?.scope);
    if (!slot || info.type !== 'YEONY_STORAGE_ERROR' || event.source?.scriptURL !== new URL('sw.js', info.scope).href) return;
    slot.failure = info;
    const reason = String(info.reason || '오프라인 저장을 완료하지 못했습니다.').slice(0, 200);
    if (slot.reason === reason && Date.now() - slot.shown < 30000) return;
    slot.reason = reason; slot.shown = Date.now();
    slot.warn?.(reason);
  });

  function waitPWA(ms) {
    return new Promise(resolve => {
      function resume() {
        if (navigator.onLine === false || document.hidden) return;
        window.removeEventListener('online', resume);
        document.removeEventListener('visibilitychange', resume);
        resolve();
      }
      setTimeout(() => {
        window.addEventListener('online', resume);
        document.addEventListener('visibilitychange', resume);
        resume();
      }, ms);
    });
  }

  function monitorPWA(reg) {
    if (pwaUpdates.has(reg)) return pwaUpdates.get(reg);
    const status = { attempt: 0 }, slot = pwaScope(reg.scope);
    pwaUpdates.set(reg, status);
    status.retry = () => {
      if (status.retrying || status.attempt >= pwaDelays.length || slot.failure?.code === 'space') return;
      status.retrying = waitPWA(pwaDelays[status.attempt++]).then(() => {
        status.retrying = null;
        if (!reg.waiting && !reg.installing && reg.active && slot.failure?.code !== 'space') updatePWA(reg, true).catch(() => {});
      });
    };
    function observe() {
      const worker = reg.installing;
      if (!worker || worker === status.worker) return;
      status.worker = worker;
      worker.addEventListener('statechange', () => {
        if (worker !== status.worker) return;
        if (worker.state === 'redundant' && reg.active && !reg.waiting) status.retry();
        if (worker.state === 'installed' || worker.state === 'activated') {
          status.attempt = 0; slot.failure = null;
        }
        refreshWorkerInfo();
      });
    }
    reg.addEventListener('updatefound', observe);
    observe();
    return status;
  }

  async function updatePWA(reg, retrying = false) {
    const status = monitorPWA(reg);
    if (status.check) return status.check;
    if (reg.installing || reg.waiting || navigator.onLine === false) return;
    if (!retrying) status.attempt = 0;
    pwaScope(reg.scope).failure = null;
    status.check = reg.update().catch(error => { status.retry(); throw error; }).finally(() => { status.check = null; });
    return status.check;
  }

  async function registerPWA(scope) {
    const sw = navigator.serviceWorker, slot = pwaScope(scope);
    slot.failure = null;
    let reg;
    try { reg = await sw.register(new URL('sw.js', scope).href, { scope, updateViaCache: 'none' }); }
    catch (error) {
      reg = await sw.getRegistration(scope);
      if (reg?.scope !== scope || !reg.active) throw error;
      monitorPWA(reg).retry();
    }
    if (reg?.scope !== scope) throw { code: 'scope' };
    const worker = reg.active || reg.installing || reg.waiting;
    if (!worker) throw Error('worker');
    if (worker.state !== 'activated') await new Promise((resolve, reject) => {
      function finish(ok) {
        clearTimeout(timer);
        worker.removeEventListener('statechange', state);
        if (ok) resolve(); else reject(slot.failure || Error('install'));
      }
      function state() {
        if (worker.state === 'activated') finish(true);
        else if (worker.state === 'redundant') finish(false);
      }
      const timer = setTimeout(() => finish(false), 180000);
      worker.addEventListener('statechange', state);
      state();
    });
    monitorPWA(reg);
    return reg;
  }

  async function retryPWA(scope, action, notify) {
    const slot = pwaScope(scope);
    for (let attempt = 0; ; attempt++) {
      try { return await action(); }
      catch (error) {
        const issue = slot.failure || error;
        const stop = ['space', 'scope', 'legacy'].includes(issue.code) || issue.name === 'SecurityError' || attempt >= pwaDelays.length;
        const next = navigator.onLine === false ? '연결되면 다시 시도합니다.' : '잠시 후 다시 시도합니다.';
        notify((issue.reason || '오프라인 저장을 완료하지 못했습니다.') + (stop ? '' : ' · ' + next), false);
        if (stop) return;
        await waitPWA(pwaDelays[attempt]);
      }
    }
  }

  function preparePWA(baseUrl, notify, watch = () => {}, suite = false) {
    const scope = new URL('./', baseUrl).href;
    if (!navigator.serviceWorker) { notify('이 브라우저에서는 오프라인 저장을 지원하지 않습니다.', false); return; }
    const current = pwaJobs.get(scope);
    if (current) {
      current.listeners.set(notify, watch);
      if (current.reg) watch(current.reg);
      notify(current.text, false);
      return current.done;
    }
    const slot = pwaScope(scope);
    if (!slot.warn) slot.warn = reason => notify('업데이트 미완료 · ' + reason, false);
    const job = { listeners: new Map([[notify, watch]]) };
    pwaJobs.set(scope, job);
    function tell(text, isReady) {
      job.text = text;
      for (const fn of job.listeners.keys()) fn(text, isReady);
    }
    tell('오프라인 실행을 준비하고 있습니다.', false);
    job.done = retryPWA(scope, async () => {
      const reg = job.reg = await registerPWA(scope);
      for (const fn of job.listeners.values()) fn(reg);
      await new Promise((resolve, reject) => {
        const ch = new MessageChannel();
        let timer;
        const close = () => { clearTimeout(timer); ch.port1.close(); };
        function expire(legacy = false) {
          clearTimeout(timer);
          timer = setTimeout(() => {
            close();
            reject(legacy ? { code: 'legacy', reason: '창을 다시 열어 저장 상태를 확인하세요.' } : { reason: '저장 상태를 확인하지 못했습니다.' });
          }, legacy ? 10000 : 120000);
        }
        ch.port1.onmessage = e => {
          const { state, count, total, bytes, expected, reason, code } = e.data;
          const progress = total ? ' · 모델 ' + count + '/' + total : '';
          if (state === 'saving' || state === 'models') {
            const size = expected && Number.isFinite(bytes) ? ' (' + (bytes / 1e6).toFixed(1) + ' / ' + (expected / 1e6).toFixed(1) + ' MB)' : '';
            tell(state === 'saving' ? '오프라인 저장 중' : '앱 저장 완료' + progress + size + ' 저장 중', false);
            expire(); return;
          }
          close();
          if (state === 'ready') { tell('오프라인 실행 준비 완료' + progress, true); resolve(); }
          else reject({ code, reason: '저장 미완료' + progress + ' · ' + (reason || '연결과 저장 공간을 확인해 주세요.') });
        };
        expire(suite);
        try { reg.active.postMessage({ type: 'PREPARE' }, [ch.port2]); }
        catch (error) { close(); reject(error); }
      });
    }, tell).finally(() => pwaJobs.delete(scope));
    return job.done;
  }

  function findHeaderInstallButton() {
    const direct = el('install-open');
    if (direct) return direct;
    const frame = document.querySelector('iframe');
    try {
      return frame?.contentDocument?.getElementById('install-open') || null;
    } catch {
      return null;
    }
  }

  function drawHeaderButton() {
    const btn = findHeaderInstallButton();
    if (!btn) return;
    btn.classList.toggle('has-update', pending);
    const label = btn.querySelector('span');
    if (label) label.textContent = pending ? '새 버전 있음' : '앱 · 업데이트';
    btn.title = pending
      ? '새 버전 업데이트가 준비되었습니다. 눌러서 업데이트 페이지로 이동하세요.'
      : (detail || '앱 설치 및 업데이트 페이지');
  }

  function drawUpdatePage() {
    const verEl = el('install-version');
    const stateEl = el('install-state');
    const progEl = el('install-progress');
    const warnEl = el('install-warning');
    const applyBtn = el('install-apply');
    const installBtn = el('install-confirm');
    const checkBtn = el('install-check');
    if (!stateEl) return;

    const installedLabel = activeInfo
      ? `설치된 버전: v${activeInfo.version || '—'} (${activeInfo.release.slice(0, 8)})`
      : '설치된 오프라인 캐시: 준비 전';
    const nextInfo = waitingInfo || serverRelease;
    const serverLabel = nextInfo
      ? ` · 최신 확인: v${nextInfo.version || '—'} (${nextInfo.release.slice(0, 8)})`
      : '';
    if (verEl) verEl.textContent = installedLabel + serverLabel;

    let stateText = detail || '오프라인 준비 상태를 확인하고 있습니다.';
    let tone = '';
    if (applying) {
      stateText = '열린 작업을 이 기기에 저장하고 새 버전을 적용하고 있습니다…';
      tone = 'warn';
    } else if (updateNote) {
      stateText = updateNote;
      tone = updateNote.includes('보류') || updateNote.includes('실패') ? 'danger' : 'ok';
    } else if (pending) {
      stateText = waitingInfo?.version
        ? `새 버전 v${waitingInfo.version}이 준비되었습니다. 아래 버튼으로 작업을 안전하게 저장한 뒤 바로 적용할 수 있습니다.`
        : '새 버전 업데이트가 준비되었습니다. 아래 버튼으로 저장 후 적용할 수 있습니다.';
      tone = 'warn';
    } else if (checking) {
      stateText = '서버에서 최신 버전을 확인하고 있습니다…';
    } else if (registration?.installing) {
      stateText = '새 버전 파일을 기기에 내려받아 검증하고 있습니다…';
    } else if (navigator.onLine === false) {
      stateText = ready
        ? '오프라인 상태입니다. 기기에 저장된 Pansamurai로 인터넷 없이 모든 기능을 실행할 수 있습니다.'
        : '오프라인 상태입니다. 인터넷에 한 번 연결해 오프라인 준비를 완료해 주세요.';
      tone = ready ? 'ok' : 'warn';
    } else if (ready) {
      stateText = activeInfo?.version
        ? `최신 버전(v${activeInfo.version})이 이 기기에 오프라인 실행 준비 완료되어 있습니다.`
        : '최신 버전이 이 기기에 오프라인 실행 준비 완료되어 있습니다.';
      tone = 'ok';
    }
    stateEl.textContent = stateText;
    stateEl.dataset.tone = tone;

    if (progEl) progEl.hidden = !(checking || !!registration?.installing || applying);
    if (warnEl) warnEl.hidden = !pending;
    if (applyBtn) {
      applyBtn.hidden = !pending;
      applyBtn.disabled = applying;
    }
    if (installBtn) installBtn.hidden = !installEvent || standalone();
    if (checkBtn) checkBtn.disabled = checking || applying;
  }

  function draw() {
    if (isUpdatePage) drawUpdatePage();
    else drawHeaderButton();
  }

  async function manualCheck() {
    if (checking || applying) return;
    checking = true;
    updateNote = '';
    draw();
    try {
      const [rel] = await Promise.all([
        fetchServerRelease(),
        registration ? updatePWA(registration).catch(() => {}) : prepare()
      ]);
      if (rel) serverRelease = rel;
      const reg = registration || await navigator.serviceWorker.getRegistration(scopeHref);
      if (reg) {
        if (reg !== registration) changed(reg);
        await refreshWorkerInfo();
      }
      if (!pending && !registration?.installing) {
        if (navigator.onLine === false) updateNote = '오프라인 상태라 서버 확인을 건너뛰었습니다. 기기 저장본은 바로 실행 가능합니다.';
        else if (serverRelease && activeInfo && serverRelease.release === activeInfo.release) {
          updateNote = `이미 최신 버전(v${activeInfo.version || serverRelease.version})을 사용 중입니다.`;
        } else if (ready) {
          updateNote = '최신 버전 확인을 마쳤습니다. 오프라인 실행 준비가 완료되어 있습니다.';
        }
      }
    } finally {
      checking = false;
      draw();
    }
  }

  function bindUpdatePageEvents() {
    el('install-check')?.addEventListener('click', () => { manualCheck(); });
    el('install-confirm')?.addEventListener('click', async () => {
      if (!installEvent) return;
      const ev = installEvent;
      installEvent = null;
      try { await ev.prompt(); await ev.userChoice; } catch {}
      draw();
    });
    el('install-apply')?.addEventListener('click', () => {
      if (!registration?.waiting || applying) return;
      applying = true;
      updateNote = '';
      draw();
      const applyBtn = el('install-apply');
      requestSavedUpdate(registration, applyBtn, msg => {
        applying = false;
        updateNote = msg;
        draw();
      }, () => {
        applying = false;
        pending = false;
        updateNote = '작업 저장 및 새 버전 적용을 완료했습니다. 최신 앱을 여는 중입니다…';
        draw();
        const launch = el('update-launch')?.getAttribute('href') || './';
        setTimeout(() => { location.replace(launch); }, 450);
      });
    });
  }

  function prepare() {
    return preparePWA(base, (text, ok) => {
      detail = text;
      ready = ok;
      draw();
    }, reg => {
      if (reg !== registration) changed(reg);
    });
  }

  window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); installEvent = event; draw(); });
  window.addEventListener('appinstalled', () => { installEvent = null; draw(); });
  window.addEventListener('online', () => { prepare(); if (isUpdatePage) manualCheck(); else draw(); });
  window.addEventListener('offline', draw);
  matchMedia('(display-mode: standalone)').addEventListener?.('change', draw);

  function start() {
    if (isUpdatePage) {
      bindUpdatePageEvents();
      draw();
      prepare().finally(() => {
        fetchServerRelease().then(rel => { if (rel) serverRelease = rel; refreshWorkerInfo(); });
      });
    } else {
      const frame = document.querySelector('iframe');
      if (frame) frame.addEventListener('load', drawHeaderButton);
      draw();
      prepare();
      setInterval(() => { if (!document.hidden && registration) updatePWA(registration).catch(() => {}); }, 5 * 60 * 1000);
    }
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      prepare();
      refreshWorkerInfo();
    });
  }

  if (document.readyState !== 'loading') start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
