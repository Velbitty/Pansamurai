/* Install bundle. Cache only named application assets, never user requests. */
'use strict';
const VERSION = "7dc3245d55ab1ffc";
const APP_VERSION = "0.1.10";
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
const FINGERPRINTS = {"OFL.txt":"d31ddd9f2bed32fd7e302a205cf2380ba0de6529152d239ef99cfb6f261bfc04","apple-touch-icon.png":"2cfe5570ead39480ed888ecfc405cb4a82a5a642a4e08ec6ba0d98633aab8914","index.html":"1d7fa5b16a1ecb9fa7bf87a6e8c13e2acfdedefe184bec162760a828808b4e45","information.html":"9224caeafb2a82dbecda1a8964796ac47086054e6e8d64e0c41a8ec3bffcd47d","manifest.webmanifest":"be64e80edbfac9e56d7cdd32fdb5a9b044b2495d8b2740f1c84729ba98fe6ce0","offline.html":"a8b9d0c1dff4b2fc99850c98a80e90fd7be319612e38f7137ef83dffb7292ba9","pwa-icon-192.png":"1c4dd9e255e90e979fd763b3eda55a952ccec551af9e0bd7730c4eb436305f32","pwa-icon-512.png":"fd385a0e5332cee7554cf6d52584901b4c85a469652d4af5b2bee73968e35027","pwa-icon-maskable.png":"d2ad5786d96e948ef6a59be19cb51747d12f312b654d5611d7251a25ef9feec9","pwa.js":"a4d6af33c4a1245eed1b2ca59a86ffd2fb9c8b7a5a7343f5569d2380ae99e6fb","update.html":"3fc6116e33cbb5b2bde72c9234faaf69ec8b49c50a9d0d8ca5cdd1a86de3b950"};
// Embedded at build time. Only cache the declared static URLs for this scope.
const ESTIMATES = {"OFL.txt":4418,"apple-touch-icon.png":7458,"index.html":4893095,"information.html":12332,"manifest.webmanifest":804,"offline.html":1653,"pwa-icon-192.png":11718,"pwa-icon-512.png":48660,"pwa-icon-maskable.png":34681,"pwa.js":44852,"update.html":56347};
// 구버전(v0.1.2~v0.1.4) 캐시에 갇혀 update.html 버튼이 비활성화 데드락에 걸린 브라우저를 1회 자동 구출하기 위한 해시 목록
const legacyVersions = new Map([
  ['0.1.1', ['362e37a9f38e07e2', '5de6fa5836431c48']],
  ['0.1.2', ['c04a0fe4f709afbf', '03d7e69d445307f3', '58f007a2ba81635c']],
  ['0.1.3', ['386a919f0658ca9a', '751da274d11523a9', 'd5b37cd222e371d8', 'c832f4ffdbe47ff2']],
  ['0.1.4', ['cb66583708759027', '75caf923f8b56cbe']]
].flatMap(([version, ids]) => ids.map(id => [id,version])));
const pin = self.location?.href ? new URL(self.location.href).searchParams.get('release') : '';
const ownedShell = key => key.startsWith(PREFIX) && /^[a-f0-9]{16}:shell$/.test(key.slice(PREFIX.length));
let rescuedLegacy = false;
let legacy;

// The first releases cached the updater itself. On an automatic browser refresh,
// let them reach the current update page, while continuing to serve the old app.
// No application assets are downloaded until a release is explicitly selected.
async function legacyBundle() {
  if (pin) return null;
  if (legacy !== undefined) return legacy;
  // A bridge worker can restart after the selected bundle has been saved
  // but before the user applies it. Keep serving its original assets.
  const keys = (await caches.keys()).filter(ownedShell);
  if (keys.includes(SHELL)) {
    // An old tab may register the unpinned URL during activation. A later
    // cache entry from that tab must never roll a completed release back.
    const reg = self.registration;
    const selecting = [reg.installing,reg.waiting].some(worker =>
      worker && new URL(worker.scriptURL).searchParams.get('release') === VERSION);
    if (reg.active?.scriptURL !== self.location.href || !selecting) return legacy = null;
  }
  const key = keys.filter(name => name !== SHELL).at(-1);
  if (!key) return legacy = null;
  const release = key.slice(PREFIX.length,-6);
  const version = legacyVersions.get(release);
  return legacy = version ? {key, release, version} : null;
}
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
      if (client.url.startsWith(SCOPE)) {
        client.postMessage({ type, scope: SCOPE, version: APP_VERSION, release: VERSION, ...extra });
      }
    }
  } catch {}
}
async function retry(task, onRetry, attempts = 3) {
  for (let n = 0; ; n++) {
    try { return await task(n); }
    catch (e) {
      if (isFull(e) || n + 1 >= attempts || self.navigator?.onLine === false) throw e;
      await onRetry?.();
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
          await onChunk(loaded);
        }
      }
      if (!loaded) throw Error(path + ' · 빈 응답');
      bodyData = new Blob(chunks, { type: type || undefined });
    } else {
      const data = await r.blob();
      if (!data.size) throw Error(path + ' · 빈 응답');
      if (onChunk) await onChunk(data.size);
      bodyData = data;
    }

    const name = files.get(url);
    if (self.crypto?.subtle && !await matchesAsset(bodyData, ESTIMATES[name], FINGERPRINTS[name])) {
      throw Object.assign(Error(path + ' · 서버 파일이 해당 릴리스와 다릅니다. 잠시 후 다시 시도해 주세요.'), { code: 'mismatch' });
    }
    const headers = new Headers(r.headers);
    for (const key of ['content-encoding', 'content-length', 'transfer-encoding', 'vary', 'set-cookie']) headers.delete(key);
    await cache.put(url, new Response(bodyData, { headers }));
    if (!await cache.match(url)) throw Error(path + ' · 저장 확인 실패');
  }), () => onChunk?.(0));
}
// The page that started the download confirms the installer's own list.
// Keep the comparison local and fail closed if the requesting window is gone.
async function confirmTransfer(plan) {
  const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const message = { type: 'PANSAMURAI_REVIEW', scope: SCOPE, version: APP_VERSION, release: VERSION, ...plan };
  return new Promise((resolve, reject) => {
    const ports = [];
    function finish(error) {
      clearTimeout(timer);
      for (const port of ports) port.close();
      if (error) reject(Error(error)); else resolve();
    }
    const timer = setTimeout(() => finish('다운로드 요청을 확인하지 못했습니다. 업데이트 창에서 다시 시도하세요.'), 8000);
    for (const page of pages) {
      if (!page.url.startsWith(SCOPE)) continue;
      const {port1, port2} = new MessageChannel();
      ports.push(port1);
      port1.onmessage = e => finish(e.data?.ok === true ? '' : '받을 파일 정보가 바뀌었습니다. 용량을 다시 확인하세요.');
      try { page.postMessage(message,[port2]); } catch { port1.close(); }
    }
  });
}

