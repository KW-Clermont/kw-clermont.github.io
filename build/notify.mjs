// Morning phone reminders via OneSignal: today's office events, closures, deadlines due tomorrow, birthdays.
// Runs once a day from .github/workflows/notify.yml after build.mjs refreshes the data.
import { readFileSync } from 'node:fs';
const APP_ID = '617b02f5-cfec-4974-9651-e82ed317d3c7';
const KEY = process.env.ONESIGNAL_REST_KEY;
const SITE = 'https://kw-clermont.github.io/';
const TZ = 'America/New_York';
const read = f => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return {}; } };
const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const addD = (s, n) => { const [y, m, d] = s.split('-').map(Number); const x = new Date(Date.UTC(y, m - 1, d + n)); return x.toISOString().slice(0, 10); };
const tomorrow = addD(today, 1);
const t12 = t => { let [h, m] = t.split(':').map(Number); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return (m ? `${h}:${String(m).padStart(2, '0')}` : `${h}`) + ' ' + ap; };

const events = (read('data/events.json').events || []);
const isDue = e => /^\s*(due|deadline)\s*[:\-–]/i.test(e.t);
const todays = events.filter(e => e.date === today && !isDue(e));
const closed = todays.filter(e => /office clos/i.test(e.t));
const timed = todays.filter(e => e.s && !/office clos/i.test(e.t)).sort((a, b) => a.s.localeCompare(b.s));
const dl = [...(read('data/deadlines.json').deadlines || []).filter(d => d.due === tomorrow).map(d => d.title),
            ...events.filter(e => isDue(e) && e.date === tomorrow).map(e => e.t.replace(/^\s*(due|deadline)\s*[:\-–]\s*/i, ''))];
const bdays = (read('data/today.json').date === today ? read('data/today.json').birthdays : []) || [];

const msgs = [];
if (closed.length || timed.length) {
  const lines = [];
  for (const c of closed) lines.push(/at/i.test(c.t) && c.s ? `Office closes at ${t12(c.s)}` : 'Office closed today');
  for (const e of timed.slice(0, 3)) lines.push(`${t12(e.s)} ${e.t}`);
  if (timed.length > 3) lines.push(`+${timed.length - 3} more`);
  msgs.push({ heading: 'Today at the office', body: lines.join(' · '), url: SITE + '#calendar' });
}
for (const d of dl) msgs.push({ heading: 'Due tomorrow', body: d, url: SITE });
if (bdays.length) msgs.push({ heading: 'Celebrate today 🎂', body: `Happy birthday, ${bdays.join(' & ')}!`, url: SITE });

if (!msgs.length) { console.log('Nothing to send today.'); process.exit(0); }
if (!KEY) { console.log('ONESIGNAL_REST_KEY not set — would send:', msgs); process.exit(0); }
for (const m of msgs) {
  const r = await fetch('https://api.onesignal.com/notifications', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Key ${KEY}` },
    body: JSON.stringify({ app_id: APP_ID, target_channel: 'push', included_segments: ['Total Subscriptions'], headings: { en: m.heading }, contents: { en: m.body }, url: m.url, chrome_web_icon: SITE + 'icon-192.png' })
  });
  console.log(m.heading, '→', r.status, (await r.text()).slice(0, 200));
}
