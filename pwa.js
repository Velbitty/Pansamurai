/* Pansamurai PWA controls — top-right header badge + dedicated update.html page with live progress bar (no bottom-right floating UI). */
(() => {
  'use strict';
  if (window.top !== window || !/^https?:$/.test(location.protocol) || !('serviceWorker' in navigator)) return;

  const base = new URL('./', location.href);
  const scopeHref = base.href;
  const swBaseHref = new URL('sw.js', base).href;
  const el = id => document.getElementById(id);
  const isUpdatePage = !!el('update-center');
  const standalone = () => matchMedia('(display-mode: standalone)').matches
    || matchMedia('(display-mode: window-controls-overlay)').matches
    || navigator.standalone === true;

  let installEvent = null;
  let appInstalled = false;
  let installHintText = '';
  let registration = null;
  let activeInfo = null;
  let waitingInfo = null;
  let workerInfoChecked = false;
  let serverRelease = null;
  let ready = false;
  let detail = '';
  let updateNote = '';
  let updateTone = '';
  let pending = false;
  let checking = false;
  let downloading = false;
  let applying = false;
  let progressInfo = null; // { pct, label, text }

  const isInstalled = () => !installEvent && (standalone() || appInstalled);
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  function compareVersions(a, b) {
    if (!a || !b) return 0;
    const pa = String(a).split('.').map(Number);
    const pb = String(b).split('.').map(Number);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const da = pa[i] || 0;
      const db = pb[i] || 0;
      if (da !== db) return da - db;
    }
    return 0;
  }

  function hasServerUpdate() {
    if (!serverRelease?.release) return false;
    if (!workerInfoChecked || !registration?.active) return false;
    if (activeInfo?.release && serverRelease.release === activeInfo.release) return false;
    if (activeInfo?.version && serverRelease.version && compareVersions(serverRelease.version, activeInfo.version) < 0) return false;
    return true;
  }

  function isWaitingTargetRelease() {
    if (!registration?.waiting || !registration?.active) return false;
    if (!serverRelease?.release) return true;
    if (waitingInfo?.release) return waitingInfo.release === serverRelease.release;
    const pin = new URL(registration.waiting.scriptURL).searchParams.get('release');
    return pin === serverRelease.release;
  }

  function activateWaitingWorker(reg, targetRelease) {
    const worker = reg?.waiting;
    if (!worker) return Promise.reject(Error('대기 중인 업데이트가 없습니다.'));
    return new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      let finished = false;
      const finish = (ok, reason) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        try { channel.port1.close(); } catch {}
        worker.removeEventListener('statechange', onState);
        navigator.serviceWorker.removeEventListener('controllerchange', onController);
        if (ok) resolve();
        else reject(Error(reason || '새 버전 활성화를 완료하지 못했습니다. 다시 시도해 주세요.'));
      };
      const onState = () => {
        if (worker.state === 'activated') finish(true);
        else if (worker.state === 'redundant') finish(false, '새 버전을 다시 확인해 주세요.');
      };
      const onController = () => {
        if (navigator.serviceWorker.controller === worker || worker.state === 'activated' || !reg.waiting) {
          finish(true);
        }
      };
      const timer = setTimeout(() => {
        if (worker.state === 'activated' || reg.active === worker || !reg.waiting) finish(true);
        else finish(false, '적용 응답 시간이 초과되었습니다. 열린 다른 창을 새로고침한 뒤 다시 시도해 주세요.');
      }, 6000);
      worker.addEventListener('statechange', onState);
      navigator.serviceWorker.addEventListener('controllerchange', onController);
      channel.port1.onmessage = event => {
        if (event.data?.ok) finish(true);
        else finish(false, event.data?.message);
      };
      channel.port1.onmessageerror = () => {
        if (worker.state === 'activated') finish(true);
      };
      try {
        worker.postMessage({ type: 'PANSAMURAI_APPLY', release: targetRelease || '' }, [channel.port2]);
      } catch {
        finish(false);
      }
    });
  }

  function describeWorker(worker) {
    if (!worker) return Promise.resolve(null);
    return new Promise(resolve => {
      const ch = new MessageChannel();
      const timer = setTimeout(() => { try { ch.port1.close(); } catch {} resolve(null); }, 3500);
      ch.port1.onmessage = e => {
        clearTimeout(timer);
        try { ch.port1.close(); } catch {}
        const d = e.data;
        resolve(d && d.release ? { version: d.version || '', release: d.release } : null);
      };
      ch.port1.onmessageerror = () => { clearTimeout(timer); try { ch.port1.close(); } catch {} resolve(null); };
      try { worker.postMessage({ type: 'PANSAMURAI_INFO' }, [ch.port2]); }
      catch { clearTimeout(timer); try { ch.port1.close(); } catch {} resolve(null); }
    });
  }

  async function refreshWorkerInfo() {
    if (!registration) {
      const reg = await navigator.serviceWorker.getRegistration(scopeHref);
      if (reg?.scope === scopeHref) registration = reg;
    }
    if (!registration) { draw(); return; }
    const [act, wait] = await Promise.all([
      describeWorker(registration.active),
      describeWorker(registration.waiting)
    ]);
    activeInfo = act;
    waitingInfo = wait;
    workerInfoChecked = !!registration.active;
    pending = !!registration.waiting && !!registration.active;
    draw();
  }

  async function fetchServerRelease() {
    if (navigator.onLine === false) return null;
    const url = new URL('pwa-release.json', base);
    url.searchParams.set('check', Date.now().toString(36));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin', signal: ctrl.signal });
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
      if (!document.hidden && !isUpdatePage) {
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
    const info = event.data;
    if (!info || !event.source?.scriptURL || !event.source.scriptURL.startsWith(swBaseHref)) return;
    if (info.type === 'PANSAMURAI_PROGRESS') {
      const totalB = Number(info.totalBytes) || 0;
      const loadedB = Number(info.loadedBytes) || 0;
      const totalF = Number(info.total) || 1;
      const doneF = Number(info.completed) || 0;
      const rawRatio = totalB > 0 ? loadedB / totalB : doneF / totalF;
      const pct = Math.max(6, Math.min(90, Math.round(rawRatio * 84 + 6)));
      const mbText = totalB > 0 ? ` (${(loadedB / 1e6).toFixed(1)} / ${(totalB / 1e6).toFixed(1)} MB)` : '';
      progressInfo = {
        pct,
        label: `새 버전 ${info.version ? 'v' + info.version + ' ' : ''}다운로드 중… (${doneF}/${totalF})`,
        text: `${pct}%${mbText}`
      };
      draw();
      return;
    }
    if (info.type === 'PANSAMURAI_FAILED') {
      const reason = String(info.reason || '새 버전 파일을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.').slice(0, 180);
      if (downloading || applying) {
        downloading = false;
        applying = false;
        progressInfo = null;
        updateNote = '업데이트 실패 · ' + reason;
        updateTone = 'danger';
        draw();
      }
      return;
    }
    const slot = pwaScopes.get(info?.scope);
    if (!slot || info.type !== 'YEONY_STORAGE_ERROR') return;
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
    const waitingStale = serverRelease?.release && waitingInfo?.release && serverRelease.release !== waitingInfo.release;
    if (reg.installing || (reg.waiting && !waitingStale) || navigator.onLine === false) return;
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

  function getAppDoc() {
    if (el('install-open')) return document;
    const frame = document.querySelector('iframe');
    try {
      const doc = frame?.contentDocument;
      return doc?.getElementById('install-open') ? doc : null;
    } catch {
      return null;
    }
  }

  function getPageVersion() {
    return getAppDoc()?.querySelector('meta[name="pansamurai-version"]')?.content?.trim() || '';
  }

  function buildInstallGuideText() {
    const ua = navigator.userAgent || '';
    const isIOS = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Firefox|FxiOS/i.test(ua);
    const isFirefox = /Firefox|FxiOS/i.test(ua);
    if (isIOS) {
      return 'iPhone · iPad에서는 Safari 하단(또는 상단)의 공유 버튼(□↑)을 누른 뒤 "홈 화면에 추가"를 선택하면 앱으로 설치됩니다.';
    }
    if (isSafari) {
      return 'Mac Safari에서는 상단 메뉴의 "파일 → Dock에 추가" 또는 공유 버튼에서 "Dock에 추가"를 선택하면 독립 앱으로 설치됩니다.';
    }
    if (isFirefox) {
      return '현재 브라우저에서는 자동 앱 설치 창을 지원하지 않습니다. Chrome, Edge 또는 Safari에서 열면 앱으로 바로 설치할 수 있습니다.';
    }
    return '브라우저 주소창 오른쪽의 설치 아이콘 또는 브라우저 메뉴(⋮)의 "앱 설치 / 홈 화면에 추가"를 선택해 설치해 주세요. (이미 설치되어 있다면 기기 앱 목록이나 홈 화면에서 바로 실행할 수 있습니다.)';
  }

  function computeViewState() {
    const installed = isInstalled();
    const newAvailable = pending || hasServerUpdate();
    const targetVer = serverRelease?.version || waitingInfo?.version || '';
    const busy = checking || downloading || applying;
    const nextInfo = (isWaitingTargetRelease() ? waitingInfo : null) || serverRelease || waitingInfo;

    const installedLabel = activeInfo
      ? `설치된 버전: v${activeInfo.version || '—'} (${activeInfo.release.slice(0, 8)})`
      : (registration?.active && workerInfoChecked ? '설치된 버전: 이전 오프라인 캐시' : '설치된 오프라인 캐시: 준비 중');
    const serverLabel = nextInfo
      ? ` · 최신 확인: v${nextInfo.version || '—'} (${nextInfo.release.slice(0, 8)})`
      : '';
    const pageVer = getPageVersion();
    let modalVersionLine = installedLabel + serverLabel;
    if (pageVer) {
      const serverVer = nextInfo?.version || '';
      if (serverVer) {
        modalVersionLine = activeInfo?.version && activeInfo.version !== pageVer
          ? `이 창 v${pageVer} · 오프라인 v${activeInfo.version} · 서버 v${serverVer}`
          : `이 창 v${pageVer} · 서버 v${serverVer}`;
      } else {
        modalVersionLine = `이 창 v${pageVer}`;
      }
    }

    let stateText = detail || '오프라인 준비 상태를 확인하고 있습니다.';
    let tone = '';
    if (applying) {
      stateText = `열린 작업을 안전하게 저장하고 새 버전${targetVer ? '(v' + targetVer + ')' : ''}을 적용하고 있습니다…`;
      tone = 'warn';
    } else if (downloading || registration?.installing) {
      stateText = `새 버전${targetVer ? '(v' + targetVer + ')' : ''} 파일을 기기에 내려받아 검증하고 있습니다…`;
      tone = 'warn';
    } else if (updateNote) {
      stateText = updateNote;
      tone = updateTone || (updateNote.includes('보류') || updateNote.includes('실패') ? 'danger' : 'ok');
    } else if (pending) {
      stateText = `새 버전${targetVer ? '(v' + targetVer + ')' : ''}이 준비되었습니다. 아래 '업데이트 하기' 버튼을 눌러 적용하세요.`;
      tone = 'warn';
    } else if (hasServerUpdate()) {
      stateText = `새 버전${targetVer ? '(v' + targetVer + ')' : ''}이 확인되었습니다. 아래 '업데이트 하기' 버튼을 눌러 업데이트를 진행하세요.`;
      tone = 'warn';
    } else if (checking) {
      stateText = '서버에서 최신 버전을 확인하고 있습니다…';
    } else if (navigator.onLine === false) {
      stateText = ready
        ? '오프라인 상태입니다. 기기에 저장된 Pansamurai로 인터넷 없이 모든 기능을 실행할 수 있습니다.'
        : '오프라인 상태입니다. 인터넷에 한 번 연결해 오프라인 준비를 완료해 주세요.';
      tone = ready ? 'ok' : 'warn';
    } else if (ready) {
      const readyVer = activeInfo?.version || pageVer;
      stateText = readyVer
        ? `최신 버전(v${readyVer})이 이 기기에 오프라인 실행 준비 완료되어 있습니다.`
        : '최신 버전이 이 기기에 오프라인 실행 준비 완료되어 있습니다.';
      tone = 'ok';
    }

    const showProgress = !!(progressInfo || checking || downloading || applying || registration?.installing);
    const pct = Number.isFinite(progressInfo?.pct) ? progressInfo.pct : (checking ? 35 : applying ? 92 : 15);
    const progLabel = progressInfo?.label || (checking ? '서버 버전 확인 중…' : applying ? '새 버전 활성화 중…' : '업데이트 준비 중…');
    const progText = progressInfo?.text || `${pct}%`;
    const applyLabel = downloading
      ? '업데이트 받는 중…'
      : applying
        ? '새 버전 적용 중…'
        : (targetVer ? `업데이트 하기 (v${targetVer})` : '업데이트 하기');

    return {
      installed, newAvailable, targetVer, busy,
      versionLine: installedLabel + serverLabel,
      modalVersionLine,
      stateText, tone,
      showProgress, pct, progLabel, progText, applyLabel
    };
  }

  async function handleInstallClick() {
    if (checking || downloading || applying) return;
    if (!installEvent) {
      installHintText = buildInstallGuideText();
      draw();
      return;
    }
    const ev = installEvent;
    installEvent = null;
    installHintText = '';
    try {
      await ev.prompt();
      const choice = await ev.userChoice;
      if (choice?.outcome === 'accepted') {
        appInstalled = true;
        updateNote = '앱 설치를 시작했습니다. 설치가 끝나면 홈 화면이나 앱 목록에서 바로 실행할 수 있습니다.';
        updateTone = 'ok';
      } else {
        installHintText = '설치 창을 닫으셨습니다. 다시 설치하려면 브라우저 주소창의 설치 아이콘을 사용하거나 잠시 후 다시 시도해 주세요.';
      }
    } catch {
      installHintText = buildInstallGuideText();
    }
    draw();
  }

  function drawInstallModal() {
    const appDoc = getAppDoc();
    const dlg = appDoc?.getElementById('install-dialog');
    if (!dlg) return;
    const s = computeViewState();

    const headingEl = appDoc.getElementById('install-heading');
    const verEl = appDoc.getElementById('modal-install-version');
    const stateEl = appDoc.getElementById('modal-install-state');
    const progWrap = appDoc.getElementById('modal-install-progress-wrap');
    const progEl = appDoc.getElementById('modal-install-progress');
    const progLab = appDoc.getElementById('modal-install-progress-label');
    const progText = appDoc.getElementById('modal-install-progress-text');
    const warnEl = appDoc.getElementById('modal-install-warning');
    const applyBtn = appDoc.getElementById('modal-install-apply');
    const installBtn = appDoc.getElementById('modal-install-confirm');
    const checkBtn = appDoc.getElementById('modal-install-check');
    const hintEl = appDoc.getElementById('modal-install-hint');

    if (headingEl) {
      headingEl.textContent = s.newAvailable
        ? 'Pansamurai · 업데이트'
        : s.installed
          ? 'Pansamurai · 앱 정보'
          : 'Pansamurai · 앱 설치';
    }
    if (verEl) verEl.textContent = s.modalVersionLine;
    if (stateEl) {
      stateEl.textContent = s.stateText;
      stateEl.dataset.tone = s.tone;
    }
    if (progWrap) progWrap.hidden = !s.showProgress;
    if (s.showProgress && progEl) {
      progEl.max = 100;
      progEl.value = s.pct;
      if (progLab) progLab.textContent = s.progLabel;
      if (progText) progText.textContent = s.progText;
    }
    if (warnEl) warnEl.hidden = !s.newAvailable;
    if (applyBtn) {
      applyBtn.hidden = !s.newAvailable;
      applyBtn.disabled = s.busy;
      applyBtn.textContent = s.applyLabel;
    }
    if (installBtn) {
      installBtn.hidden = s.installed || s.newAvailable;
      installBtn.disabled = s.busy;
    }
    if (checkBtn) checkBtn.disabled = s.busy;
    if (hintEl) {
      hintEl.hidden = !installHintText;
      hintEl.textContent = installHintText;
    }
  }

  function openInstallModal() {
    const appDoc = getAppDoc();
    const dlg = appDoc?.getElementById('install-dialog');
    if (!dlg) {
      const href = appDoc?.getElementById('install-open')?.getAttribute('href') || './update.html';
      location.href = href;
      return;
    }
    if (!dlg.dataset.pwaBound) {
      dlg.dataset.pwaBound = '1';
      appDoc.getElementById('modal-install-check')?.addEventListener('click', () => { manualCheck(); });
      appDoc.getElementById('modal-install-confirm')?.addEventListener('click', () => { handleInstallClick(); });
      appDoc.getElementById('modal-install-apply')?.addEventListener('click', () => { runUpdateFlow(); });
    }
    installHintText = '';
    drawInstallModal();
    if (!dlg.open) dlg.showModal();
    if (!checking && !downloading && !applying && navigator.onLine !== false) {
      fetchServerRelease().then(rel => {
        if (rel) serverRelease = rel;
        return refreshWorkerInfo();
      });
    }
  }

  function drawHeaderButton() {
    const appDoc = getAppDoc();
    const btn = appDoc?.getElementById('install-open');
    if (!btn) return;
    if (!btn.dataset.pwaModalBound) {
      btn.dataset.pwaModalBound = '1';
      btn.addEventListener('click', e => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        openInstallModal();
      });
    }
    const hasNew = pending || hasServerUpdate();
    const installed = isInstalled();
    const labelText = hasNew ? '업데이트' : (installed ? '앱 정보' : '앱 설치');
    btn.classList.toggle('has-update', hasNew);
    btn.setAttribute('aria-label', labelText);
    const label = btn.querySelector('span');
    if (label) label.textContent = labelText;
    btn.title = hasNew
      ? '새 버전 업데이트가 준비되었습니다. 눌러서 설치·업데이트 창을 여세요.'
      : (installed ? '앱 정보 및 업데이트 확인' : (detail || '앱 설치 및 업데이트'));

    if (appDoc.getElementById('install-dialog')?.open) drawInstallModal();
  }

  function drawUpdatePage() {
    const verEl = el('install-version');
    const stateEl = el('install-state');
    const progWrap = el('install-progress-wrap');
    const progEl = el('install-progress');
    const progLab = el('install-progress-label');
    const progText = el('install-progress-text');
    const warnEl = el('install-warning');
    const applyBtn = el('install-apply');
    const installBtn = el('install-confirm');
    const checkBtn = el('install-check');
    const launchBtn = el('update-launch');
    const hintEl = el('install-hint');
    if (!stateEl) return;

    const s = computeViewState();
    if (verEl) verEl.textContent = s.versionLine;
    stateEl.textContent = s.stateText;
    stateEl.dataset.tone = s.tone;

    if (progWrap) progWrap.hidden = !s.showProgress;
    if (s.showProgress && progEl) {
      progEl.max = 100;
      progEl.value = s.pct;
      if (progLab) progLab.textContent = s.progLabel;
      if (progText) progText.textContent = s.progText;
    }

    if (warnEl) warnEl.hidden = !s.newAvailable;
    if (applyBtn) {
      applyBtn.hidden = !s.newAvailable;
      applyBtn.disabled = s.busy;
      applyBtn.textContent = s.applyLabel;
    }
    if (installBtn) {
      installBtn.hidden = s.installed || s.newAvailable;
      installBtn.disabled = s.busy;
    }
    if (checkBtn) checkBtn.disabled = s.busy;
    if (launchBtn) launchBtn.hidden = !s.installed || s.newAvailable || s.busy;
    if (hintEl) {
      hintEl.hidden = !installHintText;
      hintEl.textContent = installHintText;
    }
  }

  function draw() {
    if (isUpdatePage) drawUpdatePage();
    else drawHeaderButton();
  }

  async function manualCheck() {
    if (checking || downloading || applying) return;
    checking = true;
    installHintText = '';
    updateNote = '';
    updateTone = '';
    progressInfo = { pct: 25, label: '서버 최신 버전 확인 중…', text: '25%' };
    draw();
    try {
      const [rel] = await Promise.all([
        fetchServerRelease(),
        registration ? Promise.resolve() : prepare()
      ]);
      if (rel) serverRelease = rel;
      progressInfo = { pct: 70, label: '설치된 버전과 비교 중…', text: '70%' };
      draw();
      await refreshWorkerInfo();
      if (pending || hasServerUpdate()) {
        const nextVer = serverRelease?.version || waitingInfo?.version || '';
        updateNote = `새 버전${nextVer ? '(v' + nextVer + ')' : ''}이 확인되었습니다. 아래 '업데이트 하기' 버튼을 눌러 업데이트를 진행하세요.`;
        updateTone = 'warn';
      } else if (navigator.onLine === false) {
        updateNote = '오프라인 상태라 서버 확인을 건너뛰었습니다. 기기 저장본은 바로 실행 가능합니다.';
        updateTone = 'warn';
      } else if (serverRelease && activeInfo && serverRelease.release === activeInfo.release) {
        updateNote = `이미 최신 버전(v${activeInfo.version || serverRelease.version})을 사용 중입니다.`;
        updateTone = 'ok';
      } else if (!serverRelease) {
        updateNote = '서버 버전 정보를 불러오지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.';
        updateTone = 'danger';
      } else {
        updateNote = '최신 버전 확인을 마쳤습니다. 오프라인 실행 준비가 완료되어 있습니다.';
        updateTone = 'ok';
      }
    } finally {
      checking = false;
      progressInfo = null;
      draw();
    }
  }

  function waitUntilInstalled(reg, targetRelease) {
    return new Promise((resolve, reject) => {
      const checkReady = () => {
        if (reg.waiting) {
          const pin = new URL(reg.waiting.scriptURL).searchParams.get('release');
          if (!targetRelease || !pin || pin === targetRelease) return resolve(reg.waiting);
        }
        if (reg.active && targetRelease) {
          const activePin = new URL(reg.active.scriptURL).searchParams.get('release');
          if (activePin === targetRelease && !reg.installing) return resolve(reg.active);
        }
        return false;
      };
      if (checkReady()) return;

      let settled = false;
      const done = (ok, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reg.removeEventListener('updatefound', onFound);
        if (ok) resolve(val); else reject(val);
      };
      const timer = setTimeout(() => done(false, Error('업데이트 다운로드 시간이 초과되었습니다. 네트워크를 확인하고 다시 시도해 주세요.')), 180000);

      const watchWorker = w => {
        if (!w) return;
        const onState = () => {
          if (w.state === 'installed') {
            w.removeEventListener('statechange', onState);
            done(true, w);
          } else if (w.state === 'activated' && !reg.waiting) {
            w.removeEventListener('statechange', onState);
            done(true, w);
          } else if (w.state === 'redundant') {
            w.removeEventListener('statechange', onState);
            done(false, Error('새 버전 파일을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.'));
          }
        };
        w.addEventListener('statechange', onState);
        onState();
      };

      const onFound = () => watchWorker(reg.installing);
      reg.addEventListener('updatefound', onFound);
      if (reg.installing) watchWorker(reg.installing);
      else if (reg.waiting) done(true, reg.waiting);
    });
  }

  function finishUpdateReload() {
    if (isUpdatePage) {
      const launch = el('update-launch')?.getAttribute('href') || './';
      setTimeout(() => { location.replace(launch); }, 450);
    } else {
      setTimeout(() => { location.reload(); }, 450);
    }
  }

  async function runUpdateFlow() {
    if (checking || downloading || applying) return;
    installHintText = '';
    updateNote = '';
    updateTone = '';
    try {
      if (!registration) {
        const reg = await navigator.serviceWorker.getRegistration(scopeHref);
        if (reg?.scope === scopeHref) registration = reg;
      }

      const targetRelease = serverRelease?.release || waitingInfo?.release || '';
      const targetVer = serverRelease?.version || waitingInfo?.version || '';

      // 1단계: 새 서비스 워커가 아직 waiting 상태가 아니면 release 고정 URL로 CDN 캐시를 우회해 다운로드 (스테이터스 바 6% -> 90%)
      if (!isWaitingTargetRelease() && serverRelease?.release) {
        downloading = true;
        progressInfo = {
          pct: 6,
          label: `새 버전 v${targetVer} 다운로드 준비 중…`,
          text: '6%'
        };
        draw();
        const pinnedUrl = new URL('sw.js', base);
        pinnedUrl.searchParams.set('release', serverRelease.release);
        const reg = await navigator.serviceWorker.register(pinnedUrl.href, { scope: scopeHref, updateViaCache: 'none' });
        if (reg !== registration) changed(reg);
        if (!reg.installing && !reg.waiting) {
          await reg.update().catch(() => {});
        }
        if (reg.installing || !isWaitingTargetRelease()) {
          await waitUntilInstalled(reg, serverRelease.release);
        }
        downloading = false;
        await refreshWorkerInfo();
      } else {
        // 이미 백그라운드에서 다운로드가 완료된 경우에도 스테이터스 바 진행을 시각적으로 표시
        applying = true;
        progressInfo = { pct: 32, label: `다운로드된 새 버전${targetVer ? ' v' + targetVer : ''} 무결성 확인 중…`, text: '32%' };
        draw();
        await sleep(110);
        progressInfo = { pct: 68, label: '열린 작업 자동 저장 확인 중…', text: '68%' };
        draw();
        await sleep(110);
      }

      // 2단계: waiting 워커 활성화 (92% -> 100%)
      if (!registration?.waiting) {
        await refreshWorkerInfo();
        if (activeInfo?.release && targetRelease && activeInfo.release === targetRelease) {
          applying = false;
          pending = false;
          progressInfo = { pct: 100, label: `v${activeInfo.version} 업데이트 완료!`, text: '100%' };
          updateNote = `새 버전 v${activeInfo.version} 적용을 완료했습니다. 최신 앱을 여는 중입니다…`;
          updateTone = 'ok';
          draw();
          finishUpdateReload();
          return;
        }
        throw Error('새 서비스 워커 준비가 아직 완료되지 않았습니다. 잠시 후 다시 눌러 주세요.');
      }

      applying = true;
      progressInfo = { pct: 92, label: '새 버전 활성화 및 캐시 전환 중…', text: '92%' };
      draw();
      await activateWaitingWorker(registration, targetRelease);

      applying = false;
      pending = false;
      progressInfo = { pct: 100, label: '업데이트 적용 완료!', text: '100%' };
      updateNote = `새 버전${targetVer ? ' v' + targetVer : ''} 적용을 완료했습니다. 최신 앱을 여는 중입니다…`;
      updateTone = 'ok';
      draw();
      finishUpdateReload();
    } catch (err) {
      downloading = false;
      applying = false;
      progressInfo = null;
      updateNote = '업데이트 실패 · ' + (err?.message || '잠시 후 다시 시도해 주세요.');
      updateTone = 'danger';
      draw();
    }
  }

  function bindUpdatePageEvents() {
    el('install-check')?.addEventListener('click', () => { manualCheck(); });
    el('install-confirm')?.addEventListener('click', () => { handleInstallClick(); });
    el('install-apply')?.addEventListener('click', () => { runUpdateFlow(); });
  }

  function detectInstalledApps() {
    if (standalone()) {
      appInstalled = true;
      return;
    }
    navigator.getInstalledRelatedApps?.().then(apps => {
      if (Array.isArray(apps) && apps.length) {
        appInstalled = true;
        draw();
      }
    }).catch(() => {});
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

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installEvent = event;
    appInstalled = false;
    installHintText = '';
    draw();
  });
  window.addEventListener('appinstalled', () => {
    installEvent = null;
    appInstalled = true;
    installHintText = '';
    updateNote = '앱 설치가 완료되었습니다. 홈 화면이나 앱 목록에서 바로 실행할 수 있습니다.';
    updateTone = 'ok';
    draw();
  });
  window.addEventListener('online', () => { prepare(); if (isUpdatePage) manualCheck(); else draw(); });
  window.addEventListener('offline', draw);
  matchMedia('(display-mode: standalone)').addEventListener?.('change', draw);
  matchMedia('(display-mode: window-controls-overlay)').addEventListener?.('change', draw);

  function start() {
    detectInstalledApps();
    if (isUpdatePage) {
      bindUpdatePageEvents();
      draw();
      prepare().finally(() => {
        fetchServerRelease().then(rel => {
          if (rel) serverRelease = rel;
          return refreshWorkerInfo();
        });
      });
    } else {
      const frame = document.querySelector('iframe');
      if (frame) frame.addEventListener('load', drawHeaderButton);
      draw();
      prepare().finally(() => {
        fetchServerRelease().then(rel => {
          if (rel) serverRelease = rel;
          return refreshWorkerInfo();
        });
      });
      setInterval(() => {
        if (!document.hidden && registration) {
          updatePWA(registration).catch(() => {});
          fetchServerRelease().then(rel => {
            if (rel) serverRelease = rel;
            return refreshWorkerInfo();
          });
        }
      }, 5 * 60 * 1000);
    }
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      prepare();
      refreshWorkerInfo();
    });
  }

  if (document.readyState !== 'loading') start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