// Validate same-release entries too. A damaged file must count towards both the
// download preview and the network transfer, even when its length is unchanged.
let filling;
function bundle(review = false) {
  if (!filling) filling = (async () => {
    const cache = await caches.open(SHELL);
    const existing = await cacheNamesFor(APP, SCOPE, VERSION);
    const missing = [];
    for (const [url, name] of files) {
      const match = await reusableAsset(existing, url, ESTIMATES[name], FINGERPRINTS[name], true);
      if (!match) missing.push(url);
      else if (match.cacheName !== SHELL) await cache.put(url, match.response);
    }
    // Counts measure all ready files. Bytes measure only this download, never cached data.
    const total = shellURLs.length;
    const plan = transferPlan(missing.map(url => files.get(url)), FINGERPRINTS, ESTIMATES);
    if (review) await confirmTransfer(plan);
    const totalBytes = plan.bytes;
    let completed = total - missing.length, received = 0;
    await checkSpace(totalBytes, missing.length);
    const progress = (name, fileLoaded = 0, receiving = false) =>
      notifyClients('PANSAMURAI_PROGRESS', {
        total, completed, name, totalBytes, loadedBytes: received + fileLoaded,
        fileBytes: ESTIMATES[name], fileLoaded, receiving
      });
    if (missing.length) await progress(files.get(missing[0]));
    for (const url of missing) {
      const name = files.get(url);
      const size = ESTIMATES[name];
      let lastEmit = 0, highWater = 0;
      await saveAsset(cache, url, loaded => {
        // A retry starts at byte zero. Count each byte only once.
        if (!loaded) {
          lastEmit = 0;
          return progress(name, highWater, false);
        }
        if (lastEmit && Date.now() - lastEmit < 100 && loaded - highWater < 250000) return;
        lastEmit = Date.now();
        highWater = Math.max(highWater, Math.min(size, loaded));
        return progress(name, highWater, true);
      });
      completed++;
      received += size;
      await progress(name);
    }
  })().finally(() => { filling = null; });
  return filling;
}

