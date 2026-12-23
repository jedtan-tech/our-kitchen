// Storage: this device (IndexedDB), or Google Sheets + Drive through Apps Script when config.js has SCRIPT_URL.
const Store = (() => {
  const URL_ = (window.CONFIG || {}).SCRIPT_URL || '', cloud = !!URL_;
  let db, key = '', queue = Promise.resolve(); const urls = {};
  try { key = localStorage.getItem('kitchenKey') || ''; } catch {}
  const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const tx = (s, m = 'readonly') => db.transaction(s, m).objectStore(s);
  async function call(fn, args = {}, tries = 2) {
    // Plain-text POST avoids a CORS preflight, which Apps Script cannot answer.
    const res = await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ key, fn, ...args }) });
    let j; try { j = await res.json(); } catch { if (tries > 1) return call(fn, args, tries - 1); throw new Error('The Google script did not answer properly'); }
    if (j.error) throw new Error(j.error === 'bad-key' ? 'That kitchen key is not valid' : j.error);
    return j.ok;
  }
  const toB64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
  const fromB64 = s => new Blob([Uint8Array.from(atob(s), c => c.charCodeAt(0))], { type: 'image/jpeg' });
  async function init() {
    const o = indexedDB.open('kitchen', 2);
    o.onupgradeneeded = () => { const d = o.result; for (const [n, opt] of [['items', { keyPath: 'id' }], ['photos'], ['cache']]) if (!d.objectStoreNames.contains(n)) d.createObjectStore(n, opt); };
    db = await req(o); return !cloud || !!key;
  }
  async function connect(k) { key = k.trim(); await call('list'); localStorage.setItem('kitchenKey', key); }
  function disconnect() { localStorage.removeItem('kitchenKey'); tx('cache', 'readwrite').clear(); tx('photos', 'readwrite').clear(); }
  const cached = async () => cloud ? (await req(tx('cache').get('items'))) || null : null;
  async function all() {
    if (!cloud) return req(tx('items').getAll());
    await queue;
    const items = await call('list'); tx('cache', 'readwrite').put(items, 'items'); return items;
  }
  function put(item) {
    const row = { id: item.id, kind: item.kind, data: item.data, deleted: !!item.deleted, updated_at: new Date().toISOString() };
    if (!cloud) return req(tx('items', 'readwrite').put(row));
    const job = queue.then(() => call('put', { item: row })); // one write at a time, so the latest one wins
    queue = job.catch(() => {}); return job;
  }
  async function putPhoto(id, blob) {
    await req(tx('photos', 'readwrite').put(blob, id));
    if (cloud) await call('putPhoto', { id, data: await toB64(blob) });
  }
  async function photoBlob(id) {
    let b = await req(tx('photos').get(id));
    if (!b && cloud) { const s = await call('getPhoto', { id }); if (s) { b = fromB64(s); await req(tx('photos', 'readwrite').put(b, id)); } }
    return b || null;
  }
  // Each photo is downloaded once per phone, then served from the phone's own cache.
  function photoURL(id) {
    return urls[id] ||= photoBlob(id).then(b => { if (!b) { delete urls[id]; return ''; } return URL.createObjectURL(b); }).catch(() => { delete urls[id]; return ''; });
  }
  return { cloud, init, connect, disconnect, cached, all, put, putPhoto, photoBlob, photoURL, toB64, fromB64 };
})();
