import {
  Database,
  DoorClosed,
  Eye,
  EyeOff,
  Fingerprint,
  History,
  IdCard,
  Pencil,
  RefreshCcw,
  Save,
  ShieldCheck,
  Siren,
  UserCircle,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import axiosClient from '../../api/axiosClient';
import { formatDateTimeInManila } from '../../utils/dateTime';
import { useActionConfirm } from '../../components/ActionConfirm';
import ErrorNoticeModal from '../../components/ErrorNoticeModal';
import { DoorControlPanel } from '../../components/DoorStatusCard';
import OverrideCardsTab from '../../components/OverrideCardsTab';
import { useDoorStatus } from '../../hooks/useDoorStatus';
import { userHasPrivilege } from '../../utils/privileges';
import SensorMemory from './SensorMemory';
import '../../styles/superAdmin/dashboard.css';
import '../../styles/superAdmin/settings.css';
import '../../styles/superAdmin/rfid.css';

function formatPasswordLastUpdated(profile) {
  if (profile?.password_last_updated_label) {
    return profile.password_last_updated_label;
  }

  const timestamp = profile?.password_updated_at || profile?.created_at;

  if (!timestamp) {
    return 'Not available';
  }

  const formatted = formatDateTimeInManila(timestamp);
  return formatted === '—' ? 'Not available' : formatted;
}

const settingsTabByHash = {
  '#admin-information': 'admin',
  '#access-policy': 'access',
  '#door-control': 'door',
  '#emergency-card': 'emergency',
  '#override-cards': 'override',
  '#sensor-memory': 'sensor',
};

const settingsHashByTab = Object.fromEntries(
  Object.entries(settingsTabByHash).map(([hash, tab]) => [tab, hash]),
);

function getSettingsTabFromHash() {
  return settingsTabByHash[window.location.hash] || 'admin';
}

export default function Settings({ user }) {
  const confirmAction = useActionConfirm();
  const [saveNotice, setSaveNotice] = useState('');
  const [activeTab, setActiveTab] = useState(() => getSettingsTabFromHash());
  const [adminProfile, setAdminProfile] = useState(null);
  const [adminProfileError, setAdminProfileError] = useState('');
  const [isAdminProfileLoading, setIsAdminProfileLoading] = useState(false);
  const [isEditingAdminProfile, setIsEditingAdminProfile] = useState(false);
  const [isEditingAdminPassword, setIsEditingAdminPassword] = useState(false);
  const [isSavingAdminProfile, setIsSavingAdminProfile] = useState(false);
  const [isCheckingCurrentPassword, setIsCheckingCurrentPassword] = useState(false);
  const [currentPasswordValidationMessage, setCurrentPasswordValidationMessage] = useState('');
  const [adminPasswordErrors, setAdminPasswordErrors] = useState({
    current_password: '',
    new_password: '',
    confirm_password: '',
    general: '',
  });
  const [passwordVisibility, setPasswordVisibility] = useState({
    current_password: false,
    new_password: false,
    confirm_password: false,
  });
  const [adminProfileForm, setAdminProfileForm] = useState({
    sex: '',
    age: '',
    province: '',
    city_municipality: '',
    barangay: '',
    street_address: '',
    current_password: '',
    new_password: '',
    confirm_password: '',
  });

  useEffect(() => {
    function handleHashChange() {
      setActiveTab(getSettingsTabFromHash());
    }

    window.addEventListener('hashchange', handleHashChange);

    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  useEffect(() => {
    if (!saveNotice) {
      return undefined;
    }

    const timeoutId = window.setTimeout(() => {
      setSaveNotice('');
    }, 10000);

    return () => window.clearTimeout(timeoutId);
  }, [saveNotice]);

  const tabs = useMemo(
    () => [
      { key: 'admin', label: 'Admin information', icon: UserCircle },
      { key: 'access', label: 'Access policy', icon: ShieldCheck },
      { key: 'door', label: 'Door control', icon: DoorClosed },
      // Only a Super Admin can view or change the emergency card.
      ...(user?.role === 'super_admin' ? [{ key: 'emergency', label: 'Emergency card', icon: Siren }] : []),
      // Override access cards (card + fingerprint): Super Admin only too.
      ...(user?.role === 'super_admin' ? [{ key: 'override', label: 'Override cards', icon: IdCard }] : []),
      // The Sensor Memory module, for the same accounts that can open its page.
      ...(user?.role === 'super_admin' && userHasPrivilege(user, 'fingerprint')
        ? [{ key: 'sensor', label: 'Sensor memory', icon: Database }] : []),
    ],
    [user],
  );
  // A tab this account cannot open (e.g. #emergency-card for an Admin) shows the first one.
  const shownTab = tabs.some((tab) => tab.key === activeTab) ? activeTab : 'admin';

  const adminDisplayName = useMemo(() => {
    const fullName = [
      user?.first_name,
      user?.middle_name,
      user?.last_name,
      user?.extension_name,
    ]
      .filter(Boolean)
      .join(' ');

    return fullName || user?.username || 'Not available';
  }, [user]);

  const employeeIdValue = useMemo(() => {
    return (
      user?.employee_id ||
      user?.employeeId ||
      adminProfile?.employee_id ||
      adminProfile?.employeeId ||
      'Not available'
    );
  }, [adminProfile, user]);

  const roleLabelValue = useMemo(() => {
    return user?.role ? String(user.role).replace(/_/g, ' ') : 'Not available';
  }, [user]);

  const passwordLastUpdatedLabel = useMemo(() => {
    return formatPasswordLastUpdated(adminProfile);
  }, [adminProfile]);

  useEffect(() => {
    if (!user?.id) {
      setAdminProfile(null);
      setAdminProfileError('');
      return undefined;
    }

    let isActive = true;

    async function loadAdminProfile() {
      setIsAdminProfileLoading(true);
      try {
        const response = await axiosClient.get(
          `/api/admin_profile.php?user_id=${encodeURIComponent(user.id)}`,
        );

        if (!isActive) {
          return;
        }

        const profile = response.data?.profile || null;
        setAdminProfile(profile);
        setAdminProfileError('');
        setAdminProfileForm((current) => ({
          ...current,
          sex: profile?.sex ?? '',
          age: profile?.age ?? '',
          province: profile?.province ?? '',
          city_municipality: profile?.city_municipality ?? '',
          barangay: profile?.barangay ?? '',
          street_address: profile?.street_address ?? '',
        }));
      } catch (error) {
        if (!isActive) {
          return;
        }

        setAdminProfile(null);
        setAdminProfileError(
          error?.response?.data?.message || 'Unable to load admin profile information right now.',
        );
      } finally {
        if (isActive) {
          setIsAdminProfileLoading(false);
        }
      }
    }

    loadAdminProfile();

    return () => {
      isActive = false;
    };
  }, [user?.id]);

  const adminPersonalInfo = useMemo(() => {
    return [
      { label: 'Name', value: adminDisplayName },
      { label: 'Sex', value: adminProfile?.sex || 'Not available' },
      {
        label: 'Age',
        value: adminProfile?.age != null && adminProfile?.age !== '' ? String(adminProfile.age) : 'Not available',
      },
      {
        label: 'Contact number',
        value: adminProfile?.contact_number || 'Not available',
      },
    ];
  }, [adminDisplayName, adminProfile]);

  const adminAddressInfo = useMemo(() => {
    return [
      { label: 'Street address', value: adminProfile?.street_address || 'Not available' },
      { label: 'Barangay', value: adminProfile?.barangay || 'Not available' },
      { label: 'City / Municipality', value: adminProfile?.city_municipality || 'Not available' },
      { label: 'Province', value: adminProfile?.province || 'Not available' },
    ];
  }, [adminProfile]);

  const adminAccountInfo = useMemo(() => {
    return [
      { label: 'Username', value: user?.username || 'Not available' },
      { label: 'Employee ID', value: employeeIdValue },
      { label: 'Email', value: user?.email || 'Not available' },
      { label: 'Role', value: roleLabelValue },
    ];
  }, [employeeIdValue, roleLabelValue, user]);

  const adminSecurityOverview = useMemo(() => {
    const fingerprintCount = Number(adminProfile?.fingerprint_count);
    const rfidCount = Number(adminProfile?.rfid_count);

    return [
      {
        label: 'Password Protected',
        value: 'Your account is secured',
        icon: ShieldCheck,
      },
      {
        label: 'Registered Fingerprints',
        value: Number.isFinite(fingerprintCount)
          ? fingerprintCount === 0
            ? 'None enrolled'
            : `${fingerprintCount} active`
          : 'Not available',
        icon: Fingerprint,
      },
      {
        label: 'Registered RFID Cards',
        value: Number.isFinite(rfidCount)
          ? rfidCount === 0
            ? 'None issued'
            : `${rfidCount} active`
          : 'Not available',
        icon: IdCard,
      },
    ];
  }, [adminProfile]);

  const adminEditReadonlyFields = useMemo(
    () => [
      { label: 'Full name', value: adminDisplayName },
      { label: 'Username', value: user?.username || 'Not available' },
      { label: 'Employee ID', value: employeeIdValue },
      { label: 'Email', value: user?.email || 'Not available' },
      { label: 'Role', value: roleLabelValue },
    ],
    [adminDisplayName, employeeIdValue, roleLabelValue, user],
  );

  function updateAdminProfileForm(key, value) {
    setAdminProfileForm((current) => ({
      ...current,
      [key]: value,
    }));

    if (['current_password', 'new_password', 'confirm_password'].includes(key)) {
      setAdminPasswordErrors((current) => ({
        ...current,
        [key]: '',
        general: '',
      }));
    }

    if (key === 'current_password') {
      setCurrentPasswordValidationMessage('');
    }
  }

  function resetAdminPasswordErrors() {
    setAdminPasswordErrors({
      current_password: '',
      new_password: '',
      confirm_password: '',
      general: '',
    });
  }

  function resetAdminPasswordFields() {
    setAdminProfileForm((current) => ({
      ...current,
      current_password: '',
      new_password: '',
      confirm_password: '',
    }));
    setPasswordVisibility({
      current_password: false,
      new_password: false,
      confirm_password: false,
    });
    resetAdminPasswordErrors();
  }

  async function validateCurrentPassword(showRequiredMessage = false) {
    if (!user?.id) {
      return false;
    }

    const currentPassword = String(adminProfileForm.current_password || '').trim();

    if (currentPassword === '') {
      setCurrentPasswordValidationMessage('');

      if (showRequiredMessage) {
        setAdminPasswordErrors((current) => ({
          ...current,
          current_password: 'Current password is required to change the password.',
        }));
      }

      return false;
    }

    setIsCheckingCurrentPassword(true);
    setCurrentPasswordValidationMessage('');

    try {
      await axiosClient.post('/api/admin_profile.php', {
        user_id: user.id,
        current_password: currentPassword,
        validate_current_password: true,
      });

      setAdminPasswordErrors((current) => ({
        ...current,
        current_password: '',
      }));
      setCurrentPasswordValidationMessage('Current password matched.');
      return true;
    } catch (error) {
      const errorMessage = error?.response?.data?.message || 'Unable to validate current password.';
      setCurrentPasswordValidationMessage('');
      setAdminPasswordErrors((current) => ({
        ...current,
        current_password:
          errorMessage === 'Current password is required.'
            ? 'Current password is required to change the password.'
            : errorMessage,
      }));
      return false;
    } finally {
      setIsCheckingCurrentPassword(false);
    }
  }

  function handleStartAdminPasswordEdit() {
    setIsEditingAdminPassword(true);
    setAdminProfileError('');
    resetAdminPasswordErrors();
    setCurrentPasswordValidationMessage('');
  }

  function handleCancelAdminPasswordEdit() {
    setIsEditingAdminPassword(false);
    resetAdminPasswordFields();
    setAdminProfileError('');
    setCurrentPasswordValidationMessage('');
  }

  function togglePasswordVisibility(fieldKey) {
    setPasswordVisibility((current) => ({
      ...current,
      [fieldKey]: !current[fieldKey],
    }));
  }

  function handleStartAdminProfileEdit() {
    setIsEditingAdminProfile(true);
    setSaveNotice('');
    setAdminProfileError('');
  }

  function handleCancelAdminProfileEdit() {
    setIsEditingAdminProfile(false);
    setAdminProfileForm((current) => ({
      ...current,
      sex: adminProfile?.sex ?? '',
      age: adminProfile?.age ?? '',
      province: adminProfile?.province ?? '',
      city_municipality: adminProfile?.city_municipality ?? '',
      barangay: adminProfile?.barangay ?? '',
      street_address: adminProfile?.street_address ?? '',
    }));
    setAdminProfileError('');
  }

  async function handleSaveAdminInfo() {
    if (!user?.id) {
      return;
    }

    const confirmed = await confirmAction({
      title: 'Update profile',
      message: 'Are you sure you want to update this profile?',
    });
    if (!confirmed) {
      return;
    }

    setIsSavingAdminProfile(true);
    try {
      await axiosClient.post('/api/admin_profile.php', {
        user_id: user.id,
        sex: adminProfileForm.sex,
        age: adminProfileForm.age,
        province: adminProfileForm.province,
        city_municipality: adminProfileForm.city_municipality,
        barangay: adminProfileForm.barangay,
        street_address: adminProfileForm.street_address,
      });

      const refreshed = await axiosClient.get(
        `/api/admin_profile.php?user_id=${encodeURIComponent(user.id)}`,
      );
      setAdminProfile(refreshed.data?.profile || null);
      setIsEditingAdminProfile(false);
      resetAdminPasswordFields();
      setAdminProfileError('');
      setSaveNotice('Admin information updated.');
    } catch (error) {
      setAdminProfileError(
        error?.response?.data?.message || 'Unable to update admin information right now.',
      );
    } finally {
      setIsSavingAdminProfile(false);
    }
  }

  async function handleSaveAdminPassword() {
    if (!user?.id) {
      return;
    }

    const confirmed = await confirmAction({
      title: 'Update password',
      message: 'Are you sure you want to update this password?',
    });
    if (!confirmed) {
      return;
    }

    const currentPassword = String(adminProfileForm.current_password || '');
    const newPassword = String(adminProfileForm.new_password || '');
    const confirmPassword = String(adminProfileForm.confirm_password || '');
    const nextErrors = {
      current_password: '',
      new_password: '',
      confirm_password: '',
      general: '',
    };

    if (currentPassword.trim() === '') {
      nextErrors.current_password = 'Current password is required to change the password.';
    }

    if (newPassword.trim() === '') {
      nextErrors.new_password = 'New password is required.';
    } else if (newPassword.length < 6) {
      nextErrors.new_password = 'New password must be at least 6 characters long.';
    }

    if (newPassword !== confirmPassword) {
      nextErrors.confirm_password = 'New password and confirm password do not match.';
    }

    if (
      nextErrors.current_password ||
      nextErrors.new_password ||
      nextErrors.confirm_password ||
      nextErrors.general
    ) {
      setAdminPasswordErrors(nextErrors);
      return;
    }

    const isCurrentPasswordValid = await validateCurrentPassword(true);

    if (!isCurrentPasswordValid) {
      return;
    }

    const preservedProfile = adminProfile || {};

    setIsSavingAdminProfile(true);
    resetAdminPasswordErrors();
    try {
      await axiosClient.post('/api/admin_profile.php', {
        user_id: user.id,
        // Preserve existing admin info so password changes don't overwrite it.
        sex: preservedProfile.sex ?? null,
        age: preservedProfile.age ?? null,
        province: preservedProfile.province ?? null,
        city_municipality: preservedProfile.city_municipality ?? null,
        barangay: preservedProfile.barangay ?? null,
        street_address: preservedProfile.street_address ?? null,
        current_password: currentPassword,
        new_password: newPassword,
      });

      const refreshed = await axiosClient.get(
        `/api/admin_profile.php?user_id=${encodeURIComponent(user.id)}`,
      );
      setAdminProfile(refreshed.data?.profile || null);
      resetAdminPasswordFields();
      setIsEditingAdminPassword(false);
      setAdminProfileError('');
      setSaveNotice('Password updated.');
    } catch (error) {
      const errorMessage = error?.response?.data?.message || 'Unable to update password right now.';

      if (errorMessage === 'Current password is required to change the password.') {
        setAdminPasswordErrors((current) => ({
          ...current,
          current_password: errorMessage,
        }));
      } else if (errorMessage === 'Current password is incorrect.') {
        setAdminPasswordErrors((current) => ({
          ...current,
          current_password: errorMessage,
        }));
      } else if (
        errorMessage === 'New password is required.' ||
        errorMessage === 'New password must be at least 6 characters long.'
      ) {
        setAdminPasswordErrors((current) => ({
          ...current,
          new_password: errorMessage,
        }));
      } else {
        setAdminPasswordErrors((current) => ({
          ...current,
          general: errorMessage,
        }));
      }
    } finally {
      setIsSavingAdminProfile(false);
    }
  }

  function handleSelectTab(tabKey) {
    setActiveTab(tabKey);
    window.history.replaceState(null, '', `${window.location.pathname}${settingsHashByTab[tabKey] || ''}`);
  }

  function renderPasswordField(fieldKey, label, placeholder, disabled, errorText = '') {
    const isVisible = passwordVisibility[fieldKey];

    return (
      <div className={`settings-admin-edit-field${errorText ? ' settings-admin-edit-field-error' : ''}`}>
        <dt>{label}</dt>
        <dd>
          <div className="settings-password-input-wrap">
            <input
              type={isVisible ? 'text' : 'password'}
              placeholder={placeholder}
              value={adminProfileForm[fieldKey]}
              onChange={(event) => updateAdminProfileForm(fieldKey, event.target.value)}
              disabled={disabled}
            />
            {!disabled ? (
              <button
                type="button"
                className="settings-password-toggle"
                onClick={() => togglePasswordVisibility(fieldKey)}
                disabled={disabled}
                aria-label={`${isVisible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
                aria-pressed={isVisible}
              >
                {isVisible ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
              </button>
            ) : null}
          </div>
          {errorText ? <small className="settings-admin-field-error">{errorText}</small> : null}
        </dd>
      </div>
    );
  }

  return (
    <main className="admin-dashboard settings-page" aria-label="System settings">
      <section className="settings-hero" aria-label="Settings overview">
        <div>
          <p className="admin-dashboard-eyebrow">System settings</p>
          <h2>Account details, the door&apos;s access rules, and door control.</h2>
          <p>
            Update the signed-in administrator profile and password, review who can enter and when,
            and control the door&apos;s scheduling and lock.
          </p>
        </div>
      </section>

      {saveNotice ? (
        <section className="settings-notice" aria-live="polite">
          <span>{saveNotice}</span>
          <button
            type="button"
            className="settings-notice-close"
            onClick={() => setSaveNotice('')}
            aria-label="Dismiss message"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </section>
      ) : null}

      <nav className="settings-tabs" role="tablist" aria-label="Settings sections">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            className={`settings-tab${shownTab === tab.key ? ' is-active' : ''}`}
            aria-selected={shownTab === tab.key}
            onClick={() => handleSelectTab(tab.key)}
          >
            <tab.icon size={16} aria-hidden="true" />
            {tab.label}
          </button>
        ))}
      </nav>

      <section className="settings-grid" aria-label="Settings panels">
        {shownTab === 'admin' ? (
        <article className="settings-card" role="tabpanel" aria-label="Admin information">
          <div className="dashboard-panel-header">
            <div>
              <span>Admin information</span>
              <p>Details for the currently signed-in administrator account.</p>
            </div>
          </div>

          <div className="settings-admin-dashboard">
            <section className="settings-admin-profile-summary" aria-label="Admin profile summary">
              <div className="settings-admin-profile-avatar">
                <UserCircle size={84} strokeWidth={1.3} aria-hidden="true" />
              </div>

              <h3 className="settings-admin-profile-name">{adminDisplayName}</h3>
              <span className="settings-admin-profile-role">
                <ShieldCheck size={14} aria-hidden="true" />
                {roleLabelValue}
              </span>

              <div className="settings-admin-profile-meta">
                <span>Employee ID</span>
                <strong>{employeeIdValue}</strong>
              </div>

              <button
                type="button"
                className="settings-admin-profile-edit-button"
                onClick={handleStartAdminProfileEdit}
                disabled={isAdminProfileLoading || isSavingAdminProfile}
              >
                <Pencil size={18} aria-hidden="true" />
                Edit Profile
              </button>
            </section>

            <section className="settings-admin-card settings-admin-personal-card" aria-label="Personal information">
              <header className="settings-admin-card-header">
                <h4>Profile Details</h4>
                <button
                  type="button"
                  className="settings-secondary-button settings-admin-edit-button"
                  onClick={handleStartAdminProfileEdit}
                  disabled={isAdminProfileLoading || isSavingAdminProfile}
                >
                  <Pencil size={16} aria-hidden="true" />
                  Edit
                </button>
              </header>

              <div className="settings-admin-review-stack">
                <section className="pending-registration-review-card">
                  <h3>Personal Information</h3>
                  <dl>
                    {adminPersonalInfo.map((item) => (
                      <div key={item.label}>
                        <dt>{item.label}</dt>
                        <dd>{item.value}</dd>
                      </div>
                    ))}
                  </dl>
                </section>

                <section className="pending-registration-review-card">
                  <h3>Address</h3>
                  <dl>
                    {adminAddressInfo.map((item) => (
                      <div key={item.label}>
                        <dt>{item.label}</dt>
                        <dd>{item.value}</dd>
                      </div>
                    ))}
                  </dl>
                </section>

                <section className="pending-registration-review-card">
                  <h3>Account Information</h3>
                  <dl>
                    {adminAccountInfo.map((item) => (
                      <div key={item.label}>
                        <dt>{item.label}</dt>
                        <dd>{item.value}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              </div>
            </section>

            <section className="settings-admin-card settings-admin-overview-card" aria-label="Security overview">
              <header className="settings-admin-card-header">
                <h4>Security Overview</h4>
              </header>

              <div className="settings-admin-overview-grid">
                {adminSecurityOverview.map(({ label, value, icon: Icon }) => (
                  <div className="settings-admin-overview-item" key={label}>
                    <span className="settings-admin-overview-icon" aria-hidden="true">
                      <Icon size={20} />
                    </span>
                    <div className="settings-admin-overview-body">
                      <strong>{label}</strong>
                      <span>{value}</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <section className="settings-admin-card settings-admin-security-card" aria-label="Change password">
              <header className="settings-admin-card-header settings-admin-card-header-security">
                <h4>Change Password</h4>
                <button
                  type="button"
                  className="settings-secondary-button settings-admin-edit-button"
                  onClick={isEditingAdminPassword ? handleCancelAdminPasswordEdit : handleStartAdminPasswordEdit}
                  disabled={isSavingAdminProfile || isAdminProfileLoading}
                >
                  <ShieldCheck size={16} aria-hidden="true" />
                  {isEditingAdminPassword ? 'Cancel' : 'Update Password'}
                </button>
              </header>

              <div className="settings-admin-review-stack">
                <section className="pending-registration-review-card settings-admin-password-card">
                  <h3>Password</h3>
                  <dl>
                    {!isEditingAdminPassword ? (
                      <>
                        <div>
                          <dt>Current password</dt>
                          <dd>**********</dd>
                        </div>
                        <div>
                          <dt>Last updated</dt>
                          <dd>{passwordLastUpdatedLabel}</dd>
                        </div>
                      </>
                    ) : (
                      <>
                        <div
                          className={`settings-admin-edit-field${
                            adminPasswordErrors.current_password ? ' settings-admin-edit-field-error' : ''
                          }`}
                        >
                          <dt>Current password</dt>
                          <dd>
                            <div className="settings-password-input-wrap">
                              <input
                                type={passwordVisibility.current_password ? 'text' : 'password'}
                                placeholder="Enter current password"
                                value={adminProfileForm.current_password}
                                onChange={(event) => updateAdminProfileForm('current_password', event.target.value)}
                                onBlur={() => {
                                  if (adminProfileForm.current_password.trim() !== '') {
                                    validateCurrentPassword();
                                  }
                                }}
                                disabled={isSavingAdminProfile || isAdminProfileLoading}
                              />
                              <button
                                type="button"
                                className="settings-password-toggle"
                                onClick={() => togglePasswordVisibility('current_password')}
                                disabled={isSavingAdminProfile || isAdminProfileLoading}
                                aria-label={`${
                                  passwordVisibility.current_password ? 'Hide' : 'Show'
                                } current password`}
                                aria-pressed={passwordVisibility.current_password}
                              >
                                {passwordVisibility.current_password ? (
                                  <EyeOff size={16} aria-hidden="true" />
                                ) : (
                                  <Eye size={16} aria-hidden="true" />
                                )}
                              </button>
                            </div>
                            <small className="settings-admin-security-note">
                              Last updated: {passwordLastUpdatedLabel}
                            </small>
                            {isCheckingCurrentPassword ? (
                              <small className="settings-admin-security-checking">
                                Checking current password...
                              </small>
                            ) : null}
                            {currentPasswordValidationMessage && !adminPasswordErrors.current_password ? (
                              <small className="settings-admin-security-success">
                                {currentPasswordValidationMessage}
                              </small>
                            ) : null}
                            {adminPasswordErrors.current_password ? (
                              <small className="settings-admin-field-error">
                                {adminPasswordErrors.current_password}
                              </small>
                            ) : null}
                          </dd>
                        </div>
                        {renderPasswordField(
                          'new_password',
                          'New password',
                          'Enter new password',
                          isSavingAdminProfile || isAdminProfileLoading,
                          adminPasswordErrors.new_password,
                        )}
                        {renderPasswordField(
                          'confirm_password',
                          'Confirm password',
                          'Confirm new password',
                          isSavingAdminProfile || isAdminProfileLoading,
                          adminPasswordErrors.confirm_password,
                        )}
                      </>
                    )}
                  </dl>
                </section>
              </div>

              {adminPasswordErrors.general ? (
                <p className="settings-admin-error settings-admin-error-inline">
                  {adminPasswordErrors.general}
                </p>
              ) : null}

              {isEditingAdminPassword ? (
                <div className="settings-admin-security-actions">
                  <button
                    type="button"
                    className="pending-registration-approve"
                    onClick={handleSaveAdminPassword}
                    disabled={isSavingAdminProfile || isAdminProfileLoading}
                  >
                    <ShieldCheck size={16} aria-hidden="true" />
                    {isSavingAdminProfile ? 'Updating...' : 'Change Password'}
                  </button>
                </div>
              ) : null}
            </section>
          </div>

          {isEditingAdminProfile ? (
            <div
              className="pending-registration-review-backdrop settings-admin-edit-backdrop"
              role="presentation"
              onClick={handleCancelAdminProfileEdit}
            >
              <form
                className="pending-registration-review settings-admin-edit-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby="settings-admin-edit-title"
                onClick={(event) => event.stopPropagation()}
                onSubmit={(event) => {
                  event.preventDefault();
                  handleSaveAdminInfo();
                }}
              >
                <header>
                  <div>
                    <h2 id="settings-admin-edit-title">Edit Admin Information</h2>
                    <p>Update personal and address details for this account.</p>
                  </div>
                  <button
                    type="button"
                    aria-label="Close dialog"
                    onClick={handleCancelAdminProfileEdit}
                    disabled={isSavingAdminProfile}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </header>

                <div className="pending-registration-review-body">
                  <section className="pending-registration-review-card">
                    <h3>Account Information</h3>
                    <dl>
                      {adminEditReadonlyFields.map((field) => (
                        <div key={field.label} className="settings-admin-edit-field">
                          <dt>{field.label}</dt>
                          <dd>
                            <input type="text" value={field.value} readOnly />
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </section>

                  <section className="pending-registration-review-card">
                    <h3>Personal Information</h3>
                    <dl>
                      <div className="settings-admin-edit-field">
                        <dt>Sex</dt>
                        <dd>
                          <select
                            value={adminProfileForm.sex}
                            onChange={(event) => updateAdminProfileForm('sex', event.target.value)}
                          >
                            <option value="">Select sex</option>
                            <option value="Male">Male</option>
                            <option value="Female">Female</option>
                          </select>
                        </dd>
                      </div>
                      <div className="settings-admin-edit-field">
                        <dt>Age</dt>
                        <dd>
                          <input
                            type="number"
                            min="0"
                            max="120"
                            value={adminProfileForm.age}
                            onChange={(event) => updateAdminProfileForm('age', event.target.value)}
                          />
                        </dd>
                      </div>
                    </dl>
                  </section>

                  <section className="pending-registration-review-card">
                    <h3>Address</h3>
                    <dl>
                      <div className="settings-admin-edit-field">
                        <dt>Street address</dt>
                        <dd>
                          <input
                            type="text"
                            value={adminProfileForm.street_address}
                            onChange={(event) => updateAdminProfileForm('street_address', event.target.value)}
                          />
                        </dd>
                      </div>
                      <div className="settings-admin-edit-field">
                        <dt>Barangay</dt>
                        <dd>
                          <input
                            type="text"
                            value={adminProfileForm.barangay}
                            onChange={(event) => updateAdminProfileForm('barangay', event.target.value)}
                          />
                        </dd>
                      </div>
                      <div className="settings-admin-edit-field">
                        <dt>City / Municipality</dt>
                        <dd>
                          <input
                            type="text"
                            value={adminProfileForm.city_municipality}
                            onChange={(event) => updateAdminProfileForm('city_municipality', event.target.value)}
                          />
                        </dd>
                      </div>
                      <div className="settings-admin-edit-field">
                        <dt>Province</dt>
                        <dd>
                          <input
                            type="text"
                            value={adminProfileForm.province}
                            onChange={(event) => updateAdminProfileForm('province', event.target.value)}
                          />
                        </dd>
                      </div>
                    </dl>
                  </section>
                </div>

                <footer>
                  <button
                    type="button"
                    className="pending-registration-reject"
                    onClick={handleCancelAdminProfileEdit}
                    disabled={isSavingAdminProfile}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="pending-registration-approve"
                    disabled={isSavingAdminProfile || isAdminProfileLoading}
                  >
                    <Save size={16} aria-hidden="true" />
                    {isSavingAdminProfile ? 'Saving...' : 'Save Changes'}
                  </button>
                </footer>
              </form>
            </div>
          ) : null}
        </article>
        ) : null}

        {shownTab === 'access' ? (
        <article className="settings-card" role="tabpanel" aria-label="Access policy">
          <div className="dashboard-panel-header">
            <div>
              <span>Access policy</span>
              <p>The rules the door applies to every fingerprint and RFID scan.</p>
            </div>
            <ShieldCheck size={18} aria-hidden="true" className="settings-card-icon" />
          </div>

          <AccessPolicyRules onOpenDoorControl={() => handleSelectTab('door')} />

          <StaffRoomHours user={user} />

        </article>
        ) : null}

        {shownTab === 'door' ? <DoorControlCard user={user} /> : null}

        {shownTab === 'emergency' ? <EmergencyCardTab user={user} /> : null}

        {shownTab === 'override' ? <OverrideCardsSettingsTab user={user} /> : null}

        {shownTab === 'sensor' ? <SensorMemory user={user} isEmbedded /> : null}
      </section>
      <ErrorNoticeModal
        open={Boolean(adminProfileError)}
        message={adminProfileError}
        onClose={() => setAdminProfileError('')}
      />
    </main>
  );
}

const ROLE_RULES = [
  { role: 'Student', tag: 'Override only', tone: 'is-on', text: 'Enters only during an approved override schedule. A regular schedule or a registered credential alone never opens the room.' },
  { role: 'Faculty and staff', tag: 'Schedule', tone: 'is-auto', text: 'Enters during an approved regular or override schedule. Staff whose work hours a Super Admin turned on can also enter during those hours.' },
  { role: 'Admin and Super Admin', tag: 'Any time', tone: 'is-lock', text: 'Permanent override: no schedule needed. A Super Admin can set an Admin to need a schedule (Manage Users > Door Access). A running schedule is still linked in the logs.' },
  { role: 'Emergency card', tag: 'Any time', tone: 'is-off', text: 'Opens the door online and offline, logged under the card’s name (default “Emergency card”).' },
];

const SCHEDULE_RULES = [
  ['Who can scan', 'An approved, active account with a registered fingerprint or RFID card. Unregistered fingers and cards are denied and logged.'],
  ['Entry window', 'From the schedule’s start time up to its end time, on its date or repeat days. Before the start or after the end, entry is denied.'],
  ['Regular and override', 'A running regular schedule is used first. An override does not cancel the regular schedule; it adds its own window.'],
  ['Exit', 'Never refused. Leaving after the schedule ends is logged as Extended, with the minutes over.'],
  ['End reminder', 'The door plays a reminder 15 minutes before the schedule ends, twice. If the end time is edited, it plans the reminder again.'],
  ['Offline', 'The door keeps a copy of who may enter today and the next 7 days, updated within seconds of any change. Without internet it checks that copy with its own clock; entries upload later with an Offline tag.'],
  ['New schedules', 'Only fully active accounts (approved, active, password changed, sign-up finished) can be given a schedule.'],
];

function AccessPolicyRules({ onOpenDoorControl }) {
  const door = useDoorStatus();
  const modeLabel = { auto: 'Auto', on: 'On', off: 'Off' }[door.scheduleMode] || 'Auto';
  return (
    <div className="settings-policy">
      <section className="settings-policy-mode" aria-label="Current scheduling mode">
        <span className={`settings-door-tag is-${door.scheduleMode || 'auto'}`}>{modeLabel}</span>
        <p>
          <strong>Scheduling is {modeLabel}{door.state === 'unknown' ? ' · door offline' : ''}.</strong>{' '}
          {door.scheduleMode === 'off'
            ? 'The rules below are paused: every active registered user can enter.'
            : door.scheduleMode === 'on'
              ? 'The rules below apply online and offline (the door checks its saved copy). With no saved copy, only the emergency card opens it offline.'
              : 'The rules below apply online and offline (the door checks its saved copy). With no saved copy, enrolled fingers can enter offline.'}
        </p>
        <button type="button" className="settings-secondary-button" onClick={onOpenDoorControl}>Door control</button>
      </section>

      <section className="settings-policy-box" aria-labelledby="settings-policy-roles">
        <header className="settings-policy-box-head">
          <h3 id="settings-policy-roles">Who can enter</h3>
          <p>Checked on every fingerprint and RFID scan at the door.</p>
        </header>
        <ul className="settings-policy-roles">
          {ROLE_RULES.map((rule) => (
            <li key={rule.role}>
              <div className="settings-policy-role-head">
                <strong>{rule.role}</strong>
                <span className={`settings-door-tag ${rule.tone}`}>{rule.tag}</span>
              </div>
              <p>{rule.text}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="settings-policy-box" aria-labelledby="settings-policy-schedules">
        <header className="settings-policy-box-head">
          <h3 id="settings-policy-schedules">Schedule rules</h3>
          <p>How schedules open the door, and what is logged.</p>
        </header>
        <dl className="settings-policy-list">
          {SCHEDULE_RULES.map(([term, text]) => <div key={term}><dt>{term}</dt><dd>{text}</dd></div>)}
        </dl>
      </section>
    </div>
  );
}

/**
 * Staff room hours: the room's daily hours, and how many staff may enter
 * during them without a schedule (chosen per person in Manage Users).
 * Admins can view; only a Super Admin can change the hours.
 */
function StaffRoomHours({ user }) {
  const confirmAction = useActionConfirm();
  const [state, setState] = useState({ loading: true, error: '', hours: null, allowed: [], canEdit: false });
  const [form, setForm] = useState({ start: '06:00', end: '21:00' });
  const [notice, setNotice] = useState({ text: '', error: false });
  const [busy, setBusy] = useState(false);

  function apply(data) {
    setState({ loading: false, error: '', hours: data.hours, allowed: data.allowed_user_ids || [], canEdit: Boolean(data.can_edit) });
    setForm({ start: data.hours.start, end: data.hours.end });
  }

  useEffect(() => {
    if (!user?.id) return;
    axiosClient.get('/api/door_control.php', { params: { view: 'room_access', actor_id: user.id } })
      .then((response) => apply(response.data))
      .catch((error) => setState((current) => ({ ...current, loading: false, error: error.response?.data?.message || 'Staff room hours could not be loaded.' })));
  }, [user?.id]);

  const changed = state.hours && (form.start !== state.hours.start || form.end !== state.hours.end);
  const invalid = !form.start || !form.end || form.end <= form.start;

  async function save() {
    if (!changed || invalid) return;
    const password = await confirmAction({
      title: 'Change the staff room hours?',
      message: `Staff with work hours turned on but no hours of their own will be able to enter from ${form.start} to ${form.end} every day without a schedule.`,
      confirmLabel: 'Save room hours',
      returnPassword: true,
    });
    if (!password) return;
    setBusy(true);
    setNotice({ text: '', error: false });
    try {
      const response = await axiosClient.post('/api/door_control.php', {
        action: 'room_hours', actor_id: user?.id, password, start: form.start, end: form.end,
      });
      apply(response.data);
      setNotice({ text: response.data?.message || 'Saved.', error: false });
    } catch (error) {
      setNotice({ text: error.response?.data?.message || 'The room hours could not be saved.', error: true });
    } finally {
      setBusy(false);
    }
  }

  // On/off: once on, the hours repeat every day until a Super Admin turns them off.
  async function toggleEnabled() {
    const turnOn = !state.hours.enabled;
    const password = await confirmAction({
      title: turnOn ? 'Turn on the staff room hours?' : 'Turn off the staff room hours?',
      message: turnOn
        ? `Staff with work hours turned on but no hours of their own will be able to enter from ${state.hours.label} every day, until you turn this off.`
        : 'Staff without hours of their own will need a schedule or an approved override to enter until you turn this on again. Staff with their own work hours are not affected.',
      confirmLabel: turnOn ? 'Turn on' : 'Turn off',
      danger: !turnOn,
      returnPassword: true,
    });
    if (!password) return;
    setBusy(true);
    setNotice({ text: '', error: false });
    try {
      const response = await axiosClient.post('/api/door_control.php', {
        action: 'room_hours', actor_id: user?.id, password, start: state.hours.start, end: state.hours.end, enabled: turnOn,
      });
      apply(response.data);
      setNotice({ text: response.data?.message || 'Saved.', error: false });
    } catch (error) {
      setNotice({ text: error.response?.data?.message || 'The room hours could not be changed.', error: true });
    } finally {
      setBusy(false);
    }
  }

  const manageUsersHref = user?.role === 'super_admin' ? '/super-admin/manage-users' : '/admin/manage-users';
  const count = state.allowed.length;

  return (
    <section className="settings-policy-box" aria-labelledby="settings-policy-room">
      <header className="settings-policy-box-head">
        <h3 id="settings-policy-room">Staff room hours</h3>
        <p>The shared hours for staff whose work hours are turned on but who have no hours of their own. Staff with their own work hours use those instead.</p>
      </header>
      {state.loading ? <p className="settings-room-note">Loading…</p>
        : state.error ? <p className="settings-room-note is-error">{state.error}</p>
        : (
          <div className="settings-room">
            <div className="settings-room-hours">
              <div className="settings-room-status">
                <span className={`settings-door-tag ${state.hours.enabled ? 'is-auto' : 'is-off'}`}>
                  {state.hours.enabled ? 'On · every day' : 'Off'}
                </span>
                {state.canEdit ? (
                  <button type="button" className={`settings-room-toggle${state.hours.enabled ? ' is-on' : ''}`}
                    role="switch" aria-checked={state.hours.enabled} onClick={toggleEnabled} disabled={busy}>
                    <span aria-hidden="true" /> {state.hours.enabled ? 'Turn off' : 'Turn on'}
                  </button>
                ) : null}
              </div>
              {state.canEdit ? (
                <div className="settings-room-inputs">
                  <label>From <input type="time" value={form.start} onChange={(event) => setForm((current) => ({ ...current, start: event.target.value }))} disabled={busy} /></label>
                  <label>To <input type="time" value={form.end} onChange={(event) => setForm((current) => ({ ...current, end: event.target.value }))} disabled={busy} /></label>
                  <button type="button" className="settings-primary-button settings-room-save" onClick={save} disabled={busy || !changed || invalid}>
                    {busy ? 'Saving…' : 'Save hours'}
                  </button>
                </div>
              ) : <strong>{state.hours.label}</strong>}
              {state.canEdit && invalid ? <p className="settings-room-note is-error">The end time must be after the start time.</p> : null}
              {notice.text ? <p className={`settings-room-note${notice.error ? ' is-error' : ''}`} role="status">{notice.text}</p> : null}
            </div>
            <ul className="settings-room-rules">
              <li><b>{count === 0 ? 'No staff' : count === 1 ? '1 staff member' : `${count} staff members`}</b> with work hours turned on.
                {state.canEdit ? <> Choose who in <a href={manageUsersHref}>Manage Users</a> (row menu → Turn On Work Hours).</> : ' Only a Super Admin can change this.'}</li>
              <li>{state.hours.enabled
                ? 'The hours repeat every day and stay on until a Super Admin turns them off.'
                : 'Turned off: staff without hours of their own need a schedule until this is turned on again. Staff with their own work hours are not affected.'}</li>
              <li>Outside these hours, staff still need a schedule or an approved override. A running schedule is used first.</li>
              <li>Door access only: their portal privileges stay those of a staff account. Works offline too, and the 15-minute reminder plays before the hours end.</li>
            </ul>
          </div>
        )}
    </section>
  );
}

// Longer explanations shown on the Door control tab.
const DOOR_MODE_DETAILS = {
  auto: 'Recommended. Schedules apply online and offline: the door keeps a copy of today’s and the next 7 days’ schedules. With no saved copy, enrolled fingers can enter offline.',
  on: 'Schedules apply online and offline, from the door’s saved copy. With no saved copy, only the emergency card opens the door offline.',
  off: 'No schedule needed. Any active registered user can enter; every entry is still logged.',
};

const DOOR_LOCK_GUIDE = [
  { key: 'unlock', title: 'Unlock', text: 'Opens within seconds and stays open until someone locks it.' },
  { key: 'lock', title: 'Lock', text: 'Locks within seconds. People inside can still exit.' },
  { key: 'offline', title: 'While offline', text: 'Lock and unlock wait for the connection. Scheduling changes are sent when it reconnects.' },
];

function DoorLogsModal({ user, deviceId, onClose }) {
  const [state, setState] = useState({ loading: true, logs: [], error: '' });
  const load = () => {
    setState((current) => ({ ...current, loading: true, error: '' }));
    axiosClient.get('/api/door_control.php', { params: { actor_id: user?.id, device_id: deviceId || 1 } })
      .then((response) => setState({ loading: false, logs: response.data?.logs || [], error: '' }))
      .catch((error) => setState({ loading: false, logs: [], error: error.response?.data?.message || 'The door control logs could not be loaded.' }));
  };
  useEffect(() => {
    load();
    const onKeyDown = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="settings-modal-overlay" role="presentation" onClick={onClose}>
      <div className="settings-modal settings-door-logs-modal" role="dialog" aria-modal="true"
        aria-labelledby="settings-door-logs-title" onClick={(event) => event.stopPropagation()}>
        <div className="settings-modal-header">
          <h3 id="settings-door-logs-title">Door control logs</h3>
          <div className="settings-door-logs-actions">
            <button type="button" className="settings-modal-close" onClick={load} aria-label="Refresh logs" disabled={state.loading}>
              <RefreshCcw size={16} aria-hidden="true" />
            </button>
            <button type="button" className="settings-modal-close" onClick={onClose} aria-label="Close dialog">
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>
        <p className="settings-door-logs-intro">Scheduling changes, remote lock and unlock, the door&apos;s confirmations, and refused attempts. Newest first.</p>
        {state.loading ? <p className="settings-door-logs-empty">Loading…</p>
          : state.error ? <p className="settings-door-logs-empty is-error">{state.error}</p>
          : state.logs.length === 0 ? <p className="settings-door-logs-empty">No door control changes yet.</p>
          : (
            <ol className="settings-door-logs">
              {state.logs.map((log) => (
                <li key={log.id} className={log.status === 'Failed' ? 'is-failed' : ''}>
                  <time dateTime={log.created_at}>{formatDateTimeInManila(log.created_at)}</time>
                  <span>{log.description}</span>
                  <small>{log.actor_name}{log.status === 'Failed' ? ' · Refused' : ''}</small>
                </li>
              ))}
            </ol>
          )}
      </div>
    </div>
  );
}

/** Same as the header door popup: connection, scheduling mode and remote lock. */
const cardEnding = (uid) => (uid ? `ending ${String(uid).slice(-4)}` : '');

/**
 * Portal emergency card (Super Admin only). Works next to the door's built-in
 * card (Secrets.h): the door receives it in its status reply, saves it in its
 * own memory, and opens with it offline too.
 */
function EmergencyCardSection({ user, deviceId }) {
  const confirmAction = useActionConfirm();
  const [state, setState] = useState({ loading: true, error: '', card: null, door: null, builtIn: [] });
  const [form, setForm] = useState({ uid: '', name: '' });
  const [scans, setScans] = useState({ loading: false, list: [] });
  const [notice, setNotice] = useState({ text: '', error: false });
  const [busy, setBusy] = useState(false);
  // Card UID picker: clicking the field lists the recent scans to choose from.
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerRef = useRef(null);

  useEffect(() => {
    if (!pickerOpen) return undefined;
    const close = (event) => {
      if (event.type === 'keydown' ? event.key === 'Escape' : !pickerRef.current?.contains(event.target)) setPickerOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [pickerOpen]);

  function openPicker() {
    if (busy) return;
    if (!pickerOpen) loadScans();
    setPickerOpen(true);
  }

  function apply(data) {
    setState({ loading: false, error: '', card: data.card || null, door: data.door || null, builtIn: data.built_in_cards || (data.built_in ? [data.built_in] : []) });
  }

  async function load(resetForm = false) {
    try {
      const response = await axiosClient.get('/api/door_control.php', {
        params: { view: 'emergency_card', actor_id: user?.id, device_id: deviceId || 1 },
      });
      apply(response.data);
      if (resetForm) setForm({ uid: response.data.card?.uid || '', name: response.data.card?.name || '' });
    } catch (error) {
      setState((current) => ({ ...current, loading: false, error: error.response?.data?.message || 'The emergency card could not be loaded.' }));
    }
  }

  async function loadScans() {
    setScans((current) => ({ ...current, loading: true }));
    try {
      const response = await axiosClient.get('/api/rfid_enrollment_scans.php');
      const seen = new Set();
      const list = (response.data?.scans || []).filter((scan) => {
        const uid = String(scan.rfidUid || '').toUpperCase();
        if (!/^[0-9A-F]{10}$/.test(uid) || seen.has(uid)) return false;
        seen.add(uid);
        return true;
      });
      setScans({ loading: false, list: list.slice(0, 30) });
    } catch {
      setScans({ loading: false, list: [] });
    }
  }

  useEffect(() => {
    if (!user?.id) return;
    load(true);
    loadScans();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, deviceId]);

  const cardUid = state.card?.uid || '';
  const doorUid = state.door?.uid ?? null;
  const waiting = !state.loading && !state.error && doorUid !== null && doorUid !== cardUid;

  // While the door has not received the change yet, check again every few seconds.
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = window.setInterval(() => load(false), 8000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);

  const uid = form.uid.trim().toUpperCase();
  const name = form.name.trim();
  const uidValid = /^[0-9A-F]{10}$/.test(uid);
  // Typing filters the recent scans; the menu shows the 3 newest matches.
  const matches = scans.list.filter((scan) => String(scan.rfidUid).toUpperCase().includes(uid)).slice(0, 3);
  const changed = uid !== cardUid || (name || 'Emergency card') !== (state.card?.name || 'Emergency card');

  async function submit(nextUid, nextName) {
    const removing = nextUid === '';
    const password = await confirmAction({
      title: removing ? 'Remove the portal emergency card?' : 'Save the emergency card?',
      message: removing
        ? 'The door stops accepting this card once it receives the change. The built-in card keeps working.'
        : `${nextName || 'Emergency card'} (card ${cardEnding(nextUid)}) will open the door at any time, online and offline, next to the built-in card.`,
      confirmLabel: removing ? 'Remove card' : 'Save card',
      danger: removing,
      returnPassword: true,
    });
    if (!password) return;
    setBusy(true);
    setNotice({ text: '', error: false });
    try {
      const response = await axiosClient.post('/api/door_control.php', {
        action: 'emergency_card', actor_id: user?.id, device_id: deviceId || 1, password, uid: nextUid, name: nextName,
      });
      apply(response.data);
      setForm({ uid: response.data.card?.uid || '', name: response.data.card?.name || '' });
      setNotice({ text: response.data?.message || 'Saved.', error: false });
    } catch (error) {
      setNotice({ text: error.response?.data?.message || 'The emergency card could not be saved.', error: true });
    } finally {
      setBusy(false);
    }
  }

  const doorLine = doorUid === null
    ? (cardUid ? 'Not confirmed by the door yet. Upload the latest door firmware if this does not change.' : 'Set a card below to add a second emergency card.')
    : doorUid === cardUid
      ? (cardUid ? `Saved on the door${state.door.reported_at ? ` since ${formatDateTimeInManila(state.door.reported_at)}` : ''}.` : 'Set a card below to add a second emergency card.')
      : cardUid ? 'Waiting for the door to receive it. The door must be online.' : 'Waiting for the door to remove the old card. The door must be online.';
  const chip = !cardUid ? ['Not set', ' is-off'] : doorUid === cardUid ? ['Saved on door', ' is-auto'] : ['Waiting for door', ' is-on'];

  return (
    <section className="settings-ecard" aria-label="Emergency cards">
      {state.loading ? <p className="settings-room-note settings-ecard-pad">Loading…</p>
        : state.error ? <p className="settings-room-note is-error settings-ecard-pad">{state.error}</p>
        : (
          <div className="settings-ecard-body">
            <div className="settings-ecard-main">
            <div className="settings-ecard-form">
              <h4>{cardUid ? 'Change the portal card' : 'Set the portal card'}</h4>
              <div className="settings-ecard-picker" ref={pickerRef}>
                <label htmlFor="settings-ecard-uid">Card UID</label>
                <input id="settings-ecard-uid" type="text" value={form.uid} maxLength={10} autoComplete="off"
                  placeholder="Tap the card on the scanner, then click here to pick it"
                  role="combobox" aria-expanded={pickerOpen} aria-controls="settings-ecard-picker-list"
                  onFocus={openPicker} onClick={openPicker}
                  onChange={(event) => {
                    setForm((current) => ({ ...current, uid: event.target.value.replace(/\s+/g, '').toUpperCase() }));
                    setPickerOpen(true);
                  }} disabled={busy} />
                {pickerOpen ? (
                  <div className="settings-ecard-picker-menu" id="settings-ecard-picker-list" role="listbox" aria-label="Recent scans">
                    <div className="settings-ecard-picker-head">
                      <span>Recent scans</span>
                      <button type="button" onClick={loadScans} disabled={scans.loading}>
                        <RefreshCcw size={13} aria-hidden="true" /> {scans.loading ? 'Refreshing…' : 'Refresh'}
                      </button>
                    </div>
                    {matches.length === 0
                      ? (
                        <p className={`settings-room-note${uid && !scans.loading ? ' settings-ecard-not-found' : ''}`}>
                          {scans.loading ? 'Loading scans…'
                            : uid ? `Not found: no recent scan matches ${uid}. Check the UID, or tap the card on the scanner and Refresh.`
                            : 'No scans yet. Tap the new card on the RFID scanner, then Refresh.'}
                        </p>
                      )
                      : (
                        <ul>
                          {matches.map((scan) => {
                            const scanUid = String(scan.rfidUid).toUpperCase();
                            const taken = scan.registrationStatus === 'registered';
                            const picked = scanUid === uid;
                            return (
                              <li key={scan.id} role="option" aria-selected={picked} aria-disabled={taken} className={picked ? 'is-picked' : ''}>
                                <div>
                                  <strong>{scanUid}</strong>
                                  <span>{scan.scannedAt}{taken ? ' · registered to a user' : ''}</span>
                                </div>
                                <button type="button" disabled={taken}
                                  onClick={() => { setForm((current) => ({ ...current, uid: scanUid })); setPickerOpen(false); }}>
                                  {picked ? 'Picked' : 'Use'}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                  </div>
                ) : null}
              </div>
              <label>Name
                <input type="text" value={form.name} maxLength={60} placeholder="Emergency card"
                  onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} disabled={busy} />
              </label>
              {form.uid && !uidValid ? <p className="settings-room-note is-error">The UID has 10 characters: 0-9 and A-F.</p> : null}
              {notice.text ? <p className={`settings-room-note${notice.error ? ' is-error' : ''}`} role="status">{notice.text}</p> : null}
              <div className="settings-ecard-actions">
                <button type="button" className="settings-primary-button" onClick={() => submit(uid, name)} disabled={busy || !uidValid || !changed}>
                  {busy ? 'Saving…' : 'Save card'}
                </button>
                {cardUid ? (
                  <button type="button" className="settings-secondary-button" onClick={() => submit('', '')} disabled={busy}>Remove</button>
                ) : null}
              </div>
            </div>
            <div className="settings-ecard-cards">
              <div className="settings-ecard-current">
                <div className="settings-ecard-current-head">
                  <span>Portal card</span>
                  <span className={`settings-door-tag${chip[1]}`}>{chip[0]}</span>
                </div>
                <strong>{cardUid ? `${state.card.name} · ${cardEnding(cardUid)}` : 'No portal card'}</strong>
                <small role="status">{doorLine}</small>
              </div>
              <div className="settings-ecard-current">
                <div className="settings-ecard-current-head">
                  <span>{state.builtIn.length > 1 ? `Built-in cards (${state.builtIn.length})` : 'Built-in card'}</span>
                  <span className="settings-door-tag is-auto">Always on</span>
                </div>
                {state.builtIn.length === 0 ? <strong>Not reported yet</strong> : state.builtIn.map((card) => (
                  <strong key={card.uid}>{`${card.name} · ${cardEnding(card.uid)}`}</strong>
                ))}
                <small>Set in the door firmware (Secrets.h). Changed only by uploading.</small>
              </div>
            </div>
            </div>

            <p className="settings-ecard-note">
              The portal card and the built-in cards open the door at any time and every use is logged. The door receives a change within a few seconds while
              online and keeps it through restarts; while offline, the old card works until it reconnects. Use a card that is not
              registered to anyone. Every change needs your password and is saved in the Door control logs.
            </p>
          </div>
        )}
    </section>
  );
}

function OverrideCardsSettingsTab({ user }) {
  const door = useDoorStatus();
  return <OverrideCardsTab user={user} deviceId={door.deviceId} />;
}

function EmergencyCardTab({ user }) {
  const door = useDoorStatus();
  return (
    <article className="settings-card" role="tabpanel" aria-label="Emergency card">
      <div className="dashboard-panel-header">
        <div>
          <span>Emergency card</span>
          <p>Cards that open the door at any time, online and offline. Change the portal card here without uploading the door firmware.</p>
        </div>
        <IdCard size={18} aria-hidden="true" className="settings-card-icon" />
      </div>
      <EmergencyCardSection user={user} deviceId={door.deviceId} />
    </article>
  );
}

function DoorControlCard({ user }) {
  const door = useDoorStatus();
  const [showLogs, setShowLogs] = useState(false);
  return (
    <article className="settings-card settings-door-card" role="tabpanel" aria-label="Door control">
      <div className="dashboard-panel-header">
        <div>
          <span>Door control</span>
          <p>{door.deviceName} · connection, scheduling and remote lock.</p>
        </div>
        <button type="button" className="settings-secondary-button" onClick={() => setShowLogs(true)}>
          <History size={16} aria-hidden="true" />
          View logs
        </button>
      </div>
      <DoorControlPanel door={door} user={user} variant="sections" modeDetails={DOOR_MODE_DETAILS} lockGuide={DOOR_LOCK_GUIDE} />
      {showLogs ? <DoorLogsModal user={user} deviceId={door.deviceId} onClose={() => setShowLogs(false)} /> : null}
    </article>
  );
}