async function installShell() {
  const automatic = self.registration.active && (!pin || pin !== VERSION);
  const fresh = !(await caches.keys()).includes(SHELL);
  // A navigation can revalidate the active worker URL against new server
  // bytes. Never let it start a transfer, change the offer, or erase a cache.
  if (automatic && !pin && self.registration.waiting)
    throw Error('Keep the selected release waiting for activation.');
  if (automatic && !pin && fresh && await legacyBundle()) {
    rescuedLegacy = true;
    return;
  }
  if (pin && pin !== VERSION) {
    const err = Object.assign(Error('서버의 릴리스가 바뀌었습니다. 용량을 다시 확인해 주세요.'), { code: 'mismatch' });
    if (self.registration.active?.scriptURL !== self.location.href)
      await notifyClients('PANSAMURAI_FAILED', { ...failure(err), release: pin });
    throw err;
  }
  if (automatic) {
    // An interrupted install may have left a partial cache. Its presence
    // alone cannot establish that the running app is this release.
    const active = new URL(self.registration.active.scriptURL);
    if (!fresh && active.searchParams.get('release') === VERSION) return;
    throw Error('Use the update page to select a release.');
  }
  try {
    // Older manual installers do not have the review protocol. First-run
    // automatic offline setup has no previous release to compare against.
    const review = !!self.registration.active && new URL(self.location.href).searchParams.get('review') === '1';
    await bundle(review);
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
  if (!await legacyBundle()) await removeOld(ownedShell);
  await self.clients.claim();
  if (rescuedLegacy) {
    rescuedLegacy = false;
    try {
      const wins = await self.clients.matchAll({ type: 'window' });
      for (const client of wins) {
        const p = new URL(client.url).pathname;
        if (/\/update(?:\.html)?$/.test(p) && typeof client.navigate === 'function') {
          // The navigation fetch waits for activation. Awaiting it here deadlocks both.
          client.navigate(client.url).catch(() => {});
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
    if (!await legacyBundle()) await bundle();
    report('ready');
  } catch (e) { report('incomplete', failure(e)); }
}
self.addEventListener('message', event => {
  if (event.data?.type === 'PANSAMURAI_APPLY' || event.data?.type === 'YEONY_SAVE_AND_APPLY') {
    event.waitUntil(applyUpdate(event));
  }
  if (event.data?.type === 'PREPARE' && event.ports[0]) event.waitUntil(prepare(event.ports[0]));
  if (event.data?.type === 'PANSAMURAI_INFO' && event.ports[0]) {
    event.waitUntil(legacyBundle().then(old => {
      try { event.ports[0].postMessage({ app: APP, version: old?.version || APP_VERSION, release: old?.release || VERSION }); } catch {}
    }));
    if (rescuedLegacy && !event.data.preview && !applyingUpdate && self.registration.waiting?.state === 'installed') {
      // Use the same save/arm handshake for the trapped builds. Their button
      // disables itself before posting an apply message. Keep the info reply separate.
      event.waitUntil(applyUpdate({ source: event.source, data: { release: VERSION } }));
    }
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
    try {
      const previous = await legacyBundle();
      result = await caches.match(key, { cacheName: previous?.key || SHELL });
    } catch {}
    if (!result) return fetch(req);
    if (req.method === 'HEAD') return new Response(null, { status: result.status, headers: result.headers });
    return result;
  })());
});

function isEditor(client) {
  const url = new URL(client.url);
  url.search = url.hash = '';
  const path = url.href;
  if (entry === 'studio.html') return [asset('dist/'), asset('dist/index'), asset('dist/index.html')].includes(path);
  return [SCOPE, asset('index'), asset('index.html'), asset('pansamurai.html')].includes(path);
}

function confirmWork(client, job, phase, until) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const finish = error => {
      clearTimeout(timer);
      channel.port1.close();
      if (error) reject(Error(error)); else resolve();
    };
    const timer = setTimeout(() => finish('열린 편집 창에서 저장 응답이 없습니다. 해당 창의 작업을 확인하고 다시 시도해 주세요.'), Math.max(1, until - Date.now()));
    channel.port1.onmessage = e => {
      if (e.data?.ok === true) finish();
      else finish(e.data?.message || '열린 창의 저장을 확인하지 못했습니다. 업데이트를 보류합니다.');
    };
    channel.port1.onmessageerror = () => finish('저장 응답을 읽지 못했습니다.');
    try { client.postMessage({ type: 'YEONY_SAVE_WORK', phase, job, until }, [channel.port2]); }
    catch { finish('열린 창에 저장을 요청하지 못했습니다.'); }
  });
}

let applyingUpdate = false;
async function applyUpdate(event) {
  const answer = event.ports?.[0];
  const tell = (ok, message) => { try { answer?.postMessage({ ok, message }); } catch {} };
  if (event.source?.url) {
    const source = new URL(event.source.url);
    if (source.origin !== self.location.origin || !source.href.startsWith(SCOPE)) return tell(false, '앱 범위 밖의 요청입니다.');
  }
  if (event.data?.release && event.data.release !== VERSION) {
    return tell(false, '요청한 버전과 대기 중인 워커 버전이 다릅니다. 다시 확인해 주세요.');
  }
  if (applyingUpdate) return tell(false, '이미 새 버전을 적용하고 있습니다.');
  applyingUpdate = true;
  const job = VERSION + '-' + Date.now().toString(36);
  const until = Date.now() + 8000;
  let editors = [];
  try {
    const windows = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    editors = (await windows()).filter(isEditor);
    for (const phase of ['save', 'arm']) {
      await Promise.all(editors.map(client => confirmWork(client, job, phase, until)));
    }
    const ids = new Set(editors.map(c => c.id));
    if ((await windows()).some(c => isEditor(c) && !ids.has(c.id))) {
      throw Error('새 편집 창이 열렸습니다. 저장 상태를 다시 확인해 주세요.');
    }
    await self.skipWaiting();
    tell(true, '새 버전 활성화를 요청했습니다.');
  } catch (error) {
    for (const editor of editors) {
      try { editor.postMessage({ type: 'YEONY_SAVE_WORK', phase: 'cancel', job }); } catch {}
    }
    tell(false, error?.message || '새 버전 적용에 실패했습니다.');
  } finally {
    applyingUpdate = false;
  }
}
