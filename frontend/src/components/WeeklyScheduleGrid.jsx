import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarCheck, Clock, UserRound } from 'lucide-react';
import {
  WEEK_DEFAULT_SCROLL_MINUTES,
  WEEK_SLOT_COUNT,
  WEEK_SLOT_HEIGHT,
  WEEK_SLOT_MINUTES,
  formatMinutesLabel,
  formatScheduleKindLabel,
  formatScheduleStatusLabel,
  getScheduleKind,
  getScheduleTimeLabel,
  getWeekEventTone,
  layoutWeekDayEvents,
} from '../utils/scheduleCalendar';

// "08:30" -> 510 minutes after midnight.
function toMinutes(time) {
  const [hour, minute] = String(time || '').split(':').map(Number);
  return Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : null;
}

/**
 * days[].workHours (optional, staff My Work Schedule): { start: "08:00",
 * end: "17:00", label } shown as a shaded band behind that day's schedules.
 */
export default function WeeklyScheduleGrid({ days, onSelectSchedule }) {
  const scrollRef = useRef(null);
  const [hoveredRange, setHoveredRange] = useState(null);
  const weekKey = days[0]?.dateStr || '';
  const dayLayouts = useMemo(
    () => days.map((day) => {
      const workStart = toMinutes(day.workHours?.start);
      const workEnd = toMinutes(day.workHours?.end);
      return {
        ...day,
        events: layoutWeekDayEvents(day.entries),
        work: workStart !== null && workEnd !== null && workEnd > workStart
          ? { start: workStart, end: workEnd, label: day.workHours.label || '' }
          : null,
      };
    }),
    [days],
  );

  useEffect(() => {
    const container = scrollRef.current;

    if (!container) {
      return;
    }

    const earliestStart = dayLayouts.reduce(
      (earliest, day) => day.events.reduce(
        (dayEarliest, event) => Math.min(dayEarliest, event.start),
        day.work ? Math.min(earliest, day.work.start) : earliest,
      ),
      Number.POSITIVE_INFINITY,
    );
    const targetMinutes = Number.isFinite(earliestStart)
      ? Math.max(0, earliestStart - WEEK_SLOT_MINUTES)
      : WEEK_DEFAULT_SCROLL_MINUTES;

    container.scrollTop = (targetMinutes / WEEK_SLOT_MINUTES) * WEEK_SLOT_HEIGHT;
    // Only re-anchor when the visible week changes, not on every data refresh.
  }, [weekKey]);

  return (
    <div className="schedules-week" ref={scrollRef}>
      <div className="schedules-week-head">
        <div className="schedules-week-corner" aria-hidden="true" />
        {dayLayouts.map((day) => (
          <div key={day.dateStr} className={`schedules-week-day-head${day.isToday ? ' is-today' : ''}`}>
            <span>{day.weekdayLabel}</span>
            <strong>{day.dayNumber}</strong>
          </div>
        ))}
      </div>

      <div className="schedules-week-body" style={{ height: WEEK_SLOT_COUNT * WEEK_SLOT_HEIGHT }}>
        <div className="schedules-week-times" aria-hidden="true">
          {Array.from({ length: WEEK_SLOT_COUNT - 1 }, (_, index) => {
            const minutes = (index + 1) * WEEK_SLOT_MINUTES;
            const isInRange =
              hoveredRange && minutes >= hoveredRange.start && minutes <= hoveredRange.end;

            return (
              <span
                key={minutes}
                className={isInRange ? 'is-highlighted' : undefined}
                style={{ top: (index + 1) * WEEK_SLOT_HEIGHT }}
              >
                {formatMinutesLabel(minutes)}
              </span>
            );
          })}
        </div>

        {hoveredRange ? (
          <div
            className="schedules-week-hover-band"
            aria-hidden="true"
            style={{
              top: (hoveredRange.start / WEEK_SLOT_MINUTES) * WEEK_SLOT_HEIGHT,
              height: ((hoveredRange.end - hoveredRange.start) / WEEK_SLOT_MINUTES) * WEEK_SLOT_HEIGHT,
            }}
          />
        ) : null}

        {dayLayouts.map((day) => (
          <div
            key={day.dateStr}
            className={`schedules-week-column${day.isToday ? ' is-today' : ''}`}
            aria-label={`${day.weekdayLabel} ${day.dayNumber}`}
          >
            {day.work ? (
              <div
                className="schedules-week-work-band"
                style={{
                  top: (day.work.start / WEEK_SLOT_MINUTES) * WEEK_SLOT_HEIGHT,
                  height: ((day.work.end - day.work.start) / WEEK_SLOT_MINUTES) * WEEK_SLOT_HEIGHT,
                }}
                title={`Your work hours: ${day.work.label}`}
                onMouseEnter={() => setHoveredRange({ start: day.work.start, end: day.work.end })}
                onMouseLeave={() => setHoveredRange(null)}
              >
                <span>Work hours</span>
                {day.work.label ? <small>{day.work.label}</small> : null}
              </div>
            ) : null}
            {day.events.map(({ schedule, start, end, lane, lanes }) => {
              const timeLabel = getScheduleTimeLabel(schedule) || `${formatMinutesLabel(start)} - ${formatMinutesLabel(end)}`;

              return (
                <button
                  type="button"
                  key={schedule.id}
                  className={`schedules-week-event ${getWeekEventTone(schedule)}`}
                  style={{
                    top: (start / WEEK_SLOT_MINUTES) * WEEK_SLOT_HEIGHT + 1,
                    height: Math.max(((end - start) / WEEK_SLOT_MINUTES) * WEEK_SLOT_HEIGHT - 2, 24),
                    left: `calc(${(lane * 100) / lanes}% + 3px)`,
                    width: `calc(${100 / lanes}% - 6px)`,
                  }}
                  title={`${schedule.ownerName} • ${timeLabel}`}
                  onClick={() => onSelectSchedule(schedule)}
                  onMouseEnter={() => setHoveredRange({ start, end })}
                  onMouseLeave={() => setHoveredRange(null)}
                  onFocus={() => setHoveredRange({ start, end })}
                  onBlur={() => setHoveredRange(null)}
                >
                  <span className="schedules-week-event-line is-title">
                    <UserRound size={13} aria-hidden="true" />
                    <strong>{schedule.ownerName}</strong>
                  </span>
                  <span className="schedules-week-event-line">
                    <Clock size={13} aria-hidden="true" />
                    {timeLabel}
                  </span>
                  <span className="schedules-week-event-line">
                    <CalendarCheck size={13} aria-hidden="true" />
                    {formatScheduleKindLabel(getScheduleKind(schedule))} - {formatScheduleStatusLabel(schedule.status)}
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
