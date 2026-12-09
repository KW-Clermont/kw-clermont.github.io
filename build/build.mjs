// Fetches the office + regional Google Calendars (iCal) and writes data/events.json and data/region.json.
// Runs in GitHub Actions every 15 minutes. The office calendar's secret link stays in a repo secret.
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

const TZ = 'America/New_York';
const DAYS_BACK = 1, DAYS_AHEAD = 200;
const REGION_DENY = /TL Lead Gen|Leadership (Meeting|Mtg|Briefing|Training)|Pre-Call|AHA Call|Recruit Luncheon|COR Party|MCTT|Growth Call|Social Equity|Non-Techie|Dollar-Per-Hour|Capper Capital|Juneteenth|Bday|Birthday/i;

const pad = n => String(n).padStart(2, '0');
// wall-clock parts of an instant in a time zone
function partsIn(date, tz) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(date).map(x => [x.type, x.value]));
  return { d: `${p.year}-${p.month}-${p.day}`, t: `${p.hour}:${p.minute}` };
}
// instant for a wall-clock time in a zone
function zonedToDate(y, m, d, h, mi, tz) {
  let guess = Date.UTC(y, m - 1, d, h, mi);
  for (let i = 0; i < 2; i++) {
    const p = partsIn(new Date(guess), tz);
    const [py, pm, pd] = p.d.split('-').map(Number); const [ph, pmi] = p.t.split(':').map(Number);
    guess += Date.UTC(y, m - 1, d, h, mi) - Date.UTC(py, pm - 1, pd, ph, pmi);
  }
  return new Date(guess);
}
// parse a DTSTART/DTEND-like property into {d,t?} in Eastern time
function parseDT(prop) {
  if (!prop) return null;
  const { params, value } = prop;
  if (/VALUE=DATE/.test(params) || /^\d{8}$/.test(value)) return { d: `${value.slice(0,4)}-${value.slice(4,6)}-${value.slice(6,8)}` };
  const m = value.match(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)/);
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  let inst;
  if (value.endsWith('Z')) inst = new Date(Date.UTC(y, mo - 1, d, h, mi));
  else { const tz = (params.match(/TZID=([^;:]+)/) || [])[1] || TZ; try { inst = zonedToDate(y, mo, d, h, mi, tz); } catch { inst = zonedToDate(y, mo, d, h, mi, TZ); } }
  return partsIn(inst, TZ);
}
const unesc = s => (s || '').replace(/\\n/gi, ' ').replace(/\\,/g, ',').replace(/\;/g, ';').replace(/\\\\/g, '\\');
const clean = s => unesc(s).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"')
  .replace(/(https?:\/\/\S*?[\/=_-])\s+(?=\S)/g, '$1').replace(/\s+/g, ' ').trim();

function parseICS(text) {
  text = text.replace(/\r?\n[ \t]/g, '');
  const out = [];
  for (const block of text.split('BEGIN:VEVENT').slice(1)) {
    const body = block.split('END:VEVENT')[0];
    const ev = { EXDATE: [] };
    for (const line of body.split(/\r?\n/)) {
      const m = line.match(/^([A-Z-]+)((?:;[^:]*)?):(.*)$/); if (!m) continue;
      const [, k, params, value] = m;
      if (k === 'EXDATE') value.split(',').forEach(v => ev.EXDATE.push(parseDT({ params, value: v })?.d));
      else if (!(k in ev)) ev[k] = { params, value };
    }
    if (ev.STATUS?.value === 'CANCELLED') continue;
    out.push(ev);
  }
  return out;
}
const DOW = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const addDays = (s, n) => { const [y, m, d] = s.split('-').map(Number); const x = new Date(Date.UTC(y, m - 1, d + n)); return `${x.getUTCFullYear()}-${pad(x.getUTCMonth()+1)}-${pad(x.getUTCDate())}`; };
const dow = s => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

