// 現場用（iPad 単体）のデータの保存先：IndexedDB。画面（取り込み・書き出し）とサービスワーカー（表示・スケッチの API）の両方で使う。
//   files    : 現場用データのファイル（ortho.dzi、ortho_files/…、pano/…）  key = パス、値 = Blob
//   kv       : project（field.json からスケッチを除いたもの）、settings、rev（変更の通し番号）、exported（最後に書き出した日時）
//   sketches : スケッチ（keyPath id、uid の索引）
(function (root) {
  const NAME = 'ortho-field';
  let dbp = null;
  function open() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(NAME, 1);
      r.onupgradeneeded = () => {
        const db = r.result;
        db.createObjectStore('files');
        db.createObjectStore('kv');
        const s = db.createObjectStore('sketches', { keyPath: 'id', autoIncrement: true });
        s.createIndex('uid', 'uid', { unique: false });
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => { dbp = null; rej(r.error); };
    });
    return dbp;
  }
  const done = (tx) => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = tx.onabort = () => rej(tx.error); });
  const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

  async function kvGet(key) { const db = await open(); return req(db.transaction('kv').objectStore('kv').get(key)); }
  async function kvSet(key, value) { const db = await open(); const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(value, key); await done(tx); }
  async function getFile(path) { const db = await open(); return req(db.transaction('files').objectStore('files').get(path)); }
  async function putFiles(entries) {          // entries: [[path, blob], ...]（1 回の書き込みにまとめる）
    const db = await open(); const tx = db.transaction('files', 'readwrite'); const st = tx.objectStore('files');
    for (const [p, b] of entries) st.put(b, p);
    await done(tx);
  }
  async function clearAll() {
    const db = await open(); const tx = db.transaction(['files', 'kv', 'sketches'], 'readwrite');
    for (const n of ['files', 'kv', 'sketches']) tx.objectStore(n).clear();
    await done(tx);
  }
  async function allSketches() { const db = await open(); return req(db.transaction('sketches').objectStore('sketches').getAll()); }
  async function getSketch(id) { const db = await open(); return req(db.transaction('sketches').objectStore('sketches').get(id)); }
  async function putSketches(list) {          // id があれば上書き、なければ追加。追加した id を返す
    const db = await open(); const tx = db.transaction('sketches', 'readwrite'); const st = tx.objectStore('sketches');
    const ids = list.map((s) => req(st.put(s)));
    await done(tx);
    return Promise.all(ids);
  }
  async function bumpRev() { const r = ((await kvGet('rev')) || 0) + 1; await kvSet('rev', r); return r; }
  async function usage() {
    try { const e = await navigator.storage.estimate(); return e; } catch (e) { return null; }
  }
  root.FieldDB = { open, kvGet, kvSet, getFile, putFiles, clearAll, allSketches, getSketch, putSketches, bumpRev, usage };
})(typeof self !== 'undefined' ? self : window);
