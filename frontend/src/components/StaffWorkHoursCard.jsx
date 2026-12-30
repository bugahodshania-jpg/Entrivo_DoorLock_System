import { useEffect, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Clock3, DoorOpen, ShieldAlert } from 'lucide-react';
import DateInput from './DateInput';
import { getManilaDateStamp, getManilaDateTimeStamp } from '../utils/dateTime';
import '../styles/user/staffWorkHours.css';

/** ISO weekday (1 = Monday ... 7 = Sunday) of a "YYYY-MM-DD" date. */
export function isoWeekday(dateStr) {
  const day = new Date(`${dateStr}T00:00:00`).getDay();
  return day === 0 ? 7 : day;
}

/** Whether this staff member enters by work hours now: their own, or the staff room hours every day (the door uses the same rule). */
export function hasWorkHours(staffHours) {
  return (staffHours?.workHours || []).some((item) => item.start && item.end);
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
            className={[day.isToday ? 'is-today' : '', day.isPast ? 'is-past' : '', day.work ? 'is-work' : 'is-off'].filter(Boolean).join(' ')}
            aria-current={day.isToday ? 'date' : undefined}
          >
            <span className="staff-week-strip-date">
              {day.weekday.toUpperCase()} <strong>{day.dayNumber}</strong>
            </span>
            <span className="staff-week-strip-hours">
              {day.work ? day.work.label : 'Day off'}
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
 * What a staff member's work hours (set by a Super Admin) and staff room hours
 * let them do now. compact: adds today's hours, for the dashboard. The weekly
 * hours themselves are in StaffWorkHoursTable.
 */
export default function StaffWorkHoursCard({ staffHours, compact = false }) {
  const status = useTodayStatus(staffHours);
  if (!staffHours) return null;
  const days = staffHours.workHours || [];
  const hasHours = hasWorkHours(staffHours);
  const todayIso = isoWeekday(getManilaDateStamp());
  const room = staffHours.roomHours;
  const today = days.find((item) => Number(item.day) === todayIso);
  const intro = staffHours.usesRoomHours
    ? 'You follow the staff room hours, the same every day. The door lets you in during these hours without a schedule. Outside them you need a schedule or an approved override.'
    : hasHours
      ? 'Set by a Super Admin. The door lets you in during these hours without a schedule. On days off and outside these hours you need a schedule or an approved override.'
      : staffHours.workHoursOff
        ? 'Your work hours are turned off. Until a Super Admin turns them on, you need a schedule or an approved override to enter.'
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

      {room?.allowed && !hasHours ? (
        <p className="staff-work-hours-room">
          <DoorOpen size={14} aria-hidden="true" />
          You are allowed in the staff room hours, but they are turned off right now.
        </p>
      ) : null}
    </section>
  );
}

/** "8 hrs", "7 hrs 30 mins" between two HH:MM times. */
function durationLabel(start, end) {
  const toMinutes = (time) => {
    const [hour, minute] = String(time).split(':').map(Number);
    return hour * 60 + minute;
  };
  const total = toMinutes(end) - toMinutes(start);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return [
    hours ? `${hours} hr${hours === 1 ? '' : 's'}` : '',
    minutes ? `${minutes} min${minutes === 1 ? '' : 's'}` : '',
  ].filter(Boolean).join(' ');
}

