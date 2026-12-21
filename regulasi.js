/* Menu Regulasi — sinkron folder Google Drive, indeks lokal (BM25) & tanya-jawab (Gemini) */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const LS = 'pgd.reg.settings.v1', LS_MAIN = 'pgd.settings.v1';
  const cfg = Object.assign({ folderId: '', geminiKey: '', model: 'gemini-2.5-flash' }, JSON.parse(localStorage.getItem(LS) || '{}'));
  const driveKey = () => { try { return JSON.parse(localStorage.getItem(LS_MAIN) || '{}').key || ''; } catch (e) { return ''; } };
  const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js';
  const PDFJS_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
  const MAMMOTH = 'https://cdn.jsdelivr.net/npm/mammoth@1.6.0/mammoth.browser.min.js';

  let DOCS = [], INDEX = null, busy = false;

  /* ---------- IndexedDB ---------- */
  let dbp = null;
  const db = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('pgd-regulasi', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('docs', { keyPath: 'id' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => { const d = await db(); return new Promise((res, rej) => { const t = d.transaction('docs', mode); const out = fn(t.objectStore('docs')); t.oncomplete = () => res(out && out.result); t.onerror = () => rej(t.error); }); };
  const dbAll = () => tx('readonly', s => s.getAll());
  const dbPut = d => tx('readwrite', s => s.put(d));
  const dbDel = id => tx('readwrite', s => s.delete(id));

  /* ---------- loader skrip CDN ---------- */
  const loaded = {};
  const loadScript = src => loaded[src] || (loaded[src] = new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Gagal memuat pustaka: ' + src)); document.head.appendChild(s); }));
  async function ensurePdf() {
    await loadScript(PDFJS);
    if (!window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
      try { const t = await (await fetch(PDFJS_WORKER)).text(); window.pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([t], { type: 'text/javascript' })); }
      catch (e) { window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER; }
    }
  }

  /* ---------- ekstraksi teks → potongan ---------- */
  function chunkText(text, page) {
    const out = [], clean = text.replace(/\s+/g, ' ').trim(), SZ = 1000, OV = 150;
    for (let i = 0; i < clean.length;) {
      let end = Math.min(i + SZ, clean.length);
      if (end < clean.length) { const sp = clean.lastIndexOf(' ', end); if (sp > i + SZ * 0.6) end = sp; }
      const t = clean.slice(i, end).trim(); if (t.length > 30) out.push({ p: page, t });
      if (end >= clean.length) break; i = end - OV;
    }
    return out;
  }
  async function extract(name, buf) {
    const ext = (name.split('.').pop() || '').toLowerCase();
    if (ext === 'pdf') {
      await ensurePdf();
      const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise, chunks = [];
      for (let p = 1; p <= pdf.numPages; p++) {
        const pg = await pdf.getPage(p), c = await pg.getTextContent();
        chunks.push(...chunkText(c.items.map(i => i.str).join(' '), p));
      }
      return chunks;
    }
    if (ext === 'docx') { await loadScript(MAMMOTH); const r = await window.mammoth.extractRawText({ arrayBuffer: buf }); return chunkText(r.value, 0); }
    if (['txt', 'md', 'csv'].includes(ext)) return chunkText(new TextDecoder('utf-8').decode(buf), 0);
    throw new Error('Format tidak didukung: ' + name);
  }
  const supported = n => /\.(pdf|docx|txt|md)$/i.test(n);

  /* ---------- pencarian BM25 ---------- */
  const STOP = new Set('yang dan di ke dari untuk pada dengan atau adalah ini itu dalam sebagai oleh juga tidak dapat akan telah ada serta bagi para suatu apa bagaimana berapa kapan siapa mengapa kenapa apakah saya kami kita dalam ke the of'.split(' '));
  const tok = s => (s.toLowerCase().match(/[a-z0-9]+/g) || []).map(w => w.replace(/(nya|lah|kah)$/, '')).filter(w => w.length > 1 && !STOP.has(w));
  function buildIndex() {
    const items = []; DOCS.forEach(d => d.chunks.forEach((c, i) => { const t = tok(c.t), tf = new Map(); t.forEach(w => tf.set(w, (tf.get(w) || 0) + 1)); items.push({ doc: d, c, i, tf, len: t.length }); }));
    const df = new Map(); items.forEach(x => x.tf.forEach((_, w) => df.set(w, (df.get(w) || 0) + 1)));
    INDEX = { items, df, avg: items.reduce((s, x) => s + x.len, 0) / (items.length || 1) };
  }
  function search(q, k = 6) {
    if (!INDEX || !INDEX.items.length) return [];
    const qt = [...new Set(tok(q))], N = INDEX.items.length, k1 = 1.4, b = 0.75;
    const scored = INDEX.items.map(x => {
      let s = 0;
      qt.forEach(w => { const f = x.tf.get(w); if (!f) return; const n = INDEX.df.get(w), idf = Math.log(1 + (N - n + 0.5) / (n + 0.5)); s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * x.len / INDEX.avg)); });
      return { x, s };
    }).filter(r => r.s > 0).sort((a, b2) => b2.s - a.s);
    return scored.slice(0, k).map(r => r.x);
  }

  /* ---------- Google Drive ---------- */
  async function driveJson(url) { const r = await fetch(url); if (!r.ok) { let m = ''; try { m = (await r.json()).error.message; } catch (e) { } throw new Error((r.status === 404 ? 'Folder tidak ditemukan / belum dibagikan "Siapa saja dengan link". ' : '') + (m || 'HTTP ' + r.status)); } return r.json(); }
  async function listFolder(id, key, depth = 0, path = '') {
    let files = [], token = '';
    do {
      const q = encodeURIComponent(`'${id}' in parents and trashed=false`);
      const j = await driveJson(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=nextPageToken,files(id,name,mimeType,modifiedTime)&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true&key=${encodeURIComponent(key)}${token ? '&pageToken=' + token : ''}`);
      files.push(...j.files); token = j.nextPageToken || '';
    } while (token);
    let out = [];
    for (const f of files) {
      if (f.mimeType === 'application/vnd.google-apps.folder') { if (depth < 3) out.push(...await listFolder(f.id, key, depth + 1, path + f.name + '/')); }
      else out.push(Object.assign(f, { path: path + f.name }));
    }
    return out;
  }
  async function downloadFile(f, key) {
    const base = `https://www.googleapis.com/drive/v3/files/${f.id}`;
    const isGDoc = f.mimeType === 'application/vnd.google-apps.document';
    const url = isGDoc ? `${base}/export?mimeType=text/plain&key=${encodeURIComponent(key)}` : `${base}?alt=media&supportsAllDrives=true&key=${encodeURIComponent(key)}`;
    const r = await fetch(url); if (!r.ok) throw new Error(`Gagal unduh ${f.name} (HTTP ${r.status})`);
    return { buf: await r.arrayBuffer(), name: isGDoc ? f.name + '.txt' : f.name };
  }
  async function syncFolder() {
    if (busy) return;
    const key = driveKey(), id = cfg.folderId.trim();
    if (!id || !key) { toast('Isi ID folder & Google API Key (Pengaturan ⚙ utama) dulu'); openCfg(); return; }
    busy = true; setBusy(true);
    try {
      status('Membaca isi folder…');
      const files = (await listFolder(id, key)).filter(f => supported(f.name) || f.mimeType === 'application/vnd.google-apps.document');
      const have = new Map(DOCS.map(d => [d.id, d]));
      let n = 0, fail = [];
      for (const f of files) {
        const old = have.get('drive:' + f.id);
        if (old && old.modified === f.modifiedTime) continue;
        status(`Mempelajari ${++n}: ${f.name}…`);
        try {
          const { buf, name } = await downloadFile(f, key);
          const chunks = await extract(name, buf);
          await dbPut({ id: 'drive:' + f.id, name: f.path, modified: f.modifiedTime, source: 'drive', chunks, at: Date.now() });
        } catch (e) { console.error(e); fail.push(f.name + ' (' + e.message + ')'); }
      }
      const ids = new Set(files.map(f => 'drive:' + f.id));
      for (const d of DOCS) if (d.source === 'drive' && !ids.has(d.id)) await dbDel(d.id);
      await reload();
      toast(`Sinkron selesai: ${files.length} file di folder${n ? `, ${n} diproses` : ', tidak ada perubahan'}${fail.length ? `, ${fail.length} gagal` : ''}`);
      if (fail.length) alert('File gagal diproses:\n' + fail.join('\n'));
    } catch (e) { console.error(e); toast('Gagal sinkron: ' + e.message); }
    finally { busy = false; setBusy(false); status(); }
  }
  async function uploadFiles(list) {
    if (busy) return; busy = true; setBusy(true);
    try {
      for (const f of list) {
        if (!supported(f.name)) { toast('Format tidak didukung: ' + f.name); continue; }
        status('Mempelajari ' + f.name + '…');
        try { const chunks = await extract(f.name, await f.arrayBuffer()); await dbPut({ id: 'local:' + f.name, name: f.name, modified: String(f.lastModified), source: 'local', chunks, at: Date.now() }); }
        catch (e) { toast('Gagal membaca ' + f.name + ': ' + e.message); }
      }
      await reload(); toast('Dokumen dipelajari ✓');
    } finally { busy = false; setBusy(false); status(); }
  }

  /* ---------- tanya jawab ---------- */
  const md = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/^\s*[-*] /gm, '• ').replace(/\[(\d+)\]/g, '<sup class="cite">[$1]</sup>').replace(/\n/g, '<br>');
  function addMsg(cls, html) { const box = $('#regChat'); const d = document.createElement('div'); d.className = 'msg ' + cls; d.innerHTML = html; box.appendChild(d); box.scrollTop = box.scrollHeight; return d; }
  const where = x => `${esc(x.doc.name)}${x.c.p ? ', hlm. ' + x.c.p : ''}`;
  const hl = (text, terms) => { let h = esc(text); terms.forEach(w => { if (w.length > 2) h = h.replace(new RegExp('(' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi'), '<mark>$1</mark>'); }); return h; };
  function sourcesHtml(hits, terms) {
    return '<div class="srcs"><b>Sumber regulasi:</b><ol>' + hits.map((x, i) => `<li value="${i + 1}"><details><summary>📄 ${where(x)}</summary><div>${hl(x.c.t, terms)}</div></details></li>`).join('') + '</ol></div>';
  }
  /* jawaban ekstraktif: kalimat paling relevan dari kutipan teratas, lengkap dengan sumber & halaman */
  function extractive(hits, terms) {
    const parts = [];
    hits.slice(0, 3).forEach((x, i) => {
      const sents = x.c.t.split(/(?<=[.;:])\s+(?=[A-Z0-9(])/).map(s => s.trim()).filter(s => s.length > 25);
      const sc = sents.map((s, k) => ({ s, k, n: terms.filter(w => s.toLowerCase().includes(w)).length })).sort((a, b) => b.n - a.n || a.k - b.k).slice(0, 2).sort((a, b) => a.k - b.k);
      const body = (sc.length && sc[0].n ? sc.map(o => o.s).join(' ') : x.c.t.slice(0, 350) + '…');
      parts.push(`<p>${hl(body, terms)} <sup class="cite">[${i + 1}]</sup><br><span class="muted small">— ${where(x)}</span></p>`);
    });
    return parts.join('');
  }
  function explainError(status, msg) {
    if (status === 403 || /permission|denied|not enabled|disabled/i.test(msg))
      return 'Gemini API Key tidak punya izin untuk layanan ini (<i>Generative Language API</i> belum aktif untuk key tersebut, atau key yang dipakai adalah key Google Drive). Solusi: buat key khusus di <b>aistudio.google.com/apikey</b>, atau aktifkan "Generative Language API" di Google Cloud Console untuk project key Anda, lalu masukkan di ⚙ Pengaturan Regulasi.';
    if (status === 400 && /api key/i.test(msg)) return 'Gemini API Key tidak valid. Periksa kembali key di ⚙ Pengaturan Regulasi.';
    if (status === 429) return 'Kuota Gemini habis / terlalu banyak permintaan. Coba lagi sebentar lagi.';
    return msg;
  }
  /* daftar model yang benar-benar tersedia untuk key ini (ListModels) */
  let MODELS_CACHE = null;
  async function candidateModels() {
    const pref = ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-2.0-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash-lite', 'gemini-2.5-pro'];
    try {
      if (!MODELS_CACHE || MODELS_CACHE.key !== cfg.geminiKey) {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(cfg.geminiKey)}`);
        const j = await r.json();
        if (!r.ok) { const e = new Error(j.error ? j.error.message : 'HTTP ' + r.status); e.status = r.status; throw e; }
        const names = (j.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => m.name.replace(/^models\//, '')).filter(n => /^gemini/.test(n) && !/embed|tts|image|live|audio|aqa|vision|robotics|computer|thinking-exp/i.test(n));
        MODELS_CACHE = { key: cfg.geminiKey, names };
      }
      const av = MODELS_CACHE.names;
      const ordered = [cfg.model, ...pref].filter(n => av.includes(n));
      const rest = av.filter(n => !ordered.includes(n)).sort((a, b) => (/flash/.test(b) - /flash/.test(a)) || (/preview|exp/.test(a) - /preview|exp/.test(b)) || b.localeCompare(a));
      const all = [...ordered, ...rest];
      if (all.length) return all.slice(0, 6);
    } catch (e) { if (e.status === 400 || e.status === 403) throw e; console.warn('ListModels gagal', e); }
    return [...new Set([cfg.model, ...pref])];
  }  async function callGemini(q, hits) {
    const ctx = hits.map((x, i) => `[${i + 1}] Dokumen: ${x.doc.name}${x.c.p ? ' | Halaman: ' + x.c.p : ''}\n${x.c.t}`).join('\n\n');
    const body = {
      systemInstruction: { parts: [{ text: 'Anda asisten regulasi pengadaan barang/jasa di PT PLN (Persero) UP3 Berau. Jawab dalam Bahasa Indonesia yang ringkas dan jelas, HANYA berdasarkan KUTIPAN REGULASI yang diberikan. Setiap pernyataan wajib diberi rujukan format [n] sesuai nomor kutipan. Di akhir jawaban tulis bagian "Sumber:" berisi daftar rujukan yang dipakai dengan format "[n] Nama dokumen, hlm. X" (sebut pasal/bab bila tertulis di kutipan). Jika kutipan tidak memuat jawabannya, katakan bahwa regulasi yang telah dipelajari tidak mengaturnya atau tidak ditemukan; jangan mengarang atau memakai pengetahuan di luar kutipan.' }] },
      contents: [{ role: 'user', parts: [{ text: `KUTIPAN REGULASI:\n${ctx}\n\nPERTANYAAN: ${q}` }] }],
      generationConfig: { temperature: 0.1 }
    };
    const models = await candidateModels();
    let last = null; const tried = [];
    for (const m of models) {
      tried.push(m);
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(cfg.geminiKey)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) {
        const txt = (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
        if (cfg.model !== m) { cfg.model = m; localStorage.setItem(LS, JSON.stringify(cfg)); } /* ingat model yang berhasil */
        return txt || '(Model tidak memberi jawaban)';
      }
      last = { status: r.status, msg: j.error ? j.error.message : 'HTTP ' + r.status };
      if (![404, 503, 429].includes(r.status) || tried.length >= 6) break; /* model tak tersedia / sibuk → coba model berikutnya */
    }
    last.msg += ` (model dicoba: ${tried.join(', ')})`;    const e = new Error(last.msg); e.status = last.status; throw e;
  }
  async function ask(q) {
    q = q.trim(); if (!q) return;
    addMsg('user', esc(q));
    if (!DOCS.length) { addMsg('bot', 'Belum ada regulasi yang dipelajari. Sinkronkan folder regulasi atau unggah dokumen dulu.'); return; }
    const terms = [...new Set(tok(q))];
    const hits = search(q, 6);
    if (!hits.length) { addMsg('bot', 'Tidak ditemukan bagian regulasi yang relevan dengan pertanyaan ini pada dokumen yang telah dipelajari. Coba gunakan kata kunci lain (mis. nama dokumen, nomor pasal, atau istilah pengadaan).'); return; }
    const src = sourcesHtml(hits, terms);
    const local = note => `<div class="note">${note}</div><b>Jawaban berdasarkan kutipan regulasi:</b>${extractive(hits, terms)}${src}`;
    if (!cfg.geminiKey) { addMsg('bot', local('Mode kutipan (Gemini API Key belum diisi di ⚙ Pengaturan Regulasi).')); return; }
    const wait = addMsg('bot', '<i>Menganalisis regulasi…</i>');
    try { wait.innerHTML = md(await callGemini(q, hits)) + src; }
    catch (e) { console.error(e); wait.innerHTML = local('⚠ Jawaban AI tidak tersedia: ' + explainError(e.status, e.message)); }
    $('#regChat').scrollTop = $('#regChat').scrollHeight;
  }

  /* ---------- UI ---------- */
  function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('show'), 4200); }
  function status(msg) {
    const n = DOCS.reduce((s, d) => s + d.chunks.length, 0);
    $('#regStatus').textContent = msg || (DOCS.length ? `${DOCS.length} dokumen dipelajari · ${n} potongan teks` : 'Belum ada dokumen');
  }
  function setBusy(b) { $('#regSync').classList.toggle('spin', b); $('#regSync').disabled = b; }
  function renderDocs() {
    $('#regDocs').innerHTML = DOCS.map(d => `<li><span class="tag ${d.source === 'drive' ? '' : 'pj'}">${d.source === 'drive' ? 'Drive' : 'Lokal'}</span><span class="dn" title="${esc(d.name)}">${esc(d.name)}</span><span class="muted small">${d.chunks.length}</span>${d.source === 'local' ? `<button class="x2" data-del="${esc(d.id)}" title="Hapus">×</button>` : ''}</li>`).join('') || '<li class="muted">Belum ada dokumen.</li>';
  }
  async function reload() { DOCS = (await dbAll()) || []; DOCS.sort((a, b) => a.name.localeCompare(b.name)); buildIndex(); renderDocs(); status(); }
  function openCfg() { $('#rFolder').value = cfg.folderId; $('#rGemini').value = cfg.geminiKey; $('#rModel').value = cfg.model; $('#mReg').hidden = false; }

  function init() {
    $('#regSync').onclick = syncFolder;
    $('#regCfg').onclick = openCfg;
    $('#regFile').onchange = e => { uploadFiles([...e.target.files]); e.target.value = ''; };
    $('#regDocs').onclick = async e => { const b = e.target.closest('[data-del]'); if (!b) return; await dbDel(b.dataset.del); reload(); };
    $('#regClear').onclick = async () => { if (!DOCS.length || !confirm('Hapus semua dokumen regulasi yang tersimpan di browser ini?')) return; for (const d of DOCS) await dbDel(d.id); reload(); };
    $('#regForm').onsubmit = e => { e.preventDefault(); const i = $('#regQ'); const q = i.value; i.value = ''; ask(q); };
    $('#rSave').onclick = () => {
      Object.assign(cfg, { folderId: $('#rFolder').value.trim().replace(/^.*\/folders\/([\w-]+).*$/, '$1'), geminiKey: $('#rGemini').value.trim(), model: $('#rModel').value.trim() || 'gemini-2.5-flash' });
      localStorage.setItem(LS, JSON.stringify(cfg)); $('#mReg').hidden = true; toast('Pengaturan regulasi disimpan');
    };
    $('#mReg').addEventListener('click', e => { if (e.target.id === 'mReg' || e.target.hasAttribute('data-close')) $('#mReg').hidden = true; });
    addMsg('bot', 'Halo! Tanyakan apa saja terkait regulasi pengadaan. Saya menjawab berdasarkan dokumen regulasi yang sudah dipelajari dari folder yang disinkronkan.');
    reload().catch(e => { console.error(e); status('IndexedDB tidak tersedia'); });
  }
  window.addEventListener('DOMContentLoaded', init);
})();