function expand(events, lo, hi) {
  const overrides = new Set(events.filter(e => e['RECURRENCE-ID']).map(e => e.UID?.value + '|' + parseDT(e['RECURRENCE-ID']).d));
  const res = [];
  for (const e of events) {
    if (!e.DTSTART || !e.SUMMARY) continue;
    const s = parseDT(e.DTSTART), en = parseDT(e.DTEND);
    const span = en ? daysBetween(s.d, en.d) - (s.t ? 0 : 1) : 0; // extra days for multi-day events
    const base = { s: s.t || null, e: en?.t && span === 0 ? en.t : (s.t && en?.t ? en.t : null), t: clean(e.SUMMARY.value), loc: clean(e.LOCATION?.value), d: clean(e.DESCRIPTION?.value).slice(0, 600) };
    const push = d => { if (d > hi) return; const until = span > 0 ? addDays(d, span) : d; if (until < lo) return; const o = { date: d, ...base }; if (until !== d) o.until = until; res.push(o); };
    if (!e.RRULE || e['RECURRENCE-ID']) { push(s.d); continue; }
    const R = Object.fromEntries(e.RRULE.value.split(';').map(x => x.split('=')));
    const interval = +(R.INTERVAL || 1);
    const until = R.UNTIL ? (/T/.test(R.UNTIL) ? parseDT({ params: '', value: R.UNTIL }).d : `${R.UNTIL.slice(0,4)}-${R.UNTIL.slice(4,6)}-${R.UNTIL.slice(6,8)}`) : '9999-12-31';
    let count = R.COUNT ? +R.COUNT : Infinity;
    const ok = d => d >= s.d && d <= until && !e.EXDATE.includes(d) && !overrides.has(e.UID?.value + '|' + d);
    const emit = d => { if (count <= 0) return false; if (d >= s.d && d <= until) { count--; if (ok(d)) push(d); } return true; };
    const stop = d => d > hi || d > until || count <= 0;
    if (R.FREQ === 'DAILY') { for (let d = s.d; !stop(d); d = addDays(d, interval)) emit(d); }
    else if (R.FREQ === 'WEEKLY') {
      const days = (R.BYDAY ? R.BYDAY.split(',').map(x => DOW[x.slice(-2)]) : [dow(s.d)]).sort();
      let wk = addDays(s.d, -dow(s.d));
      while (!stop(wk)) { for (const dd of days) { const d = addDays(wk, dd); if (d > hi || d > until || count <= 0) break; emit(d); } wk = addDays(wk, 7 * interval); }
    } else if (R.FREQ === 'MONTHLY') {
      let [y, m] = s.d.split('-').map(Number);
      for (let i = 0; i < 400; i++) {
        const first = `${y}-${pad(m)}-01`; if (stop(first) && first > s.d) break;
        const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
        let cands = [];
        if (R.BYDAY) for (const tok of R.BYDAY.split(',')) {
          const n = parseInt(tok) || 0, wd = DOW[tok.slice(-2)];
          const all = []; for (let d = 1; d <= dim; d++) { const ds = `${y}-${pad(m)}-${pad(d)}`; if (dow(ds) === wd) all.push(ds); }
          if (n > 0) all[n - 1] && cands.push(all[n - 1]); else if (n < 0) all[all.length + n] && cands.push(all[all.length + n]); else cands.push(...all);
        } else { const dd = +(R.BYMONTHDAY || s.d.slice(8)); if (dd <= dim) cands.push(`${y}-${pad(m)}-${pad(dd)}`); }
        for (const d of cands.sort()) emit(d);
        m += interval; while (m > 12) { m -= 12; y++; }
      }
    } else if (R.FREQ === 'YEARLY') {
      for (let y = +s.d.slice(0, 4); ; y += interval) { const d = `${y}${s.d.slice(4)}`; if (stop(d)) break; emit(d); }
    } else push(s.d);
  }
  return res.filter(o => (o.until || o.date) >= lo && o.date <= hi).sort((a, b) => (a.date + (a.s || '')).localeCompare(b.date + (b.s || '')));
}

