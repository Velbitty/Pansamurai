/* Pansamurai PWA controls — top-right header badge + dedicated update.html page with live progress bar (no bottom-right floating UI). */
(() => {
  'use strict';
  if (window.top !== window || !/^https?:$/.test(location.protocol)) return;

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
  let currentWorker = null;
  let nextWorker = null;
  let serverRelease = null;
  let offer = null;
  let approvedPlan = null;
  let comparing = false;
  let ready = false;
  let detail = '';
  let updateNote = '';
  let updateTone = '';
  let checking = false;
  let downloading = false;
  let applying = false;
  let progressInfo = null; // { pct, label, text, files, release }

  const isInstalled = () => !installEvent && (standalone() || appInstalled);

  // BEGIN PWA_CACHE_CHECK
  // pwa-refresh inlines this block in sw.js. The preview never writes a cache.
  async function cacheNamesFor(app, scope, target) {
    const prefix = 'velvitty-pwa:' + app + ':' + encodeURIComponent(scope) + ':';
    const names = (await caches.keys()).filter(key => key.startsWith(prefix)
      && /^[a-f0-9]{16}:shell$/.test(key.slice(prefix.length)));
    const current = prefix + target + ':shell';
    return names.includes(current) ? [current, ...names.filter(name => name !== current)] : names;
  }

  async function matchesAsset(blob, size, expected) {
    if (blob.size !== size || !expected || !self.crypto?.subtle) return false;
    const digest = new Uint8Array(await self.crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
    return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') === expected;
  }

  async function reusableAsset(names, url, size, hash, keep = false) {
    for (const cacheName of names) {
      const response = await caches.match(url, { cacheName });
      if (!response?.ok || response.status !== 200 || response.redirected) continue;
      const body = await (keep ? response.clone() : response).blob();
      if (await matchesAsset(body, size, hash)) return { cacheName, response };
    }
    return null;
  }
  function transferPlan(missing, hashes, sizes) {
    return {
      bytes: missing.reduce((sum, file) => sum + sizes[file], 0),
      count: missing.length,
      reused: Object.keys(hashes).length - missing.length,
      selection: missing.map(file => file + ':' + hashes[file] + ':' + sizes[file]).sort().join('|')
    };
  }
  // END PWA_CACHE_CHECK

  async function downloadPlan(info) {
    const { app, version, release, files, sizes } = info;
    const unknown = { version, release };
    try {
      if (!['Pansamurai','Pansamurai-dev'].includes(app) || (activeInfo?.app && activeInfo.app !== app)
          || !self.crypto?.subtle || !files || !sizes || Array.isArray(files) || Array.isArray(sizes)) return unknown;
      const entries = Object.entries(files);
      if (!entries.length || entries.length !== info.fileCount || entries.length !== Object.keys(sizes).length) return unknown;
      const names = await cacheNamesFor(app, scopeHref, release);
      const missing = [];
      for (const [file, hash] of entries) {
        const size = sizes[file];
        if (!/^(?:dist\/)?[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(file)
            || ['pansamurai.html','sw.js','pwa-release.json'].includes(file)
            || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)
            || !Number.isSafeInteger(size) || size <= 0) return unknown;
        const hit = await reusableAsset(names, new URL(file, base).href, size, hash);
        if (hit) continue;
        missing.push(file);
      }
      const plan = transferPlan(missing, files, sizes);
      return Number.isSafeInteger(plan.bytes) ? { version, release, ...plan } : unknown;
    } catch { return unknown; }
  }

  function samePlan(a, b) {
    return !!a && !!b && a.release === b.release && a.version === b.version
      && a.bytes === b.bytes && a.reused === b.reused && a.selection === b.selection;
  }

  function formatBytes(n) {
    if (n < 1000) return n + ' B';
    return n < 1e6 ? (n / 1000).toFixed(1) + ' KB' : (n / 1e6).toFixed(1) + ' MB';
  }

  function renderOffer(doc, prefix, state) {
    const box = doc.getElementById(prefix + 'install-size');
    const button = doc.getElementById(prefix + 'install-download');
    if (!box || !button) return;
    const plan = state.plan;
    box.hidden = button.hidden = !plan;
    if (!plan) return;
    const known = Number.isSafeInteger(plan.bytes);
    const total = box.querySelector('strong');
    box.querySelector('span').textContent = known ? '새로 받을 파일 ' + plan.count + '개' : '새로 받을 파일';
    total.textContent = known ? '총 ' + formatBytes(plan.bytes) : '용량 미확인';
    total.title = known ? plan.bytes.toLocaleString('ko-KR') + ' 바이트' : '';
    box.querySelector('small').textContent = known
      ? '기존 파일 ' + plan.reused + '개 재사용 · 압축 전 기준'
      : '용량을 계산할 수 없습니다. 다시 확인하거나 다운로드를 진행하세요.';
    button.disabled = state.busy || navigator.onLine === false;
    button.textContent = plan.count === 0 ? '업데이트 준비' : '업데이트 받기';
  }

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

  function validRelease(data) {
    return typeof data?.version === 'string' && /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(data.version)
      && typeof data.release === 'string' && /^[0-9a-f]{16}$/.test(data.release);
  }

  function differentRelease(candidate) {
    return !!candidate && !!activeInfo && currentWorker === registration?.active
      && activeInfo.release !== candidate.release && compareVersions(candidate.version, activeInfo.version) >= 0;
  }

  function hasServerUpdate() {
    return differentRelease(serverRelease);
  }

  function isWaitingTargetRelease() {
    return differentRelease(waitingInfo) && nextWorker === registration?.waiting && nextWorker?.state === 'installed'
      && (!serverRelease || (waitingInfo.release === serverRelease.release && waitingInfo.version === serverRelease.version));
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
        if (worker.state === 'redundant') finish(false, '새 버전을 다시 확인해 주세요.');
        else if (worker.state === 'activated' && navigator.serviceWorker.controller === worker) finish(true);
      };
      const onController = onState;
      const timer = setTimeout(() => {
        onState();
        if (!finished) finish(false, '적용 응답 시간이 초과되었습니다. 다른 창의 저장 상태를 확인하고 다시 시도해 주세요.');
      }, 15000);
      worker.addEventListener('statechange', onState);
      navigator.serviceWorker.addEventListener('controllerchange', onController);
      channel.port1.onmessage = event => {
        if (event.data?.ok) onState();
        else finish(false, event.data?.message);
      };
      channel.port1.onmessageerror = onState;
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
        resolve(validRelease(d) ? { app: d.app, version: d.version, release: d.release } : null);
      };
      ch.port1.onmessageerror = () => { clearTimeout(timer); try { ch.port1.close(); } catch {} resolve(null); };
      try { worker.postMessage({ type: 'PANSAMURAI_INFO', preview: true }, [ch.port2]); }
      catch { clearTimeout(timer); try { ch.port1.close(); } catch {} resolve(null); }
    });
  }

  // The first release predates the version query. Recognize only its exact
  // offline cache in this app scope, never an arbitrary "last" cache.
  async function initialWorkerInfo(worker, pending) {
    if (!isUpdatePage || worker?.scriptURL !== swBaseHref || worker.state !== 'activated') return null;
    const dev = el('update-launch')?.href === new URL('studio.html', base).href;
    const app = dev ? 'Pansamurai-dev' : 'Pansamurai';
    const release = dev ? '5de6fa5836431c48' : '362e37a9f38e07e2';
    try {
      const names = await cacheNamesFor(app, scopeHref, release);
      const others = names.filter(name => !name.endsWith(':' + release + ':shell'));
      if (names.length !== others.length + 1 || others.some(name => !pending || !name.endsWith(':' + pending.release + ':shell'))) return null;
      return { app, release, version: '0.1.1', initial: true };
    } catch { return null; }
  }

  async function refreshWorkerInfo() {
    if (!navigator.serviceWorker) return;
    if (!registration) {
      const reg = await navigator.serviceWorker.getRegistration(scopeHref).catch(() => null);
      if (reg?.scope === scopeHref && !registration) changed(reg);
    }
    const reg = registration;
    if (!reg) { draw(); return; }
    const active = reg.active;
    const cached = currentWorker === active && activeInfo?.initial ? activeInfo : null;
    let waiting = reg.waiting;
    const [reply, firstWait] = await Promise.all([cached || describeWorker(active), describeWorker(waiting)]);
    // A background update can finish while the first release times out on
    // INFO. Retain the active reply and read the new waiting worker before
    // the caller decides whether a preview is available.
    if (registration !== reg || active !== reg.active) return;
    let wait = firstWait;
    if (waiting !== reg.waiting) {
      waiting = reg.waiting;
      wait = await describeWorker(waiting);
    }
    const act = reply || await initialWorkerInfo(active,wait);
    if (registration !== reg || active !== reg.active || waiting !== reg.waiting) return;
    if (currentWorker && currentWorker !== active) {
      updateNote = '';
      updateTone = '';
    }
    currentWorker = active;
    nextWorker = waiting;
    activeInfo = act;
    waitingInfo = wait || (waiting?.state === 'installed' && serverRelease && waiting.scriptURL === scriptFor(serverRelease)
      ? {version:serverRelease.version, release:serverRelease.release} : null);
    if (offer && (act?.release === offer.release || isWaitingTargetRelease())) offer = null;
    if (!checking && !downloading && !applying && !installingWorker()) progressInfo = null;
    draw();
  }

  async function fetchServerRelease() {
    if (!navigator.serviceWorker || navigator.onLine === false) return;
    const url = new URL('pwa-release.json', base);
    url.searchParams.set('check', Date.now().toString(36));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: ctrl.signal });
      if (!res.ok) return null;
      const data = await res.json();
      const rev = data?.release || data?.revision || '';
      const candidate = { ...data, release: rev };
      if (!validRelease(candidate) || (data.revision && data.revision !== rev)) return null;
      return candidate;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function scriptFor(info) {
    const url = new URL(swBaseHref);
    url.searchParams.set('release', info.release);
    // Only a capability flag travels over HTTP. The selection stays on this device.
    url.searchParams.set('review', '1');
    return url.href;
  }

  function installingWorker() {
    const worker = registration?.installing;
    if (!worker || !registration.active) return worker;
    // A browser may revalidate the old URL while a user is reading the offer.
    // That worker cannot install the new release and must not obscure the cost.
    if (worker.scriptURL === registration.active.scriptURL) return null;
    const pin = new URL(worker.scriptURL).searchParams.get('release');
    return pin && /^[a-f0-9]{16}$/.test(pin) ? worker : null;
  }

  function changed(reg) {
    if (registration === reg) return;
    registration = reg;
    const refresh = () => { if (registration === reg) refreshWorkerInfo(); };
    const follow = () => {
      // Even a background check can change registration.waiting. Observe
      // its final state without showing it as an approved download.
      reg.installing?.addEventListener('statechange', refresh);
      const worker = installingWorker();
      if (worker) {
        updateNote = '';
        // Another tab can start a newer release than the one shown in this tab.
        if (reg.active && serverRelease && worker.scriptURL !== scriptFor(serverRelease)) {
          serverRelease = offer = null;
        }
      }
      refresh();
    };
    reg.addEventListener('updatefound', follow);
    follow();
  }

  const pwaJobs = new Map(), pwaScopes = new Map();
  const pwaDelays = [2000, 8000, 30000];
  function pwaScope(scope) {
    if (!pwaScopes.has(scope)) pwaScopes.set(scope, {});
    return pwaScopes.get(scope);
  }

  // File counts describe the whole offline app. Bytes describe network transfers only.
  function fileProgress(info) {
    const total = Number(info.total);
    if (!Number.isSafeInteger(total) || total <= 0) return null;
    const completed = Math.max(0, Math.min(total, Math.trunc(Number(info.completed) || 0)));
    const pct = Math.floor(completed * 100 / total);
    const bytes = Number(info.fileBytes);
    const loaded = Number(info.fileLoaded ?? info.loadedBytes);
    const showSize = info.receiving === true && completed < total && bytes >= 1_000_000
      && Number.isSafeInteger(bytes) && Number.isSafeInteger(loaded) && loaded > 0 && loaded < bytes;
    return {
      pct, files: true, release: info.release,
      label: `${completed}/${total}개 · ${pct}%`,
      text: showSize ? `${(loaded / 1e6).toFixed(1)} / ${(bytes / 1e6).toFixed(1)} MB` : ''
    };
  }

  // Use one renderer for the dedicated page and the in-app dialog.
  function renderProgress(doc, prefix, state) {
    const get = suffix => doc.getElementById(prefix + 'install-progress' + suffix);
    const wrap = get('-wrap'), bar = get('');
    if (wrap) wrap.hidden = !state.showProgress;
    if (!bar || !state.showProgress) return;
    bar.max = 100;
    if (state.pct === null) bar.removeAttribute('value');
    else bar.value = state.pct;
    bar.setAttribute('aria-valuetext', [state.progLabel, state.progText].filter(Boolean).join(' · '));
    get('-label').textContent = state.progLabel;
    get('-text').textContent = state.progText;
    get('-text').hidden = !state.progText;
  }

  navigator.serviceWorker?.addEventListener('message', event => {
    const info = event.data;
    if (!info || !event.source?.scriptURL || event.source.scriptURL.split('?')[0] !== swBaseHref) return;
    if (info.scope && info.scope !== scopeHref) return;
    if (info.type === 'PANSAMURAI_REVIEW') {
      // Re-check at the last possible moment, after the worker script arrived.
      // Another window or storage eviction may have changed the local files.
      if (!approvedPlan || info.release !== approvedPlan.release || event.source.scriptURL !== scriptFor(approvedPlan)) return;
      const ok = info.version === approvedPlan.version
        && (approvedPlan.bytes === undefined || samePlan(approvedPlan,info));
      event.ports[0]?.postMessage({ok});
      return;
    }
    if (info.type === 'PANSAMURAI_PROGRESS') {
      if (applying || (registration?.active && info.release && event.source.scriptURL !== scriptFor(info))) return;
      if (serverRelease && registration?.active && info.release && info.release !== serverRelease.release) return;
      progressInfo = fileProgress(info);
      draw();
      return;
    }
    if (info.type === 'PANSAMURAI_FAILED') {
      if (info.release && serverRelease && info.release !== serverRelease.release) return;
      if (info.release && progressInfo?.release && progressInfo.release !== info.release) return;
      if (progressInfo?.files) { progressInfo = null; draw(); }
      const reason = String(info.reason || '새 버전 파일을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.').slice(0, 180);
      if (downloading || applying) {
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

  // Called for a confirmed download or when no offline installation exists.
  async function updatePWA(scope, info) {
    const sw = navigator.serviceWorker;
    return sw.register(info ? scriptFor(info) : swBaseHref, { scope, updateViaCache: 'none' });
  }

  async function registerPWA(scope) {
    const sw = navigator.serviceWorker, slot = pwaScope(scope);
    slot.failure = null;
    let reg = await sw.getRegistration(scope);
    if (reg?.scope !== scope || !(reg.active || reg.installing || reg.waiting)) {
      // Pin new installations too. Future browser checks of this script URL
      // will be rejected by a different release without transferring its assets.
      const first = await fetchServerRelease();
      reg = await sw.getRegistration(scope);
      if (reg?.scope !== scope || !(reg.active || reg.installing || reg.waiting)) {
        reg = await updatePWA(scope, first);
      }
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

  function preparePWA(baseUrl, notify, watch = () => {}) {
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
      // Installation only activates after its complete offline bundle is valid.
      // PREPARE on an old worker can silently re-download missing files.
      tell('오프라인 실행 준비 완료', true);
    }, tell).finally(() => pwaJobs.delete(scope));
    return job.done;
  }

  function getAppDoc() {
    if (el('install-open')) return document;
    const frame = document.querySelector('iframe');
    try {
      const doc = frame?.contentDocument;
      // The editor captures its clean standalone template before the frame load event.
      return doc?.readyState !== 'loading' && doc?.getElementById('install-open') ? doc : null;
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
    const pending = isWaitingTargetRelease();
    const installing = !!installingWorker();
    const newAvailable = pending || hasServerUpdate() || downloading || applying || (installing && !!registration?.active);
    const plan = !pending && !installing && !downloading && !applying && hasServerUpdate()
      && offer?.release === serverRelease?.release ? offer : null;
    const targetVer = serverRelease?.version || waitingInfo?.version || '';
    const busy = checking || downloading || applying || installing;
    const nextInfo = pending ? waitingInfo : serverRelease;

    const releaseLabel = info => 'v' + info.version + ' (' + info.release.slice(0, 8) + ')';
    const installedLabel = !navigator.serviceWorker ? '오프라인 저장 미지원' : activeInfo
      ? '기기 저장 버전 ' + releaseLabel(activeInfo)
      : (registration?.active && currentWorker ? '기기 저장 버전 확인 필요' : '오프라인 파일 준비 중');
    const serverLabel = nextInfo
      ? (serverRelease ? '서버 버전 ' : '준비된 버전 ') + releaseLabel(nextInfo)
      : '';
    const pageVer = getPageVersion();
    let modalVersionLine = [installedLabel, serverLabel].filter(Boolean).join('\n');
    // A corrected build may reuse its displayed version. Show the two release
    // IDs in that case so a real update is distinguishable from a duplicate.
    if (pageVer && !(newAvailable && activeInfo?.version === nextInfo?.version)) {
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
      stateText = '열린 작업을 저장하고 새 버전을 적용하고 있습니다…';
      tone = 'warn';
    } else if (downloading || installing) {
      stateText = registration?.active ? '새 버전 파일을 기기에 저장하고 확인하고 있습니다.' : '오프라인 파일을 준비하고 있습니다.';
    } else if (comparing) {
      stateText = '기기에 저장된 파일과 새 버전을 비교하고 있습니다.';
    } else if (checking) {
      stateText = '서버에서 최신 버전을 확인하고 있습니다…';
    } else if (updateTone === 'danger' && updateNote) {
      stateText = updateNote;
      tone = 'danger';
    } else if (pending) {
      stateText = '새 버전 준비 완료 · v' + targetVer;
      tone = 'ok';
    } else if (navigator.onLine === false) {
      stateText = plan ? '오프라인 상태입니다. 인터넷 연결 후 업데이트를 받으세요.'
        : ready ? '오프라인 상태입니다. 이 기기에 저장한 앱을 사용할 수 있습니다.'
          : '오프라인 상태입니다. 인터넷에 연결한 뒤 다시 확인하세요.';
      tone = 'warn';
    } else if (plan) {
      stateText = plan.changed ? '받을 파일 정보가 바뀌었습니다. 용량을 다시 확인하세요.'
        : '새 버전이 있습니다 · v' + targetVer;
      tone = plan.changed ? 'warn' : '';
    } else if (updateNote) {
      stateText = updateNote;
      tone = updateTone;
    } else if (ready) {
      const readyVer = activeInfo?.version || pageVer;
      stateText = readyVer ? '이 기기에서 v' + readyVer + '의 오프라인 실행 준비가 완료되었습니다.'
        : '오프라인 실행 준비가 완료되었습니다.';
      tone = 'ok';
    }

    const showProgress = !!(progressInfo || busy);
    const pct = progressInfo?.pct ?? null;
    const progLabel = progressInfo?.label || (comparing ? '용량 계산 중…' : checking ? '서버 버전 확인 중…'
      : applying ? '새 버전 활성화 중…' : '업데이트 준비 중…');
    const progText = progressInfo?.text || '';
    const applyLabel = applying ? '새 버전 적용 중…' : (targetVer ? '업데이트 하기 (v' + targetVer + ')' : '업데이트 하기');

    return {
      installed, newAvailable, targetVer, busy, plan, canApply: pending || applying,
      installedLabel, serverLabel,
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
        if (appInstalled) return;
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
    renderOffer(appDoc, 'modal-', s);
    renderProgress(appDoc, 'modal-', s);
    if (warnEl) warnEl.hidden = !s.canApply;
    if (applyBtn) {
      applyBtn.hidden = !s.canApply;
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
      appDoc.getElementById('modal-install-check')?.addEventListener('click', () => { checkRelease(); });
      appDoc.getElementById('modal-install-confirm')?.addEventListener('click', () => { handleInstallClick(); });
      appDoc.getElementById('modal-install-download')?.addEventListener('click', () => { if (offer) checkRelease(offer); });
      appDoc.getElementById('modal-install-apply')?.addEventListener('click', () => { runUpdateFlow(); });
    }
    installHintText = '';
    drawInstallModal();
    if (!dlg.open) dlg.showModal();
    if (!offer && !isWaitingTargetRelease() && navigator.onLine !== false) checkRelease();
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
    const hasNew = computeViewState().newAvailable;
    const installed = isInstalled();
    const labelText = hasNew ? '업데이트' : (installed ? '앱 정보' : '앱 설치');
    btn.classList.toggle('has-update', hasNew);
    btn.setAttribute('aria-label', labelText);
    const label = btn.querySelector('span');
    if (label) label.textContent = labelText;
    btn.title = hasNew
      ? '업데이트 정보를 확인하려면 여세요.'
      : (installed ? '앱 정보 및 업데이트 확인' : (detail || '앱 설치 및 업데이트'));

    if (appDoc.getElementById('install-dialog')?.open) drawInstallModal();
  }

  function drawUpdatePage() {
    const verEl = el('install-version');
    const stateEl = el('install-state');
    const warnEl = el('install-warning');
    const applyBtn = el('install-apply');
    const installBtn = el('install-confirm');
    const checkBtn = el('install-check');
    const launchBtn = el('update-launch');
    const hintEl = el('install-hint');
    if (!stateEl) return;

    const s = computeViewState();
    if (verEl) {
      const local = el('install-local'), server = el('install-server');
      if (local && server) {
        local.textContent = s.installedLabel;
        server.textContent = s.serverLabel;
        server.hidden = !s.serverLabel;
      } else verEl.textContent = [s.installedLabel, s.serverLabel].filter(Boolean).join(' · ');
    }
    stateEl.textContent = s.stateText;
    stateEl.dataset.tone = s.tone;

    renderOffer(document, '', s);
    renderProgress(document, '', s);
    if (warnEl) warnEl.hidden = !s.canApply;
    if (applyBtn) {
      applyBtn.hidden = !s.canApply;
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

  // Checking reads one release record and local cache data. Only the download
  // button supplies the previously displayed plan as approval.
  async function checkRelease(approved = null) {
    if (checking || downloading || applying || installingWorker()) return;
    if (!navigator.serviceWorker) {
      updateNote = '이 환경에서는 오프라인 저장과 앱 업데이트를 지원하지 않습니다. 최신 브라우저에서 열어 주세요.';
      updateTone = 'warn';
      draw();
      return;
    }
    checking = true;
    installHintText = updateNote = updateTone = '';
    progressInfo = null;
    draw();
    try {
      if (!registration) await prepare();
      const reg = registration;
      const [info] = await Promise.all([fetchServerRelease(), refreshWorkerInfo()]);
      if (registration !== reg) return;
      serverRelease = info || null;
      if (isWaitingTargetRelease() || installingWorker()) {
        offer = null;
        return;
      }
      if (navigator.onLine === false) return;
      if (!info) throw Error('서버 버전 정보를 불러오지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.');
      if (!activeInfo || currentWorker !== reg?.active) {
        throw Error('기기의 오프라인 버전을 확인하지 못했습니다. 잠시 후 다시 확인해 주세요.');
      }
      if (info.app && activeInfo.app && info.app !== activeInfo.app)
        throw Error('앱 정보가 일치하지 않습니다. 기존 저장본을 유지합니다.');
      if (info.release === activeInfo.release) {
        offer = null;
        if (info.version !== activeInfo.version) throw Error('서버 버전 정보와 릴리스 번호가 일치하지 않습니다.');
        updateNote = '이미 최신 버전(v' + activeInfo.version + ')을 사용 중입니다.';
        updateTone = 'ok';
        return;
      }
      if ([activeInfo.version, waitingInfo?.version].some(v => v && compareVersions(info.version,v)<0)) {
        offer = null;
        updateNote = '서버가 기기의 버전보다 이전입니다. 현재 저장본을 유지합니다.';
        updateTone = 'warn';
        return;
      }
      comparing = true;
      draw();
      const plan = await downloadPlan(info);
      const active = currentWorker;
      await refreshWorkerInfo();
      if (registration !== reg || reg.active !== active || !hasServerUpdate() || installingWorker() || isWaitingTargetRelease()) return;
      if (!samePlan(approved, plan) || navigator.onLine === false) {
        offer = { ...plan, changed: !!approved };
        return;
      }
      comparing = checking = false;
      await downloadUpdate(info, plan);
    } catch (error) {
      serverRelease = offer = null;
      updateNote = error.message || '버전 확인에 실패했습니다. 다시 확인해 주세요.';
      updateTone = 'danger';
    } finally {
      checking = comparing = false;
      draw();
    }
  }

  async function downloadUpdate(info, plan) {
    downloading = true;
    approvedPlan = plan;
    offer = null;
    updateNote = updateTone = '';
    progressInfo = { label:'업데이트 준비 중…' };
    draw();
    try {
      const reg = await updatePWA(scopeHref, info);
      changed(reg);
      await waitUntilInstalled(reg, info.release);
      await refreshWorkerInfo();
      if (!isWaitingTargetRelease() && activeInfo?.release !== info.release)
        throw Error('받은 파일과 서버 버전이 다릅니다. 다시 확인해 주세요.');
    } catch (error) {
      const refreshed = await downloadPlan(info);
      if (!samePlan(plan, refreshed)) {
        offer = { ...refreshed, changed: true };
        updateNote = updateTone = '';
      } else {
        if (!updateNote) updateNote = '업데이트 실패 · ' + error.message;
        updateTone = 'danger';
        offer = plan;
      }
    } finally {
      approvedPlan = null;
      downloading = false;
      progressInfo = null;
      draw();
    }
  }

  function waitUntilInstalled(reg, targetRelease) {
    return new Promise((resolve, reject) => {
      let watched;
      const finish = (worker, message) => {
        clearTimeout(timer);
        reg.removeEventListener('updatefound', inspect);
        watched?.removeEventListener('statechange', inspect);
        if (worker) resolve(worker);
        else reject(Error(message));
      };
      const matches = w => w && w.scriptURL === scriptFor({release:targetRelease});
      const inspect = () => {
        if (matches(reg.waiting) && reg.waiting.state === 'installed') return finish(reg.waiting);
        if (matches(reg.active) && reg.active.state === 'activated') return finish(reg.active);
        if (matches(reg.installing) && reg.installing !== watched) {
          watched?.removeEventListener('statechange', inspect);
          watched = reg.installing;
          watched.addEventListener('statechange', inspect);
        }
        if (watched?.state === 'installed' || watched?.state === 'activated') return finish(watched);
        if (watched?.state === 'redundant' || (!watched && !reg.installing)) {
          finish(null, '새 버전 파일을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.');
        }
      };
      const timer = setTimeout(() => finish(null, '업데이트 다운로드 시간이 초과되었습니다. 네트워크를 확인하고 다시 시도해 주세요.'), 180000);
      reg.addEventListener('updatefound', inspect);
      inspect();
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
    const targetRelease = waitingInfo?.release;
    if (!targetRelease) return checkRelease();
    applying = true;
    updateNote = updateTone = installHintText = '';
    progressInfo = { label: '열린 작업 저장 확인 및 새 버전 적용 중…' };
    draw();
    try {
      await refreshWorkerInfo();
      if (!isWaitingTargetRelease() || waitingInfo.release !== targetRelease) {
        throw Error('대기 중인 버전이 확인된 릴리스와 다릅니다. 다시 확인해 주세요.');
      }
      await activateWaitingWorker(registration, targetRelease);
      progressInfo = { pct: 100, label: '업데이트 적용 완료!', text: '100%' };
      draw();
      finishUpdateReload();
    } catch (error) {
      applying = false;
      progressInfo = null;
      updateNote = '업데이트 실패 · ' + (error.message || '잠시 후 다시 시도해 주세요.');
      updateTone = 'danger';
      draw();
    }
  }

  function bindUpdatePageEvents() {
    el('install-check')?.addEventListener('click', () => { checkRelease(); });
    el('install-confirm')?.addEventListener('click', () => { handleInstallClick(); });
    el('install-download')?.addEventListener('click', () => { if (offer) checkRelease(offer); });
    el('install-apply')?.addEventListener('click', () => { runUpdateFlow(); });
  }

  function detectInstalledApps() {
    if (standalone()) {
      appInstalled = true;
      return;
    }
    navigator.getInstalledRelatedApps?.().then(apps => {
      const ownApp = a => a?.platform === 'webapp' && (
        a.url === new URL('manifest.webmanifest', base).href ||
        a.id === scopeHref || a.id === new URL('studio.html', base).href
      );
      if (!installEvent && Array.isArray(apps) && apps.some(ownApp)) {
        appInstalled = true;
        draw();
      }
    }).catch(() => {});
  }

  async function prepare() {
    return preparePWA(base, (text, ok) => {
      detail = text;
      ready = ok;
      if (ok && progressInfo?.files && !downloading && !installingWorker()) progressInfo = null;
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
  window.addEventListener('online', () => { checkRelease(); });
  window.addEventListener('offline', draw);
  matchMedia('(display-mode: standalone)').addEventListener?.('change', draw);
  matchMedia('(display-mode: window-controls-overlay)').addEventListener?.('change', draw);

  function start() {
    detectInstalledApps();
    if (isUpdatePage) bindUpdatePageEvents();
    else document.querySelector('iframe')?.addEventListener('load', drawHeaderButton);
    draw();
    if (navigator.serviceWorker) {
      prepare().then(() => checkRelease());
      const visibleCheck = () => {
        if (!document.hidden && registration && !checking && !downloading && !applying) checkRelease();
      };
      document.addEventListener('visibilitychange', visibleCheck);
      window.addEventListener('pageshow', e => { if (e.persisted) visibleCheck(); });
      if (!isUpdatePage) setInterval(visibleCheck, 5 * 60 * 1000);
    }
    navigator.serviceWorker?.addEventListener('controllerchange', () => {
      if (!applying) refreshWorkerInfo();
    });
  }

  if (document.readyState !== 'loading') start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
