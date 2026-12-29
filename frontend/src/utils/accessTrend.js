import { getManilaDateStamp } from './dateTime';
import { getWeekStartStamp } from './scheduleCalendar';

export const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const accessRanges = [
  { value: 'all', label: 'All Time' },
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This Week' },
  { value: 'month', label: 'This Month' },
  { value: 'year', label: 'This Year' },
];

// The first and last day of a range, up to today in Manila time.
export function rangeDates(range) {
  const today = getManilaDateStamp();
  if (range === 'all') {
    return { dateFrom: '', dateTo: '' };
  }
  if (range === 'week') {
    // Weeks start on Monday, as elsewhere in the app.
    return { dateFrom: getWeekStartStamp(today), dateTo: today };
  }
  const start = { today, month: `${today.slice(0, 8)}01`, year: `${today.slice(0, 5)}01-01` }[range];
  return { dateFrom: start, dateTo: today };
}

// Turns report rows into chart entries. Their times read like
// "Nov 5, 2026 4:42 PM" and are already Manila time.
export function entriesFromReportRows(rows) {
  return rows.flatMap((row) => {
    const match = String(row.dateTime || '').match(/^([A-Za-z]{3})[a-z]* (\d{1,2}), (\d{4})(?: (\d{1,2}):\d{2} (AM|PM))?/);
    const month = match ? monthNames.findIndex((name) => name.startsWith(match[1])) + 1 : 0;
    if (!month) {
      return [];
    }
    const isGranted = row.result === 'Granted';
    return [{
      day: Number(match[3]) * 10000 + month * 100 + Number(match[2]),
      hour: match[4] ? (Number(match[4]) % 12) + (match[5] === 'PM' ? 12 : 0) : null,
      granted: isGranted ? 1 : 0,
      denied: isGranted ? 0 : 1,
    }];
  });
}
