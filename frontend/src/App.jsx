import './styles/global/global.css';
import { API_BASE_URL } from './api/axiosClient';
import { useEffect, useLayoutEffect, useState } from 'react';
import { clearRegistrationOutsidePage, verifiedRfidKey } from './utils/registrationSession';
import { saveLoginNotice } from './utils/loginNotice';
import AdminLayout from './pages/admin/AdminLayout.jsx';
import Register from './pages/auth/Register.jsx';
import Login from './pages/auth/Login.jsx';
import Home from './pages/shared/Home.jsx';
import Faqs from './pages/shared/Faqs.jsx';
import NotFound from './pages/shared/NotFound.jsx';
import AccessLogs from './pages/superAdmin/AccessLogs.jsx';
import ActivityLogs from './pages/superAdmin/ActivityLogs.jsx';
import Fingerprint from './pages/superAdmin/Fingerprint.jsx';
import DirectFingerprint from './pages/superAdmin/DirectFingerprint.jsx';
import SensorMemory from './pages/superAdmin/SensorMemory.jsx';
import ManageUsers from './pages/superAdmin/ManageUsers.jsx';
import PendingRegistrations from './pages/superAdmin/PendingRegistrations.jsx';
import DeleteRequests from './pages/superAdmin/DeleteRequests.jsx';
import MyDeleteRequests from './pages/admin/MyDeleteRequests.jsx';
import PendingOverrides from './pages/superAdmin/PendingOverrides.jsx';
import RegisterUser from './pages/superAdmin/RegisterUser.jsx';
import Reports from './pages/superAdmin/Reports.jsx';
import RFIDCards from './pages/superAdmin/RFIDCards.jsx';
import Schedules from './pages/superAdmin/Schedules.jsx';
import Settings from './pages/superAdmin/Settings.jsx';
import ViewProfile from './pages/superAdmin/ViewProfile.jsx';
import SuperAdminDashboard from './pages/superAdmin/SuperAdminDashboard.jsx';
import SuperAdminLayout from './pages/superAdmin/SuperAdminLayout.jsx';
import UserLayout from './pages/user/UserLayout.jsx';
import OverrideNoticeMonitor from './components/OverrideNoticeMonitor.jsx';
import GlobalEnrollmentIdentifyMatch from './components/GlobalEnrollmentIdentifyMatch.jsx';
import UserDashboard from './pages/user/UserDashboard.jsx';
import MyAccount from './pages/user/MyAccount.jsx';
import UserAccessLogs from './pages/user/UserAccessLogs.jsx';
import UserActivityLogs from './pages/user/UserActivityLogs.jsx';
import RequestOverride from './pages/user/RequestOverride.jsx';
import MySchedule from './pages/user/MySchedule.jsx';
import StudentDashboard from './pages/student/StudentDashboard.jsx';
import {
  firstAllowedPortalPath,
  firstAllowedSuperAdminPath,
  privilegeForPath,
  userHasPrivilege,
} from './utils/privileges';
import { usePageNavigation } from './hooks/usePageNavigation';
import './styles/global/responsive.css';

const superAdminRoutes = {
  '/super-admin/dashboard': SuperAdminDashboard,
  '/super-admin/manage-users': ManageUsers,
  '/super-admin/pending-registrations': PendingRegistrations,
  '/super-admin/register-user': RegisterUser,
  '/super-admin/fingerprint': Fingerprint,
  '/super-admin/fingerprint-direct': DirectFingerprint,
  '/super-admin/sensor-memory': SensorMemory,
  '/super-admin/rfid-cards': RFIDCards,
  '/super-admin/schedules': Schedules,
  '/super-admin/pending-overrides': PendingOverrides,
  '/super-admin/delete-requests': DeleteRequests,
  '/super-admin/access-logs': AccessLogs,
  '/super-admin/login-logs': ActivityLogs,
  '/super-admin/activity-logs': ActivityLogs,
  '/super-admin/system-logs': ActivityLogs,
  '/super-admin/reports': Reports,
  '/super-admin/profile': ViewProfile,
  '/super-admin/settings': Settings,
};

const adminRoutes = Object.fromEntries(
  Object.entries(superAdminRoutes)
    .filter(([route]) => route !== '/super-admin/delete-requests' && route !== '/super-admin/sensor-memory')
    .map(([route, page]) => [route.replace('/super-admin', '/admin'), page]),
);
adminRoutes['/admin/delete-requests'] = MyDeleteRequests;

