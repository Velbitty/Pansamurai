/* Install bundle. Cache only named application assets, never user requests. */
'use strict';
const VERSION = "cb66583708759027";
const APP_VERSION = "0.1.4";
const APP = "Pansamurai";
const FILES = ["OFL.txt","apple-touch-icon.png","index.html","information.html","manifest.webmanifest","offline.html","pwa-icon-192.png","pwa-icon-512.png","pwa-icon-maskable.png","pwa.js","update.html"];
const MODELS = {};
const SCOPE = self.registration.scope;
const PREFIX = 'velvitty-pwa:' + APP + ':' + encodeURIComponent(SCOPE) + ':';
const SHELL = PREFIX + VERSION + ':shell';
const asset = path => new URL(path, SCOPE).href;
const files = new Map(FILES.map(file => [asset(file), file]));
const shellURLs = [...files.keys()];
const entry = files.has(asset('index.html')) ? 'index.html' : 'studio.html';
const models = new Map(Object.entries(MODELS).map(([file, meta]) => [asset(file), meta]));
// Embedded at build time. Only cache the declared static URLs for this scope.
const ESTIMATES = {"OFL.txt":4418,"apple-touch-icon.png":7458,"index.html":4784408,"information.html":12332,"manifest.webmanifest":804,"offline.html":1653,"pwa-icon-192.png":11718,"pwa-icon-512.png":48660,"pwa-icon-maskable.png":34681,"pwa.js":28785,"update.html":9613};
const MiB = 1024 * 1024;
const isFull = e => e?.name === 'QuotaExceededError' || e?.code === 'space';
function spaceError(required, free) {
  const mb = n => Math.ceil(n / MiB);
  const detail = Number.isFinite(free) ? ' (필요 약 ' + mb(required) + ' MiB, 사용 가능 약 ' + Math.floor(free / MiB) + ' MiB)' : '';
  return Object.assign(Error('브라우저 저장 공간이 부족합니다' + detail + '. 공간을 확보한 뒤 다시 열어 주세요.'), { code: 'space' });
}
async function checkSpace(bytes, entries) {
  if (!bytes) return;
  let info;
  try { info = await self.navigator?.storage?.estimate(); } catch {}
  if (!Number.isFinite(info?.quota) || !Number.isFinite(info.usage)) return;
  const free = Math.max(0, info.quota - info.usage);
  const required = Math.ceil(bytes * 1.03) + entries * 8192;
  if (free < required) throw spaceError(required, free);
}
function failure(e) {
  if (isFull(e)) return { code: 'space', reason: e.code === 'space' ? e.message : spaceError().message };
  return { code: e?.code === 'storage' ? 'storage' : e?.code === 'mismatch' ? 'mismatch' : 'download',
    reason: (e?.message || '오프라인 저장에 실패했습니다.').slice(0, 160) };
}
async function notifyClients(type, extra = {}) {
  try {
    const windows = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
    for (const client of windows) {
      if (client.url.startsWith(SCOPE) || new URL(client.url).pathname === '/') {
        client.postMessage({ type, scope: SCOPE, version: APP_VERSION, release: VERSION, ...extra });
      }
    }
  } catch {}
}
async function retry(task, attempts = 3) {
  for (let n = 0; ; n++) {
    try { return await task(n); }
    catch (e) {
      if (isFull(e) || n + 1 >= attempts || self.navigator?.onLine === false) throw e;
      await new Promise(resolve => setTimeout(resolve, 600 * 2 ** n));
    }
  }
}
async function timed(task) {
  const controller = new AbortController();
  let timer;
  const reset = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), 45000);
  };
  reset();
  try { return await task(controller.signal, reset); }
  finally { clearTimeout(timer); }
}
async function saveAsset(cache, url, onChunk) {
  await retry(() => timed(async (signal, reset) => {
    const path = new URL(url).pathname;
    const reqUrl = new URL(url);
    if (VERSION) reqUrl.searchParams.set('build', VERSION);
    const r = await fetch(reqUrl.href, { cache: 'no-store', credentials: 'same-origin', signal });
    if (r.status !== 200 || r.headers.get('cf-mitigated') === 'challenge') throw Error(path + ' · HTTP ' + r.status);
    if (r.redirected) {
      const end = new URL(r.url);
      if (end.origin !== self.location.origin || end.search ||
          end.pathname !== path.replace(/(?:index)?\.html$/, ''))
        throw Error(path + ' · 예상하지 못한 이동');
    }
    const type = r.headers.get('Content-Type') || '';
    if (/\.html$|\/$/.test(path) && type && !/text\/html|application\/(?:octet-stream|xhtml\+xml)/i.test(type)) throw Error(path + ' · HTML 형식 오류');
    if (!/\.html$|\/$/.test(path) && /text\/html/i.test(type)) throw Error(path + ' · 파일 형식 오류');

    let bodyData;
    if (onChunk && r.body && typeof r.body.getReader === 'function' && typeof Blob === 'function') {
      const reader = r.body.getReader();
      const chunks = [];
      let loaded = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          loaded += value.byteLength;
          reset();
          onChunk(loaded);
        }
      }
      if (!loaded) throw Error(path + ' · 빈 응답');
      bodyData = new Blob(chunks, { type: type || undefined });
    } else {
      const data = await r.blob();
      if (!data.size) throw Error(path + ' · 빈 응답');
      if (onChunk) onChunk(data.size);
      bodyData = data;
    }

    const headers = new Headers(r.headers);
    for (const key of ['content-encoding', 'content-length', 'transfer-encoding', 'vary', 'set-cookie']) headers.delete(key);
    await cache.put(url, new Response(bodyData, { headers }));
    if (!await cache.match(url)) throw Error(path + ' · 저장 확인 실패');
  }));
}
let filling;
function bundle() {
  if (!filling) filling = (async () => {
    const cache = await caches.open(SHELL);
    const missing = [];
    const totalFiles = shellURLs.length;
    const totalBytes = shellURLs.reduce((sum, url) => sum + (ESTIMATES[url.slice(SCOPE.length)] || 65536), 0);
    let completed = 0;
    let loadedBase = 0;
    for (const url of shellURLs) {
      if (await cache.match(url)) {
        completed++;
        loadedBase += (ESTIMATES[url.slice(SCOPE.length)] || 65536);
      } else {
        missing.push(url);
      }
    }
    const bytes = missing.reduce((sum, url) => sum + (ESTIMATES[url.slice(SCOPE.length)] || 65536), 0);
    await checkSpace(bytes, missing.length);
    if (missing.length) {
      await notifyClients('PANSAMURAI_PROGRESS', {
        completed,
        total: totalFiles,
        loadedBytes: loadedBase,
        totalBytes,
        name: missing[0].slice(SCOPE.length)
      });
    }
    let lastEmit = 0;
    for (const url of missing) {
      const relName = url.slice(SCOPE.length);
      const est = ESTIMATES[relName] || 65536;
      await saveAsset(cache, url, fileBytes => {
        const now = Date.now();
        if (now - lastEmit >= 110) {
          lastEmit = now;
          const clamped = Math.min(est, fileBytes);
          notifyClients('PANSAMURAI_PROGRESS', {
            completed,
            total: totalFiles,
            loadedBytes: Math.min(totalBytes, loadedBase + clamped),
            totalBytes,
            name: relName
          });
        }
      });
      completed++;
      loadedBase = Math.min(totalBytes, loadedBase + est);
      lastEmit = Date.now();
      await notifyClients('PANSAMURAI_PROGRESS', {
        completed,
        total: totalFiles,
        loadedBytes: loadedBase,
        totalBytes,
        name: relName
      });
    }
  })().finally(() => { filling = null; });
  return filling;
}
async function installShell() {
  const pinned = self.location?.href ? new URL(self.location.href).searchParams.get('release') : '';
  if (pinned && pinned !== VERSION) {
    const err = Object.assign(Error('서버 CDN에 이전 서비스 워커가 남아 있습니다. 잠시 후 다시 시도해 주세요.'), { code: 'mismatch' });
    await notifyClients('PANSAMURAI_FAILED', failure(err));
    throw err;
  }
  const fresh = !(await caches.keys()).includes(SHELL);
  try { await bundle(); }
  catch (error) {
    if (fresh) try { await caches.delete(SHELL); } catch {}
    const info = failure(error);
    await notifyClients('YEONY_STORAGE_ERROR', info);
    await notifyClients('PANSAMURAI_FAILED', info);
    throw error;
  }
}
async function removeOld(owned) {
  try {
    for (const key of await caches.keys())
      if (key !== SHELL && owned(key)) await caches.delete(key).catch(() => {});
  } catch {}
}
self.addEventListener('install', event => event.waitUntil(installShell()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  await removeOld(key => key.startsWith(PREFIX) && /^[a-f0-9]{16}:shell$/.test(key.slice(PREFIX.length)));
  await self.clients.claim();
})()));
async function prepare(port) {
  const count = 0, total = models.size;
  const report = (state, extra = {}) => {
    try { port.postMessage({ state, count, total, version: VERSION, ...extra }); } catch {}
  };
  try {
    await bundle();
    report('ready');
  } catch (e) { report('incomplete', failure(e)); }
}
self.addEventListener('message', event => {
  if (event.data?.type === 'YEONY_SAVE_AND_APPLY') event.waitUntil(saveAndActivate(event));
  if (event.data?.type === 'PREPARE' && event.ports[0]) event.waitUntil(prepare(event.ports[0]));
  if (event.data?.type === 'PANSAMURAI_INFO' && event.ports[0]) {
    try { event.ports[0].postMessage({ app: APP, version: APP_VERSION, release: VERSION }); } catch {}
  }
});
self.addEventListener('fetch', event => {
  const req = event.request;
  if (!['GET', 'HEAD'].includes(req.method) || req.headers.has('range') || req.headers.has('authorization')) return;
  const u = new URL(req.url);
  if (u.origin !== self.location.origin || !u.href.startsWith(SCOPE)) return;
  u.search = ''; u.hash = '';
  let key = u.href === SCOPE ? asset(entry) : u.href;
  if (files.has(key + '.html')) key += '.html';
  if (!files.has(key) && !models.has(key)) return;
  event.respondWith((async () => {
    // 전용 업데이트 페이지(update.html)는 온라인 시 최신 네트워크 우선, 오프라인 시 캐시 폴백
    if (key === asset('update.html') && self.navigator?.onLine !== false) {
      try {
        const fresh = await fetch(req, { cache: 'no-cache' });
        if (fresh?.ok) return fresh;
      } catch {}
    }
    let result;
    try { result = await caches.match(key, { cacheName: SHELL }); } catch {}
    if (!result) return fetch(req);
    if (req.method === 'HEAD') return new Response(null, { status: result.status, headers: result.headers });
    return result;
  })());
});

