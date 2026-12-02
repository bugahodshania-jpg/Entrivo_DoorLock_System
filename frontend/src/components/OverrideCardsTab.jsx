import { Fingerprint, IdCard, Pencil, Plus, Power, RefreshCcw, Search, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import axiosClient from '../api/axiosClient';
import { useActionConfirm } from './ActionConfirm';
import '../styles/superAdmin/overrideCards.css';

// Settings > Override cards (Super Admin only). A shared card that, together
// with a fingerprint scanned right after it, opens the door at any time
// without a schedule. Faculty and staff only; the fingerprint decides who.

const EMPTY_FORM = { cardId: null, uid: '', name: '', mode: 'any', active: true, userIds: [] };
const ROLE_LABELS = { faculty: 'Faculty', staff: 'Staff' };
const cardEnding = (uid) => (uid ? `ending ${String(uid).slice(-4)}` : '');

export default function OverrideCardsTab({ user, deviceId }) {
  const confirmAction = useActionConfirm();
  const [state, setState] = useState({ loading: true, error: '', cards: [], holders: [], windowSeconds: 15 });
  const [form, setForm] = useState(null); // null = closed
  const [search, setSearch] = useState('');
  const [scans, setScans] = useState({ loading: false, list: [] });
  const [notice, setNotice] = useState({ text: '', error: false });
  const [busy, setBusy] = useState(false);

  function apply(data) {
    setState({
      loading: false,
      error: '',
      cards: Array.isArray(data?.cards) ? data.cards : [],
      holders: Array.isArray(data?.holders) ? data.holders : [],
      windowSeconds: Number(data?.finger_window_seconds) || 15,
    });
  }

  async function load() {
    try {
      const response = await axiosClient.get('/api/door_control.php', {
        params: { view: 'override_cards', actor_id: user?.id, device_id: deviceId || 1 },
      });
      apply(response.data);
    } catch (error) {
      setState((current) => ({ ...current, loading: false, error: error.response?.data?.message || 'The override cards could not be loaded.' }));
    }
  }

  async function loadScans() {
    setScans((current) => ({ ...current, loading: true }));
    try {
      const response = await axiosClient.get('/api/rfid_enrollment_scans.php');
      const seen = new Set();
      const list = (response.data?.scans || []).filter((scan) => {
        const uid = String(scan.rfidUid || '').toUpperCase();
        if (!/^[0-9A-F]{10}$/.test(uid) || seen.has(uid) || scan.registrationStatus === 'registered') return false;
        seen.add(uid);
        return true;
      });
      setScans({ loading: false, list: list.slice(0, 4) });
    } catch {
      setScans({ loading: false, list: [] });
    }
  }

  useEffect(() => {
    if (!user?.id) return;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, deviceId]);

  const holderById = useMemo(() => new Map(state.holders.map((holder) => [holder.id, holder])), [state.holders]);

  function openForm(card = null) {
    setNotice({ text: '', error: false });
    setSearch('');
    setForm(card
      ? { cardId: card.card_id, uid: card.uid, name: card.name, mode: card.mode, active: card.active, userIds: card.user_ids.filter((id) => holderById.has(id)) }
      : { ...EMPTY_FORM });
    loadScans();
  }

  async function post(body, confirm) {
    const password = await confirmAction({ ...confirm, returnPassword: true });
    if (!password) return false;
    setBusy(true);
    setNotice({ text: '', error: false });
    try {
      const response = await axiosClient.post('/api/door_control.php', {
        ...body, actor_id: user?.id, device_id: deviceId || 1, password,
      });
      apply(response.data);
      setNotice({ text: response.data?.message || 'Saved.', error: false });
      return true;
    } catch (error) {
      setNotice({ text: error.response?.data?.message || 'The override card could not be saved.', error: true });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    const uid = form.uid.trim().toUpperCase();
    const name = form.name.trim() || 'Override Access Card';
    const who = form.mode === 'any' ? 'any faculty or staff member' : `${form.userIds.length} ${form.userIds.length === 1 ? 'person' : 'people'}`;
    const saved = await post(
      { action: 'override_card', card_id: form.cardId, uid, name, mode: form.mode, active: form.active, user_ids: form.mode === 'list' ? form.userIds : [] },
      {
        title: form.cardId ? 'Save the override card?' : 'Register the override card?',
        message: `${name} (card ${cardEnding(uid)}) with a fingerprint of ${who} will open the door at any time, without a schedule.`,
        confirmLabel: form.cardId ? 'Save card' : 'Register card',
      },
    );
    if (saved) setForm(null);
  }

  function toggleActive(card) {
    post(
      { action: 'override_card', card_id: card.card_id, uid: card.uid, name: card.name, mode: card.mode, active: !card.active, user_ids: card.user_ids.filter((id) => holderById.has(id)) },
      card.active
        ? { title: `Disable ${card.name}?`, message: 'The door refuses this card until you enable it again.', confirmLabel: 'Disable card', danger: true }
        : { title: `Enable ${card.name}?`, message: 'The card works again with a fingerprint of the people it allows.', confirmLabel: 'Enable card' },
    );
  }

  function remove(card) {
    post(
      { action: 'override_card_delete', card_id: card.card_id },
      { title: `Remove ${card.name}?`, message: 'The door stops accepting this card. Its past entries stay in the access logs.', confirmLabel: 'Remove card', danger: true },
    );
  }

  const uid = form ? form.uid.trim().toUpperCase() : '';
  const uidValid = /^[0-9A-F]{10}$/.test(uid);
  const canSave = form && uidValid && (form.mode === 'any' || form.userIds.length > 0) && !busy;
  const query = search.trim().toLowerCase();
  const holders = state.holders.filter((holder) => !query
    || `${holder.name} ${holder.identifier} ${holder.role}`.toLowerCase().includes(query));

  function toggleHolder(id) {
    setForm((current) => ({
      ...current,
      userIds: current.userIds.includes(id) ? current.userIds.filter((value) => value !== id) : [...current.userIds, id],
    }));
  }

  function whoLine(card) {
    if (card.mode === 'any') return 'Any faculty or staff member';
    const names = card.user_ids.map((id) => holderById.get(id)?.name).filter(Boolean);
    if (names.length === 0) return 'Nobody on the list is an active faculty or staff member';
    return names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
  }

  return (
    <article className="settings-card" role="tabpanel" aria-label="Override cards">
      <div className="dashboard-panel-header">
        <div>
          <span>Override access cards</span>
          <p>A card plus a fingerprint opens the door at any time, without a schedule. Faculty and staff only.</p>
        </div>
        <IdCard size={18} aria-hidden="true" className="settings-card-icon" />
      </div>

      <ol className="ocard-steps" aria-label="How it works">
        <li><span>1</span><div><strong>Tap the card</strong><small>at the entrance reader. The door asks for a fingerprint.</small></div></li>
        <li><span>2</span><div><strong>Scan a fingerprint</strong><small>within {state.windowSeconds} seconds. Up to 3 tries.</small></div></li>
        <li><span>3</span><div><strong>Door opens</strong><small>The entry is logged under that person, with the card.</small></div></li>
      </ol>

      {state.loading ? <p className="settings-room-note ocard-pad">Loading…</p>
        : state.error ? <p className="settings-room-note is-error ocard-pad">{state.error}</p>
        : (
          <div className="ocard-body">
            <div className="ocard-list-head">
              <h4>{state.cards.length ? `Registered cards (${state.cards.length})` : 'No override cards yet'}</h4>
              {!form ? (
                <button type="button" className="settings-primary-button" onClick={() => openForm()} disabled={busy}>
                  <Plus size={15} aria-hidden="true" /> Register card
                </button>
              ) : null}
            </div>

            {notice.text && !form ? <p className={`settings-room-note${notice.error ? ' is-error' : ''}`} role="status">{notice.text}</p> : null}

            {state.cards.length ? (
              <ul className="ocard-list">
                {state.cards.map((card) => (
                  <li key={card.card_id} className={card.active ? '' : 'is-disabled'}>
                    <div className="ocard-list-main">
                      <div className="ocard-list-title">
                        <strong>{card.name}</strong>
                        <span className={`settings-door-tag${card.active ? ' is-auto' : ' is-off'}`}>{card.active ? 'Active' : 'Disabled'}</span>
                      </div>
                      <small>Card {cardEnding(card.uid)} · {whoLine(card)}</small>
                    </div>
                    <div className="ocard-list-actions">
                      <button type="button" onClick={() => openForm(card)} disabled={busy} title="Edit"><Pencil size={14} aria-hidden="true" /> Edit</button>
                      <button type="button" onClick={() => toggleActive(card)} disabled={busy} title={card.active ? 'Disable' : 'Enable'}>
                        <Power size={14} aria-hidden="true" /> {card.active ? 'Disable' : 'Enable'}
                      </button>
                      <button type="button" className="is-danger" onClick={() => remove(card)} disabled={busy} title="Remove"><Trash2 size={14} aria-hidden="true" /> Remove</button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : !form ? (
              <p className="settings-room-note ocard-empty">Register a card that is not assigned to anyone, for example one kept at the department office.</p>
            ) : null}

            {form ? (
              <div className="ocard-form">
                <div className="ocard-form-head">
                  <h4>{form.cardId ? 'Edit override card' : 'Register an override card'}</h4>
                  <button type="button" className="ocard-close" onClick={() => setForm(null)} disabled={busy} aria-label="Close"><X size={16} aria-hidden="true" /></button>
                </div>
                <div className="ocard-form-grid">
                  <label>Card UID
                    <input type="text" value={form.uid} maxLength={10} autoComplete="off" placeholder="Tap the card on a scanner, then pick it below"
                      onChange={(event) => setForm((current) => ({ ...current, uid: event.target.value.replace(/\s+/g, '').toUpperCase() }))} disabled={busy} />
                  </label>
                  <label>Name
                    <input type="text" value={form.name} maxLength={60} placeholder="Override Access Card"
                      onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} disabled={busy} />
                  </label>
                </div>
                <div className="ocard-scans">
                  <span>Recent unregistered scans</span>
                  {scans.list.map((scan) => {
                    const scanUid = String(scan.rfidUid).toUpperCase();
                    return (
                      <button key={scan.id ?? scanUid} type="button" className={scanUid === uid ? 'is-picked' : ''}
                        onClick={() => setForm((current) => ({ ...current, uid: scanUid }))} disabled={busy}>
                        {scanUid}
                      </button>
                    );
                  })}
                  {!scans.loading && scans.list.length === 0 ? <small>None yet. Tap the card on a scanner, then refresh.</small> : null}
                  <button type="button" className="ocard-refresh" onClick={loadScans} disabled={scans.loading || busy}>
                    <RefreshCcw size={13} aria-hidden="true" /> {scans.loading ? 'Refreshing…' : 'Refresh'}
                  </button>
                </div>
                {form.uid && !uidValid ? <p className="settings-room-note is-error">The UID has 10 characters: 0-9 and A-F.</p> : null}

                <fieldset className="ocard-mode">
                  <legend>Who can use it</legend>
                  <label className={form.mode === 'any' ? 'is-picked' : ''}>
                    <input type="radio" name="ocard-mode" checked={form.mode === 'any'} onChange={() => setForm((current) => ({ ...current, mode: 'any' }))} disabled={busy} />
                    <span><strong>Any faculty or staff</strong><small>Every active faculty and staff member with a registered fingerprint.</small></span>
                  </label>
                  <label className={form.mode === 'list' ? 'is-picked' : ''}>
                    <input type="radio" name="ocard-mode" checked={form.mode === 'list'} onChange={() => setForm((current) => ({ ...current, mode: 'list' }))} disabled={busy} />
                    <span><strong>Only people I pick</strong><small>Everyone else is refused, even faculty and staff.</small></span>
                  </label>
                </fieldset>

                {form.mode === 'list' ? (
                  <div className="ocard-people">
                    <div className="ocard-people-head">
                      <span>{form.userIds.length} selected</span>
                      <div className="ocard-search">
                        <Search size={14} aria-hidden="true" />
                        <input type="search" value={search} placeholder="Search name or ID" onChange={(event) => setSearch(event.target.value)} />
                      </div>
                    </div>
                    <ul>
                      {holders.length === 0 ? <li className="ocard-people-empty">No active faculty or staff match.</li> : holders.map((holder) => (
                        <li key={holder.id}>
                          <label>
                            <input type="checkbox" checked={form.userIds.includes(holder.id)} onChange={() => toggleHolder(holder.id)} disabled={busy} />
                            <span><strong>{holder.name}</strong><small>{ROLE_LABELS[holder.role] || holder.role}{holder.identifier ? ` · ${holder.identifier}` : ''}</small></span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {form.cardId ? (
                  <label className="ocard-active">
                    <input type="checkbox" checked={form.active} onChange={(event) => setForm((current) => ({ ...current, active: event.target.checked }))} disabled={busy} />
                    Card is active
                  </label>
                ) : null}

                {notice.text ? <p className={`settings-room-note${notice.error ? ' is-error' : ''}`} role="status">{notice.text}</p> : null}
                <div className="ocard-form-actions">
                  <button type="button" className="settings-primary-button" onClick={save} disabled={!canSave}>
                    {busy ? 'Saving…' : form.cardId ? 'Save card' : 'Register card'}
                  </button>
                  <button type="button" className="settings-secondary-button" onClick={() => setForm(null)} disabled={busy}>Cancel</button>
                </div>
              </div>
            ) : null}

            <p className="ocard-note">
              <Fingerprint size={14} aria-hidden="true" />
              <span>
                Students and administrators are always refused, and so is a fingerprint that is not registered. It works offline too, once
                the door has saved the latest schedules. Use a card that is not registered to anyone and is not an emergency card. Every change
                needs your password and is saved in the Door control logs.
              </span>
            </p>
          </div>
        )}
    </article>
  );
}
