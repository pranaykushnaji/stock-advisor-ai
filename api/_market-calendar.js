// api/_market-calendar.js
// Single source of truth for "is NSE open today?" — used by both crons.
// IST-based, independent of the server's UTC clock. ESM to match the repo.
//
// Weekend-falling 2026 holidays are intentionally omitted from the list below
// (the weekday checks already cover them). Nov 8 Muhurat is a special session;
// treated as closed for automation.

const NSE_HOLIDAYS_2026 = new Set([
  '2026-01-26', // Republic Day
  '2026-03-03', // Holi
  '2026-03-26', // Shri Ram Navami
  '2026-03-31', // Shri Mahavir Jayanti
  '2026-04-03', // Good Friday
  '2026-04-14', // Dr. Baba Saheb Ambedkar Jayanti
  '2026-05-01', // Maharashtra Day
  '2026-05-28', // Bakri Id
  '2026-06-26', // Muharram
  '2026-09-14', // Ganesh Chaturthi
  '2026-10-02', // Mahatma Gandhi Jayanti
  '2026-10-20', // Dussehra
  '2026-11-10', // Diwali-Balipratipada
  '2026-11-24', // Prakash Gurpurb Sri Guru Nanak Dev
  '2026-12-25', // Christmas
]);

// Current IST calendar day + weekday, derived via the same timezone shift the
// rest of the codebase uses (Date.now() + 5.5h) so behavior matches todayIST().
export function nowIST(date = new Date()) {
  const ist = new Date(date.getTime() + 5.5 * 3600 * 1000);
  const ymd = ist.toISOString().slice(0, 10);
  const dow = ist.getUTCDay(); // 0=Sun .. 6=Sat, in IST wall-clock terms
  return { ymd, dow };
}

// Regular capital-market sessions only. The separate October 29 Muhurat
// session is excluded from the normal weekday automation.
// NSE/CMTR/78111, December 22, 2026
// https://nsearchives.nseindia.com/content/circulars/CMTR78111.pdf
const NSE_HOLIDAYS_2027 = new Set([
  '2027-01-26', '2027-03-10', '2027-03-22', '2027-03-26',
  '2027-04-14', '2027-04-15', '2027-04-19', '2027-05-17',
  '2027-06-16', '2027-10-29',
]);

const CALENDARS = new Map([
  ['2026', NSE_HOLIDAYS_2026],
  ['2027', NSE_HOLIDAYS_2027],
]);

// Core guard. Unknown years fail CLOSED: missing a trading day is safer than placing orders on
// an exchange holiday. Add the next official NSE calendar before year-end.
export function marketStatus(date = new Date()) {
  const { ymd, dow } = nowIST(date);
  if (dow === 0) return { open: false, reason: 'weekend:Sunday' };
  if (dow === 6) return { open: false, reason: 'weekend:Saturday' };
  const year = ymd.slice(0, 4);
  const holidays = CALENDARS.get(year);
  if (!holidays) return { open: false, reason: `holiday-table-missing:${year}:failing-closed` };
  if (holidays.has(ymd)) return { open: false, reason: `holiday:${ymd}` };
  return { open: true, reason: 'trading-day' };
}

export function calendarCoverage(date=new Date(),days=45){
  const through=nowIST(new Date(date.getTime()+days*86400000)).ymd;
  return {through,covered:CALENDARS.has(through.slice(0,4))};
}

export function isMarketDay(date = new Date()) {
  return marketStatus(date).open;
}

// Always stop on an unknown calendar. Never silently bridge an uncovered year.
export function previousSession(ymd) {
  const d = new Date(ymd + 'T06:00:00Z');
  if (!Number.isFinite(+d) || nowIST(d).ymd !== ymd) return null;
  for (let i = 0; i < 15; i++) {
    d.setUTCDate(d.getUTCDate() - 1);
    const status = marketStatus(d);
    if (status.open) return nowIST(d).ymd;
    if (status.reason.startsWith('holiday-table-missing')) break;
  }
  return null;
}
