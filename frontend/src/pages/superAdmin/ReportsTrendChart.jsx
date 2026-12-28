import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Maximize2, Minimize2, RotateCcw } from 'lucide-react';
import { formatDateInManila, getManilaDateStamp } from '../../utils/dateTime';

const defaultSize = { width: 640, height: 220 };
const pad = { top: 14, right: 14, bottom: 28, left: 32 };
// The level to open on: hours for a single day, months for a year, else days.
const startLevels = { today: 2, year: 0 };
const swipeDistance = 40;
const settleMs = 220;
// How close the cursor must be to a dot to count as pointing at it.
const dotReach = 12;
const tooltip = { width: 92, gap: 10 };

const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// Drill order, from the widest view to the closest. Each level shows one
// period at a time: the months of a year, the days of a month, the hours of a day.
const levels = [
  { key: 'month', name: 'Monthly', drill: 'months', period: 'year' },
  { key: 'day', name: 'Daily', drill: 'days', period: 'month' },
  { key: 'hour', name: 'Hourly', drill: 'hours', period: 'day' },
];

// Days are kept as numbers like 20261105, so months and years are its leading digits.
const monthOf = (day) => Math.floor(day / 100);
const yearOf = (day) => Math.floor(day / 10000);
// Scrolling back through empty periods stops here.
const earliestDay = 20000101;

function shiftDay(day, amount) {
  const date = new Date(Date.UTC(yearOf(day), (monthOf(day) % 100) - 1, (day % 100) + amount));
  return date.getUTCFullYear() * 10000 + (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
}

// The first and last day of the year, month or day that a level shows.
function periodBounds(level, day) {
  if (level === 'month') return [yearOf(day) * 10000 + 101, yearOf(day) * 10000 + 1231];
  if (level === 'day') {
    const start = monthOf(day) * 100 + 1;
    return [start, shiftDay(monthOf(shiftDay(start, 31)) * 100 + 1, -1)];
  }
  return [day, day];
}

const shortMonth = (month) => monthNames[(month % 100) - 1].slice(0, 3);
const dayLabel = (day) => `${shortMonth(monthOf(day))} ${day % 100}, ${yearOf(day)}`;
const hourLabel = (hour) => `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`;
// The short axis text, and the full text for the tooltip and screen readers.
const pointLabels = {
  month: (month) => [shortMonth(month), `${shortMonth(month)} ${Math.floor(month / 100)}`],
  day: (day) => [`${shortMonth(monthOf(day))} ${day % 100}`, dayLabel(day)],
  hour: (hour) => [hourLabel(hour), hourLabel(hour)],
};

function periodLabel(level, day, today) {
  if (level === 'month') return String(yearOf(day));
  if (level === 'day') return `${monthNames[(monthOf(day) % 100) - 1]} ${yearOf(day)}`;
  return day === today ? `Today, ${dayLabel(day).replace(/, \d{4}$/, '')}` : dayLabel(day);
}

// Report times read like "Nov 5, 2026 4:42 PM" and are already Manila time.
function parseRows(rows) {
  return rows.flatMap((row) => {
    const match = String(row.dateTime || '').match(/^([A-Za-z]{3})[a-z]* (\d{1,2}), (\d{4})(?: (\d{1,2}):\d{2} (AM|PM))?/);
    const month = match ? monthNames.findIndex((name) => name.startsWith(match[1])) + 1 : 0;
    if (!month) {
      return [];
    }
    return [{
      day: Number(match[3]) * 10000 + month * 100 + Number(match[2]),
      hour: match[4] ? (Number(match[4]) % 12) + (match[5] === 'PM' ? 12 : 0) : null,
      result: row.result === 'Granted' ? 'granted' : 'denied',
    }];
  });
}

// One point for every month, day or hour from start to end, so quiet ones read as zero.
function buildPoints(entries, level, start, end, today) {
  const buckets = new Map();
  const add = (key) => {
    const [axisLabel, label] = pointLabels[level](key);
    buckets.set(key, { key, axisLabel, label, granted: 0, denied: 0 });
  };
  const shown = entries.filter((entry) => entry.day >= start && entry.day <= end);
  if (level === 'month') {
    for (let month = monthOf(start); month <= monthOf(end); month += 1) add(month);
  } else if (level === 'day') {
    for (let day = start; day <= end; day = shiftDay(day, 1)) add(day);
  } else {
    // Stop today at the current hour.
    const now = Number(formatDateInManila(new Date(), { hour: '2-digit', hourCycle: 'h23' }));
    const lastHour = start === today ? Math.max(now, ...shown.map((entry) => entry.hour ?? 0)) : 23;
    for (let hour = 0; hour <= lastHour; hour += 1) add(hour);
  }
  shown.forEach((entry) => {
    const point = buckets.get(level === 'month' ? monthOf(entry.day) : level === 'day' ? entry.day : entry.hour);
    if (point) point[entry.result] += 1;
  });
  return [...buckets.values()];
}

// Four equal whole-number steps, so every gridline label is exact.
function axisStep(value) {
  const target = Math.max(1, value / 4);
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const factors = magnitude === 1 ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10];
  return factors.find((factor) => factor * magnitude >= target) * magnitude;
}

