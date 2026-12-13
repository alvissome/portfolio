import {validDate} from '../../../assets/ibkr-flex-trades.js';

// NYSE Group's published 2026–2028 full-day equity closures. Early closes are trading days.
// https://www.nyse.com/trade/hours-calendars
const closures=new Set([
  '2026-01-01','2026-01-19','2026-02-16','2026-04-03','2026-05-25','2026-06-19','2026-07-03',
  '2026-09-07','2026-11-26','2026-12-25',
  '2027-01-01','2027-01-18','2027-02-15','2027-03-26','2027-05-31','2027-06-18','2027-07-05',
  '2027-09-06','2027-11-25','2027-12-24',
  '2028-01-17','2028-02-21','2028-04-14','2028-05-29','2028-06-19','2028-07-04',
  '2028-09-04','2028-11-23','2028-12-25'
]);

export function scheduledTradeCutoff(reportDate,now=new Date()) {
  const eastern=new Intl.DateTimeFormat('sv-SE',{
    timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'
  }).format(now);
  if (!validDate(reportDate) || reportDate>eastern) throw Error('IBKR report date is unavailable or in the future.');
  const date=new Date(reportDate);
  while ([0,6].includes(date.getUTCDay()) || closures.has(date.toISOString().slice(0,10))) {
    date.setUTCDate(date.getUTCDate()-1);
  }
  // Fail visibly when the published calendar needs updating.
  if (date.getUTCFullYear()<2026 || date.getUTCFullYear()>2028) throw Error('NYSE holiday calendar needs updating.');
  return date.toISOString().slice(0,10);
}