let applyingUpdate = false;
async function saveAndActivate(event) {
  const answer = event.ports?.[0];
  const tell = (ok, message) => { try { answer?.postMessage({ ok, message }); } catch {} };
  if (!answer || !event.source?.url) return;
  const source = new URL(event.source.url);
  if (source.origin !== self.location.origin || (!source.href.startsWith(SCOPE) && !['/', '/index.html'].includes(source.pathname))) return;
  if (applyingUpdate) return tell(false, '다른 창에서 이미 업데이트를 준비하고 있습니다.');
  applyingUpdate = true;
  const job = crypto.randomUUID(), until = Date.now() + 60000;
  const editors = async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    return clients.filter(client => {
      const u = new URL(client.url);
      u.search = ''; u.hash = '';
      if (!u.href.startsWith(SCOPE)) return false;
      const path = u.href.slice(SCOPE.length);
      const target = FILES.find(name => ['dist/index.html', 'pansamurai.html', 'index.html'].includes(name)) || 'index.html';
      return path === target || path + '.html' === target || (target === 'index.html' && path === '') || (target === 'dist/index.html' && path === 'dist/');
    });
  };
  const busy = '작업창에서 저장 완료를 확인하지 못했습니다. 작업을 직접 저장하고 창을 다시 열어 주세요.';
  const ask = (client, phase) => new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const done = err => { clearTimeout(timer); channel.port1.close(); err ? reject(err) : resolve(); };
    const timer = setTimeout(() => done(Error(busy)), Math.max(1, until - Date.now()));
    channel.port1.onmessage = e => done(e.data?.ok ? null : Error(e.data?.message || busy));
    channel.port1.onmessageerror = () => done(Error(busy));
    try { client.postMessage({ type: 'YEONY_SAVE_WORK', phase, job, until }, [channel.port2]); } catch { done(Error(busy)); }
  });
  let clients = [];
  try {
    clients = await editors();
    const check = async () => {
      const now = await editors();
      if (Date.now() >= until || now.length !== clients.length || clients.some(c => !now.some(n => n.id === c.id)))
        throw Error('작업창이 변경되었습니다. 다시 시도해 주세요.');
    };
    await Promise.all(clients.map(c => ask(c, 'save')));
    await check();
    await Promise.all(clients.map(c => ask(c, 'arm')));
    await check();
    await self.skipWaiting();
    tell(true, '저장을 확인했습니다. 업데이트를 적용합니다.');
  } catch (error) {
    for (const c of clients) try { c.postMessage({ type: 'YEONY_SAVE_WORK', phase: 'cancel', job }); } catch {}
    tell(false, error.message || busy);
  } finally { applyingUpdate = false; }
}
