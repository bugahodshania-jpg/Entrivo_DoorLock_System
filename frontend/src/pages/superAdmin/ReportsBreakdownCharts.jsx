import { useEffect, useRef, useState } from 'react';

const methodOrder = ['Fingerprint', 'RFID', 'Override'];
const methodColors = { Fingerprint: '#0d4632', RFID: '#427956', Override: '#f0c423' };
const roleOrder = ['Student', 'Instructor', 'Staff', 'Admin', 'Super Admin'];
const roleColors = ['#216c48', '#0d4632', '#427956', '#f0c423', '#b7cec0'];

function summarize(rows, total) {
  const granted = rows.filter((row) => row.result === 'Granted').length;
  const share = total ? (rows.length / total) * 100 : 0;
  return {
    count: rows.length,
    granted,
    denied: rows.length - granted,
    share: share > 0 && share < 1 ? '<1%' : `${Math.round(share)}%`,
  };
}

// Which item is highlighted, and where its tooltip sits inside the chart.
function useChartTooltip() {
  const chartRef = useRef(null);
  const [active, setActive] = useState(null);

  // Tapping anywhere closes the details; tapping an item then opens its own.
  const isOpen = active !== null;
  useEffect(() => {
    if (!isOpen) return undefined;
    const close = () => setActive(null);
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [isOpen]);

  const show = (name, clientX, clientY) => {
    const box = chartRef.current?.getBoundingClientRect();
    if (box) {
      setActive({ name, x: clientX - box.left, y: clientY - box.top, onLeft: clientX - box.left > box.width / 2 });
    }
  };
  const itemProps = (name) => ({
    onPointerMove: (event) => show(name, event.clientX, event.clientY),
    onPointerDown: (event) => show(name, event.clientX, event.clientY),
    // A finger always "leaves" when lifted; keep the tapped details open.
    onPointerLeave: (event) => {
      if (event.pointerType !== 'touch') setActive(null);
    },
    onFocus: (event) => {
      if (active?.name === name) return;
      const box = event.currentTarget.getBoundingClientRect();
      show(name, box.left + box.width / 2, box.top + box.height / 2);
    },
    onBlur: () => setActive((current) => (current?.name === name ? null : current)),
    onKeyDown: (event) => {
      if (event.key === 'Escape') setActive(null);
    },
  });
  const itemClass = (name) => (active && active.name !== name ? 'is-dimmed' : '');

  return { chartRef, active, itemProps, itemClass };
}

function ChartTooltip({ active, item }) {
  if (!active || !item) {
    return null;
  }
  return (
    <div className={`reports-chart-tooltip${active.onLeft ? ' is-left' : ''}`} role="status" style={{ left: active.x, top: active.y }}>
      <strong>{item.name}</strong>
      <span>Attempts: <b>{item.count}</b></span>
      <span>Granted: <b>{item.granted}</b></span>
      <span>Denied: <b>{item.denied}</b></span>
      <span>Share: <b>{item.share}</b></span>
    </div>
  );
}

export function AccessMethodChart({ rows }) {
  const { chartRef, active, itemProps, itemClass } = useChartTooltip();
  const methods = methodOrder.map((name) => ({
    name,
    ...summarize(rows.filter((row) => row.method === name), rows.length),
  }));
  const max = Math.max(...methods.map((method) => method.count), 1);
  const hasRows = rows.length > 0;

  if (!hasRows) {
    return <p className="reports-chart-empty">No access attempts in this view.</p>;
  }

  return (
    <div ref={chartRef} className="reports-method-chart" role="group" aria-label="Access attempts by method">
      {methods.map((method) => (
        <div key={method.name} className={`reports-method-item ${itemClass(method.name)}`} tabIndex={0} {...itemProps(method.name)}>
          <strong>{method.count}</strong>
          <span className="reports-method-track">
            <span style={{ background: methodColors[method.name], height: method.count === 0 ? '0%' : `${Math.max(8, (method.count / max) * 100)}%` }} />
          </span>
          <small>{method.name}</small>
        </div>
      ))}
      <ChartTooltip active={active} item={methods.find((method) => method.name === active?.name)} />
    </div>
  );
}

export function AccessRoleChart({ rows }) {
  const { chartRef, active, itemProps, itemClass } = useChartTooltip();
  const knownRows = rows.filter((row) => roleOrder.includes(row.role));
  const total = knownRows.length;
  const slices = roleOrder
    .map((name, index) => ({
      name,
      ...summarize(knownRows.filter((row) => row.role === name), total),
      color: roleColors[index],
    }))
    .filter((slice) => slice.count > 0);

  if (total === 0) {
    return <p className="reports-chart-empty">No access attempts in this view.</p>;
  }

  const size = 160;
  const center = size / 2;
  const radius = center - 2;
  const pointAt = (angle, distance) => [
    center + Math.sin(angle) * distance,
    center - Math.cos(angle) * distance,
  ];
  let angle = 0;
  const pieces = slices.map((slice) => {
    const sweep = (slice.count / total) * Math.PI * 2;
    const start = angle;
    angle += sweep;
    const [startX, startY] = pointAt(start, radius);
    const [endX, endY] = pointAt(angle, radius);
    const [labelX, labelY] = slices.length === 1 ? [center, center] : pointAt(start + sweep / 2, radius * 0.62);
    return {
      ...slice,
      path: `M ${center} ${center} L ${startX} ${startY} A ${radius} ${radius} 0 ${sweep > Math.PI ? 1 : 0} 1 ${endX} ${endY} Z`,
      labelX,
      labelY,
      showLabel: sweep >= 0.35,
      darkText: slice.color === roleColors[3] || slice.color === roleColors[4],
    };
  });

  return (
    <div ref={chartRef} className="reports-role-chart">
      <svg
        className="reports-role-pie"
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={`${total} access attempts by role`}
      >
        {pieces.length === 1 ? (
          <circle cx={center} cy={center} r={radius} fill={pieces[0].color} tabIndex={-1} {...itemProps(pieces[0].name)} />
        ) : (
          pieces.map((piece) => (
            <path key={piece.name} d={piece.path} fill={piece.color} className={itemClass(piece.name)}
              tabIndex={-1} {...itemProps(piece.name)} />
          ))
        )}
        {pieces.filter((piece) => piece.showLabel).map((piece) => (
          <text
            key={piece.name}
            x={piece.labelX}
            y={piece.labelY}
            className={piece.darkText ? 'is-dark' : ''}
          >
            {piece.share}
          </text>
        ))}
      </svg>
      <ul>
        {pieces.map((piece) => (
          <li key={piece.name} className={itemClass(piece.name)} tabIndex={0} {...itemProps(piece.name)}>
            <i style={{ background: piece.color }} />
            <span>
              {piece.name}
              <strong>
                {piece.count} ({piece.share})
              </strong>
            </span>
          </li>
        ))}
      </ul>
      <ChartTooltip active={active} item={pieces.find((piece) => piece.name === active?.name)} />
    </div>
  );
}