// rows is null when the report could not be loaded. dateFrom is the first day
// the report covers, or empty when it covers everything.
export default function ReportsTrendChart({ rows, range = 'all', dateFrom = '', isLoading = false, isExpanded = false, onToggleExpand }) {
  const startLevel = startLevels[range] ?? 1;
  const [levelIndex, setLevelIndex] = useState(startLevel);
  const level = levels[levelIndex];
  // The day the view is centered on; its month and year pick the wider periods.
  const [chosenDay, setChosenDay] = useState(null);
  const [slide, setSlide] = useState('');
  // How far the chart is dragged sideways, and whether it is gliding to rest.
  const [drag, setDrag] = useState(null);
  const settleRef = useRef(null);
  const wheelRef = useRef(null);
  const wheelGestureRef = useRef({ lastTime: -Infinity, total: 0, isDone: false });
  // The press in progress, which ends as a tap, a click or a swipe.
  const pressRef = useRef(null);
  const [activeIndex, setActiveIndex] = useState(null);
  const [isOnDot, setIsOnDot] = useState(false);
  const [{ width, height }, setSize] = useState(defaultSize);
  // Draw at the chart's real size, so text stays readable at any width or height.
  const measureRef = useCallback((node) => {
    if (!node) {
      return undefined;
    }
    const observer = new ResizeObserver(([entry]) => {
      const { width: shownWidth, height: shownHeight } = entry.contentRect;
      if (shownWidth > 0 && shownHeight > 0) {
        setSize({ width: Math.round(shownWidth), height: Math.round(shownHeight) });
      }
    });
    observer.observe(node);
    // Not a React handler, because those cannot stop the browser's own sideways swipe.
    const handleWheel = (event) => wheelRef.current?.(event);
    node.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      observer.disconnect();
      node.removeEventListener('wheel', handleWheel);
    };
  }, []);
  useEffect(() => () => window.clearTimeout(settleRef.current?.timer), []);
  // Tapping outside the chart closes the details.
  const isOpen = activeIndex !== null;
  useEffect(() => {
    if (!isOpen) return undefined;
    const close = (event) => {
      if (!event.target.closest?.('.reports-trend-chart')) setActiveIndex(null);
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [isOpen]);
  const today = Number(getManilaDateStamp().replaceAll('-', ''));
  const entries = useMemo(() => parseRows(rows || []), [rows]);
  const recordedDays = useMemo(() => [...new Set(entries.map((entry) => entry.day))].sort((left, right) => left - right), [entries]);
  // Start on today. If its month has no records (or the filters removed the
  // chosen month), use the latest day that has some.
  const hasMonth = (day) => day !== null && recordedDays.some((recorded) => monthOf(recorded) === monthOf(day));
  const startDay = hasMonth(today) ? today : recordedDays.at(-1) ?? today;
  // Never show days the report does not cover, as they would wrongly read as zero.
  const firstDay = Number(dateFrom.replaceAll('-', '')) || Math.min(earliestDay, recordedDays[0] ?? earliestDay);
  const lastDay = Math.max(today, recordedDays.at(-1) ?? today);
  const day = chosenDay !== null && chosenDay >= firstDay && chosenDay <= lastDay ? chosenDay : startDay;
  // A week can span two months, so its days are shown together.
  const isWeek = range === 'week' && level.key === 'day';
  const boundsOf = (target) => {
    const [start, end] = isWeek ? [firstDay, lastDay] : periodBounds(level.key, target);
    return [Math.max(start, firstDay), Math.min(end, lastDay)];
  };
  // Land on the period's latest day with records, so drilling down opens something useful.
  const landingDay = ([start, end]) => recordedDays.findLast((recorded) => recorded >= start && recorded <= end) ?? end;
  const [periodStart, periodEnd] = boundsOf(day);
  const previousBounds = periodStart > firstDay ? boundsOf(shiftDay(periodStart, -1)) : [];
  const nextBounds = periodEnd < lastDay ? boundsOf(shiftDay(periodEnd, 1)) : [];
  const previousDay = previousBounds.length ? landingDay(previousBounds) : undefined;
  const nextDay = nextBounds.length ? landingDay(nextBounds) : undefined;
  const points = useMemo(() => buildPoints(entries, level.key, periodStart, periodEnd, today), [entries, level.key, periodStart, periodEnd, today]);
  const [previousStart, previousEnd] = previousBounds;
  const previousPoints = useMemo(
    () => (previousStart === undefined ? null : buildPoints(entries, level.key, previousStart, previousEnd, today)),
    [entries, level.key, previousStart, previousEnd, today],
  );
  const [nextStart, nextEnd] = nextBounds;
  const nextPoints = useMemo(
    () => (nextStart === undefined ? null : buildPoints(entries, level.key, nextStart, nextEnd, today)),
    [entries, level.key, nextStart, nextEnd, today],
  );
  const stopDrag = () => {
    window.clearTimeout(settleRef.current?.timer);
    settleRef.current = null;
    setDrag(null);
  };
  const goTo = (target, nextLevel = levelIndex, animate = true) => {
    stopDrag();
    setActiveIndex(null);
    setSlide(!animate || nextLevel !== levelIndex ? '' : target > day ? ' is-next' : ' is-previous');
    setChosenDay(target);
    setLevelIndex(nextLevel);
  };
  const isAtStart = levelIndex === startLevel && startDay >= periodStart && startDay <= periodEnd;
  const reset = () => {
    stopDrag();
    setActiveIndex(null);
    setSlide('');
    setChosenDay(null);
    setLevelIndex(startLevel);
  };
  const above = levels[levelIndex - 1];
  const below = levels[levelIndex + 1];
  // Open the month or day behind a point.
  const openPoint = (index) => {
    const point = points[index];
    if (!below || !point) {
      return;
    }
    let target = point.key;
    if (level.key === 'month') {
      const [start, end] = periodBounds('day', point.key * 100 + 1);
      target = landingDay([Math.max(start, firstDay), Math.min(end, lastDay)]);
    }
    goTo(target, levelIndex + 1);
  };

  const toolButton = (Icon, label, enabled, onClick) => (
    <button type="button" aria-label={label} title={label} disabled={!enabled} onClick={onClick}>
      <Icon size={14} aria-hidden="true" />
    </button>
  );
  const header = (
    <header>
      <h3>Access Trend</h3>
      <div className="reports-trend-control">
        <div className="reports-visual-legend" aria-label="Trend legend">
          <span><i className="is-granted" />Granted</span>
          <span><i className="is-denied" />Denied</span>
        </div>
        {toolButton(RotateCcw, 'Reset chart', !isAtStart, reset)}
        {toolButton(isExpanded ? Minimize2 : Maximize2, isExpanded ? 'Shrink chart and show the other charts' : 'Expand chart', true, onToggleExpand)}
      </div>
    </header>
  );
  const footer = (
    <div className="reports-trend-tools">
      <div className="reports-trend-control is-period" role="group" aria-label="Trend period">
        {toolButton(ChevronLeft, `Previous ${level.period}`, previousDay !== undefined, () => goTo(previousDay))}
        <span aria-live="polite">{isWeek ? 'This Week' : periodLabel(level.key, day, today)}</span>
        {toolButton(ChevronRight, `Next ${level.period}`, nextDay !== undefined, () => goTo(nextDay))}
      </div>
      <div className="reports-trend-control" role="group" aria-label="Trend detail level">
        <span aria-live="polite">{level.name}</span>
        {toolButton(ArrowUp, above ? `Drill up to ${above.drill}` : 'Already at the widest view', above, () => goTo(day, levelIndex - 1))}
        {toolButton(ArrowDown, below ? `Drill down to ${below.drill}` : 'Already at the closest view', below, () => goTo(day, levelIndex + 1))}
      </div>
    </div>
  );

  if (isLoading || !rows) {
    const message = isLoading ? 'Loading access attempts…' : 'Access attempts could not be loaded.';
    return <>{header}<p className="reports-chart-empty">{message}</p></>;
  }

  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const baseline = pad.top + plotHeight;
  // Where a period's points, gridlines and labels go. Each has its own scale.
  const layOut = (shown) => {
    const end = shown.length - 1;
    const step = axisStep(Math.max(...shown.flatMap((point) => [point.granted, point.denied])));
    const xAt = (index) => pad.left + (end === 0 ? plotWidth / 2 : (index / end) * plotWidth);
    const yAt = (value) => baseline - (value / (step * 4)) * plotHeight;
    const labelStep = Math.max(1, Math.ceil(shown.length / Math.min(isExpanded ? 12 : 6, Math.floor(plotWidth / 60))));
    return {
      end,
      step,
      xAt,
      yAt,
      line: (key) => shown.map((point, index) => `${xAt(index)},${yAt(point[key])}`).join(' '),
      // Always label the last point; drop a regular label that would run into it.
      hasLabel: (index) => index === end || (index % labelStep === 0 && end - index >= labelStep / 2),
    };
  };
  const { end: last, step, xAt, yAt } = layOut(points);
  const ticks = [0, 1, 2, 3, 4].map((index) => index * step);

  const renderPeriod = (shown, offset) => {
    const { end, xAt: x, yAt: y, line, hasLabel } = layOut(shown);
    return (
      <g transform={offset ? `translate(${offset} 0)` : undefined}>
        {shown.map((point, index) => (hasLabel(index) ? (
          <g key={point.key}>
            <line x1={x(index)} y1={pad.top} x2={x(index)} y2={baseline} className="reports-chart-grid" />
            <text x={x(index)} y={height - 8} className="reports-chart-label"
              style={end > 0 && index === end ? { textAnchor: 'end' } : undefined}
              dx={end > 0 && index === end ? pad.right : 0}>
              {point.axisLabel}
            </text>
          </g>
        ) : null))}
        <polygon
          points={`${x(0)},${baseline} ${line('granted')} ${x(end)},${baseline}`}
          fill="url(#reports-trend-fill)"
        />
        <polyline points={line('denied')} className="reports-trend-denied" />
        <polyline points={line('granted')} className="reports-trend-granted" />
        {shown.map((point, index) => (
          <circle key={point.key} cx={x(index)} cy={y(point.granted)} r="3.5" className="reports-trend-dot" />
        ))}
        {end === 0 ? (
          <circle cx={x(0)} cy={y(shown[0].denied)} r="3.5" className="reports-trend-dot is-denied" />
        ) : null}
        {shown.every((point) => point.granted + point.denied === 0) ? (
          <text x={pad.left + plotWidth / 2} y={pad.top + plotHeight * 0.375 + 4} className="reports-chart-label is-empty">
            No access attempts
          </text>
        ) : null}
      </g>
    );
  };

  // Filters can shorten the range while a day is highlighted.
  const active = activeIndex === null ? null : points[Math.min(activeIndex, last)];
  const activeX = active ? xAt(Math.min(activeIndex, last)) : 0;
  const tipHeight = below ? 64 : 50;
  const tipOnLeft = activeX + tooltip.gap + tooltip.width > width;
  const tipX = tipOnLeft ? activeX - tooltip.gap - tooltip.width : activeX + tooltip.gap;
  const tipY = active
    ? Math.min(Math.max(yAt(active.granted) - tipHeight / 2, 2), baseline - tipHeight - 4)
    : 0;

  const indexAt = (event) => {
    const matrix = event.currentTarget.getScreenCTM();
    if (!matrix) {
      return null;
    }
    const x = (event.clientX - matrix.e) / matrix.a;
    const index = Math.round(((x - pad.left) / plotWidth) * last);
    return Math.min(last, Math.max(0, index));
  };

  const isNearDot = (event, index) => {
    const box = event.currentTarget.getBoundingClientRect();
    const point = points[index];
    return Boolean(point) && [point.granted, point.denied].some((value) => (
      Math.hypot(event.clientX - box.left - xAt(index), event.clientY - box.top - yAt(value)) <= dotReach
    ));
  };

  // Glide to the period in this direction (1 next, -1 previous), or back to rest.
  const settle = (direction) => {
    const target = direction > 0 ? nextDay : direction < 0 ? previousDay : undefined;
    const finish = () => (target === undefined ? stopDrag() : goTo(target, levelIndex, false));
    window.clearTimeout(settleRef.current?.timer);
    setActiveIndex(null);
    setDrag({ x: target === undefined ? 0 : -direction * width, isSettling: true });
    settleRef.current = { finish, timer: window.setTimeout(finish, settleMs) };
  };

  // Two-finger trackpad swipes and Shift + wheel move one period per gesture.
  wheelRef.current = (event) => {
    if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) {
      return;
    }
    event.preventDefault();
    const gesture = wheelGestureRef.current;
    const isNewGesture = event.timeStamp - gesture.lastTime > 200;
    gesture.lastTime = event.timeStamp;
    if (isNewGesture) {
      gesture.total = 0;
      gesture.isDone = false;
    }
    gesture.total += event.deltaX;
    if (!gesture.isDone && !settleRef.current && Math.abs(gesture.total) >= swipeDistance) {
      gesture.isDone = true;
      settle(Math.sign(gesture.total));
    }
  };

  const handlePointerDown = (event) => {
    if (settleRef.current) {
      // Grabbed while still gliding: land first, then follow the new drag.
      settleRef.current.finish();
      pressRef.current = { index: null, opens: false, isDown: true, x: event.clientX, y: event.clientY };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    const index = indexAt(event);
    // A first tap only shows the details, as hovering does; a second tap opens it.
    pressRef.current = {
      index,
      opens: event.pointerType !== 'touch' || index === activeIndex,
      isDown: true,
      x: event.clientX,
      y: event.clientY,
    };
    // Keep following a drag that leaves the chart.
    event.currentTarget.setPointerCapture(event.pointerId);
    setActiveIndex(index);
  };

  const handlePointerMove = (event) => {
    const press = pressRef.current;
    if (press?.isDown) {
      // Once it moves sideways it is a drag, not a tap or a click.
      const moveX = event.clientX - press.x;
      if (press.isDragging || Math.abs(moveX) > 10) {
        press.isDragging = true;
        press.opens = false;
        setActiveIndex(null);
        // The chart follows the finger or cursor, and resists where records end.
        const hasMore = moveX < 0 ? nextPoints : previousPoints;
        setDrag({ x: hasMore ? Math.max(-width, Math.min(width, moveX)) : moveX / 5, isSettling: false });
      }
      return;
    }
    const index = indexAt(event);
    setActiveIndex(index);
    setIsOnDot(isNearDot(event, index));
  };

  const handlePointerUp = (event) => {
    const press = pressRef.current;
    if (!press?.isDown) {
      return;
    }
    press.isDown = false;
    if (!press.isDragging) {
      return;
    }
    // Dragging left brings in the next period, like scrolling.
    const moveX = event.clientX - press.x;
    settle(Math.abs(moveX) < swipeDistance ? 0 : -Math.sign(moveX));
  };

  const handleKeyDown = (event) => {
    const current = Math.min(activeIndex ?? last, last);
    const next = {
      ArrowLeft: Math.max(0, current - 1),
      ArrowRight: Math.min(last, current + 1),
      Home: 0,
      End: last,
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      setActiveIndex(next);
    } else if (event.key === 'Enter' && activeIndex !== null) {
      openPoint(current);
    } else if (event.key === 'Escape') {
      setActiveIndex(null);
    }
  };

  const canDrag = previousPoints || nextPoints;

  return (
    <>
      {header}
      <svg
        ref={measureRef}
        className={`reports-trend-chart${isExpanded ? ' is-expanded' : ''}${canDrag ? ' is-draggable' : ''}${isOnDot ? ' is-on-dot' : ''}${drag ? ' is-dragging' : ''}`}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`Granted and denied access by ${level.key}. Use the left and right arrow keys to read each ${level.key}${below ? ', and Enter to open it' : ''}.`}
        tabIndex={0}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => {
          const wasDragging = pressRef.current?.isDragging;
          pressRef.current = null;
          setActiveIndex(null);
          if (wasDragging) settle(0);
        }}
        onPointerDown={handlePointerDown}
        onClick={() => {
          if (pressRef.current?.opens) openPoint(pressRef.current.index);
        }}
        onPointerLeave={(event) => {
          // A finger always "leaves" when lifted; keep the tapped day open.
          if (event.pointerType !== 'touch') setActiveIndex(null);
        }}
        onFocus={() => setActiveIndex((current) => current ?? last)}
        onBlur={() => setActiveIndex(null)}
        onKeyDown={handleKeyDown}
      >
        <defs>
          <linearGradient id="reports-trend-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#0c4b2d" stopOpacity="0.28" />
            <stop offset="1" stopColor="#0c4b2d" stopOpacity="0.04" />
          </linearGradient>
          <clipPath id="reports-trend-clip">
            <rect x={pad.left - 4} y="0" width={width - pad.left + 4} height={height} />
          </clipPath>
        </defs>
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={pad.left} y1={yAt(tick)} x2={width - pad.right} y2={yAt(tick)} className="reports-chart-grid" />
            <text x={pad.left - 8} y={yAt(tick) + 4} className="reports-chart-axis">{tick}</text>
          </g>
        ))}
        <g clipPath={drag ? 'url(#reports-trend-clip)' : undefined}>
          <g
            className={`reports-trend-track${drag?.isSettling ? ' is-settling' : ''}`}
            style={drag ? { transform: `translateX(${drag.x}px)` } : undefined}
          >
            <g key={`${level.key}-${periodStart}`} className={`reports-trend-series${slide}`}>
              {renderPeriod(points, 0)}
            </g>
            {drag && previousPoints ? renderPeriod(previousPoints, -width) : null}
            {drag && nextPoints ? renderPeriod(nextPoints, width) : null}
          </g>
        </g>

        {active ? (
          <g className="reports-trend-active">
            <line x1={activeX} y1={pad.top} x2={activeX} y2={baseline} className="reports-trend-crosshair" />
            <circle cx={activeX} cy={yAt(active.denied)} r="4" className="reports-trend-dot is-denied" />
            <circle cx={activeX} cy={yAt(active.granted)} r="5.5" className="reports-trend-dot" />
            <g transform={`translate(${tipX} ${tipY})`} className="reports-trend-tooltip">
              <rect width={tooltip.width} height={tipHeight} rx="2" />
              <text x="10" y="15" className="is-date">{active.label}</text>
              <text x="10" y="29">Granted: <tspan>{active.granted}</tspan></text>
              <text x="10" y="42">Denied: <tspan>{active.denied}</tspan></text>
              {below ? <text x="10" y="56" className="is-hint">Click to open</text> : null}
            </g>
          </g>
        ) : null}
      </svg>
      <span className="reports-trend-live" aria-live="polite">
        {active ? `${active.label}: ${active.granted} granted, ${active.denied} denied` : ''}
      </span>
      {footer}
    </>
  );
}
