/* Menu Regulasi — sinkron folder Google Drive, indeks lokal per Pasal (BM25 + sinonim) & penelaah AI (Gemini) */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const LS = 'pgd.reg.settings.v1', LS_MAIN = 'pgd.settings.v1';
  const cfg = Object.assign({ folderId: '', geminiKey: '', model: 'gemini-2.5-flash', mode: 'telaah' }, JSON.parse(localStorage.getItem(LS) || '{}'));
  const mainCfg = () => { try { return JSON.parse(localStorage.getItem(LS_MAIN) || '{}'); } catch (e) { return {}; } };
  const driveKey = () => mainCfg().key || '';
  const bridgeUrl = () => (mainCfg().bridgeUrl || '').trim();
  const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js';
  const PDFJS_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
  const MAMMOTH = 'https://cdn.jsdelivr.net/npm/mammoth@1.6.0/mammoth.browser.min.js';

  let DOCS = [], INDEX = null, HISTORY = [], busy = false;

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

  /* ---------- ekstraksi teks sadar struktur BAB/Pasal ---------- */
  const RE_BAB = /^\s*(BAB\s+[IVXLC0-9]+(?:\s*[:\-–.]?\s*.{0,80})?)$/i;
  const RE_PASAL = /^\s*((?:Pasal|Bagian\s+(?:Kesatu|Kedua|Ketiga|Keempat|Kelima|Keenam|Ketujuh|Kedelapan|Kesembilan|Kesepuluh|\d+)|LAMPIRAN)\s*[0-9A-Za-z.\-]*)$/i;
  function pushChunks(out, text, page, heading) {
    const clean = text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    if (clean.length <= 30) return;
    const SZ = 1400, OV = 200;
    if (clean.length <= SZ) { out.push({ p: page, h: heading || '', t: clean }); return; }
    for (let i = 0; i < clean.length;) {
      let end = Math.min(i + SZ, clean.length);
      if (end < clean.length) {
        let cut = clean.lastIndexOf('\n', end);
        if (cut < i + SZ * 0.55) cut = clean.lastIndexOf('. ', end);
        if (cut < i + SZ * 0.55) cut = clean.lastIndexOf(' ', end);
        if (cut > i + SZ * 0.55) end = cut + 1;
      }
      const t = clean.slice(i, end).trim();
      if (t.length > 30) out.push({ p: page, h: heading || '', t });
      if (end >= clean.length) break;
      i = Math.max(i + 1, end - OV);
    }
  }
  function chunkPages(pages) {
    const out = [];
    let curBab = '', curPasal = '', buf = '', bufPage = 0, bufHead = '';
    const flush = () => { if (buf.trim()) pushChunks(out, buf, bufPage, bufHead); buf = ''; };
    const head = () => [curBab, curPasal].filter(Boolean).join(' · ');
    for (const pg of pages) {
      const lines = pg.text.replace(/\r\n?/g, '\n').split('\n');
      for (const raw of lines) {
        const line = raw.replace(/\s+/g, ' ').trim();
        if (!line) { if (buf) buf += '\n'; continue; }
        const mBab = line.match(RE_BAB);
        const mPasal = !mBab && line.match(RE_PASAL);
        if (mBab) {
          flush(); curBab = mBab[1].slice(0, 70); curPasal = ''; bufPage = pg.p; bufHead = head(); buf = line + '\n';
        } else if (mPasal) {
          flush(); curPasal = mPasal[1].slice(0, 50); bufPage = pg.p; bufHead = head(); buf = line + '\n';
        } else {
          if (!buf) { bufPage = pg.p; bufHead = head(); }
          buf += line + '\n';
          if (buf.length > 2600) { flush(); bufPage = pg.p; bufHead = head(); }
        }
      }
    }
    flush();
    return out;
  }
  async function extract(name, buf) {
    const ext = (name.split('.').pop() || '').toLowerCase();
    if (ext === 'pdf') {
      await ensurePdf();
      const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise, pages = [];
      for (let p = 1; p <= pdf.numPages; p++) {
        const pg = await pdf.getPage(p), c = await pg.getTextContent();
        const text = c.items.map(i => i.str + (i.hasEOL ? '\n' : ' ')).join('');
        pages.push({ p, text });
      }
      return chunkPages(pages);
    }
    if (ext === 'docx') { await loadScript(MAMMOTH); const r = await window.mammoth.extractRawText({ arrayBuffer: buf }); return chunkPages([{ p: 0, text: r.value }]); }
    if (['txt', 'md', 'csv'].includes(ext)) return chunkPages([{ p: 0, text: new TextDecoder('utf-8').decode(buf) }]);
    throw new Error('Format tidak didukung: ' + name);
  }
  const supported = n => /\.(pdf|docx|txt|md)$/i.test(n);

  /* ---------- pencarian BM25 + sinonim pengadaan + bobot judul Pasal ---------- */
  const STOP = new Set('yang dan di ke dari untuk pada dengan atau adalah ini itu dalam sebagai oleh juga tidak dapat akan telah ada serta bagi para suatu apa bagaimana berapa kapan siapa mengapa kenapa apakah saya kami kita the of jika bila kalau misal misalnya tolong coba jelaskan telaah cek'.split(' '));
  const SYN_GROUPS = [
    ['batas', 'ambang', 'pagu', 'plafon', 'maksimal', 'maksimum', 'nilai'],
    ['adendum', 'addendum', 'amandemen', 'perubahan', 'cco', 'variasi'],
    ['penyedia', 'vendor', 'mitra', 'rekanan', 'kontraktor'],
    ['tender', 'lelang', 'pelelangan', 'seleksi', 'kompetisi'],
    ['penunjukan', 'pl', 'darurat', 'tunggal'],
    ['sanksi', 'denda', 'blacklist', 'hitam', 'wanprestasi', 'keterlambatan'],
    ['idd', 'integritas', 'tuntas', 'diligence', 'kepatuhan'],
    ['hps', 'hpe', 'oe', 'perkiraan', 'rab'],
    ['spk', 'kontrak', 'perjanjian', 'pj', 'khs'],
    ['jaminan', 'garansi', 'pelaksanaan', 'penawaran', 'uang', 'muka'],
    ['evaluasi', 'klarifikasi', 'negosiasi', 'kualifikasi', 'pembuktian']
  ];
  const SYN = new Map();
  SYN_GROUPS.forEach(g => g.forEach(w => SYN.set(w, g.filter(x => x !== w))));

  const tok = s => (s.toLowerCase().match(/[a-z0-9]+/g) || []).map(w => w.replace(/(nya|lah|kah)$/, '')).filter(w => w.length > 1 && !STOP.has(w));
  function buildIndex() {
    const items = [];
    DOCS.forEach(d => d.chunks.forEach((c, i) => {
      const t = tok(c.t), ht = tok((c.h || '') + ' ' + d.name), tf = new Map();
      t.forEach(w => tf.set(w, (tf.get(w) || 0) + 1));
      ht.forEach(w => tf.set(w, (tf.get(w) || 0) + 1.5));
      items.push({ doc: d, c, i, tf, len: t.length + ht.length });
    }));
    const df = new Map(); items.forEach(x => x.tf.forEach((_, w) => df.set(w, (df.get(w) || 0) + 1)));
    INDEX = { items, df, avg: items.reduce((s, x) => s + x.len, 0) / (items.length || 1) };
  }
  function search(q, k = 10) {
    if (!INDEX || !INDEX.items.length) return [];
    const base = [...new Set(tok(q))];
    const weights = new Map();
    base.forEach(w => {
      weights.set(w, 1);
      (SYN.get(w) || []).forEach(sw => { if (!weights.has(sw)) weights.set(sw, 0.45); });
    });
    const N = INDEX.items.length, k1 = 1.4, b = 0.75;
    const scored = INDEX.items.map(x => {
      let s = 0;
      weights.forEach((wt, w) => {
        const f = x.tf.get(w); if (!f) return;
        const n = INDEX.df.get(w), idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
        s += wt * idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * x.len / INDEX.avg));
      });
      return { x, s };
    }).filter(r => r.s > 0).sort((a, b2) => b2.s - a.s);
    const maxPerDoc = DOCS.length >= 3 ? 4 : k;
    const out = [], cnt = new Map();
    for (const r of scored) {
      const n = cnt.get(r.x.doc.id) || 0;
      if (n >= maxPerDoc) continue;
      cnt.set(r.x.doc.id, n + 1);
      out.push(r.x);
      if (out.length >= k) break;
    }
    return out;
  }

  /* ---------- Google Drive (via Apps Script Web App / Drive API) ---------- */
  function b64ToBuf(b64) { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u.buffer; }
  async function bridgeJson(url, params) {
    const sep = url.includes('?') ? '&' : '?';
    const r = await fetch(url + sep + new URLSearchParams(params));
    if (!r.ok) throw new Error('Apps Script HTTP ' + r.status);
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || 'Apps Script mengembalikan error');
    return j;
  }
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
  async function downloadFile(f, key, bridge) {
    if (bridge) {
      const j = await bridgeJson(bridge, { action: 'file', id: f.id });
      const buf = j.text != null ? new TextEncoder().encode(j.text).buffer : b64ToBuf(j.base64);
      return { buf, name: j.name || f.name };
    }
    const base = `https://www.googleapis.com/drive/v3/files/${f.id}`;
    const isGDoc = f.mimeType === 'application/vnd.google-apps.document';
    const url = isGDoc ? `${base}/export?mimeType=text/plain&key=${encodeURIComponent(key)}` : `${base}?alt=media&supportsAllDrives=true&key=${encodeURIComponent(key)}`;
    const r = await fetch(url); if (!r.ok) throw new Error(`Gagal unduh ${f.name} (HTTP ${r.status})`);
    return { buf: await r.arrayBuffer(), name: isGDoc ? f.name + '.txt' : f.name };
  }
  async function syncFolder() {
    if (busy) return;
    const bridge = bridgeUrl(), key = driveKey(), id = cfg.folderId.trim();
    if (!id || (!bridge && !key)) { toast('Isi ID Folder di sini & URL Apps Script di Pengaturan ⚙ utama dulu'); openCfg(); return; }
    busy = true; setBusy(true);
    try {
      status('Membaca isi folder…');
      const rawFiles = bridge ? (await bridgeJson(bridge, { action: 'list', id })).files : await listFolder(id, key);
      const files = rawFiles.filter(f => supported(f.name) || f.mimeType === 'application/vnd.google-apps.document');
      const have = new Map(DOCS.map(d => [d.id, d]));
      let n = 0, fail = [];
      for (const f of files) {
        const old = have.get('drive:' + f.id);
        if (old && old.modified === f.modifiedTime && old.v === 2) continue;
        status(`Mempelajari ${++n}: ${f.name}…`);
        try {
          const { buf, name } = await downloadFile(f, key, bridge);
          const chunks = await extract(name, buf);
          await dbPut({ id: 'drive:' + f.id, name: f.path || f.name, modified: f.modifiedTime, source: 'drive', v: 2, chunks, at: Date.now() });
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
        try { const chunks = await extract(f.name, await f.arrayBuffer()); await dbPut({ id: 'local:' + f.name, name: f.name, modified: String(f.lastModified), source: 'local', v: 2, chunks, at: Date.now() }); }
        catch (e) { toast('Gagal membaca ' + f.name + ': ' + e.message); }
      }
      await reload(); toast('Dokumen dipelajari ✓');
    } finally { busy = false; setBusy(false); status(); }
  }

  /* ---------- tanya & telaah regulasi ---------- */
  function md(s) {
    return esc(s)
      .replace(/^###\s+(.+)$/gm, '<h4>$1</h4>')
      .replace(/^##\s+(.+)$/gm, '<h4>$1</h4>')
      .replace(/\[SESUAI\]/gi, '<span class="verdict ok">SESUAI</span>')
      .replace(/\[PERLU KLARIFIKASI\]/gi, '<span class="verdict warn">PERLU KLARIFIKASI</span>')
      .replace(/\[TIDAK SESUAI\]/gi, '<span class="verdict err">TIDAK SESUAI</span>')
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
      .replace(/^\s*[-*] /gm, '• ')
      .replace(/\[(\d+)\]/g, '<sup class="cite">[$1]</sup>')
      .replace(/\n/g, '<br>')
      .replace(/<\/h4><br>/g, '</h4>');
  }
  function addMsg(cls, html) { const box = $('#regChat'); const d = document.createElement('div'); d.className = 'msg ' + cls; d.innerHTML = html; box.appendChild(d); box.scrollTop = box.scrollHeight; return d; }
  const where = x => `${esc(x.doc.name)}${x.c.h ? ' · ' + esc(x.c.h) : ''}${x.c.p ? ', hlm. ' + x.c.p : ''}`;
  const hl = (text, terms) => { let h = esc(text); terms.forEach(w => { if (w.length > 2) h = h.replace(new RegExp('(' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi'), '<mark>$1</mark>'); }); return h; };
  function sourcesHtml(hits, terms) {
    return '<div class="srcs"><b>Sumber regulasi yang dibaca:</b><ol>' + hits.map((x, i) => `<li value="${i + 1}"><details><summary>📄 ${where(x)}</summary><div>${hl(x.c.t, terms)}</div></details></li>`).join('') + '</ol></div>';
  }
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
    if (/failed to fetch|networkerror|load failed/i.test(msg))
      return 'Gagal menjangkau server AI (periksa koneksi internet atau URL Web App Apps Script Anda).';
    if (/GEMINI_API_KEY belum diisi/i.test(msg))
      return 'Apps Script terhubung, namun <b>GEMINI_API_KEY</b> belum diisi di <i>Apps Script → Project Settings → Script Properties</i> (atau isi langsung <b>Gemini API Key</b> di ⚙ Pengaturan Regulasi).';
    if (status === 403 || /permission|denied|not enabled|disabled/i.test(msg))
      return 'Gemini API Key tidak punya izin untuk layanan ini (<i>Generative Language API</i> belum aktif untuk key tersebut, atau key yang dipakai adalah key Google Drive). Solusi: buat key khusus di <b>aistudio.google.com/apikey</b>, lalu masukkan di ⚙ Pengaturan Regulasi.';
    if (status === 400 && /api key/i.test(msg)) return 'Gemini API Key tidak valid. Periksa kembali key di ⚙ Pengaturan Regulasi.';
    if (status === 429) return 'Kuota Gemini habis / terlalu banyak permintaan. Coba lagi sebentar lagi.';
    return msg;
  }

  function hasAiConfig() { return !!(cfg.geminiKey || bridgeUrl()); }
  function updateAiBadge(state, label) {
    const pill = $('#regAiStatus'), txEl = $('#regAiText');
    if (!pill || !txEl) return;
    if (state) {
      pill.className = 'ai-pill ' + state;
      txEl.textContent = label;
      return;
    }
    if (cfg.geminiKey) {
      pill.className = 'ai-pill ok';
      txEl.textContent = `AI Aktif (${cfg.model || 'Gemini'})`;
    } else if (bridgeUrl()) {
      pill.className = 'ai-pill ok';
      txEl.textContent = 'AI via Apps Script';
    } else {
      pill.className = 'ai-pill off';
      txEl.textContent = 'AI belum terhubung · Klik atur';
    }
  }

  let MODELS_CACHE = null;
  async function candidateModels(apiKey = cfg.geminiKey, modelPref = cfg.model) {
    const pref = ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-2.0-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash-lite', 'gemini-2.5-pro'];
    try {
      if (!MODELS_CACHE || MODELS_CACHE.key !== apiKey) {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(apiKey)}`);
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { const e = new Error(j.error ? j.error.message : 'HTTP ' + r.status); e.status = r.status; throw e; }
        const names = (j.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => m.name.replace(/^models\//, '')).filter(n => /^gemini/.test(n) && !/embed|tts|image|live|audio|aqa|vision|robotics|computer|thinking-exp/i.test(n));
        MODELS_CACHE = { key: apiKey, names };
      }
      const av = MODELS_CACHE.names;
      const ordered = [modelPref, ...pref].filter(n => av.includes(n));
      const rest = av.filter(n => !ordered.includes(n)).sort((a, b) => (/flash/.test(b) - /flash/.test(a)) || (/preview|exp/.test(a) - /preview|exp/.test(b)) || b.localeCompare(a));
      const all = [...ordered, ...rest];
      if (all.length) return all.slice(0, 6);
    } catch (e) { if (e.status === 400 || e.status === 403) throw e; console.warn('ListModels gagal', e); }
    return [...new Set([modelPref, ...pref])];
  }

  async function callBridgeGemini(url, payload) {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) {
      const e = new Error(j.error || ('Apps Script HTTP ' + r.status));
      e.status = j.status || r.status;
      throw e;
    }
    return j;
  }

  function systemPrompt() {
    if (cfg.mode === 'telaah') {
      return [
        'Anda adalah Penelaah Regulasi Pengadaan Barang/Jasa di PT PLN (Persero) UP3 Berau.',
        'Tugas Anda menelaah pertanyaan, skenario, atau draf dokumen pengadaan HANYA berdasarkan KUTIPAN REGULASI yang diberikan.',
        'Aturan ketat:',
        '- Setiap dasar hukum atau fakta wajib diberi sitasi format [n] sesuai nomor kutipan.',
        '- JANGAN mengarang pasal, angka, atau ketentuan di luar kutipan. Jika ada aspek yang tidak diatur dalam kutipan, nyatakan secara eksplisit bahwa kutipan regulasi belum mengaturnya.',
        '- Gunakan Bahasa Indonesia formal yang ringkas, sistematis, dan langsung bisa dipakai untuk pengambilan keputusan.',
        'Format wajib jawaban (gunakan heading ###):',
        '### 1. Pokok Permasalahan',
        '(Ringkas isu/kasus yang ditelaah dalam 1-2 kalimat)',
        '### 2. Dasar Regulasi & Pasal Relevan',
        '(Sebutkan ketentuan terkait dari kutipan beserta sitasi [n] dan nomor Pasal/Bab jika tercantum)',
        '### 3. Analisis Kesesuaian',
        '(Awali dengan salah satu label persis: [SESUAI], [PERLU KLARIFIKASI], atau [TIDAK SESUAI], lalu jelaskan syarat/batas yang terpenuhi atau belum terpenuhi)',
        '### 4. Risiko & Rekomendasi Tindak Lanjut',
        '(Langkah konkret yang perlu dilakukan pejabat/tim pengadaan)',
        '### Sumber',
        '(Daftar rujukan [n] Nama dokumen, Pasal/Bab jika ada, hlm. X)'
      ].join('\n');
    }
    return 'Anda asisten regulasi pengadaan barang/jasa di PT PLN (Persero) UP3 Berau. Jawab dalam Bahasa Indonesia yang ringkas dan jelas, HANYA berdasarkan KUTIPAN REGULASI yang diberikan. Setiap pernyataan wajib diberi rujukan format [n] sesuai nomor kutipan. Di akhir jawaban tulis bagian "### Sumber" berisi daftar rujukan "[n] Nama dokumen, Pasal/Bab, hlm. X". Jika kutipan tidak memuat jawabannya, katakan bahwa regulasi yang telah dipelajari belum mengaturnya; jangan mengarang.';
  }

  async function callGemini(q, hits) {
    const ctx = hits.map((x, i) => `[${i + 1}] Dokumen: ${x.doc.name}${x.c.h ? ' | Bagian: ' + x.c.h : ''}${x.c.p ? ' | Halaman: ' + x.c.p : ''}\n${x.c.t}`).join('\n\n');
    const contents = [
      ...HISTORY.slice(-8),
      { role: 'user', parts: [{ text: `KUTIPAN REGULASI:\n${ctx}\n\n${cfg.mode === 'telaah' ? 'KASUS / PERTANYAAN UNTUK DITELAAH' : 'PERTANYAAN'}:\n${q}` }] }
    ];
    const body = {
      systemInstruction: { parts: [{ text: systemPrompt() }] },
      contents,
      generationConfig: { temperature: 0.1 }
    };
    if (!cfg.geminiKey && bridgeUrl()) {
      const res = await callBridgeGemini(bridgeUrl(), { action: 'gemini', model: cfg.model || 'gemini-2.5-flash', body });
      if (res.model && cfg.model !== res.model) { cfg.model = res.model; localStorage.setItem(LS, JSON.stringify(cfg)); }
      updateAiBadge('ok', `AI via Apps Script (${res.model || cfg.model})`);
      return res.text || '(Model tidak memberi jawaban)';
    }
    const models = await candidateModels();
    let last = null; const tried = [];
    for (const m of models) {
      tried.push(m);
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(cfg.geminiKey)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) {
        const out = (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
        if (cfg.model !== m) { cfg.model = m; localStorage.setItem(LS, JSON.stringify(cfg)); }
        updateAiBadge('ok', `AI Aktif (${m})`);
        return out || '(Model tidak memberi jawaban)';
      }
      last = { status: r.status, msg: j.error ? j.error.message : 'HTTP ' + r.status };
      if (![404, 503, 429].includes(r.status) || tried.length >= 6) break;
    }
    last.msg += ` (model dicoba: ${tried.join(', ')})`;
    const e = new Error(last.msg); e.status = last.status; throw e;
  }

  async function testAiConnection() {
    const out = $('#rTestOut'), btn = $('#rTestAi');
    if (!out || !btn) return;
    const key = $('#rGemini').value.trim();
    const model = $('#rModel').value.trim() || 'gemini-2.5-flash';
    const bridge = bridgeUrl();
    out.style.display = 'block';
    out.className = 'muted small';
    if (!key && !bridge) {
      out.className = 'small err';
      out.innerHTML = 'Belum ada <b>Gemini API Key</b> maupun <b>URL Web App Apps Script</b>. Isi Gemini API Key di atas (dari aistudio.google.com/apikey) atau atur Apps Script di ⚙ Pengaturan Sinkronisasi.';
      return;
    }
    btn.disabled = true;
    out.textContent = 'Menguji koneksi ke Gemini AI…';
    try {
      if (key) {
        const models = await candidateModels(key, model);
        let okModel = null, last = null;
        for (const m of models.slice(0, 4)) {
          const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(key)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Balas singkat: OK' }] }], generationConfig: { maxOutputTokens: 16, temperature: 0 } })
          });
          const j = await r.json().catch(() => ({}));
          if (r.ok) { okModel = m; break; }
          last = { status: r.status, msg: j.error ? j.error.message : 'HTTP ' + r.status };
          if (![404, 503, 429].includes(r.status)) break;
        }
        if (!okModel) { const e = new Error(last ? last.msg : 'Gagal terhubung'); e.status = last && last.status; throw e; }
        $('#rModel').value = okModel;
        out.className = 'small ok';
        out.innerHTML = `✓ Terhubung langsung ke Gemini AI (model: <b>${esc(okModel)}</b>). Klik <b>Simpan</b> untuk menerapkan.`;
      } else {
        const res = await callBridgeGemini(bridge, { action: 'gemini_test', model });
        if (res.model) $('#rModel').value = res.model;
        out.className = 'small ok';
        out.innerHTML = `✓ Terhubung ke Gemini AI melalui Apps Script (model: <b>${esc(res.model || model)}</b>).`;
      }
    } catch (e) {
      out.className = 'small err';
      out.innerHTML = '✗ ' + explainError(e.status, e.message);
    } finally {
      btn.disabled = false;
    }
  }

  async function ask(q) {
    q = q.trim(); if (!q) return;
    addMsg('user', esc(q).replace(/\n/g, '<br>'));
    if (!DOCS.length) { addMsg('bot', 'Belum ada regulasi yang dipelajari. Sinkronkan folder regulasi atau unggah dokumen PDF/DOCX dulu.'); return; }
    const prevUser = [...HISTORY].reverse().find(m => m.role === 'user');
    const searchQ = prevUser ? `${q} ${prevUser.parts[0].text.slice(0, 180)}` : q;
    const terms = [...new Set(tok(q))];
    const hits = search(searchQ, cfg.mode === 'telaah' ? 12 : 8);
    if (!hits.length) { addMsg('bot', 'Tidak ditemukan bagian regulasi yang relevan dengan pertanyaan ini pada dokumen yang telah dipelajari. Coba gunakan kata kunci lain (mis. nama dokumen, nomor pasal, atau istilah pengadaan).'); return; }
    const src = sourcesHtml(hits, terms);
    const local = note => `<div class="note">${note}</div><b>Kutipan regulasi yang ditemukan:</b>${extractive(hits, terms)}${src}`;
    if (!hasAiConfig()) { addMsg('bot', local('Mode kutipan (isi <b>Gemini API Key</b> di ⚙ Pengaturan Regulasi atau hubungkan <b>Apps Script</b> dengan <code>GEMINI_API_KEY</code> untuk mengaktifkan analisis &amp; telaah AI).')); return; }
    const wait = addMsg('bot', `<i>${cfg.mode === 'telaah' ? 'Menelaah regulasi & menyusun analisis…' : 'Menganalisis regulasi…'}</i>`);
    try {
      const ans = await callGemini(q, hits);
      HISTORY.push({ role: 'user', parts: [{ text: q }] }, { role: 'model', parts: [{ text: ans }] });
      if (HISTORY.length > 12) HISTORY = HISTORY.slice(-12);
      wait.innerHTML = md(ans) + src;
    } catch (e) {
      console.error(e);
      wait.innerHTML = local('⚠ Analisis AI tidak tersedia: ' + explainError(e.status, e.message));
    }
    $('#regChat').scrollTop = $('#regChat').scrollHeight;
  }

  /* ---------- UI ---------- */
  function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('show'), 4200); }
  function status(msg) {
    const n = DOCS.reduce((s, d) => s + d.chunks.length, 0);
    const old = DOCS.some(d => d.v !== 2);
    $('#regStatus').textContent = msg || (DOCS.length ? `${DOCS.length} dokumen · ${n} potongan${old ? ' (sinkron/unggah ulang untuk indeks per Pasal)' : ' (indeks per Pasal)'}` : 'Belum ada dokumen');
  }
  function setBusy(b) { $('#regSync').classList.toggle('spin', b); $('#regSync').disabled = b; }
  function renderDocs() {
    $('#regDocs').innerHTML = DOCS.map(d => `<li><span class="tag ${d.source === 'drive' ? '' : 'pj'}">${d.source === 'drive' ? 'Drive' : 'Lokal'}</span><span class="dn" title="${esc(d.name)}">${esc(d.name)}</span><span class="muted small">${d.chunks.length}</span>${d.source === 'local' ? `<button class="x2" data-del="${esc(d.id)}" title="Hapus">×</button>` : ''}</li>`).join('') || '<li class="muted">Belum ada dokumen.</li>';
  }
  async function reload() { DOCS = (await dbAll()) || []; DOCS.sort((a, b) => a.name.localeCompare(b.name)); buildIndex(); renderDocs(); status(); }
  function openCfg() { $('#rFolder').value = cfg.folderId; $('#rGemini').value = cfg.geminiKey; $('#rModel').value = cfg.model; const o = $('#rTestOut'); if (o) { o.style.display = 'none'; o.textContent = ''; } $('#mReg').hidden = false; }
  function welcome() {
    $('#regChat').innerHTML = '';
    HISTORY = [];
    addMsg('bot', 'Halo! Saya siap membantu <b>menelaah kasus</b> atau <b>menjawab pertanyaan</b> berdasarkan dokumen regulasi pengadaan yang Anda unggah/sinkronkan.<br><span class="muted small">Gunakan mode <b>Telaah Kasus</b> untuk analisis terstruktur (Pokok Masalah → Dasar Pasal → Kesesuaian → Risiko &amp; Rekomendasi), atau <b>Tanya Cepat</b> untuk jawaban ringkas.</span>');
  }

  function init() {
    $('#regSync').onclick = syncFolder;
    $('#regCfg').onclick = openCfg;
    const aiPill = $('#regAiStatus'); if (aiPill) aiPill.onclick = openCfg;
    const testBtn = $('#rTestAi'); if (testBtn) testBtn.onclick = testAiConnection;
    $('#regReset').onclick = () => { welcome(); toast('Obrolan direset'); };
    $('#regFile').onchange = e => { uploadFiles([...e.target.files]); e.target.value = ''; };
    $('#regDocs').onclick = async e => { const b = e.target.closest('[data-del]'); if (!b) return; await dbDel(b.dataset.del); reload(); };
    $('#regClear').onclick = async () => { if (!DOCS.length || !confirm('Hapus semua dokumen regulasi yang tersimpan di browser ini?')) return; for (const d of DOCS) await dbDel(d.id); reload(); };

    const seg = $('#segRegMode');
    if (seg) {
      [...seg.children].forEach(b => b.classList.toggle('on', b.dataset.m === cfg.mode));
      seg.onclick = e => {
        const b = e.target.closest('button'); if (!b) return;
        cfg.mode = b.dataset.m; localStorage.setItem(LS, JSON.stringify(cfg));
        [...seg.children].forEach(x => x.classList.toggle('on', x === b));
      };
    }
    const chips = $('#regChips');
    if (chips) chips.onclick = e => { const b = e.target.closest('.chip'); if (b) ask(b.textContent); };

    const ta = $('#regQ');
    const resizeTa = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; };
    ta.addEventListener('input', resizeTa);
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#regForm').requestSubmit(); } });
    $('#regForm').onsubmit = e => { e.preventDefault(); const q = ta.value; ta.value = ''; resizeTa(); ask(q); };

    $('#rSave').onclick = () => {
      Object.assign(cfg, { folderId: $('#rFolder').value.trim().replace(/^.*\/folders\/([\w-]+).*$/, '$1'), geminiKey: $('#rGemini').value.trim(), model: $('#rModel').value.trim() || 'gemini-2.5-flash' });
      localStorage.setItem(LS, JSON.stringify(cfg)); $('#mReg').hidden = true; updateAiBadge(); toast('Pengaturan regulasi disimpan');
    };
    const sSave = $('#sSave'); if (sSave) sSave.addEventListener('click', () => setTimeout(() => updateAiBadge(), 50));
    $('#mReg').addEventListener('click', e => { if (e.target.id === 'mReg' || e.target.hasAttribute('data-close')) $('#mReg').hidden = true; });
    updateAiBadge();
    welcome();
    reload().catch(e => { console.error(e); status('IndexedDB tidak tersedia'); });
  }
  window.addEventListener('DOMContentLoaded', init);
})();
