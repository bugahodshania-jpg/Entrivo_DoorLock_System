import { ArrowDown, ArrowUp, Minus } from 'lucide-react';
import { formatDateInManila, getManilaDateStamp } from '../../utils/dateTime';
import { getWeekStartStamp, shiftDateStamp } from '../../utils/scheduleCalendar';

const dayMs = 24 * 60 * 60 * 1000;
const sparkPoints = 14;
const spark = { width: 84, height: 34, pad: 3 };

const comparedTo = {
  all: 'last week',
  today: 'yesterday',
  week: 'last week',
  month: 'last month',
  year: 'last year',
};

// Manila wall-clock times are compared as if they were UTC, so the browser's
// own time zone never shifts a record to another day.
const stampMs = (stamp) => Date.parse(`${stamp}T00:00:00Z`);
const toStamp = (ms) => new Date(ms).toISOString().slice(0, 10);

function rowMs(day, clock) {
  const match = String(clock || '').match(/(\d{1,2}):(\d{2}) (AM|PM)$/);
  const start = Date.parse(`${day} UTC`);
  if (!match || Number.isNaN(start)) {
    return null;
  }
  const hour = (Number(match[1]) % 12) + (match[3] === 'PM' ? 12 : 0);
  return start + (hour * 60 + Number(match[2])) * 60000;
}

const dateTimeMs = (row) => rowMs(String(row.dateTime).replace(/ \d{1,2}:\d{2} [AP]M$/, ''), row.dateTime);

// When each counted record happened, matching the number on its card.
const cardTimes = {
  activity: (report) => report.accessActivity.rows.map(dateTimeMs),
  late: (report) => report.lateAccess.rows.filter((row) => row.status === 'Late').map((row) => rowMs(row.date, row.actualAccess)),
  extended: (report) => report.extendedAccess.rows.filter((row) => row.status === 'Extended').map((row) => rowMs(row.date, row.actualExit)),
  denied: (report) => report.deniedAccess.rows.map(dateTimeMs),
};

function periodWindow(range) {
  const today = getManilaDateStamp();
  const clock = formatDateInManila(new Date(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const now = Date.parse(`${today}T${clock}:00Z`);
  if (range === 'all') {
    // All time has no earlier period, so compare the last 7 days with the 7 before.
    return { previousStart: now - 14 * dayMs, start: now - 7 * dayMs, now };
  }
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const [previousStart, start] = {
    today: () => [stampMs(shiftDateStamp(today, -1)), stampMs(today)],
    week: () => [stampMs(shiftDateStamp(getWeekStartStamp(today), -7)), stampMs(getWeekStartStamp(today))],
    month: () => [Date.UTC(year, month - 2, 1), Date.UTC(year, month - 1, 1)],
    year: () => [Date.UTC(year - 1, 0, 1), Date.UTC(year, 0, 1)],
  }[range]();
  return { previousStart, start, now };
}

/** The dates of the period before this one, or null when the loaded report already has them. */
export function previousPeriodDates(range) {
  if (range === 'all') {
    return null;
  }
  const { previousStart, start } = periodWindow(range);
  return { dateFrom: toStamp(previousStart), dateTo: toStamp(start - dayMs) };
}

/**
 * Compares a card's count with the period before it. A period still in
 * progress is compared with the same stretch of the last one, so Wednesday's
 * "This Week" is measured against last Monday to Wednesday at the same time.
 */
export function compareCard(card, range, report, previousReport) {
  const { previousStart, start, now } = periodWindow(range);
  const times = [report, previousReport].filter(Boolean).flatMap(cardTimes[card]).filter((time) => time !== null && time >= previousStart);
  const previousEnd = Math.min(previousStart + (now - start), start - 1);
  const current = times.filter((time) => time >= start).length;
  const previous = times.filter((time) => time <= previousEnd && time < start).length;

  const points = Array(sparkPoints).fill(0);
  const step = (now + 1 - previousStart) / sparkPoints;
  times.forEach((time) => {
    points[Math.min(sparkPoints - 1, Math.floor((time - previousStart) / step))] += 1;
  });
  return { current, previous, points, against: comparedTo[range] };
}

export function CardTrend({ comparison, risingIsGood }) {
  const { current, previous, against } = comparison;
  const change = current - previous;
  const percent = previous > 0 ? Math.round((Math.abs(change) / previous) * 100) : null;
  const amount = change === 0 ? 'No change'
    : percent === null ? `+${change}`
      : percent === 0 ? '<1%' : `${percent.toLocaleString('en-US')}%`;
  const tone = change === 0 ? 'is-flat' : (change > 0) === risingIsGood ? 'is-good' : 'is-bad';
  const Icon = change === 0 ? Minus : change > 0 ? ArrowUp : ArrowDown;
  const direction = change === 0 ? '' : change > 0 ? 'Up ' : 'Down ';

  return (
    <small className="reports-card-trend" title={`${current} now, ${previous} at the same point ${against}`}>
      <span className={tone}>
        <Icon size={13} strokeWidth={2.6} aria-hidden="true" />
        <span className="reports-trend-live">{direction}</span>
        {amount}
      </span>
      {' '}vs {against}
    </small>
  );
}

export function CardSparkline({ points }) {
  const max = Math.max(...points);
  if (max === 0) {
    return null;
  }
  const at = points.map((value, index) => [
    spark.pad + (index / (points.length - 1)) * (spark.width - spark.pad * 2),
    spark.height - spark.pad - (value / max) * (spark.height - spark.pad * 2),
  ]);
  // Curve through the midpoints, which never overshoots the values.
  const path = at.slice(1).reduce((line, [x, y], index) => {
    const [fromX, fromY] = at[index];
    return `${line} Q ${fromX} ${fromY} ${(fromX + x) / 2} ${(fromY + y) / 2}`;
  }, `M ${at[0].join(' ')}`);

  return (
    <svg className="reports-card-spark" viewBox={`0 0 ${spark.width} ${spark.height}`} aria-hidden="true">
      <path d={`${path} L ${at.at(-1).join(' ')}`} />
    </svg>
  );
}
