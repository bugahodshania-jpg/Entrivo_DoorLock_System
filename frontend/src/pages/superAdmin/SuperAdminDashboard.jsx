import {
  CalendarCheck,
  CheckCircle2,
  Users,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import axiosClient from '../../api/axiosClient';
import AccessSummaryCard from '../../components/AccessSummaryCard';
import TableEmptyState from '../../components/TableEmptyState';
import { portalHref } from '../../utils/privileges';
import '../../styles/superAdmin/dashboard.css';

const initialDashboardSummary = {
  totalUsers: 0,
  students: 0,
  faculty: 0,
  activeSchedules: 0,
  grantedAccess: 0,
  deniedToday: 0,
};

function formatNumber(value) {
  return new Intl.NumberFormat('en-US').format(Number(value) || 0);
}

export default function SuperAdminDashboard() {
  const [summary, setSummary] = useState(initialDashboardSummary);
  const [accessHistory, setAccessHistory] = useState(null);
  const [todaySchedules, setTodaySchedules] = useState([]);
  const [recentAccessLogs, setRecentAccessLogs] = useState([]);
  const [overrideRequests, setOverrideRequests] = useState([]);
  const [isSummaryLoading, setIsSummaryLoading] = useState(true);

  useEffect(() => {
    let isActive = true;
    let hasLoaded = false;

    async function loadDashboardSummary() {
      try {
        const response = await axiosClient.get('/api/dashboard_stats.php');

        if (!isActive) {
          return;
        }

        setSummary({
          ...initialDashboardSummary,
          ...response.data.summary,
        });
        setAccessHistory(response.data.accessHistory || null);
        setTodaySchedules(response.data.todaySchedules || []);
        setRecentAccessLogs((response.data.recentAccessLogs || []).slice(0, 5));
        setOverrideRequests(response.data.overrideRequests || response.data.pendingOverrides || []);
        hasLoaded = true;
      } catch {
        // A failed background refresh keeps the last data on screen.
        if (isActive && !hasLoaded) {
          setSummary(initialDashboardSummary);
          setAccessHistory(null);
          setTodaySchedules([]);
          setRecentAccessLogs([]);
          setOverrideRequests([]);
        }
      } finally {
        if (isActive) {
          setIsSummaryLoading(false);
        }
      }
    }

    loadDashboardSummary();
    // Refresh each minute so "Active Schedule Today" follows the clock.
    const refreshTimer = window.setInterval(loadDashboardSummary, 60000);

    return () => {
      isActive = false;
      window.clearInterval(refreshTimer);
    };
  }, []);

  const activeSchedulesNow = todaySchedules.filter((schedule) => schedule.state === 'active');

  const summaryCards = useMemo(
    () => [
      {
        label: 'Access Granted',
        value: summary.grantedAccess,
        detail: (
          <>
            Successful attempts
            <span className="dashboard-summary-online">
              <span aria-hidden="true" />
              Today
            </span>
          </>
        ),
        icon: CheckCircle2,
      },
      {
        label: 'Access Denied',
        value: summary.deniedToday,
        detail: (
          <>
            Denied attempts
            <span className="dashboard-summary-online">
              <span aria-hidden="true" />
              Today
            </span>
          </>
        ),
        icon: XCircle,
      },
    ],
    [summary.deniedToday, summary.grantedAccess],
  );
  return (
    <main className="admin-dashboard" aria-label="Super admin dashboard">
      <section className="dashboard-summary-grid" aria-label="System summary">
        <div className="dashboard-summary-compact">
          <article className="dashboard-summary-card dashboard-summary-card-featured">
            <div className="dashboard-summary-icon" aria-hidden="true">
              <Users size={36} strokeWidth={2.5} />
            </div>
            <div className="dashboard-summary-copy">
              <span className="dashboard-summary-label">Total Users</span>
              <strong>{isSummaryLoading ? '--' : formatNumber(summary.totalUsers)}</strong>
              <small>
                {formatNumber(summary.students)} Students
                <b aria-hidden="true">&middot;</b>
                {formatNumber(summary.faculty)} Faculty
              </small>
            </div>
          </article>

          {summaryCards.map(({ label, value, detail, icon: Icon }) => (
            <article className="dashboard-summary-card" key={label}>
              <div className="dashboard-summary-icon" aria-hidden="true">
                <Icon size={32} strokeWidth={2.4} />
              </div>
              <div className="dashboard-summary-copy">
                <span className="dashboard-summary-label">{label}</span>
                <strong>{isSummaryLoading ? '--' : formatNumber(value)}</strong>
                <small>{detail}</small>
              </div>
            </article>
          ))}
        </div>

        <article className="dashboard-summary-card dashboard-summary-card-wide">
          <div className="dashboard-summary-icon" aria-hidden="true">
            <CalendarCheck size={32} strokeWidth={2.4} />
          </div>
          <div className="dashboard-summary-copy">
            <span className="dashboard-summary-label">Active Schedules</span>
            <strong>{isSummaryLoading ? '--' : formatNumber(summary.activeSchedules)}</strong>
            <small>
              Approved schedules
              <span className="dashboard-summary-online">
                <span aria-hidden="true" />
                Today
              </span>
            </small>
          </div>
        </article>
      </section>

      <section className="dashboard-insights-grid" aria-label="Access and schedule summary">
        <div className="dashboard-insights-main">
          <div className="dashboard-top-row">
            <AccessSummaryCard history={accessHistory} isLoading={isSummaryLoading} />

            <aside className="dashboard-schedule-card dashboard-override-card" aria-label="Override requests">
              <div className="dashboard-panel-header">
                <div>
                  <h2>Override Requests</h2>
                  <p>Approved override schedules for this week only. Resets every Monday.</p>
                </div>
              </div>

              <div className="dashboard-schedule-list">
                {overrideRequests.length ? (
                  overrideRequests.map((override) => (
                    <div
                      className={`dashboard-schedule-item dashboard-schedule-item-${override.state || 'upcoming'}`}
                      key={override.id}
                    >
                      <div className="dashboard-schedule-copy">
                        <span>{override.owner}</span>
                        <strong>{override.time}</strong>
                      </div>
                      <small
                        className={`dashboard-schedule-badge dashboard-schedule-badge-${override.state || 'upcoming'}`}
                      >
                        {override.stateLabel || 'Incoming'}
                      </small>
                    </div>
                  ))
                ) : (
                  <p>No approved override schedules right now.</p>
                )}
              </div>

              <a className="dashboard-schedule-button" href={portalHref('/super-admin/schedules?tab=all&kind=override&status=approved')}>
                View All Overrides
              </a>
            </aside>
          </div>

          <div className="dashboard-insights-bottom">
            <article className="dashboard-recent-card">
            <div className="dashboard-panel-header">
              <div>
                <h2>Today's Access Logs</h2>
              </div>
              <a className="dashboard-text-link" href={portalHref('/super-admin/access-logs')}>
                View All
              </a>
            </div>

            <div className="dashboard-recent-table-wrap">
              <table className="dashboard-recent-table dashboard-access-recent-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Name</th>
                    <th>User ID</th>
                    <th>Method</th>
                    <th>Access Type</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {recentAccessLogs.length ? (
                    recentAccessLogs.map((log) => (
                      <tr key={log.id}>
                        <td>{log.time}</td>
                        <td>
                          <strong>{log.userName || 'Unknown'}</strong>
                        </td>
                        <td>
                          <span className="dashboard-user-id">
                            {log.userIdentifier || '—'}
                          </span>
                        </td>
                        <td>{log.method}</td>
                        <td>{log.accessType}</td>
                        <td>
                          <span className={`dashboard-log-status dashboard-log-status-${log.status}`}>
                            {log.status}
                          </span>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td className="dashboard-recent-empty" colSpan="6">
                        <TableEmptyState description="Recorded access attempts will appear here.">
                          No recent access logs.
                        </TableEmptyState>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            </article>

            <aside className="dashboard-schedule-card" aria-label="Active schedule today">
              <div className="dashboard-panel-header">
                <div>
                  <h2>Active Schedule Today</h2>
                  <p>Approved schedules in progress right now. Updates every minute.</p>
                </div>
              </div>

              <div className="dashboard-schedule-list">
                {activeSchedulesNow.length ? (
                  activeSchedulesNow.map((schedule) => (
                    <div
                      className={`dashboard-schedule-item dashboard-schedule-item-${schedule.state || 'upcoming'}`}
                      key={schedule.id}
                    >
                      <div className="dashboard-schedule-copy">
                        <span>{schedule.owner}</span>
                        <strong>{schedule.time}</strong>
                      </div>
                      <small
                        className={`dashboard-schedule-badge dashboard-schedule-badge-${schedule.state || 'upcoming'}`}
                      >
                        {schedule.stateLabel || 'Incoming'}
                      </small>
                    </div>
                  ))
                ) : (
                  <p>No schedule is active right now.</p>
                )}
              </div>

              <a className="dashboard-schedule-button" href={portalHref('/super-admin/schedules?tab=all&status=approved')}>
                View All Schedule
              </a>
            </aside>
          </div>
        </div>
      </section>
    </main>
  );
}
