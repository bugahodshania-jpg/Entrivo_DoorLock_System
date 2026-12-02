import { CalendarClock } from 'lucide-react';

// The door's scheduling mode in effect when an access log was recorded.
export const SCHEDULE_MODE_INFO = {
  on: { label: 'On', hint: 'Scheduling was On: entries needed a schedule or an approved override, online and offline.' },
  auto: { label: 'Auto', hint: 'Scheduling was Auto: entries needed a schedule or an approved override; offline with no saved schedules, enrolled fingers could enter.' },
  off: { label: 'Off', hint: 'Scheduling was Off: any active registered user could enter without a schedule.' },
};

export function scheduleModeLabel(mode) {
  return SCHEDULE_MODE_INFO[mode] ? `Scheduling ${SCHEDULE_MODE_INFO[mode].label}` : '';
}

// compact: just On / Auto / Off, for a column already headed Scheduling.
export default function ScheduleModeTag({ mode, compact = false }) {
  const info = SCHEDULE_MODE_INFO[mode];
  if (!info) return null;
  return (
    <span className={`access-log-mode-tag is-${mode}`} title={info.hint}>
      <CalendarClock size={11} aria-hidden="true" />
      {compact ? info.label : `Scheduling ${info.label}`}
    </span>
  );
}
