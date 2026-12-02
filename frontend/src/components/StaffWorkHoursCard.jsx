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

  return (
    <section className={`staff-work-hours${compact ? ' is-compact' : ''}`} aria-labelledby="staff-work-hours-title">
      <header className="staff-work-hours-head">
        <span className="staff-work-hours-icon"><Clock3 size={17} aria-hidden="true" /></span>
        <div>
          <h3 id="staff-work-hours-title">Work Hours</h3>
          <p>
            {hasHours
              ? 'Set by a Super Admin. The door lets you in during these hours without a schedule.'
              : 'No work hours set yet. Until a Super Admin sets them, you need a schedule or an approved override to enter.'}
          </p>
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

      {room?.allowed ? (
        <p className="staff-work-hours-room">
          <DoorOpen size={14} aria-hidden="true" />
          {room.enabled
            ? `You can also enter during the staff room hours (${room.label}) every day.`
            : 'You are allowed in the staff room hours, but they are turned off right now.'}
        </p>
      ) : null}
    </section>
  );
}