/** "Dec 29, 2026" */
function dateLabel(dateStr) {
  return new Date(`${dateStr}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * My Work Schedule: the work hours of one week, one row per day. Nothing when
 * none are set. The hours repeat every week and older ones are not kept, so
 * every week shows the hours set now. Approved schedules and overrides of a
 * day are named under its status. schedulesByDate: date => calendar entries,
 * which include other people's (isMine false).
 */
export function StaffWorkHoursTable({ staffHours, schedulesByDate, onRequestOverride }) {
  const status = useTodayStatus(staffHours);
  const [shownMonday, setShownMonday] = useState(''); // '' = the current week
  const [pickedDate, setPickedDate] = useState('');
  if (!hasWorkHours(staffHours)) return null;

  const today = getManilaDateStamp();
  const thisMonday = shiftDate(today, 1 - isoWeekday(today));
  const monday = shownMonday || thisMonday;
  const days = staffHours.workHours.map((item) => ({
    ...item,
    dateStr: shiftDate(monday, Number(item.day) - 1),
    isWorkDay: Boolean(item.start && item.end),
  }));

  function showWeek(nextMonday) {
    setShownMonday(nextMonday === thisMonday ? '' : nextMonday);
    setPickedDate('');
  }

  function pickDate(value) {
    setPickedDate(value);
    // While a year is still being typed it reads as year 2, 20 or 202.
    if (!value) setShownMonday('');
    else if (value >= '2000-01-01') {
      const nextMonday = shiftDate(value, 1 - isoWeekday(value));
      setShownMonday(nextMonday === thisMonday ? '' : nextMonday);
    }
  }

  return (
    <section className="dashboard-recent-card schedules-card staff-hours-table-card" aria-label="Work hours table">
      <div className="dashboard-panel-header">
        <div>
          <span>Work Hours</span>
          <p>
            {monday < thisMonday
              ? 'This shows your current work hours. They may have been different in past weeks.'
              : staffHours.usesRoomHours
                ? 'You follow the staff room hours, the same every day. Set by a Super Admin.'
                : 'Your duty hours repeat every week. Set by a Super Admin.'}
          </p>
        </div>
        <button
          type="button"
          className="dashboard-schedule-button schedules-add-button staff-hours-request"
          onClick={() => onRequestOverride(pickedDate >= today ? pickedDate : today)}
        >
          <ShieldAlert size={16} aria-hidden="true" />
          Request Override
        </button>
      </div>
      <div className="schedules-table-filters staff-hours-filters">
        <div className="staff-hours-week-nav" role="group" aria-label="Choose a week">
          <button type="button" aria-label="Previous week" title="Previous week" onClick={() => showWeek(shiftDate(monday, -7))}>
            <ChevronLeft size={15} aria-hidden="true" />
          </button>
          <strong aria-live="polite">{dateLabel(monday)} – {dateLabel(shiftDate(monday, 6))}</strong>
          <button type="button" aria-label="Next week" title="Next week" onClick={() => showWeek(shiftDate(monday, 7))}>
            <ChevronRight size={15} aria-hidden="true" />
          </button>
        </div>
        {monday !== thisMonday ? (
          <button type="button" className="staff-hours-this-week" onClick={() => showWeek(thisMonday)}>This Week</button>
        ) : null}
        <div className="access-logs-dates staff-hours-go-to">
          <label>
            <span>Go to</span>
            <DateInput value={pickedDate} onChange={(event) => pickDate(event.target.value)} />
          </label>
        </div>
      </div>
      <div className="dashboard-recent-table-wrap">
        <table className="dashboard-recent-table staff-hours-table">
          <thead>
            <tr>
              <th>Day</th>
              <th>Date</th>
              <th>Start</th>
              <th>End</th>
              <th>Total</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {days.map((item) => {
              const isToday = item.dateStr === today;
              const isPicked = item.dateStr === pickedDate;
              // Done = the work hours are over. It does not mean the staff member came in.
              const isDone = item.isWorkDay && (item.dateStr < today || (isToday && status.tone === 'ended'));
              let dayStatus = 'Day off';
              if (item.isWorkDay && isToday) dayStatus = status.text;
              else if (item.isWorkDay) dayStatus = isDone ? 'Done' : 'Work day';
              const extras = (schedulesByDate?.get(item.dateStr) || []).filter((entry) => entry.isMine && entry.timeStart && entry.timeEnd);
              return (
                <tr
                  key={item.day}
                  className={[isToday ? 'is-today' : '', isPicked ? 'is-picked' : ''].filter(Boolean).join(' ') || undefined}
                  aria-current={isToday ? 'date' : undefined}
                >
                  <td><strong>{item.name}</strong>{isToday ? <em>Today</em> : null}</td>
                  <td>{dateLabel(item.dateStr)}</td>
                  <td>{item.isWorkDay ? to12h(item.start) : '—'}</td>
                  <td>{item.isWorkDay ? to12h(item.end) : '—'}</td>
                  <td>{item.isWorkDay ? durationLabel(item.start, item.end) : '—'}</td>
                  <td>
                    <span className={`staff-hours-table-status${item.isWorkDay ? ' is-work' : ''}${isDone ? ' is-done' : ''}`}>
                      {isDone ? <Check size={13} strokeWidth={3} aria-hidden="true" /> : null}
                      {dayStatus}
                    </span>
                    {extras.map((entry) => (
                      <span key={entry.id} className="staff-hours-table-extra">
                        {String(entry.scheduleKind).toLowerCase() === 'override' ? 'Override' : 'Schedule'}{' '}
                        {to12h(entry.timeStart)} – {to12h(entry.timeEnd)}
                      </span>
                    ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