const userPortalRoutes = {
  '/user/dashboard': UserDashboard,
  '/user/my-account': MyAccount,
  '/user/access-logs': UserAccessLogs,
  '/user/login-logs': UserActivityLogs,
  '/user/activity-logs': UserActivityLogs,
  '/user/system-logs': UserActivityLogs,
  '/user/request-override': RequestOverride,
  '/user/my-schedule': MySchedule,
};

// Monitoring-only portal for students; reuses the faculty/staff log and account pages.
const studentPortalRoutes = {
  '/student/dashboard': StudentDashboard,
  '/student/access-logs': UserAccessLogs,
  '/student/login-logs': UserActivityLogs,
  '/student/activity-logs': UserActivityLogs,
  '/student/profile': MyAccount,
};

const portalRoutes = { ...superAdminRoutes, ...adminRoutes, ...userPortalRoutes, ...studentPortalRoutes };
const publicPaths = ['/', '/login', '/faqs', '/register'];

// Pages switch without a reload within the portals and within the public site.
// Signing in or out crosses between them, and loads everything again.
function canSwitchPage(from, to) {
  return (Object.hasOwn(portalRoutes, from) && Object.hasOwn(portalRoutes, to))
    || (publicPaths.includes(from) && publicPaths.includes(to));
}

function getStoredUser() {
  const savedUser =
    window.localStorage.getItem('entrivo_user') ||
    window.sessionStorage.getItem('entrivo_user');

  if (!savedUser) {
    return null;
  }

  try {
    return JSON.parse(savedUser);
  } catch {
    window.localStorage.removeItem('entrivo_user');
    window.sessionStorage.removeItem('entrivo_user');
    return null;
  }
}

function getStoredUserLocation() {
  if (window.localStorage.getItem('entrivo_user')) {
    return window.localStorage;
  }

  if (window.sessionStorage.getItem('entrivo_user')) {
    return window.sessionStorage;
  }

  return null;
}

function logout(reasonMessage = '') {
  const savedUser =
    window.localStorage.getItem('entrivo_user') ||
    window.sessionStorage.getItem('entrivo_user');

  if (savedUser) {
    try {
      const storedUser = JSON.parse(savedUser);
      if (storedUser?.id && storedUser?.username) {
        fetch(`${API_BASE_URL}/api/auth.php`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'logout',
            user_id: storedUser.id,
            username: storedUser.username,
          }),
          keepalive: true,
        }).catch(() => {});
      }
    } catch {
      // Continue logout even if the stored profile cannot be read.
    }
  }

  window.localStorage.removeItem('entrivo_user');
  window.sessionStorage.removeItem('entrivo_user');

  saveLoginNotice(window.sessionStorage, reasonMessage);

  window.location.assign('/login');
}

