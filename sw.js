/* Install bundle. Cache only named application assets, never user requests. */
'use strict';
const VERSION = "df6233e682241520";
const APP_VERSION = "0.1.5";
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
const ESTIMATES = {"OFL.txt":4418,"apple-touch-icon.png":7458,"index.html":4785994,"information.html":12332,"manifest.webmanifest":804,"offline.html":1653,"pwa-icon-192.png":11718,"pwa-icon-512.png":48660,"pwa-icon-maskable.png":34681,"pwa.js":29951,"update.html":39560};
// 구버전(v0.1.2~v0.1.4) 캐시에 갇혀 update.html 버튼이 비활성화 데드락에 걸린 브라우저를 1회 자동 구출하기 위한 해시 목록
const LEGACY_TRAPPED_CACHES = [
  'c04a0fe4f709afbf', '03d7e69d445307f3', '58f007a2ba81635c',
  '386a919f0658ca9a', '751da274d11523a9', 'd5b37cd222e371d8', 'c832f4ffdbe47ff2',
  'cb66583708759027', '75caf923f8b56cbe'
];
let rescuedLegacy = false;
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
  const existingKeys = await caches.keys();
  const fresh = !existingKeys.includes(SHELL);
  const hasTrappedLegacy = existingKeys.some(k => LEGACY_TRAPPED_CACHES.some(h => k.includes(h)));
  try {
    await bundle();
    if (hasTrappedLegacy && typeof self.skipWaiting === 'function') {
      rescuedLegacy = true;
      await self.skipWaiting();
    }
  } catch (error) {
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
  if (rescuedLegacy) {
    rescuedLegacy = false;
    try {
      const wins = await self.clients.matchAll({ type: 'window' });
      for (const client of wins) {
        const p = new URL(client.url).pathname;
        if (/\/update(?:\.html)?$/.test(p) && typeof client.navigate === 'function') {
          await client.navigate(client.url);
        }
      }
    } catch {}
  }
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
  if (event.data?.type === 'PANSAMURAI_APPLY' || event.data?.type === 'YEONY_SAVE_AND_APPLY') {
    event.waitUntil(applyUpdate(event));
  }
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
    // 전용 업데이트 페이지(update.html)는 온라인 시 캐시 우회 네트워크 우선(인라인 스크립트 포함 최신본), 오프라인 시 캐시 폴백
    if (key === asset('update.html') && self.navigator?.onLine !== false) {
      try {
        const bust = new URL(key);
        bust.searchParams.set('_u', Date.now().toString(36));
        const fresh = await fetch(bust.href, { cache: 'no-store', credentials: 'same-origin' });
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
async function applyUpdate(event) {
  const answer = event.ports?.[0];
  const tell = (ok, message) => { try { answer?.postMessage({ ok, message }); } catch {} };
  if (event.source?.url) {
    const source = new URL(event.source.url);
    if (source.origin !== self.location.origin || (!source.href.startsWith(SCOPE) && !['/', '/index.html', '/update.html'].includes(source.pathname))) return;
  }
  if (event.data?.release && event.data.release !== VERSION) {
    return tell(false, '요청한 버전과 대기 중인 워커 버전이 다릅니다. 다시 확인해 주세요.');
  }
  if (applyingUpdate) return tell(false, '이미 새 버전을 적용하고 있습니다.');
  applyingUpdate = true;
  try {
    // 열린 편집 창이 있으면 최대 1초 동안 즉시 저장(localStorage·IndexedDB) 플러시를 요청하되, 백그라운드 절전 탭 때문에 멈추지 않도록 보장
    try {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const editors = clients.filter(c => c.url.startsWith(SCOPE) && !/\/update(?:\.html)?(?:[?#]|$)/.test(c.url));
      if (editors.length && typeof MessageChannel === 'function') {
        await Promise.allSettled(editors.map(client => new Promise(resolve => {
          const ch = new MessageChannel();
          const timer = setTimeout(() => { try { ch.port1.close(); } catch {} resolve(); }, 900);
          ch.port1.onmessage = () => { clearTimeout(timer); try { ch.port1.close(); } catch {} resolve(); };
          ch.port1.onmessageerror = () => { clearTimeout(timer); try { ch.port1.close(); } catch {} resolve(); };
          try { client.postMessage({ type: 'PANSAMURAI_FLUSH_SAVE' }, [ch.port2]); }
          catch { clearTimeout(timer); try { ch.port1.close(); } catch {} resolve(); }
        })));
      }
    } catch {}
    if (typeof self.skipWaiting === 'function') await self.skipWaiting();
    tell(true, '새 버전을 적용했습니다.');
  } catch (error) {
    tell(false, error?.message || '새 버전 적용에 실패했습니다.');
  } finally {
    applyingUpdate = false;
  }
}
