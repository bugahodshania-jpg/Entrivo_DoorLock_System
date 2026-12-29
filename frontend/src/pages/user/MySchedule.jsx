import { useEffect, useMemo, useState } from 'react';
import {
  CalendarDays,
  CalendarRange,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  Eye,
  Maximize2,
  Minimize2,
  Search,
  ShieldAlert,
  X,
  Info,
} from 'lucide-react';
import axiosClient from '../../api/axiosClient';
import ExportFormatModal from '../../components/ExportFormatModal';
import RowActionMenu from '../../components/RowActionMenu';
import WeeklyScheduleGrid from '../../components/WeeklyScheduleGrid';
import { useActionConfirm } from '../../components/ActionConfirm';
import ErrorNoticeModal from '../../components/ErrorNoticeModal';
import { formatDateInManila, getManilaDateStamp } from '../../utils/dateTime';
import { buildTablePdf, downloadFile } from '../../utils/exportFiles';
import { isScheduleOverridden } from '../../utils/overrideSchedule';
import { searchRows } from '../../utils/tableSearch';
import ScheduleKindBadges from '../../components/ScheduleKindBadges';
import { openPage } from '../../hooks/usePageNavigation';
import ScheduleFilter from '../../components/ScheduleFilter';
import StaffWorkHoursCard, { StaffWorkHoursTable, hasWorkHours, workHoursOn } from '../../components/StaffWorkHoursCard';
import ScheduleDayTable, { ScheduleDayRow } from '../../components/ScheduleDayTable';
import {
  buildCalendarPdf,
  buildScheduleCsv,
  buildWeeklyPdf,
  compareSchedulesChronologically,
  formatScheduleKindLabel,
  formatScheduleStatusLabel,
  getScheduleKind,
  getScheduleDateParts,
  getScheduleTimeLabel,
  getScheduleTimeParts,
  getWeekStartStamp,
  parseDateStamp,
  shiftDateStamp,
  toDateStamp,
} from '../../utils/scheduleCalendar';
import '../../styles/superAdmin/dashboard.css';
import '../../styles/superAdmin/schedules.css';
import '../../styles/superAdmin/accessLogs.css';
import '../../styles/superAdmin/users.css';
import '../../styles/superAdmin/rfid.css';
import '../../styles/user/userPortal.css';
import DateInput from '../../components/DateInput';
import { getScheduleReminder } from '../../utils/scheduleReminder';

const monthNames = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const dayHeaders = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const statusFilterOptions = [
  { value: 'all', label: 'All statuses' },
  { value: 'approved', label: 'Approved' },
  { value: 'pending', label: 'Pending' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'expired', label: 'Expired' },
];

const kindFilterOptions = [
  { value: 'all', label: 'All types' },
  { value: 'regular', label: 'Regular' },
  { value: 'override', label: 'Override' },
];

const viewFilterOptions = [
  { value: 'today', label: "Today's Schedule" },
  { value: 'all', label: 'All Schedule' },
];

const emptyOverrideForm = {
  scheduleDate: '',
  timeStart: '08:00',
  timeEnd: '17:00',
  reason: '',
};