// One small .ics file per event so iPhone / Apple Calendar can add it with one tap
const icsEsc = s => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const utc = (d, t) => { const [y, m, dd] = d.split('-').map(Number); const [h, mi] = t.split(':').map(Number); return zonedToDate(y, m, dd, h, mi, TZ).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'); };
function withIcs(events, src) {
  mkdirSync('data/ics', { recursive: true });
  return events.map(e => {
    const k = createHash('sha1').update([src, e.date, e.s || '', e.t].join('|')).digest('hex').slice(0, 12);
    const link = (String(e.d || '').match(/https?:\/\/\S+/) || [])[0] || '';
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//KW Clermont//Office App//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
      `UID:${k}@kw-clermont.github.io`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}`];
    if (e.s) { lines.push(`DTSTART:${utc(e.date, e.s)}`, `DTEND:${utc(e.date, e.e || e.s)}`); }
    else { lines.push(`DTSTART;VALUE=DATE:${e.date.replace(/-/g, '')}`, `DTEND;VALUE=DATE:${addDays(e.until || e.date, 1).replace(/-/g, '')}`); }
    lines.push(`SUMMARY:${icsEsc(e.t)}`);
    if (e.loc) lines.push(`LOCATION:${icsEsc(e.loc)}`);
    if (e.d) lines.push(`DESCRIPTION:${icsEsc(e.d)}`);
    if (link) lines.push(`URL:${link}`);
    lines.push('END:VEVENT', 'END:VCALENDAR');
    writeFileSync(`data/ics/${k}.ics`, lines.join('\r\n') + '\r\n');
    return { ...e, k };
  });
}

async function build(url, file, name, filter) {
  const today = partsIn(new Date(), TZ).d, lo = addDays(today, -DAYS_BACK), hi = addDays(today, DAYS_AHEAD);
  try {
    if (!url) throw new Error('no URL set');
    const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status);
    let events = expand(parseICS(await r.text()), lo, hi);
    if (filter) events = events.filter(filter);
    events = withIcs(events, name);
    writeFileSync(file, JSON.stringify({ source: 'live', name, generatedAt: new Date().toISOString(), events }));
    console.log(`${name}: ${events.length} events → ${file}`);
  } catch (err) {
    console.error(`${name}: ${err.message} — keeping the last saved copy`);
    if (!existsSync(file)) writeFileSync(file, JSON.stringify({ source: 'snapshot', name, events: [] }));
  }
}
await build(process.env.OFFICE_ICS_URL, 'data/events.json', 'KW Elite Partners III');
await build(process.env.REGION_ICS_URL, 'data/region.json', 'KW South Florida Region', e => !REGION_DENY.test(e.t));

// Clermont Main Street (Squarespace) — downtown events for the "Around Clermont" page
try {
  const r = await fetch('https://www.clermontdowntown.com/events?format=json', { headers: { 'User-Agent': 'Mozilla/5.0 (KW Elite Partners III office app)' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  const events = (j.upcoming || []).map(e => {
    const a = partsIn(new Date(e.startDate), TZ), b = partsIn(new Date(e.endDate), TZ);
    return { date: a.d, s: a.t, e: b.d === a.d ? b.t : null, until: b.d !== a.d ? b.d : undefined, t: clean(e.title), loc: clean(e.location?.addressLine1 || ''), d: clean(e.excerpt || '').slice(0, 300), url: 'https://www.clermontdowntown.com' + e.fullUrl };
  });
  writeFileSync('data/local-live.json', JSON.stringify({ source: 'live', name: 'Clermont Main Street', generatedAt: new Date().toISOString(), events }));
  console.log(`Clermont Main Street: ${events.length} events`);
} catch (err) { console.error('Clermont Main Street: ' + err.message + ' — keeping the last saved copy'); }

// Celebrations: the full birthday / start-date list lives only in the CELEBRATIONS_JSON repo secret.
// The public site gets just today's names — no dates, no years.
try {
  const c = JSON.parse(process.env.CELEBRATIONS_JSON || '{}');
  const today = partsIn(new Date(), TZ).d, md = today.slice(5), yr = +today.slice(0, 4);
  const birthdays = (c.birthdays || []).filter(p => p.date === md).map(p => p.name);
  const anniversaries = (c.anniversaries || []).filter(p => p.start.slice(5) === md && yr - +p.start.slice(0, 4) - (p.adj || 0) >= 1).map(p => p.name);
  writeFileSync('data/today.json', JSON.stringify({ date: today, birthdays, anniversaries }));
  console.log(`Celebrations today: ${birthdays.length} birthdays, ${anniversaries.length} Real-iversaries`);
} catch (err) { console.error('Celebrations: ' + err.message); writeFileSync('data/today.json', JSON.stringify({ birthdays: [], anniversaries: [] })); }

// KW National (events.kw.com) — agent-facing national trainings and conventions; leadership/MCA classes left out
const NATIONAL_DENY = /\bMCA\b|CommandMC|Month End Close|Protect Your Profit|for Leadership|Brokerage Entrepreneur|Behind the Faculty|\bFSO\b|\bOP\b|Operating Principal|Team Leader/i;
const MONTHS = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };
function natDates(s) {
  // "December 8 - 15, 2026" | "January 30 - February 2, 2027" | "January 5, 2027"
  const m = s.replace(/\s+/g, ' ').trim().match(/^([A-Za-z]+) (\d{1,2})(?: ?[-–] ?(?:([A-Za-z]+) )?(\d{1,2}))?, (\d{4})$/);
  if (!m) return null;
  const y = +m[5], m1 = MONTHS[m[1].toLowerCase()], m2 = m[3] ? MONTHS[m[3].toLowerCase()] : m1;
  if (!m1 || !m2) return null;
  const y1 = m2 < m1 ? y - 1 : y;
  const d1 = `${y1}-${pad(m1)}-${pad(+m[2])}`, d2 = m[4] ? `${y}-${pad(m2)}-${pad(+m[4])}` : d1;
  return { date: d1, until: d2 };
}
try {
  const r = await fetch('https://events.kw.com/event', { headers: { 'User-Agent': 'Mozilla/5.0 (KW Elite Partners III office app)' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const html = await r.text();
  const today = partsIn(new Date(), TZ).d, hi = addDays(today, 200);
  const seen = new Set(), events = [];
  for (const chunk of html.split('href="/event/').slice(1)) {
    const slug = chunk.slice(0, chunk.indexOf('"'));
    const t = clean((chunk.match(/<h3[^>]*>([\s\S]*?)<\/h3>/) || [])[1] || '');
    const when = clean((chunk.match(/<p class="text-sm font-semibold[^"]*">([\s\S]*?)<\/p>/) || [])[1] || '');
    const desc = clean(((chunk.match(/<div class="text-md[^"]*">([\s\S]*?)<\/div>/) || [])[1] || '').replace(/<!--[\s\S]*?-->/g, ''));
    const dt = natDates(when);
    if (!t || !dt || seen.has(slug) || NATIONAL_DENY.test(t)) continue;
    if (dt.until < today || dt.date > hi) continue;
    seen.add(slug);
    const o = { date: dt.date, s: null, e: null, t, loc: /reunion|camp/i.test(t) ? '' : 'Virtual', d: (desc + ' https://events.kw.com/event/' + slug).trim() };
    if (dt.until !== dt.date) o.until = dt.until;
    events.push(o);
  }
  writeFileSync('data/national.json', JSON.stringify({ source: 'live', name: 'KW National', generatedAt: new Date().toISOString(), events: withIcs(events, 'KW National') }));
  console.log(`KW National: ${events.length} events`);
} catch (err) { console.error('KW National: ' + err.message + ' — keeping the last saved copy'); if (!existsSync('data/national.json')) writeFileSync('data/national.json', JSON.stringify({ source: 'snapshot', events: [] })); }