export default function App() {
  const navigationId = usePageNavigation(canSwitchPage);
  const path = window.location.pathname;
  const [user, setUser] = useState(() => getStoredUser());

  useLayoutEffect(() => {
    const clearOutsideRegistration = () => {
      clearRegistrationOutsidePage(window.location.pathname, window.sessionStorage);
    };
    clearOutsideRegistration();
    // A page restored with Back/Forward may not remount its React components.
    window.addEventListener('pageshow', clearOutsideRegistration);

    function clearOnExitLink(event) {
      if (window.location.pathname !== '/register' || event.defaultPrevented
        || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!link || link.target === '_blank' || link.hasAttribute('download')) return;
      const destination = new URL(link.href, window.location.href);
      if (destination.origin === window.location.origin) {
        clearRegistrationOutsidePage(destination.pathname, window.sessionStorage);
      }
    }
    document.addEventListener('click', clearOnExitLink);
    return () => {
      window.removeEventListener('pageshow', clearOutsideRegistration);
      document.removeEventListener('click', clearOnExitLink);
    };
  }, [path]);

  useEffect(() => {
    if (!user?.id || path === '/' || path === '/login' || path === '/register') {
      return undefined;
    }

    let isActive = true;

    async function refreshUser() {
      try {
        const response = await fetch(`${API_BASE_URL}/api/auth.php?user_id=${encodeURIComponent(user.id)}`);
        const data = await response.json();

        if (!response.ok) {
          if (data?.code === 'super_admin_session_taken' || response.status === 409) {
            logout(data?.message || 'Another Super Admin is currently active. Only one Super Admin can be active at a time. Please try again later.');
            return;
          }

          throw new Error(data.message || 'Unable to refresh user profile.');
        }

        if (!isActive) {
          return;
        }

        const refreshedUser = {
          ...user,
          ...data.user,
        };
        const storage = getStoredUserLocation();
        storage?.setItem('entrivo_user', JSON.stringify(refreshedUser));
        setUser(refreshedUser);
      } catch {
        // Keep the currently stored login data if the profile refresh is unavailable.
      }
    }

    refreshUser();

    return () => {
      isActive = false;
    };
  }, [path, user?.id]);

  useEffect(() => {
    if (user?.role !== 'super_admin' || !user?.id) {
      return undefined;
    }

    let isActive = true;

    async function sendHeartbeat() {
      try {
        const response = await fetch(`${API_BASE_URL}/api/auth.php`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'super_admin_heartbeat',
            user_id: user.id,
          }),
        });
        const data = await response.json().catch(() => ({}));

        if (!isActive) {
          return;
        }

        if (!response.ok || data?.code === 'super_admin_session_taken') {
          logout(data?.message || 'Another Super Admin is currently active. Only one Super Admin can be active at a time. Please try again later.');
        }
      } catch {
        // Ignore transient heartbeat failures; the next tick retries.
      }
    }

    sendHeartbeat();
    const intervalId = window.setInterval(sendHeartbeat, 30000);

    return () => {
      isActive = false;
      window.clearInterval(intervalId);
    };
  }, [user?.id, user?.role]);

  if (path === '/') {
    return <Home key={navigationId} />;
  }

  if (path === '/login') {
    return <Login key={navigationId} />;
  }

  if (path === '/faqs') {
    return <Faqs key={navigationId} />;
  }

  if (path === '/register') {
    if (!window.sessionStorage.getItem(verifiedRfidKey)) {
      window.location.replace('/?signup=1');
      return null;
    }
    return <Register key={navigationId} />;
  }

  if (superAdminRoutes[path]) {
    if (user?.role === 'admin') {
      window.location.replace(`${path.replace('/super-admin', '/admin')}${window.location.search}`);
      return null;
    }

    if (user?.role !== 'super_admin') {
      window.location.replace('/login');
      return null;
    }

    const requiredPrivilege = privilegeForPath(path);

    if (requiredPrivilege && !userHasPrivilege(user, requiredPrivilege)) {
      window.location.replace(firstAllowedSuperAdminPath(user));
      return null;
    }

    const SuperAdminPage = superAdminRoutes[path];

    return (
      <>
        <SuperAdminLayout user={user} onLogout={logout} navigationId={navigationId}>
          <SuperAdminPage key={navigationId} user={user} onLogout={logout} />
        </SuperAdminLayout>
        <OverrideNoticeMonitor user={user} />
        <GlobalEnrollmentIdentifyMatch user={user} />
      </>
    );
  }

  if (adminRoutes[path]) {
    if (user?.role === 'super_admin') {
      window.location.replace(`${path.replace('/admin', '/super-admin')}${window.location.search}`);
      return null;
    }

    if (user?.role !== 'admin') {
      window.location.replace('/login');
      return null;
    }

    const requiredPrivilege = privilegeForPath(path);

    if (requiredPrivilege && !userHasPrivilege(user, requiredPrivilege)) {
      window.location.replace(firstAllowedPortalPath(user));
      return null;
    }

    const AdminPage = adminRoutes[path];

    return (
      <>
        <AdminLayout user={user} onLogout={logout} navigationId={navigationId}>
          <AdminPage key={navigationId} user={user} onLogout={logout} />
        </AdminLayout>
        <OverrideNoticeMonitor user={user} />
        <GlobalEnrollmentIdentifyMatch user={user} />
      </>
    );
  }

  if (userPortalRoutes[path]) {
    const isFacultyOrStaff = user?.role === 'faculty' || user?.role === 'staff';

    if (!isFacultyOrStaff) {
      window.location.replace('/login');
      return null;
    }

    const UserPage = userPortalRoutes[path];

    return (
      <>
        <UserLayout user={user} onLogout={logout} navigationId={navigationId}>
          <UserPage key={navigationId} user={user} onLogout={logout} />
        </UserLayout>
        <OverrideNoticeMonitor user={user} />
      </>
    );
  }

  if (studentPortalRoutes[path]) {
    if (user?.role !== 'student') {
      window.location.replace('/login');
      return null;
    }

    const StudentPage = studentPortalRoutes[path];

    return (
      <UserLayout user={user} onLogout={logout} navigationId={navigationId}>
        <StudentPage key={navigationId} user={user} onLogout={logout} />
      </UserLayout>
    );
  }

  return <NotFound />;
}
