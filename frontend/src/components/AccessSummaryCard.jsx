import { useMemo, useState } from 'react';
import { rangeDates } from '../utils/accessTrend';
import AccessRangeFilter from './AccessRangeFilter';
import AccessTrendChart from './AccessTrendChart';

/** The dashboards' Access Summary: the Reports trend chart with its date filter.
    history is null when it could not be loaded. */
export default function AccessSummaryCard({ history, isLoading }) {
  const [range, setRange] = useState('all');
  // Expanding hides the card beside it (dashboard.css).
  const [isExpanded, setIsExpanded] = useState(false);
  const { dateFrom } = rangeDates(range);
  const entries = useMemo(() => {
    const firstDay = Number(dateFrom.replaceAll('-', ''));
    return history && history.filter((entry) => entry.day >= firstDay);
  }, [history, dateFrom]);

  return (
    <article className={`reports-visual-card reports-visual-trend dashboard-access-summary${isExpanded ? ' is-expanded' : ''}`}>
      <AccessTrendChart
        key={range}
        title="Access Summary"
        range={range}
        dateFrom={dateFrom}
        entries={entries}
        isLoading={isLoading}
        isExpanded={isExpanded}
        onToggleExpand={() => setIsExpanded((current) => !current)}
        filter={<AccessRangeFilter value={range} onSelect={setRange} />}
      />
    </article>
  );
}
