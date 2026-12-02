import { useEffect, useState } from 'react';
import { Clock3, DoorOpen } from 'lucide-react';
import { getManilaDateStamp, getManilaDateTimeStamp } from '../utils/dateTime';
import '../styles/user/staffWorkHours.css';

/** ISO weekday (1 = Monday ... 7 = Sunday) of a "YYYY-MM-DD" date. */
export function isoWeekday(dateStr) {
  const day = new Date(`${dateStr}T00:00:00`).getDay();
  return day === 0 ? 7 : day;
}

/** The staff member's work-hours entry for a date, or null on a day off. */
export function workHoursOn(staffHours, dateStr) {
  const entry = (staffHours?.workHours || []).find((item) => Number(item.day) === isoWeekday(dateStr));
  return entry?.start && entry?.end ? entry : null;
}

function to12h(time) {
  const [hour, minute] = String(time).split(':').map(Number);
  const suffix = hour >= 12 ? 'PM' : 'AM';
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${suffix}`;
}

// Where the staff member is in today's work hours, refreshed every minute.
function useTodayStatus(staffHours) {
  const [now, setNow] = useState(() => getManilaDateTimeStamp());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(getManilaDateTimeStamp()), 60000);
    return () => window.clearInterval(timer);
  }, []);
  const today = workHoursOn(staffHours, getManilaDateStamp());
  if (!today) return { tone: 'off', text: 'Day off today' };
  const time = now.slice(11, 16);
  if (time < today.start) return { tone: 'upcoming', text: `Starts at ${to12h(today.start)}` };
  if (time < today.end) return { tone: 'on', text: `On duty until ${to12h(today.end)}` };
  return { tone: 'ended', text: `Ended at ${to12h(today.end)}` };
}

/** "YYYY-MM-DD" shifted by whole days. */
function shiftDate(dateStr, days) {
  const date = new Date(`${dateStr}T00:00:00`);
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/**
 * Staff dashboard: this week (Monday to Sunday) with each day's work hours
 * and how many approved schedules it has. schedules: My Schedule items
 * (dateValue, status).
 */
export function StaffWeekStrip({ staffHours, schedules = [], href = '/user/my-schedule' }) {
  if (!staffHours) return null;
  const today = getManilaDateStamp();
  // Work hours replace the room hours, so room hours show only without them.
  const hasWorkHours = (staffHours.workHours || []).some((item) => item.start && item.end);
  const monday = shiftDate(today, 1 - isoWeekday(today));
  const counts = new Map();
  schedules.forEach((schedule) => {
    if (String(schedule.status || '').toLowerCase() !== 'approved') return;
    const dateStr = String(schedule.dateValue || schedule.scheduleDate || '').slice(0, 10);
    counts.set(dateStr, (counts.get(dateStr) || 0) + 1);
  });
  const days = Array.from({ length: 7 }, (_, index) => {
    const dateStr = shiftDate(monday, index);
    return {
      dateStr,
      weekday: new Date(`${dateStr}T00:00:00`).toLocaleDateString('en-US', { weekday: 'short' }),
      dayNumber: Number(dateStr.slice(8, 10)),
      work: workHoursOn(staffHours, dateStr),
      room: !hasWorkHours && staffHours.roomHours?.allowed && staffHours.roomHours?.enabled ? staffHours.roomHours.label : '',
      schedules: counts.get(dateStr) || 0,
      isToday: dateStr === today,
      isPast: dateStr < today,
    };
  });

  return (
    <section className="staff-week-strip" aria-labelledby="staff-week-strip-title">
      <header className="staff-week-strip-head">
        <h2 id="staff-week-strip-title">This Week</h2>
        <a className="dashboard-text-link" href={href}>View My Work Schedule</a>
      </header>
      <ol className="staff-week-strip-days">
        {days.map((day) => (
          <li
            key={day.dateStr}
            className={[day.isToday ? 'is-today' : '', day.isPast ? 'is-past' : '', day.work ? 'is-work' : day.room ? 'is-room' : 'is-off'].filter(Boolean).join(' ')}
            aria-current={day.isToday ? 'date' : undefined}
          >
            <span className="staff-week-strip-date">
              {day.weekday.toUpperCase()} <strong>{day.dayNumber}</strong>
            </span>
            <span className="staff-week-strip-hours">
              {day.work ? day.work.label : day.room ? <>Room hours<br />{day.room}</> : 'Day off'}
            </span>
            <span className="staff-week-strip-meta">
              {day.schedules ? `${day.schedules} schedule${day.schedules === 1 ? '' : 's'}` : ''}
              {day.isToday ? <em>Today</em> : null}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * A staff member's weekly work hours (set by a Super Admin) and their staff
 * room hours access. compact: today's hours only, for the dashboard.
 */
export default function StaffWorkHoursCard({ staffHours, compact = false }) {
  const status = useTodayStatus(staffHours);
  if (!staffHours) return null;
  const days = staffHours.workHours || [];
  const hasHours = days.some((item) => item.start && item.end);
  const todayIso = isoWeekday(getManilaDateStamp());
  const room = staffHours.roomHours;
  const today = days.find((item) => Number(item.day) === todayIso);
  // Allowed in the shared staff room hours, and they are switched on.
  const roomOpen = Boolean(room?.allowed && room?.enabled);
  const intro = hasHours
    ? 'Set by a Super Admin. The door lets you in during these hours without a schedule. On days off and outside these hours you need a schedule or an approved override.'
    : roomOpen
      ? `No personal work hours set yet. You can still enter every day during the staff room hours (${room.label}) without a schedule. Outside them you need a schedule or an approved override.`
      : 'No work hours set yet. Until a Super Admin sets them, you need a schedule or an approved override to enter.';

  return (
    <section className={`staff-work-hours${compact ? ' is-compact' : ''}`} aria-labelledby="staff-work-hours-title">
      <header className="staff-work-hours-head">
        <span className="staff-work-hours-icon"><Clock3 size={17} aria-hidden="true" /></span>
        <div>
          <h3 id="staff-work-hours-title">Work Hours</h3>
          <p>{intro}</p>
        </div>
        {hasHours ? <span className={`staff-work-hours-status is-${status.tone}`}>{status.text}</span> : null}
      </header>

      {hasHours && compact ? (
        <p className="staff-work-hours-today">
          <strong>Today</strong>
          <span>{today?.label || 'Day off'}</span>
          {staffHours.workHoursSummary ? <small>{staffHours.workHoursSummary}</small> : null}
        </p>
      ) : null}

      {hasHours && !compact ? (
        <ul className="staff-work-hours-week">
          {days.map((item) => (
            <li
              key={item.day}
              className={`${Number(item.day) === todayIso ? 'is-today' : ''}${item.start ? '' : ' is-off'}`.trim() || undefined}
            >
              <span>{item.name.slice(0, 3)}</span>
              <strong>{item.label || 'Day off'}</strong>
              {Number(item.day) === todayIso ? <em>Today</em> : null}
            </li>
          ))}
        </ul>
      ) : null}

      {room?.allowed && !hasHours && !roomOpen ? (
        <p className="staff-work-hours-room">
          <DoorOpen size={14} aria-hidden="true" />
          You are allowed in the staff room hours, but they are turned off right now.
        </p>
      ) : null}
    </section>
  );
}
