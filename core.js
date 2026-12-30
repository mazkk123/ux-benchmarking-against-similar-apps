// Reads journal exports into one shape, finds duplicates, writes exports. No page code here.
// Entry: {id, src, date:'YYYY-MM-DD'|'', time:'HH:MM'|'', title, text, mood, tags[], media, tz, raw?}
const Core = (() => {
  const pad = n => String(n).padStart(2, '0');
  const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const FIELDS = ['date', 'time', 'title', 'text', 'mood', 'tags'];

  // --- dates ---
  const MONTHS = {};
  const plain = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f.]/g, '');
  for (const lang of ['en', 'es', 'fr', 'de', 'it', 'pt', 'nl']) for (const month of ['long', 'short'])
    for (let m = 0; m < 12; m++) MONTHS[plain(new Intl.DateTimeFormat(lang, { month, timeZone: 'UTC' }).format(Date.UTC(2020, m, 5)))] ??= m + 1;
  const ymd = (y, m, d) => {
    y = +y; m = +m; d = +d; if (y < 100) y += y > 69 ? 1900 : 2000;
    const t = new Date(Date.UTC(y, m - 1, d));
    return y > 1800 && y < 2200 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : '';
  };
  const local = (ms, tz) => {
    const f = z => new Intl.DateTimeFormat('en-CA', { timeZone: z, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ms);
    let p; try { p = f(tz || HERE); } catch { p = f(HERE); }
    const g = Object.fromEntries(p.map(x => [x.type, x.value]));
    return { date: `${g.year}-${g.month}-${g.day}`, time: `${g.hour}:${g.minute}` };
  };
  const toUTC = (date, time, tz) => {
    const want = Date.parse(`${date}T${time || '12:00'}:00Z`); let ms = want;
    for (let i = 0; i < 3; i++) { const l = local(ms, tz); ms += want - Date.parse(`${l.date}T${l.time}:00Z`); }
    return new Date(ms).toISOString().slice(0, 19) + 'Z';
  };
  const parseTime = s => {
    const m = /(?:^|[^\d:])(\d{1,2})[:.](\d{2})(?:[:.]\d{2})?\s*([ap])?\.?m?/i.exec(' ' + (s || ''));
    if (!m) return ''; let h = +m[1];
    if (m[3]) h = h % 12 + (/p/i.test(m[3]) ? 12 : 0);
    return h < 24 && +m[2] < 60 ? `${pad(h)}:${m[2]}` : '';
  };
  // order: 'dmy' | 'mdy'
  const parseDate = (v, order = 'dmy') => {
    const s = String(v ?? '').trim(); let m;
    if (/^\d{12,13}$/.test(s)) return local(+s);
    if (/^\d{9,10}$/.test(s)) return local(+s * 1000);
    if (m = /^(\d{4})-(\d\d)-(\d\d)[T ]\d\d:\d\d.*(Z|[+-]\d\d:?\d\d)$/.exec(s)) { const t = Date.parse(s.replace(' ', 'T')); if (t) return local(t); }
    const rest = d => ({ date: d, time: parseTime(s.replace(m[0], ' ')) });
    if ((m = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})T?/.exec(s))) return rest(ymd(m[1], m[2], m[3]));
    if ((m = /(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(s)))
      return rest(order === 'mdy' ? ymd(m[3], m[1], m[2]) : ymd(m[3], m[2], m[1]));
    if ((m = /(\d{1,2})(?:st|nd|rd|th|\.)?\s+(?:de\s+)?(\p{L}+)\.?,?\s+(?:de\s+)?(\d{4})/u.exec(s)) && MONTHS[plain(m[2])]) return rest(ymd(m[3], MONTHS[plain(m[2])], m[1]));
    if ((m = /(\p{L}+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/u.exec(s)) && MONTHS[plain(m[1])]) return rest(ymd(m[3], MONTHS[plain(m[1])], m[2]));
    return { date: '', time: '' };
  };
  // Which way round are 03/04/2024-style dates? null = no such dates.
  const dateOrder = vals => {
    let a = 0, b = 0, n = 0;
    for (const v of vals) { const m = /^\D*(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(String(v)); if (m) { n++; if (+m[1] > 12) a++; if (+m[2] > 12) b++; } }
    return n ? { order: b > a ? 'mdy' : 'dmy', sure: !!(a || b) && !(a && b) } : null;
  };

  // --- CSV ---
  const parseCSV = s => {
    s = s.replace(/^\ufeff/, '');
    const head = s.split(/\r?\n/, 1)[0], n = c => head.split(c).length;
    const D = [',', ';', '\t'].sort((x, y) => n(y) - n(x))[0];
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
      else if (c === '"' && !cell.trim()) { q = true; cell = ''; }
      else if (c === D) { row.push(cell); cell = ''; }
      else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    const [h = [], ...body] = rows.filter(r => r.some(c => c.trim()));
    const cols = h.map((c, i) => c.trim() || `Column ${i + 1}`);
    return { cols, rows: body.map(r => Object.fromEntries(cols.map((c, i) => [c, (r[i] ?? '').trim()]))) };
  };

  // --- column matching for files we don't know ---
  const HINT = {
    date: /^(full[_ ]?date|date|datum|fecha|data|day|created( ?at)?|creation_?date|timestamp|date_?time|when|start.*)$/i,
    time: /^(time|hour|zeit|hora|heure)$/i,
    title: /^(title|heading|headline|subject|name|note_title|titel|titulo)$/i,
    text: /^(text|note|notes|entry|body|content|html|description|comment|journal|details|markdown)$/i,
    mood: /^(mood|feeling|emotion|rating|stimmung|humor|score|state)$/i,
    tags: /^(tags?|activities|labels?|categor(y|ies)|type|keywords|symptoms?)$/i,
  };
  const guessMap = (cols, rows) => {
    const map = {}, used = new Set();
    for (const f of FIELDS) { const c = cols.find(c => !used.has(c) && HINT[f].test(c.trim())); if (c) { map[f] = c; used.add(c); } else map[f] = ''; }
    const some = rows.slice(0, 30), avg = c => some.reduce((n, r) => n + String(r[c] ?? '').length, 0) / (some.length || 1);
    if (!map.date) map.date = cols.find(c => !used.has(c) && some.length && some.filter(r => parseDate(r[c]).date).length > some.length * .6) || '';
    used.add(map.date);
    if (!map.text) { const c = cols.filter(c => !used.has(c)).sort((a, b) => avg(b) - avg(a))[0]; if (c && avg(c) > 15) map.text = c; }
    return map;
  };

  // --- text helpers ---
  const htmlText = h => {
    const d = new DOMParser().parseFromString(h, 'text/html');
    d.querySelectorAll('script,style,head').forEach(e => e.remove());
    d.querySelectorAll('br').forEach(e => e.replaceWith('\n'));
    d.querySelectorAll('p,div,li,h1,h2,h3,h4,tr').forEach(e => e.append('\n'));
    return d.body.textContent.replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  };
  const maybeHtml = s => /<(p|br|div|span|b|i|ul)\b[^>]*>/i.test(s) ? htmlText(s) : String(s ?? '').trim();
  const tagList = v => (Array.isArray(v) ? v.map(t => typeof t === 'string' ? t : t?.name || '') : String(v ?? '').split(/\s*[|;,]\s*/)).map(t => t.trim()).filter(Boolean);
  const entry = o => ({ date: '', time: '', title: '', text: '', mood: '', tags: [], media: 0, tz: '', ...o });
  const splitTitle = t => { const m = /^#{1,3} +(.+)\n+([\s\S]*)$/.exec(t); return m ? { title: m[1].trim(), text: m[2].trim() } : { title: '', text: t }; };

  // --- readers ---
  const daylio = csv => csv.rows.map(r => entry({
    date: parseDate(r.full_date).date, time: parseTime(r.time), title: r.note_title || '', text: maybeHtml(r.note || ''),
    mood: r.mood || '', tags: tagList((r.activities || '').replace(/[;,]/g, ' ')), raw: r.full_date,
  }));
  const dayone = j => j.entries.map(e => {
    const w = e.creationDate ? local(Date.parse(e.creationDate) || 0, e.timeZone) : {};
    const media = ['photos', 'videos', 'audios', 'pdfAttachments'].reduce((n, k) => n + (e[k]?.length || 0), 0);
    const text = (e.text || '').replace(/!\[[^\]]*\]\(dayone-moment:[^)]*\)/g, '').replace(/\\([.!()\-+#*_[\]])/g, '$1').trim();
    return entry({ ...w, time: e.isAllDay ? '' : w.time || '', ...splitTitle(text), tags: e.tags || [], media, tz: e.timeZone || '', raw: e.creationDate });
  });
  const journey = j => entry({
    ...local(j.date_journal, j.timezone), text: maybeHtml(j.text || ''), title: j.title || '', tags: j.tags || [],
    media: j.photos?.length || 0, tz: j.timezone || '',
  });
  const apple = h => {
    const d = new DOMParser().parseFromString(h, 'text/html'), q = s => d.querySelector(s)?.textContent.trim() || '';
    const body = [...d.querySelectorAll('.p2,.p3')].map(p => p.textContent.trim()).filter(Boolean).join('\n\n');
    const raw = q('.pageHeader'), prompt = q('.reflectionPrompt');
    return entry({
      ...parseDate(raw), title: q('.title') || prompt, text: body || q('.bodyText'), raw,
      mood: q('.assetType_stateOfMind .gridItemOverlayHeader'), media: d.querySelectorAll('.assetType_photo,.assetType_video,.assetType_livePhoto').length,
    });
  };
  // Plain text, PDF text, unknown HTML: a line that starts with a date begins an entry.
  const prose = (s, order) => {
    const out = []; let cur = null, before = [];
    for (const line of s.split(/\r?\n/)) {
      const t = line.replace(/^[#*\s>-]+/, '').trim(), p = t.length < 60 && /\d/.test(t) ? parseDate(t.replace(/^date:\s*/i, ''), order) : { date: '' };
      const lead = /^(date:\s*)?(\p{L}+\.?,?\s+)?(\d{1,4}[-/. ]|\p{L}+\.? \d)/iu.test(t);
      if (p.date && lead) { cur = entry({ ...p, text: '', raw: t }); out.push(cur); }
      else if (cur) cur.text += line + '\n'; else before.push(line);
    }
    out.forEach(e => Object.assign(e, splitTitle(e.text.trim())));
    return out.length ? out : before.join('').trim() ? [entry({ text: before.join('\n').trim(), raw: '' })] : [];
  };
  const generic = (rows, map, order) => rows.map(r => {
    const v = f => map[f] ? r[map[f]] : '', when = parseDate(v('date'), order);
    return entry({ ...when, time: parseTime(v('time')) || when.time, title: String(v('title') ?? '').trim(), text: maybeHtml(v('text') ?? ''), mood: String(v('mood') ?? '').trim(), tags: tagList(v('tags')), raw: String(v('date') ?? '') });
  });
  const deepRows = j => {
    if (Array.isArray(j)) return j.length && typeof j[0] === 'object' ? j : null;
    if (j && typeof j === 'object') return Object.values(j).map(deepRows).filter(Boolean).sort((a, b) => b.length - a.length)[0] || null;
    return null;
  };

  // One decoded file -> {app, kind, entries} or {app, kind:'table', cols, rows, map, order}
  const table = (app, cols, rows) => {
    const map = guessMap(cols, rows);
    return { app, kind: 'table', cols, rows, map, ...orderFor({ map, rows }), checked: false };
  };
  const read = (name, text) => {
    const low = name.toLowerCase();
    if (/\.json$/.test(low) || /^\s*[[{]/.test(text) && !/\.(csv|md|txt)$/.test(low)) {
      const j = JSON.parse(text.replace(/^\ufeff/, ''));
      if (Array.isArray(j.entries) && (!j.entries.length || j.entries[0].creationDate)) return { app: 'Day One', kind: 'known', entries: dayone(j) };
      if (j.date_journal) return { app: 'Journey', kind: 'known', entries: [journey(j)] };
      if (Array.isArray(j) && j[0]?.date_journal) return { app: 'Journey', kind: 'known', entries: j.map(journey) };
      const rows = deepRows(j); if (!rows) throw Error('This JSON has no list of entries in it.');
      const cols = [...new Set(rows.slice(0, 50).flatMap(Object.keys))];
      return table('Other JSON', cols, rows.map(r => Object.fromEntries(cols.map(c => [c, r[c] && typeof r[c] === 'object' ? tagList(Array.isArray(r[c]) ? r[c] : Object.values(r[c]).filter(x => typeof x === 'string')).join(' | ') : r[c] ?? '']))));
    }
    if (/\.(csv|tsv)$/.test(low)) {
      const csv = parseCSV(text); if (!csv.rows.length) throw Error('This table has no rows.');
      if (['full_date', 'mood', 'activities', 'note'].every(c => csv.cols.includes(c))) return { app: 'Daylio', kind: 'known', entries: daylio(csv) };
      return table('Other table', csv.cols, csv.rows);
    }
    if (/\.html?$/.test(low)) {
      if (/pageHeader/.test(text)) return { app: 'Apple Journal', kind: 'known', entries: [apple(text)] };
      return prosePack('Web page', htmlText(text));
    }
    return prosePack(/\.pdf$/.test(low) ? 'PDF' : 'Text file', text);
  };
  const prosePack = (app, body) => {
    const o = dateOrder(body.split('\n').map(l => l.trim()).filter(l => l.length < 60));
    return { app, kind: 'prose', body, order: o?.order || 'dmy', askOrder: !!o && !o.sure, entries: prose(body, o?.order) };
  };
  const orderFor = p => { const o = p.map.date && dateOrder(p.rows.map(r => r[p.map.date])); return { order: o?.order || 'dmy', askOrder: !!o && !o.sure }; };
  const refresh = p => { if (p.kind === 'table') p.entries = generic(p.rows, p.map, p.order); if (p.kind === 'prose') p.entries = prose(p.body, p.order); return p; };

  // --- duplicates ---
  const words = e => plain(e.title + ' ' + e.text).match(/[\p{L}\p{N}]+/gu) || [];
  const findPairs = list => {
    const days = {}, out = [];
    for (const e of list) if (e.date) (days[e.date] ??= []).push({ e, w: words(e) });
    for (const d of Object.values(days)) for (let i = 0; i < d.length; i++) for (let k = i + 1; k < d.length; k++) {
      const a = d[i], b = d[k], A = new Set(a.w), B = new Set(b.w), small = Math.min(A.size, B.size);
      if (!small) { if (!A.size && !B.size && a.e.time === b.e.time && a.e.mood === b.e.mood && a.e.tags.join() === b.e.tags.join()) out.push({ a: a.e.id, b: b.e.id, same: true }); continue; }
      const exact = a.w.join(' ') === b.w.join(' ');
      if (exact && (small > 3 || a.e.time === b.e.time)) { out.push({ a: a.e.id, b: b.e.id, same: true }); continue; }
      const hit = [...A].filter(x => B.has(x)).length;
      if (small > 3 && hit / small >= .8) out.push({ a: a.e.id, b: b.e.id, same: false });
    }
    return out;
  };
  const key = p => p.a + '|' + p.b;
  // choices: {pairKey: 'merge' | 'keep'}. Identical pairs merge unless told otherwise; similar pairs wait for a choice.
  const merge = (list, pairs, choices = {}) => {
    const by = new Map(list.map(e => [e.id, { ...e, from: [e.src] }])), to = {};
    const root = id => { while (to[id]) id = to[id]; return id; };
    for (const p of pairs) {
      if ((choices[key(p)] || (p.same ? 'merge' : 'keep')) !== 'merge') continue;
      const x = root(p.a), y = root(p.b); if (x === y) continue;
      let A = by.get(x), B = by.get(y); if (B.text.length > A.text.length) [A, B] = [B, A];
      A.tags = [...new Set([...A.tags, ...B.tags])]; A.mood ||= B.mood; A.title ||= B.title; A.time ||= B.time; A.tz ||= B.tz;
      A.media = Math.max(A.media, B.media); A.from = [...new Set([...A.from, ...B.from])];
      by.delete(B.id); to[B.id] = A.id;
    }
    return [...by.values()].filter(e => e.date).sort((a, b) => (a.date + (a.time || '99')).localeCompare(b.date + (b.time || '99')));
  };

  // --- writers ---
  const uuid = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const outDayOne = list => JSON.stringify({ metadata: { version: '1.0' }, entries: list.map(e => {
    const tz = e.tz || HERE, at = toUTC(e.date, e.time, tz);
    return { uuid: uuid(), creationDate: at, modifiedDate: at, timeZone: tz, isAllDay: !e.time, starred: false,
      text: (e.title ? `# ${e.title}\n\n` : '') + e.text, tags: [...new Set([...e.tags, ...(e.mood ? ['mood: ' + e.mood] : []), ...e.from])] };
  }) }, null, 1);
  const outCSV = list => {
    const q = v => /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
    return '\ufeff' + [['date', 'time', 'title', 'text', 'mood', 'tags', 'source'], ...list.map(e => [e.date, e.time, e.title, e.text, e.mood, e.tags.join(' | '), e.from.join(' | ')])].map(r => r.map(q).join(',')).join('\r\n');
  };
  const outMd = list => {
    const days = {}; for (const e of list) (days[e.date] ??= []).push(e);
    return Object.entries(days).map(([d, es]) => ({ name: `${d.slice(0, 4)}/${d}.md`, text: `---\ndate: ${d}\nsource: ${JSON.stringify([...new Set(es.flatMap(e => e.from))])}\ntags: ${JSON.stringify([...new Set(es.flatMap(e => e.tags))])}\n---\n\n` +
      es.map(e => `## ${[e.time, e.title || e.mood].filter(Boolean).join(' · ') || 'Entry'}\n\n${e.title && e.mood ? `Mood: ${e.mood}\n\n` : ''}${e.text}`.trim()).join('\n\n') + '\n' }));
  };
  return { read, refresh, orderFor, findPairs, merge, key, outDayOne, outCSV, outMd, parseDate, parseTime, toUTC, local, FIELDS, HERE };
})();
