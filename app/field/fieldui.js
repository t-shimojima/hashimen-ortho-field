// 現場用（iPad 単体）：現場用データ（PC で書き出した ZIP）の取り込みと、スケッチの書き出し。
const DB = window.FieldDB;

// ---------------------------------------------------------------- ZIP（無圧縮）の読み取り
const u16 = (v, o) => v.getUint16(o, true);
const u32 = (v, o) => v.getUint32(o, true);
const u64 = (v, o) => u32(v, o) + u32(v, o + 4) * 2 ** 32;
async function readRange(file, a, b) { return new DataView(await file.slice(a, b).arrayBuffer()); }

async function zipEntries(file) {
  const tailLen = Math.min(file.size, 65557 + 20);
  const tail = await readRange(file, file.size - tailLen, file.size);
  let e = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) if (u32(tail, i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('ZIP ファイルではありません');
  let count = u16(tail, e + 10), cdSize = u32(tail, e + 12), cdOff = u32(tail, e + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) {      // ZIP64
    const loc = e - 20;
    if (loc < 0 || u32(tail, loc) !== 0x07064b50) throw new Error('ZIP64 の情報がありません');
    const z64off = u64(tail, loc + 8);
    const z = await readRange(file, z64off, z64off + 56);
    if (u32(z, 0) !== 0x06064b50) throw new Error('ZIP64 の情報が壊れています');
    count = u64(z, 32); cdSize = u64(z, 40); cdOff = u64(z, 48);
  }
  const cd = await readRange(file, cdOff, cdOff + cdSize);
  const dec = new TextDecoder('utf-8');
  const out = [];
  let p = 0;
  for (let k = 0; k < count; k++) {
    if (u32(cd, p) !== 0x02014b50) throw new Error('ZIP の目次が壊れています');
    const method = u16(cd, p + 10);
    let size = u32(cd, p + 20), usize = u32(cd, p + 24);
    const nl = u16(cd, p + 28), el = u16(cd, p + 30), cl = u16(cd, p + 32);
    let off = u32(cd, p + 42);
    const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nl));
    let x = p + 46 + nl;
    const xe = x + el;
    while (x + 4 <= xe) {                          // ZIP64 の拡張（大きさ・位置が 4 GB を超えるとき）
      const id = u16(cd, x), len = u16(cd, x + 2);
      if (id === 1) {
        let q = x + 4;
        if (usize === 0xffffffff) { usize = u64(cd, q); q += 8; }
        if (size === 0xffffffff) { size = u64(cd, q); q += 8; }
        if (off === 0xffffffff) { off = u64(cd, q); q += 8; }
      }
      x += 4 + len;
    }
    if (method !== 0) throw new Error(`圧縮されたファイルは読めません（${name}）。PC の「現場用データを書き出す」で作った ZIP を使ってください`);
    if (!name.endsWith('/')) out.push({ name, off, size });
    p += 46 + nl + el + cl;
  }
  out.sort((a, b) => a.off - b.off);
  out.forEach((en, i) => { en.end = i + 1 < out.length ? out[i + 1].off : cdOff; });
  return out;
}

// ---------------------------------------------------------------- 取り込み
const CHUNK = 24 * 1024 * 1024;
export async function importZip(file, progress) {
  const entries = await zipEntries(file);
  const fj = entries.find((x) => x.name === 'field.json');
  if (!fj) throw new Error('現場用データ（field.json）が入っていません');
  const total = entries.reduce((a, x) => a + (x.end - x.off), 0);
  let doneBytes = 0;
  let info = null;
  await DB.clearAll();
  let i = 0;
  while (i < entries.length) {
    let j = i;
    while (j < entries.length && entries[j].end - entries[i].off < CHUNK) j++;
    if (j === i) j = i + 1;                       // 1 つで CHUNK を超える大きなファイル
    const a = entries[i].off, b = entries[j - 1].end;
    const buf = await file.slice(a, b).arrayBuffer();
    const v = new DataView(buf);
    const batch = [];
    for (let k = i; k < j; k++) {
      const en = entries[k];
      const h = en.off - a;
      if (v.getUint32(h, true) !== 0x04034b50) throw new Error('ZIP のファイルが壊れています：' + en.name);
      const s = h + 30 + v.getUint16(h + 26, true) + v.getUint16(h + 28, true);
      const data = new Uint8Array(buf, s, en.size);
      if (en.name === 'field.json') info = JSON.parse(new TextDecoder('utf-8').decode(data));
      else batch.push([en.name, new Blob([data])]);
    }
    if (batch.length) await DB.putFiles(batch);
    doneBytes += b - a;
    if (progress) progress(doneBytes / total, j, entries.length);
    i = j;
  }
  if (!info || info.format !== 'ortho-field') throw new Error('現場用データの形式が違います');
  const sk = info.sketches.map((s) => ({ ...s, deleted: s.deleted ? 1 : 0 }));
  delete info.sketches;
  info.camera_files = info.viewer.cameras.map((c) => c.file);
  info.imported_at = window.FieldAPI_now ? window.FieldAPI_now() : new Date().toISOString();
  await DB.kvSet('project', info);
  await DB.kvSet('settings', info.settings || {});
  if (sk.length) await DB.putSketches(sk);
  await DB.kvSet('rev', 1);
  await DB.kvSet('exported_rev', 1);
  try { await navigator.storage.persist(); } catch (e) { /* 対応していない */ }
  return { project: info.project, files: entries.length, sketches: sk.filter((s) => !s.deleted).length };
}

// ---------------------------------------------------------------- スケッチの書き出し（PC に取り込む JSON）
const pad = (n) => String(n).padStart(2, '0');
function stamp() { const d = new Date(); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`; }
export async function exportSketches(deliver = true) {
  const P = await DB.kvGet('project');
  if (!P) throw new Error('現場用データが取り込まれていません');
  const sk = await DB.allSketches();
  const rev = (await DB.kvGet('rev')) || 0;
  const d = new Date();
  const body = { format: 'ortho-field-sketches', version: 1, project: P.project, field_id: P.field_id,
                 field_exported_at: P.exported_at, exported_at: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
                 camera_files: P.camera_files, base: P.base || {}, settings: (await DB.kvGet('settings')) || {}, sketches: sk };
  const name = `スケッチ_${P.project}_${stamp()}.json`.replace(/[\\/:*?"<>|]/g, '_');
  const file = new File([JSON.stringify(body)], name, { type: 'application/json' });
  if (!deliver) return { file, text: await file.text() };   // 動作確認用
  let how = 'download';
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); how = 'share'; }
    catch (e) { if (e && e.name === 'AbortError') return { cancelled: true }; how = 'download'; }
  }
  if (how === 'download') {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  await DB.kvSet('exported_rev', rev);
  return { name, how, count: sk.filter((s) => !s.deleted).length };
}

export async function storageInfo() {
  const e = await DB.usage();
  return e ? { usedGB: e.usage / 1024 ** 3, quotaGB: e.quota / 1024 ** 3 } : null;
}