function formatScheduleDate(dateValue) {
  if (!dateValue) {
    return '—';
  }

  return formatDateInManila(dateValue, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function getCalendarCellClass(cell) {
  if (!cell) {
    return 'schedules-calendar-cell schedules-calendar-empty';
  }

  const tone = cell.hasSchedule
    ? cell.isToday
      ? ' schedules-calendar-green'
      : cell.isPast
        ? ' schedules-calendar-past'
        : ' schedules-calendar-has'
    : '';

  return `schedules-calendar-cell${cell.isToday ? ' is-today' : ''}${tone}`;
}

const TABLE_PDF_COLUMNS = [
  { label: 'Date', width: 220 },
  { label: 'Time', width: 200 },
  { label: 'Type', width: 120 },
  { label: 'Status', width: 120 },
  { label: 'Grace', width: 125 },
];

function formatScheduleTypeLabel(type) {
  const value = String(type || '').trim().toLowerCase();

  if (!value) {
    return '—';
  }

  if (value === 'single') {
    return 'One-time';
  }

  if (value === 'recurring') {
    return 'Recurring';
  }

  return value.charAt(0).toUpperCase() + value.slice(1);
}

function getScheduleViewWindow(schedule) {
  return {
    dateLabel:
      schedule.dateLabel ||
      formatScheduleDate(schedule.dateValue || schedule.scheduleDate || schedule.startDate),
    timeLabel: schedule.time || '—',
  };
}

function getSelfName(user) {
  return (
    [user?.first_name, user?.middle_name, user?.last_name, user?.extension_name]
      .filter(Boolean)
      .join(' ')
      .trim() ||
    user?.username ||
    'You'
  );
}

function toCalendarEntry(schedule, dateKey, selfName) {
  return {
    ...schedule,
    scheduleDate: dateKey,
    scheduleKind: getScheduleKind(schedule),
    window: schedule.time || '',
    ownerName: schedule.isMine ? selfName : schedule.ownerName || 'Other user',
  };
}

function UserCalendarEvent({ schedule }) {
  const ownerLabel = schedule.isMine
    ? 'You'
    : schedule.ownerName || 'Other user';

  return (
    <div
      className={`schedules-calendar-event${schedule.isMine ? ' is-mine' : ' is-other'}`}
    >
      <strong>{ownerLabel}</strong>
      <span className="schedules-calendar-event-meta">{schedule.time || 'No time set'}</span>
      <ScheduleKindBadges schedule={schedule} />
    </div>
  );
}

export default function MySchedule({ user }) {
  const confirmAction = useActionConfirm();
  const todayStr = getManilaDateStamp();
  const [schedules, setSchedules] = useState([]);
  const [calendarSchedules, setCalendarSchedules] = useState([]);
  // Staff only: their weekly work hours and room hours access (null for faculty).
  const [staffHours, setStaffHours] = useState(null);
  const isStaff = user?.role === 'staff';
  const scheduleTitle = isStaff ? 'Assigned Schedules' : 'My Schedule';
  const [isLoading, setIsLoading] = useState(true);
  // Staff with work hours enter by them, so their page lists those hours. Without them they need a schedule or an
  // override, so it lists the assigned schedules instead.
  const showsWorkHours = isStaff && hasWorkHours(staffHours);
  // Not known yet: neither table, so the page does not switch while it loads.
  const isStaffLoading = isStaff && isLoading && !staffHours;
  const showsSchedules = !showsWorkHours && !isStaffLoading;
  const [errorMessage, setErrorMessage] = useState('');
  const [viewFilter, setViewFilter] = useState('today');
  const [statusFilter, setStatusFilter] = useState('all');
  const [kindFilter, setKindFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [calOffset, setCalOffset] = useState(0);
  const [isCalendarExpanded, setIsCalendarExpanded] = useState(false);
  const [focusedCalendarDate, setFocusedCalendarDate] = useState('');
  const [openMoreDate, setOpenMoreDate] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [isOverrideModalOpen, setIsOverrideModalOpen] = useState(false);
  const [overrideForm, setOverrideForm] = useState(emptyOverrideForm);
  const [overrideError, setOverrideError] = useState('');
  const [isOverrideSubmitting, setIsOverrideSubmitting] = useState(false);
  const [viewSchedule, setViewSchedule] = useState(null);
  const [calendarView, setCalendarView] = useState('month');
  const [weekStartDate, setWeekStartDate] = useState('');
  const [exportTarget, setExportTarget] = useState(null);
  const isWeekView = isCalendarExpanded && calendarView === 'week';
  const selfName = getSelfName(user);
  const rowsPerPage = 7;

  useEffect(() => {
    if (!user?.id) {
      return undefined;
    }

    let isActive = true;
    let requestVersion = 0;

    async function loadSchedules() {
      const version = ++requestVersion;
      try {
        const response = await axiosClient.get('/api/user_portal.php', {
          params: { action: 'schedules', user_id: user.id },
          timeout: 10000,
        });

        if (!isActive || version !== requestVersion) {
          return;
        }

        setSchedules(response.data.schedules || []);
        setCalendarSchedules(response.data.calendarSchedules || []);
        setStaffHours(response.data.staffHours || null);
        setErrorMessage('');
      } catch {
        if (isActive && version === requestVersion) {
          setSchedules([]);
          setCalendarSchedules([]);
          setErrorMessage('Unable to load schedules right now.');
        }
      } finally {
        if (isActive && version === requestVersion) {
          setIsLoading(false);
        }
      }
    }

    loadSchedules();
    window.addEventListener('entrivo:override-notifications', loadSchedules);

    return () => {
      isActive = false;
      window.removeEventListener('entrivo:override-notifications', loadSchedules);
    };
  }, [user?.id]);

  useEffect(() => {
    setCurrentPage(1);
  }, [viewFilter, kindFilter, statusFilter, dateFrom, dateTo, searchQuery]);

  useEffect(() => {
    if (!viewSchedule) {
      return undefined;
    }

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setViewSchedule(null);
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [viewSchedule]);

  // Searches the values shown in the table.
  const searchedSchedules = useMemo(
    () => searchRows(schedules, searchQuery, (schedule) => {
      const dateParts = getScheduleDateParts(schedule);
      const timeParts = getScheduleTimeParts(schedule);

      return [
        schedule.id,
        selfName,
        user?.employee_id,
        dateParts.date || schedule.dateLabel || formatScheduleDate(schedule.dateValue),
        dateParts.weekday,
        timeParts.start,
        timeParts.end,
        schedule.time,
        formatScheduleKindLabel(getScheduleKind(schedule)),
        isScheduleOverridden(schedule) ? 'Overridden' : '',
        formatScheduleStatusLabel(schedule.status),
        schedule.createdDateLabel,
        schedule.createdTimeLabel,
      ];
    }),
    [schedules, searchQuery, selfName, user?.employee_id],
  );
  // The table rows, and for each filter how many rows every choice in it would show.
  const { filteredSchedules, viewFilterCounts, kindFilterCounts, statusFilterCounts } = useMemo(() => {
    const inDates = searchedSchedules.filter((schedule) => {
      const dateValue = schedule.dateValue || '';
      return !dateValue || ((!dateFrom || dateValue >= dateFrom) && (!dateTo || dateValue <= dateTo));
    });
    const pick = (view, kind, status) => inDates.filter((schedule) => (
      (view === 'all' || schedule.dateValue === todayStr) &&
      (kind === 'all' || getScheduleKind(schedule) === kind) &&
      (status === 'all' || String(schedule.status || '').toLowerCase() === status)
    ));
    const count = (options, pickFor) => Object.fromEntries(
      options.map(({ value }) => [value, pickFor(value).length]),
    );

    return {
      filteredSchedules: pick(viewFilter, kindFilter, statusFilter).sort(compareSchedulesChronologically),
      viewFilterCounts: count(viewFilterOptions, (view) => pick(view, kindFilter, statusFilter)),
      kindFilterCounts: count(kindFilterOptions, (kind) => pick(viewFilter, kind, statusFilter)),
      statusFilterCounts: count(statusFilterOptions, (status) => pick(viewFilter, kindFilter, status)),
    };
  }, [dateFrom, dateTo, kindFilter, searchedSchedules, statusFilter, todayStr, viewFilter]);

  const activeViewFilterConfig =
    viewFilterOptions.find((option) => option.value === viewFilter) || viewFilterOptions[0];
  const activeKindFilterConfig =
    kindFilterOptions.find((option) => option.value === kindFilter) || kindFilterOptions[0];
  const activeStatusFilterConfig =
    statusFilterOptions.find((option) => option.value === statusFilter) || statusFilterOptions[0];

  const schedulesByDate = useMemo(() => {
    const grouped = new Map();
    const seenIds = new Set();

    const pushEntry = (schedule) => {
      const dateKey = String(schedule.dateValue || schedule.scheduleDate || '').slice(0, 10);
      const status = String(schedule.status || '').toLowerCase();

      if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
        return;
      }

      if (status !== 'approved') {
        return;
      }

      const entryId = schedule.id ?? `${dateKey}-${schedule.timeStart || schedule.time}-${schedule.userId || 'self'}`;
      if (seenIds.has(entryId)) {
        return;
      }
      seenIds.add(entryId);

      const entries = grouped.get(dateKey) || [];
      entries.push(toCalendarEntry(schedule, dateKey, selfName));
      grouped.set(dateKey, entries);
    };

    // Shared occupancy calendar (all faculty approved schedules).
    calendarSchedules.forEach(pushEntry);

    // Always include this faculty member's own schedules so the calendar never goes blank
    // if the shared payload is missing or filtered out.
    schedules.forEach((schedule) => {
      pushEntry({
        ...schedule,
        userId: user?.id,
        isMine: true,
      });
    });

    grouped.forEach((entries) => {
      entries.sort((left, right) => {
        const timeCompare = String(left.timeStart || left.time || '').localeCompare(
          String(right.timeStart || right.time || ''),
        );

        if (timeCompare !== 0) {
          return timeCompare;
        }

        if (Boolean(left.isMine) === Boolean(right.isMine)) {
          return String(left.ownerName || '').localeCompare(String(right.ownerName || ''));
        }

        return left.isMine ? -1 : 1;
      });
    });

    return grouped;
  }, [calendarSchedules, schedules, selfName, user?.id]);

  const calYear = useMemo(() => {
    const date = new Date(`${todayStr}T00:00:00`);
    date.setMonth(date.getMonth() + calOffset);
    return date.getFullYear();
  }, [calOffset, todayStr]);

  const calMonth = useMemo(() => {
    const date = new Date(`${todayStr}T00:00:00`);
    date.setMonth(date.getMonth() + calOffset);
    return date.getMonth();
  }, [calOffset, todayStr]);

  const calendarGrid = useMemo(() => {
    const firstDay = new Date(calYear, calMonth, 1).getDay();
    const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
    const cells = [];
    const startOffset = firstDay === 0 ? 6 : firstDay - 1;

    for (let index = 0; index < startOffset; index += 1) {
      cells.push(null);
    }

    for (let day = 1; day <= daysInMonth; day += 1) {
      const dateStr = `${calYear}-${String(calMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const entries = schedulesByDate.get(dateStr) || [];
      cells.push({
        day,
        dateStr,
        isToday: dateStr === todayStr,
        isPast: dateStr < todayStr,
        hasSchedule: entries.length > 0,
        entries,
      });
    }

    return cells;
  }, [calMonth, calYear, schedulesByDate, todayStr]);

  const focusedCell = useMemo(
    () => calendarGrid.find((cell) => cell?.dateStr === focusedCalendarDate) || null,
    [calendarGrid, focusedCalendarDate],
  );

  const weekDays = useMemo(() => {
    if (!weekStartDate) {
      return [];
    }

    return dayHeaders.map((label, index) => {
      const dateStr = shiftDateStamp(weekStartDate, index);

      return {
        dateStr,
        weekdayLabel: label.toUpperCase(),
        dayNumber: Number(dateStr.slice(8, 10)),
        isToday: dateStr === todayStr,
        entries: (schedulesByDate.get(dateStr) || []).map((schedule) =>
          schedule.isMine ? { ...schedule, ownerName: 'You' } : schedule,
        ),
        // Staff: that day's work hours, drawn as a band behind the schedules.
        workHours: isStaff ? workHoursOn(staffHours, dateStr) : null,
      };
    });
  }, [weekStartDate, schedulesByDate, todayStr, isStaff, staffHours]);

  const weekRangeLabel = useMemo(() => {
    if (weekDays.length === 0) {
      return '';
    }

    const first = parseDateStamp(weekDays[0].dateStr);
    const last = parseDateStamp(weekDays[weekDays.length - 1].dateStr);
    const shortMonth = (date) => monthNames[date.getMonth()].slice(0, 3);
    const firstLabel = `${shortMonth(first)} ${first.getDate()}${first.getFullYear() !== last.getFullYear() ? `, ${first.getFullYear()}` : ''}`;

    return `${firstLabel} - ${shortMonth(last)} ${last.getDate()}, ${last.getFullYear()}`;
  }, [weekDays]);

  const tableFilterSummary = [
    activeViewFilterConfig.label,
    activeKindFilterConfig.label,
    activeStatusFilterConfig.label,
    dateFrom || dateTo ? `${dateFrom || 'Any'} to ${dateTo || 'Any'}` : '',
    searchQuery.trim() ? `Search: ${searchQuery.trim()}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const totalPages = Math.max(1, Math.ceil(filteredSchedules.length / rowsPerPage));
  const pageRows = filteredSchedules.slice((currentPage - 1) * rowsPerPage, currentPage * rowsPerPage);

  function openOverrideModal(preferredDate = '') {
    const scheduleDate =
      preferredDate && /^\d{4}-\d{2}-\d{2}$/.test(preferredDate) ? preferredDate : todayStr;

    setOverrideForm({
      ...emptyOverrideForm,
      scheduleDate,
    });
    setOverrideError('');
    setIsOverrideModalOpen(true);
  }

  function closeOverrideModal() {
    if (isOverrideSubmitting) {
      return;
    }

    setIsOverrideModalOpen(false);
    setOverrideError('');
  }

  function handleView(schedule) {
    setViewSchedule(schedule);
  }

  function closeViewModal() {
    setViewSchedule(null);
  }

  function updateOverrideField(field, value) {
    setOverrideForm((current) => ({
      ...current,
      [field]: value,
    }));
  }

  async function handleOverrideSubmit(event) {
    event.preventDefault();

    if (!user?.id || isOverrideSubmitting) {
      return;
    }

    const scheduleDate = String(overrideForm.scheduleDate || '').trim();
    const timeStart = String(overrideForm.timeStart || '').trim();
    const timeEnd = String(overrideForm.timeEnd || '').trim();
    const reason = String(overrideForm.reason || '').trim();

    if (!scheduleDate) {
      setOverrideError('Schedule date is required.');
      return;
    }

    if (!timeStart || !timeEnd) {
      setOverrideError('Time start and time end are required.');
      return;
    }

    if (timeEnd <= timeStart) {
      setOverrideError('Time end must be after time start.');
      return;
    }

    if (!reason) {
      setOverrideError('A reason is required for the override request.');
      return;
    }

    const confirmed = await confirmAction({
      title: 'Submit override request',
      message: 'Submit this override request for review? You will be taken to My Override Requests, where you can follow it.',
    });

    if (!confirmed) {
      return;
    }

    setIsOverrideSubmitting(true);
    setOverrideError('');

    try {
      await axiosClient.post('/api/user_portal.php', {
        action: 'request_override',
        user_id: user.id,
        scheduleDate,
        timeStart,
        timeEnd,
        reason,
      });

      setIsOverrideModalOpen(false);
      setOverrideForm(emptyOverrideForm);
      // The request is followed there until it is approved, so show it right away.
      openPage('/user/request-override?sent=1');
    } catch (error) {
      setOverrideError(
        error.response?.data?.message || 'Unable to submit the override request right now.',
      );
    } finally {
      setIsOverrideSubmitting(false);
    }
  }

  function shiftFocusedDate(dayDelta) {
    if (!focusedCalendarDate) {
      return;
    }

    const [year, month, day] = focusedCalendarDate.split('-').map(Number);
    const nextDate = new Date(year, month - 1, day + dayDelta);
    const dateStr = `${nextDate.getFullYear()}-${String(nextDate.getMonth() + 1).padStart(2, '0')}-${String(nextDate.getDate()).padStart(2, '0')}`;
    const monthDelta = (nextDate.getFullYear() - calYear) * 12 + (nextDate.getMonth() - calMonth);

    if (monthDelta !== 0) {
      setCalOffset((current) => current + monthDelta);
    }

    setOpenMoreDate('');
    setFocusedCalendarDate(dateStr);
  }

  function openWeeklyView() {
    const [todayYear, todayMonth] = todayStr.split('-').map(Number);
    const isViewingCurrentMonth = calYear === todayYear && calMonth === todayMonth - 1;
    const anchorDate = isViewingCurrentMonth ? todayStr : toDateStamp(new Date(calYear, calMonth, 1));

    setWeekStartDate(getWeekStartStamp(anchorDate));
    setFocusedCalendarDate('');
    setOpenMoreDate('');
    setCalendarView('week');
  }

  function openMonthlyView() {
    if (weekStartDate) {
      const middleOfWeek = parseDateStamp(shiftDateStamp(weekStartDate, 3));
      const [todayYear, todayMonth] = todayStr.split('-').map(Number);
      setCalOffset((middleOfWeek.getFullYear() - todayYear) * 12 + (middleOfWeek.getMonth() - (todayMonth - 1)));
    }

    setCalendarView('month');
  }

  function getTableExportFileName(extension) {
    const parts = ['my-schedules', viewFilter];

    if (kindFilter !== 'all') {
      parts.push(kindFilter);
    }

    if (statusFilter !== 'all') {
      parts.push(statusFilter);
    }

    parts.push(todayStr);
    return `${parts.join('-')}.${extension}`;
  }

  function exportTableCsv() {
    const headers = ['Date', 'Time', 'Type', 'Status', 'Grace (min)', 'Schedule ID'];
    const rows = filteredSchedules.map((schedule) => [
      schedule.dateValue,
      schedule.time,
      formatScheduleKindLabel(getScheduleKind(schedule)),
      formatScheduleStatusLabel(schedule.status),
      schedule.gracePeriodMinutes,
      schedule.id,
    ]);
    const csvContent = [headers, ...rows]
      .map((row) => row.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');

    downloadFile(csvContent, 'text/csv;charset=utf-8;', getTableExportFileName('csv'));
  }

  function exportTablePdf() {
    const rows = filteredSchedules.map((schedule) => [
      schedule.dateLabel || formatScheduleDate(schedule.dateValue),
      schedule.time || '—',
      formatScheduleKindLabel(getScheduleKind(schedule)),
      formatScheduleStatusLabel(schedule.status),
      Number.isFinite(Number(schedule.gracePeriodMinutes)) ? `${schedule.gracePeriodMinutes} min` : '—',
    ]);
    const pdf = buildTablePdf({
      title: `${isStaff ? scheduleTitle : 'My Schedules'}: ${selfName}`,
      note: `Filters: ${tableFilterSummary} | ${rows.length} schedule${rows.length === 1 ? '' : 's'}`,
      columns: TABLE_PDF_COLUMNS,
      rows,
      emphasizeColumn: 0,
      emptyMessage: 'No schedules match the selected filters.',
    });

    downloadFile(pdf, 'application/pdf', getTableExportFileName('pdf'));
  }

  function getExportableSchedules(isInRange) {
    const entries = [];

    schedulesByDate.forEach((dayEntries, dateStr) => {
      if (isInRange(dateStr)) {
        entries.push(...dayEntries);
      }
    });

    return entries.sort(compareSchedulesChronologically);
  }

  function isInDisplayedMonth(dateStr) {
    const [year, month] = dateStr.split('-').map(Number);
    return year === calYear && month === calMonth + 1;
  }

  function isInDisplayedWeek(dateStr) {
    return weekDays.length > 0 && dateStr >= weekDays[0].dateStr && dateStr <= weekDays[weekDays.length - 1].dateStr;
  }

  function getWeekFileStamp() {
    return weekDays.length > 0 ? `${weekDays[0].dateStr}-to-${weekDays[weekDays.length - 1].dateStr}` : 'week';
  }

  function exportMonthlyCsv() {
    downloadFile(
      buildScheduleCsv(getExportableSchedules(isInDisplayedMonth)),
      'text/csv;charset=utf-8;',
      `my-monthly-schedule-${monthNames[calMonth]}-${calYear}.csv`,
    );
  }

  function exportWeeklyCsv() {
    downloadFile(
      buildScheduleCsv(getExportableSchedules(isInDisplayedWeek)),
      'text/csv;charset=utf-8;',
      `my-weekly-schedule-${getWeekFileStamp()}.csv`,
    );
  }

  function exportWeeklyPdf() {
    const weekSchedules = getExportableSchedules(isInDisplayedWeek);
    const pdf = buildWeeklyPdf({
      title: `Weekly Schedule: ${weekRangeLabel}`,
      note: 'Approved regular and override schedules, including room use by other users.',
      days: weekDays.map((day) => ({
        ...day,
        entries: weekSchedules.filter((schedule) => schedule.scheduleDate === day.dateStr),
      })),
    });

    downloadFile(pdf, 'application/pdf', `my-weekly-schedule-${getWeekFileStamp()}.pdf`);
  }

  function exportMonthlyPdf() {
    const cells = calendarGrid.map((cell) => {
      if (!cell) {
        return null;
      }

      return {
        day: cell.day,
        tone: cell.entries.length === 0 ? '' : cell.isToday ? 'today' : cell.isPast ? 'past' : 'upcoming',
        events: cell.entries.map((schedule) => [
          { text: schedule.ownerName, size: 8, color: ['0.25', '0.29', '0.33'] },
          { text: getScheduleTimeLabel(schedule), size: 7, color: ['0.36', '0.40', '0.45'] },
          {
            text: `${formatScheduleKindLabel(getScheduleKind(schedule))} - ${formatScheduleStatusLabel(schedule.status)}`,
            size: 7,
            color: ['0.36', '0.40', '0.45'],
          },
        ].filter((line) => line.text)),
      };
    });
    const pdf = buildCalendarPdf({
      title: `${monthNames[calMonth]} ${calYear}`,
      note: 'Approved regular and override schedules, including room use by other users.',
      dayHeaders,
      cells,
    });

    downloadFile(pdf, 'application/pdf', `my-monthly-schedule-${monthNames[calMonth]}-${calYear}.pdf`);
  }

  function handleExportFormat(format) {
    if (exportTarget === 'table') {
      if (format === 'csv') {
        exportTableCsv();
      } else {
        exportTablePdf();
      }
    } else if (isWeekView) {
      if (format === 'csv') {
        exportWeeklyCsv();
      } else {
        exportWeeklyPdf();
      }
    } else if (format === 'csv') {
      exportMonthlyCsv();
    } else {
      exportMonthlyPdf();
    }

    setExportTarget(null);
  }

  return (
    <main className="admin-dashboard schedules-page user-portal-page my-schedule-page" aria-label="My schedule">
      <div className={`schedules-layout${isCalendarExpanded ? ' is-calendar-expanded' : ''}${showsWorkHours ? ' is-work-hours' : ''}`}>
        {isCalendarExpanded || !showsSchedules ? null : (
          <div className="schedules-header-actions schedules-page-actions">
            <ScheduleFilter
              id="my-schedule-view-filter-menu"
              label="Schedule view filter"
              options={viewFilterOptions}
              value={viewFilter}
              counts={viewFilterCounts}
              onSelect={setViewFilter}
            />
            <button type="button" className="dashboard-export-button" onClick={() => setExportTarget('table')}>
              <Download size={15} aria-hidden="true" />
              Export
            </button>
            <button
              type="button"
              className="dashboard-schedule-button schedules-add-button"
              onClick={() => openOverrideModal(focusedCalendarDate || todayStr)}
            >
              <ShieldAlert size={16} aria-hidden="true" />
              Request Override
            </button>
          </div>
        )}
        {isStaff && !isCalendarExpanded ? <StaffWorkHoursCard staffHours={staffHours} /> : null}
        {isStaffLoading ? (
          <section className="dashboard-recent-card schedules-card" aria-busy="true">
            <p className="dashboard-recent-empty">Loading your schedule…</p>
          </section>
        ) : null}
        {showsSchedules ? (
          <section className="dashboard-recent-card schedules-card">
            <div className="dashboard-panel-header">
              <div>
                <span>{scheduleTitle}</span>
                <p>
                  {isStaff
                    ? 'Your regular and override schedules. Request an override for temporary access.'
                    : 'Your assigned schedules. Request an override for temporary access.'}
                </p>
              </div>
              <label className="access-logs-search" aria-label="Search my schedules">
                <Search size={14} aria-hidden="true" />
                <input
                  type="search"
                  placeholder="Search schedules..."
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                />
              </label>
            </div>

            <div className="schedules-table-filters user-schedule-filters">
              <ScheduleFilter
                id="my-schedule-kind-filter-menu"
                label="Schedule type filter"
                options={kindFilterOptions}
                value={kindFilter}
                counts={kindFilterCounts}
                className="schedules-status-filter"
                onSelect={setKindFilter}
              />
              <ScheduleFilter
                id="my-schedule-status-filter-menu"
                label="Schedule status filter"
                options={statusFilterOptions}
                value={statusFilter}
                counts={statusFilterCounts}
                className="schedules-status-filter"
                onSelect={setStatusFilter}
              />

              <div className="access-logs-dates user-schedule-dates">
                <label>
                  <span>From</span>
                  <DateInput
                    value={dateFrom}
                    onChange={(event) => setDateFrom(event.target.value)}
                  />
                </label>
                <span className="access-logs-dates-divider" aria-hidden="true" />
                <label>
                  <span>To</span>
                  <DateInput
                    value={dateTo}
                    onChange={(event) => setDateTo(event.target.value)}
                  />
                </label>
                {dateFrom || dateTo ? (
                  <button
                    type="button"
                    className="access-logs-clear"
                    onClick={() => {
                      setDateFrom('');
                      setDateTo('');
                    }}
                  >
                    Clear
                  </button>
                ) : null}
              </div>
            </div>

            <div className="dashboard-recent-table-wrap schedules-table-wrap">
              <table className="dashboard-recent-table schedules-table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>User</th>
                    <th>Date</th>
                    <th>Time</th>
                    <th>Type</th>
                    <th>Status</th>
                    <th>Created</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {isLoading ? (
                    <tr>
                      <td className="dashboard-recent-empty" colSpan="8">
                        Loading schedules…
                      </td>
                    </tr>
                  ) : pageRows.length ? (
                    pageRows.map((schedule) => {
                      const dateParts = getScheduleDateParts(schedule);
                      const timeParts = getScheduleTimeParts(schedule);

                      return (
                      <tr key={schedule.id}>
                        <td>{schedule.id}</td>
                        <td>
                          <strong>{getSelfName(user)}</strong>
                          <span>{user?.employee_id || '—'}</span>
                        </td>
                        <td>
                          <div className="schedules-window-cell">
                            <strong>{dateParts.date || schedule.dateLabel || formatScheduleDate(schedule.dateValue)}</strong>
                            {dateParts.weekday ? <span>{dateParts.weekday}</span> : null}
                          </div>
                        </td>
                        <td>
                          <div className="schedules-window-cell">
                            {timeParts.start && timeParts.end ? (
                              <>
                                <strong>{timeParts.start}</strong>
                                <span>{timeParts.end}</span>
                              </>
                            ) : (
                              <strong>{timeParts.start || schedule.time || '—'}</strong>
                            )}
                          </div>
                        </td>
                        <td><ScheduleKindBadges schedule={schedule} /></td>
                        <td>
                          <span className={`dashboard-log-status dashboard-log-status-${schedule.status}`}>
                            {formatScheduleStatusLabel(schedule.status)}
                          </span>
                        </td>
                        <td>
                          <div className="schedules-window-cell">
                            <strong>{schedule.createdDateLabel || '—'}</strong>
                            {schedule.createdTimeLabel ? <span>{schedule.createdTimeLabel}</span> : null}
                          </div>
                        </td>
                        <td>
                          <RowActionMenu
                            label={`Actions for schedule ${schedule.id}`}
                            items={[
                              { label: 'View', icon: Eye, onClick: () => handleView(schedule) },
                            ]}
                          />
                        </td>
                      </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td className="dashboard-recent-empty" colSpan="8">
                        {searchQuery.trim()
                          ? `No results for "${searchQuery.trim()}" in ${activeViewFilterConfig.label}.`
                          : 'No schedules match the current filters.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {!isLoading && filteredSchedules.length > 0 ? (
              <div className="schedules-pagination" aria-label="My schedule pagination">
                <p>
                  Showing {(currentPage - 1) * rowsPerPage + 1}-
                  {Math.min(currentPage * rowsPerPage, filteredSchedules.length)} of {filteredSchedules.length}
                </p>
                <div className="schedules-pagination-controls">
                  <button
                    type="button"
                    onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                    disabled={currentPage === 1}
                  >
                    Previous
                  </button>
                  <span>
                    Page {currentPage} of {totalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))}
                    disabled={currentPage === totalPages}
                  >
                    Next
                  </button>
                </div>
              </div>
            ) : null}
          </section>
        ) : null}

        {showsWorkHours && !isCalendarExpanded ? (
          <StaffWorkHoursTable
            staffHours={staffHours}
            schedulesByDate={schedulesByDate}
            onRequestOverride={openOverrideModal}
          />
        ) : null}

        <aside className="schedules-calendar-card">
          <div className="schedules-calendar">
            {isCalendarExpanded && (!focusedCell || isWeekView) ? (
              <div className="schedules-calendar-export-row">
                <button
                  type="button"
                  className="schedules-calendar-export"
                  aria-label="Export schedule"
                  onClick={() => setExportTarget('calendar')}
                >
                  <Download size={14} />
                  <span className="my-schedule-calendar-label-full">Export schedule</span>
                  <span className="my-schedule-calendar-label-short" aria-hidden="true">Export</span>
                </button>
                <button
                  type="button"
                  className="schedules-calendar-export schedules-calendar-view-toggle"
                  aria-label={isWeekView ? 'Monthly Calendar' : 'Weekly Schedule'}
                  aria-pressed={isWeekView}
                  onClick={isWeekView ? openMonthlyView : openWeeklyView}
                >
                  {isWeekView ? <CalendarDays size={14} /> : <CalendarRange size={14} />}
                  <span className="my-schedule-calendar-label-full">
                    {isWeekView ? 'Monthly Calendar' : 'Weekly Schedule'}
                  </span>
                  <span className="my-schedule-calendar-label-short" aria-hidden="true">
                    {isWeekView ? 'Monthly' : 'Weekly'}
                  </span>
                </button>
                <button
                  type="button"
                  className="schedules-calendar-export schedules-calendar-minimize"
                  aria-label="Minimize calendar"
                  onClick={() => {
                    setIsCalendarExpanded(false);
                    setCalendarView('month');
                    setFocusedCalendarDate('');
                    setOpenMoreDate('');
                  }}
                >
                  <Minimize2 size={14} />
                </button>
              </div>
            ) : null}

            {isCalendarExpanded && focusedCell && !isWeekView ? (
              <div className="schedules-calendar-export-row">
                <button
                  type="button"
                  className="schedules-calendar-export"
                  onClick={() => openOverrideModal(focusedCell.dateStr)}
                >
                  <ShieldAlert size={14} />
                  Request Override
                </button>
                <button
                  type="button"
                  className="schedules-calendar-export schedules-calendar-minimize"
                  aria-label="Back to month view"
                  onClick={() => {
                    setFocusedCalendarDate('');
                    setOpenMoreDate('');
                  }}
                >
                  <Minimize2 size={14} />
                </button>
              </div>
            ) : null}

            <div className="schedules-calendar-header">
              {isWeekView ? (
                <>
                  <button
                    type="button"
                    className="schedules-calendar-nav"
                    aria-label="Previous week"
                    onClick={() => setWeekStartDate((current) => shiftDateStamp(current, -7))}
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <span>{weekRangeLabel}</span>
                  <button
                    type="button"
                    className="schedules-calendar-nav"
                    aria-label="Next week"
                    onClick={() => setWeekStartDate((current) => shiftDateStamp(current, 7))}
                  >
                    <ChevronRight size={14} />
                  </button>
                </>
              ) : isCalendarExpanded && focusedCell ? (
                <>
                  <button
                    type="button"
                    className="schedules-calendar-nav"
                    aria-label="Previous date"
                    onClick={() => shiftFocusedDate(-1)}
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <span>{formatScheduleDate(focusedCell.dateStr)}</span>
                  <button
                    type="button"
                    className="schedules-calendar-nav"
                    aria-label="Next date"
                    onClick={() => shiftFocusedDate(1)}
                  >
                    <ChevronRight size={14} />
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="schedules-calendar-nav"
                    onClick={() => {
                      setOpenMoreDate('');
                      setCalOffset((value) => value - 1);
                    }}
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <span>
                    {monthNames[calMonth]} {calYear}
                  </span>
                  <button
                    type="button"
                    className="schedules-calendar-nav"
                    onClick={() => {
                      setOpenMoreDate('');
                      setCalOffset((value) => value + 1);
                    }}
                  >
                    <ChevronRight size={14} />
                  </button>
                </>
              )}
            </div>

            {isWeekView ? (
              <WeeklyScheduleGrid days={weekDays} onSelectSchedule={handleView} />
            ) : isCalendarExpanded && focusedCell ? (
              <div className={`${getCalendarCellClass(focusedCell)} schedules-calendar-day-box`}>
                <div className="schedules-calendar-day-heading">
                  <span className="schedules-calendar-day-number">{focusedCell.day}</span>
                  {focusedCell.isToday ? (
                    <span className="schedules-calendar-today-mark">
                      <span className="schedules-calendar-today-dot" aria-hidden="true" />
                      Today
                    </span>
                  ) : null}
                </div>
                {isStaff && workHoursOn(staffHours, focusedCell.dateStr) ? (
                  <p className="staff-work-hours-day-note">
                    Your work hours: {workHoursOn(staffHours, focusedCell.dateStr).label}
                  </p>
                ) : null}
                {focusedCell.entries.length > 0 ? (
                  <ScheduleDayTable>
                    {focusedCell.entries.map((schedule) => (
                      <ScheduleDayRow
                        key={schedule.id}
                        schedule={schedule}
                        name={schedule.isMine ? 'You' : schedule.ownerName || 'Other user'}
                        dateLabel={
                          schedule.scheduleDateLabel
                          || schedule.dateLabel
                          || formatScheduleDate(schedule.scheduleDate || schedule.dateValue || focusedCell.dateStr)
                        }
                        timeStartLabel={schedule.timeStartLabel}
                        timeEndLabel={schedule.timeEndLabel}
                        timeLabel={schedule.time || getScheduleTimeLabel(schedule) || 'No time set'}
                        actions={
                          <RowActionMenu
                            label={`Actions for ${schedule.ownerName || 'schedule'}`}
                            items={[
                              {
                                label: 'View',
                                icon: Eye,
                                onClick: () => handleView(schedule),
                              },
                            ]}
                          />
                        }
                      />
                    ))}
                  </ScheduleDayTable>
                ) : (
                  <p>No approved schedules on this day — looks vacant for an override request.</p>
                )}
              </div>
            ) : (
              <div className="schedules-calendar-grid">
                {dayHeaders.map((header) => (
                  <div key={header} className="schedules-calendar-day-header">
                    {header}
                  </div>
                ))}
                {calendarGrid.map((cell, index) => (
                  <div key={cell?.dateStr || `empty-${index}`} className={getCalendarCellClass(cell)}>
                    {cell ? (
                      <>
                        <span className="schedules-calendar-day-number">{cell.day}</span>
                        {isCalendarExpanded ? (
                          <button
                            type="button"
                            className="schedules-calendar-day-open"
                            aria-label={`Open ${formatScheduleDate(cell.dateStr)}`}
                            onClick={() => {
                              setOpenMoreDate('');
                              setFocusedCalendarDate(cell.dateStr);
                            }}
                          >
                            <Maximize2 size={13} />
                          </button>
                        ) : null}
                        {cell.isToday && !isCalendarExpanded ? (
                          <span className="schedules-calendar-today-dot" aria-label="Today" />
                        ) : null}
                        {cell.isToday && isCalendarExpanded ? (
                          <span className="schedules-calendar-today-mark">
                            <span className="schedules-calendar-today-dot" aria-hidden="true" />
                            Today
                          </span>
                        ) : null}
                        {isStaff && workHoursOn(staffHours, cell.dateStr) ? (
                          <span
                            className={isCalendarExpanded ? 'staff-work-hours-chip' : 'staff-work-hours-line'}
                            title={`Work hours: ${workHoursOn(staffHours, cell.dateStr).label}`}
                            role={isCalendarExpanded ? undefined : 'img'}
                            aria-label={isCalendarExpanded ? undefined : `Work hours: ${workHoursOn(staffHours, cell.dateStr).label}`}
                          >
                            {isCalendarExpanded ? `Work ${workHoursOn(staffHours, cell.dateStr).label}` : null}
                          </span>
                        ) : null}
                        {!isCalendarExpanded && cell.entries.length > 0 ? (
                          <button
                            type="button"
                            className="schedules-calendar-day-open"
                            onClick={() => {
                              setIsCalendarExpanded(true);
                              setOpenMoreDate('');
                              setFocusedCalendarDate(cell.dateStr);
                            }}
                          >
                            {cell.entries.length} schedule{cell.entries.length === 1 ? '' : 's'}
                          </button>
                        ) : null}
                        {isCalendarExpanded && cell.entries.length > 0 ? (
                          <>
                            <UserCalendarEvent schedule={cell.entries[0]} />
                            {cell.entries.length > 1 ? (
                              <>
                                {openMoreDate === cell.dateStr
                                  ? cell.entries.slice(1).map((schedule) => (
                                      <UserCalendarEvent key={schedule.id} schedule={schedule} />
                                    ))
                                  : null}
                                <button
                                  type="button"
                                  className="schedules-calendar-more"
                                  aria-expanded={openMoreDate === cell.dateStr}
                                  onClick={() =>
                                    setOpenMoreDate((current) =>
                                      current === cell.dateStr ? '' : cell.dateStr,
                                    )
                                  }
                                >
                                  {openMoreDate === cell.dateStr ? (
                                    <ChevronUp size={14} aria-hidden="true" />
                                  ) : (
                                    <ChevronDown size={14} aria-hidden="true" />
                                  )}
                                  {openMoreDate === cell.dateStr
                                    ? 'Show less'
                                    : `${cell.entries.length - 1} more schedule${
                                        cell.entries.length - 1 === 1 ? '' : 's'
                                      }...`}
                                </button>
                              </>
                            ) : null}
                          </>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                ))}
              </div>
            )}

            <div className="schedules-calendar-legend">
              {isWeekView ? (
                <>
                  <span>
                    <span className="schedules-legend-dot schedules-legend-week-regular" /> Regular
                  </span>
                  <span>
                    <span className="schedules-legend-dot schedules-legend-week-override" /> Override
                  </span>
                  <span>
                    <span className="schedules-legend-dot schedules-legend-week-cancelled" /> Cancelled
                  </span>
                </>
              ) : (
                <>
                  <span>
                    <span className="schedules-legend-dot schedules-legend-past" /> Past
                  </span>
                  <span>
                    <span className="schedules-legend-dot schedules-legend-green" /> Today
                  </span>
                  <span>
                    <span className="schedules-legend-dot schedules-legend-upcoming" /> Upcoming
                  </span>
                  {showsWorkHours && !isCalendarExpanded ? (
                    <span>
                      <span className="staff-work-hours-legend-line" /> Work
                    </span>
                  ) : null}
                </>
              )}
              <button
                type="button"
                className="schedules-calendar-expand"
                aria-pressed={isCalendarExpanded}
                aria-label={
                  isCalendarExpanded && focusedCalendarDate
                    ? 'Back to month'
                    : isCalendarExpanded
                      ? 'Shrink calendar'
                      : 'Expand calendar'
                }
                onClick={() => {
                  if (isCalendarExpanded && focusedCalendarDate && !isWeekView) {
                    setFocusedCalendarDate('');
                    return;
                  }

                  setIsCalendarExpanded((expanded) => !expanded);
                  setCalendarView('month');
                  setFocusedCalendarDate('');
                  setOpenMoreDate('');
                }}
              >
                {isCalendarExpanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </button>
            </div>
          </div>
        </aside>
      </div>

      {viewSchedule ? (
        <div
          className="pending-registration-review-backdrop schedules-view-backdrop"
          role="presentation"
          onClick={closeViewModal}
        >
          <section
            className="pending-registration-review schedules-view-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="user-schedule-view-title"
            onClick={(event) => event.stopPropagation()}
          >
            <header>
              <div>
                <h2 id="user-schedule-view-title">Schedule Details</h2>
                <p>Schedule #{viewSchedule.id}</p>
              </div>
              <button type="button" aria-label="Close schedule details" onClick={closeViewModal}>
                <X size={16} aria-hidden="true" />
              </button>
            </header>

            <div className="pending-registration-review-body">
              <section className="pending-registration-review-card">
                <h3>User</h3>
                <dl>
                  <div>
                    <dt>Name</dt>
                    <dd>
                      {viewSchedule.isMine
                        ? 'You'
                        : viewSchedule.ownerName || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt>Identifier</dt>
                    <dd>{viewSchedule.ownerIdentifier || '—'}</dd>
                  </div>
                </dl>
              </section>

              <section className="pending-registration-review-card">
                <h3>Schedule</h3>
                <dl>
                  <div>
                    <dt>Type</dt>
                    <dd><ScheduleKindBadges schedule={viewSchedule} /></dd>
                  </div>
                  <div>
                    <dt>Schedule pattern</dt>
                    <dd>{formatScheduleTypeLabel(viewSchedule.scheduleType)}</dd>
                  </div>
                  <div>
                    <dt>Grace period</dt>
                    <dd>
                      {Number.isFinite(Number(viewSchedule.gracePeriodMinutes))
                        ? `${viewSchedule.gracePeriodMinutes} min`
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt>Schedule date</dt>
                    <dd>{getScheduleViewWindow(viewSchedule).dateLabel || '—'}</dd>
                  </div>
                  <div>
                    <dt>Schedule time</dt>
                    <dd>{getScheduleViewWindow(viewSchedule).timeLabel || '—'}</dd>
                  </div>
                  <div>
                    <dt>15-min reminder</dt>
                    <dd>{getScheduleReminder(viewSchedule.timeStart, viewSchedule.timeEnd).label}</dd>
                  </div>
                </dl>
              </section>

              <section className="pending-registration-review-card">
                <h3>Status</h3>
                <dl>
                  <div>
                    <dt>Status</dt>
                    <dd>
                      <span
                        className={`dashboard-log-status dashboard-log-status-${viewSchedule.status}`}
                      >
                        {formatScheduleStatusLabel(viewSchedule.status)}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt>Occupancy</dt>
                    <dd>{viewSchedule.isMine ? 'Yours' : 'Occupied'}</dd>
                  </div>
                </dl>
              </section>
            </div>

            <footer>
              <button type="button" className="pending-registration-reject" onClick={closeViewModal}>
                Close
              </button>
            </footer>
          </section>
        </div>
      ) : null}

      <ExportFormatModal
        open={Boolean(exportTarget)}
        title={exportTarget === 'table' ? `Export ${isStaff ? scheduleTitle : 'My Schedules'}` : 'Export Schedule'}
        subtitle={
          exportTarget === 'table'
            ? `${tableFilterSummary} (${filteredSchedules.length} schedule${filteredSchedules.length === 1 ? '' : 's'})`
            : isWeekView
              ? `Weekly schedule for ${weekRangeLabel}`
              : `Monthly calendar for ${monthNames[calMonth]} ${calYear}`
        }
        prompt={
          exportTarget === 'table'
            ? 'Only the schedules matching the current table filters will be exported. Choose the file format.'
            : 'Approved regular and override schedules on the calendar will be exported. Choose the file format.'
        }
        pdfHint={
          exportTarget === 'table'
            ? 'Printable schedules table'
            : isWeekView
              ? 'Printable weekly time grid'
              : 'Printable monthly calendar'
        }
        onSelect={handleExportFormat}
        onClose={() => setExportTarget(null)}
      />

      {isOverrideModalOpen ? (
        <div
          className="schedules-modal-overlay"
          role="presentation"
          onClick={closeOverrideModal}
        >
          <div
            className="schedules-modal user-override-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="user-override-modal-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="schedules-modal-header">
              <div>
                <strong id="user-override-modal-title">Request Override</strong>
                <p>Request a single-day access window. Recurring overrides are not supported.</p>
              </div>
              <button
                type="button"
                className="schedules-modal-close"
                aria-label="Close request override"
                onClick={closeOverrideModal}
                disabled={isOverrideSubmitting}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <p className="user-override-note">
              <Info size={16} aria-hidden="true" />
              <span>
                Your request will appear in <strong>My Override Requests</strong>. Once an Admin or Super Admin approves
                it, it will also show in <strong>{isStaff ? 'My Work Schedule' : 'My Schedule'}</strong>.
              </span>
            </p>

            <form onSubmit={handleOverrideSubmit}>
              <div className="schedules-form-grid">
                <div className="schedules-form-row">
                  <div className="schedules-field">
                    <label htmlFor="user-override-type">Schedule Type</label>
                    <input
                      id="user-override-type"
                      type="text"
                      value="Single"
                      readOnly
                      disabled
                    />
                  </div>
                  <div className="schedules-field">
                    <label htmlFor="user-override-date">Schedule Date</label>
                    <DateInput
                      id="user-override-date"
                      value={overrideForm.scheduleDate}
                      onChange={(event) => updateOverrideField('scheduleDate', event.target.value)}
                      required
                    />
                  </div>
                </div>

                <div className="schedules-form-row">
                  <div className="schedules-field">
                    <label htmlFor="user-override-time-start">Time Start</label>
                    <input
                      id="user-override-time-start"
                      type="time"
                      value={overrideForm.timeStart}
                      onChange={(event) => updateOverrideField('timeStart', event.target.value)}
                      required
                    />
                  </div>
                  <div className="schedules-field">
                    <label htmlFor="user-override-time-end">Time End</label>
                    <input
                      id="user-override-time-end"
                      type="time"
                      value={overrideForm.timeEnd}
                      onChange={(event) => updateOverrideField('timeEnd', event.target.value)}
                      required
                    />
                  </div>
                </div>

                <div className="schedules-field">
                  <label htmlFor="user-override-reason">Reason</label>
                  <textarea
                    id="user-override-reason"
                    rows={3}
                    value={overrideForm.reason}
                    onChange={(event) => updateOverrideField('reason', event.target.value)}
                    placeholder="Explain why you need temporary access..."
                    required
                  />
                </div>
              </div>

              <div className="schedules-form-actions">
                <button
                  type="button"
                  className="schedules-secondary-button"
                  onClick={closeOverrideModal}
                  disabled={isOverrideSubmitting}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="schedules-primary-button"
                  disabled={isOverrideSubmitting}
                >
                  {isOverrideSubmitting ? 'Submitting...' : 'Submit Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
      <ErrorNoticeModal
        open={Boolean(errorMessage)}
        message={errorMessage}
        onClose={() => setErrorMessage('')}
      />
      <ErrorNoticeModal
        open={Boolean(overrideError)}
        message={overrideError}
        onClose={() => setOverrideError('')}
      />
    </main>
  );
}
