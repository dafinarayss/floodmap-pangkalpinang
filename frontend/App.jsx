import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MapContainer, TileLayer, GeoJSON, CircleMarker, Popup, useMap, useMapEvents } from 'react-leaflet';
import {
  Activity, ArrowUpRight, Bell, Check, CheckCircle2, ChevronDown, ChevronRight,
  CircleHelp, Clock3, CloudRain, Crosshair, Download, Droplets, Eye, FilePlus2, Filter, LayoutDashboard,
  LocateFixed, LogIn, LogOut, Map as MapIcon, MapPin, Menu, Navigation, Plus, RefreshCw, Search,
  ShieldCheck, Siren, Users, X, XCircle,
} from 'lucide-react';
import { onAuthStateChanged, signInWithPopup, signOut as firebaseSignOut } from 'firebase/auth';
import api, { setApiAuthMode, setMemoryAuthToken } from './api.js';
import { auth, googleAuthProvider } from './firebase.ts';

const defaultCenter = [-2.126, 106.118];
const riskColors = { LOW: '#BFDBFE', MEDIUM: '#3B82F6', HIGH: '#1E3A8A' };
const statusNames = { PENDING: 'Menunggu', VERIFIED: 'Terverifikasi', REJECTED: 'Ditolak', RESOLVED: 'Selesai' };
const roleNames = { CITIZEN: 'User · Masyarakat', OFFICER: 'Officer · Petugas', ADMIN: 'Admin' };
const roleShortNames = { CITIZEN: 'User', OFFICER: 'Officer', ADMIN: 'Admin' };
const loginRoleOptions = [
  {
    key: 'CITIZEN',
    label: 'User',
    hint: 'Semua akun Google bebas masuk untuk memantau banjir dan mengirim laporan warga.',
  },
  {
    key: 'OFFICER',
    label: 'Officer',
    hint: 'Untuk akun Petugas yang disetujui Admin. Jika masih User, Anda bisa langsung klik "Ajukan jadi Officer" setelah masuk.',
  },
  {
    key: 'ADMIN',
    label: 'Admin',
    hint: 'Akun pengelola utama. Setelah masuk, tersedia tombol cepat Admin, Officer, dan User.',
  },
];
const adminSwitchRoles = [
  { key: 'ADMIN', label: 'Admin' },
  { key: 'OFFICER', label: 'Officer' },
  { key: 'CITIZEN', label: 'User' },
];

function MapClick({ onPick, active }) {
  useMapEvents({ click(event) { if (active) onPick(event.latlng); } });
  return null;
}

function MapRecenter({ center }) {
  const map = useMap();
  useEffect(() => { if (center) map.flyTo(center, Math.max(map.getZoom(), 14)); }, [center, map]);
  return null;
}

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function distanceMeters(from, to) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const dLat = radians(to.lat - from.lat);
  const dLng = radians(to.lng - from.lng);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function StatCard({ title, value, note, icon: Icon, tone = 'blue', trend }) {
  return (
    <article className="stat-card">
      <div className={`stat-icon ${tone}`}><Icon size={19} /></div>
      <div className="stat-copy"><p>{title}</p><div className="stat-value">{value}</div><span>{note}</span></div>
      {trend && <div className="stat-trend"><ArrowUpRight size={14} />{trend}</div>}
    </article>
  );
}

function LoginModal({ mode, authProvider = 'firebase', hasAdmin = true, onClose, onSuccess, onSwitch }) {
  const [selectedRole, setSelectedRole] = useState('CITIZEN');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const isLocal = authProvider === 'local';
  const activeRoleOption = loginRoleOptions.find((item) => item.key === selectedRole) || loginRoleOptions[0];
  const activeRoleHint = isLocal && activeRoleOption.key === 'CITIZEN'
    ? 'Semua akun yang terdaftar bebas masuk untuk memantau banjir dan mengirim laporan warga.'
    : activeRoleOption.hint;

  async function submitGoogle(event) {
    event.preventDefault();
    setError('');
    if (!auth) {
      setError('Konfigurasi login Google belum terisi di lingkungan ini.');
      return;
    }
    setBusy(true);
    try {
      const credential = await signInWithPopup(auth, googleAuthProvider);
      const idToken = await credential.user.getIdToken();
      setMemoryAuthToken(idToken);
      const { data } = await api.post(
        '/auth/session',
        phoneNumber.trim() ? { phoneNumber: phoneNumber.trim() } : {},
        { headers: { Authorization: `Bearer ${idToken}` } },
      );
      onSuccess(data.user, mode === 'login' ? selectedRole : 'CITIZEN');
    } catch (requestError) {
      const code = requestError?.code;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError('Proses masuk dibatalkan.');
      } else if (code === 'auth/popup-blocked') {
        setError('Jendela masuk diblokir browser. Izinkan pop-up lalu coba lagi.');
      } else {
        setError(requestError.response?.data?.message || 'Tidak dapat terhubung ke server. Coba lagi.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitLocal(event) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const endpoint = mode === 'register' ? '/auth/register' : '/auth/login';
      const payload = mode === 'register'
        ? {
            fullName: fullName.trim(),
            email: email.trim(),
            password,
            ...(phoneNumber.trim() ? { phoneNumber: phoneNumber.trim() } : {}),
          }
        : {
            email: email.trim(),
            password,
          };
      const { data } = await api.post(endpoint, payload);
      setMemoryAuthToken(data.token);
      onSuccess(data.user, mode === 'login' ? selectedRole : 'CITIZEN');
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Tidak dapat terhubung ke server. Pastikan MySQL Laragon aktif.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="auth-modal">
        <button className="modal-close" onClick={onClose} aria-label="Tutup"><X size={19} /></button>
        <div className="brand-mark small"><Droplets size={18} /></div>
        <span className="eyebrow">FLOODMAP PANGKALPINANG</span>
        <h2>{mode === 'login' ? 'Masuk ke FloodMap' : isLocal && !hasAdmin ? 'Buat akun Admin pertama' : 'Buat akun warga'}</h2>
        <p className="muted">
          {isLocal
            ? mode === 'login'
              ? 'Pilih peran yang ingin dibuka, lalu masuk dengan email dan password database lokal.'
              : !hasAdmin
                ? 'Database lokal masih kosong. Daftar akun pertama Anda untuk menjadi pengelola (Admin).'
                : 'Daftar dengan email dan password untuk memantau serta melaporkan genangan.'
            : mode === 'login'
              ? 'Pilih peran yang ingin dibuka, lalu masuk menggunakan akun Google Anda.'
              : 'Daftar dengan akun Google sebagai User (Masyarakat) untuk melaporkan genangan.'}
        </p>
        {mode === 'login' && (
          <div className="role-picker">
            <div className="role-tabs" role="tablist" aria-label="Pilih peran masuk">
              {loginRoleOptions.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  role="tab"
                  aria-selected={selectedRole === option.key}
                  className={selectedRole === option.key ? 'active' : ''}
                  onClick={() => { setSelectedRole(option.key); setError(''); }}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <p className="role-hint">
              <b>{roleNames[activeRoleOption.key]}:</b> {activeRoleHint}
            </p>
          </div>
        )}
        {isLocal ? (
          <form className="form-stack" onSubmit={submitLocal}>
            {mode === 'register' && (
              <>
                <p className="role-hint">
                  {!hasAdmin
                    ? 'Database lokal masih kosong — akun pertama yang didaftarkan (atau email Admin) otomatis menjadi Admin.'
                    : 'Akun baru otomatis menjadi User (Masyarakat) dan bisa mengajukan jadi Officer setelah masuk.'}
                </p>
                <label>
                  Nama lengkap
                  <input
                    required
                    minLength="2"
                    maxLength="100"
                    autoComplete="name"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Masukkan nama lengkap"
                  />
                </label>
              </>
            )}
            <label>
              Email
              <input
                required
                type="email"
                maxLength="254"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="nama@email.com"
              />
            </label>
            {mode === 'register' && (
              <label>
                Nomor telepon (opsional)
                <input
                  autoComplete="tel"
                  maxLength="30"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="08xxxxxxxxxx"
                />
              </label>
            )}
            <label>
              Password
              <input
                required
                type="password"
                minLength={mode === 'register' ? '8' : '1'}
                maxLength="128"
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'register' ? 'Minimal 8 karakter' : 'Masukkan password'}
              />
            </label>
            {error && <div className="inline-error">{error}</div>}
            <button className="primary-button full" disabled={busy}>
              {busy
                ? 'Memproses...'
                : mode === 'login'
                  ? `Masuk sebagai ${activeRoleOption.label}`
                  : !hasAdmin
                    ? 'Daftar sebagai Admin'
                    : 'Daftar sebagai User'}
              <ChevronRight size={17} />
            </button>
          </form>
        ) : (
          <form className="form-stack" onSubmit={submitGoogle}>
            {mode === 'register' && (
              <label>
                Nomor telepon (opsional)
                <input
                  autoComplete="tel"
                  maxLength="30"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="08xxxxxxxxxx"
                />
              </label>
            )}
            {error && <div className="inline-error">{error}</div>}
            <button className="primary-button full" disabled={busy}>
              {busy
                ? 'Memproses...'
                : mode === 'login'
                  ? `Masuk sebagai ${activeRoleOption.label} (Google)`
                  : 'Daftar sebagai User (Google)'}
              <ChevronRight size={17} />
            </button>
          </form>
        )}
        <p className="auth-switch">{mode === 'login' ? 'Belum punya akun?' : 'Sudah punya akun?'} <button type="button" onClick={() => { setError(''); setPassword(''); onSwitch(mode === 'login' ? 'register' : 'login'); }}>{mode === 'login' ? 'Daftar' : 'Masuk'}</button></p>
      </section>
    </div>
  );
}

function OfficerRequestModal({ user, onClose, onSubmitted }) {
  const [note, setNote] = useState(user?.officerRequestNote || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { data } = await api.post('/officer-requests', { note: note.trim() });
      onSubmitted(data);
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Gagal mengirim pengajuan Officer.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="auth-modal">
        <button className="modal-close" onClick={onClose} aria-label="Tutup"><X size={19} /></button>
        <div className="brand-mark small report-mark"><ShieldCheck size={18} /></div>
        <span className="eyebrow">PENGAJUAN PETUGAS</span>
        <h2>Ajukan jadi Officer</h2>
        <p className="muted">
          Permintaan Anda akan ditinjau oleh Admin. Setelah disetujui, akun ini dapat membuka Dashboard Officer untuk memverifikasi laporan banjir warga.
        </p>
        <div className="picked-location">
          <Users size={15} />
          <span>{user?.email || user?.name}</span>
          <span className="status-label pending">User</span>
        </div>
        <form className="form-stack" onSubmit={submit}>
          <label>
            Instansi / kecamatan tugas (opsional)
            <textarea
              maxLength="200"
              rows="3"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Contoh: Petugas BPBD / relawan Kecamatan Rangkui"
            />
          </label>
          {error && <div className="inline-error">{error}</div>}
          <button className="primary-button full" disabled={busy}>
            {busy ? 'Mengirim...' : 'Kirim pengajuan ke Admin'}
            <ChevronRight size={17} />
          </button>
        </form>
      </section>
    </div>
  );
}

function ReportModal({ location, evacuationPoints, onClose, onSubmitted }) {
  const [level, setLevel] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const nearest = evacuationPoints.map((feature) => {
    const [lng, lat] = feature.geometry.coordinates;
    return { ...feature.properties, lat, lng, distance: distanceMeters(location, { lat, lng }) };
  }).sort((a, b) => a.distance - b.distance)[0];
  async function submit(event) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      await api.post('/reports', { waterLevelCm: Number(level), description, location });
      onSubmitted();
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Laporan gagal dikirim.');
    } finally { setBusy(false); }
  }
  return (
    <div className="modal-backdrop">
      <section className="auth-modal report-modal">
        <button className="modal-close" onClick={onClose} aria-label="Tutup"><X size={19} /></button>
        <div className="brand-mark small report-mark"><Siren size={18} /></div>
        <span className="eyebrow">LAPORAN WARGA</span>
        <h2>Laporkan genangan</h2>
        <p className="muted">Tandai lokasi pada peta, lalu ceritakan kondisi yang Anda lihat.</p>
        <div className="picked-location"><MapPin size={16} /><span>{location.lat.toFixed(5)}, {location.lng.toFixed(5)}</span><Check size={15} /></div>
        {nearest && <div className="nearest-point"><LocateFixed size={16} /><div><b>Titik evakuasi terdekat</b><span>{nearest.point_name} · {nearest.distance < 1000 ? `${Math.round(nearest.distance)} m` : `${(nearest.distance / 1000).toFixed(1)} km`}</span></div><a href={`https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=${location.lat}%2C${location.lng};${nearest.lat}%2C${nearest.lng}`} target="_blank" rel="noreferrer">Rute</a></div>}
        <form className="form-stack" onSubmit={submit}>
          <label>Ketinggian air (cm)<input type="number" min="1" max="1000" required value={level} onChange={(e) => setLevel(e.target.value)} placeholder="Contoh: 30" /></label>
          <label>Deskripsi kejadian<textarea required minLength="8" maxLength="255" rows="3" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Ceritakan kondisi genangan dan dampaknya..." /></label>
          {error && <div className="inline-error">{error}</div>}
          <button className="primary-button full" disabled={busy}>{busy ? 'Mengirim...' : 'Kirim laporan'}<ChevronRight size={17} /></button>
        </form>
      </section>
    </div>
  );
}

function SpatialManager({ data, onRefresh, onToast }) {
  const [editing, setEditing] = useState({});
  const [confirmDelete, setConfirmDelete] = useState('');
  const [forms, setForms] = useState({
    district: { districtName: '', boundary: '' },
    zone: { districtId: '', zoneName: '', riskLevel: 'MEDIUM', averageDepthCm: '', boundary: '' },
    evacuation: { districtId: '', pointName: '', facilityType: 'OTHER', capacity: '', lat: '', lng: '' },
  });
  const districts = data?.districts?.features || [];
  const zones = data?.zones?.features || [];
  const points = data?.evacuationPoints?.features || [];

  function setValue(kind, key, value) {
    setForms((current) => ({ ...current, [kind]: { ...current[kind], [key]: value } }));
  }
  function loadForEdit(kind, feature) {
    const properties = feature.properties;
    setEditing((current) => ({ ...current, [kind]: properties[`${kind === 'evacuation' ? 'point' : kind === 'district' ? 'district' : 'zone'}_id`] }));
    if (kind === 'district') setForms((current) => ({ ...current, district: { districtName: properties.district_name, boundary: JSON.stringify(feature.geometry) } }));
    if (kind === 'zone') setForms((current) => ({ ...current, zone: { districtId: String(properties.district_id), zoneName: properties.zone_name, riskLevel: properties.risk_level, averageDepthCm: String(properties.avg_depth_cm), boundary: JSON.stringify(feature.geometry) } }));
    if (kind === 'evacuation') setForms((current) => ({ ...current, evacuation: { districtId: String(properties.district_id), pointName: properties.point_name, facilityType: properties.facility_type, capacity: String(properties.capacity), lat: String(feature.geometry.coordinates[1]), lng: String(feature.geometry.coordinates[0]) } }));
  }
  function resetForm(kind) {
    setEditing((current) => ({ ...current, [kind]: null }));
    const initial = {
      district: { districtName: '', boundary: '' },
      zone: { districtId: '', zoneName: '', riskLevel: 'MEDIUM', averageDepthCm: '', boundary: '' },
      evacuation: { districtId: '', pointName: '', facilityType: 'OTHER', capacity: '', lat: '', lng: '' },
    };
    setForms((current) => ({ ...current, [kind]: initial[kind] }));
  }
  async function save(kind, event) {
    event.preventDefault();
    const values = forms[kind];
    try {
      let payload;
      let path;
      if (kind === 'district') {
        payload = { districtName: values.districtName, boundary: JSON.parse(values.boundary) };
        path = '/districts';
      } else if (kind === 'zone') {
        payload = { ...values, districtId: Number(values.districtId), averageDepthCm: Number(values.averageDepthCm), boundary: JSON.parse(values.boundary) };
        path = '/zones';
      } else {
        payload = { ...values, districtId: Number(values.districtId), capacity: Number(values.capacity), location: { lat: Number(values.lat), lng: Number(values.lng) } };
        path = '/evacuation-points';
      }
      if (editing[kind]) await api.put(`${path}/${editing[kind]}`, payload);
      else await api.post(path, payload);
      resetForm(kind); await onRefresh();
      onToast('Data geospasial berhasil disimpan.');
    } catch (requestError) {
      onToast(requestError.response?.data?.message || (requestError instanceof SyntaxError ? 'Format batas harus berupa GeoJSON yang valid.' : 'Data gagal disimpan.'));
    }
  }
  async function remove(kind, feature) {
    const property = kind === 'district' ? 'district_id' : kind === 'zone' ? 'zone_id' : 'point_id';
    const itemKey = `${kind}-${feature.properties[property]}`;
    if (confirmDelete !== itemKey) {
      setConfirmDelete(itemKey);
      onToast('Klik "Yakin?" sekali lagi untuk menghapus. Laporan terkait tetap dipertahankan.');
      return;
    }
    setConfirmDelete('');
    const path = kind === 'district' ? 'districts' : kind === 'zone' ? 'zones' : 'evacuation-points';
    try {
      await api.delete(`/${path}/${feature.properties[property]}`);
      await onRefresh(); onToast('Data berhasil dihapus.');
    } catch (requestError) {
      onToast(requestError.response?.data?.message || 'Data gagal dihapus. Periksa relasi data terkait.');
    }
  }
  const districtSelect = (kind) => <label>Kecamatan<select required value={forms[kind].districtId} onChange={(event) => setValue(kind, 'districtId', event.target.value)}><option value="">Pilih kecamatan</option>{districts.map((feature) => <option key={feature.properties.district_id} value={feature.properties.district_id}>{feature.properties.district_name}</option>)}</select></label>;
  const boundaryInput = (kind) => <label>Batas GeoJSON Polygon<textarea required rows="3" value={forms[kind].boundary} onChange={(event) => setValue(kind, 'boundary', event.target.value)} placeholder={'{"type":"Polygon","coordinates":[[[106.1,-2.1],[106.11,-2.1],[106.11,-2.11],[106.1,-2.1]]]}'} /></label>;
  const itemList = (kind, features, nameKey, idKey, subtitle) => <div className="manager-list">{features.map((feature) => { const itemKey = `${kind}-${feature.properties[idKey]}`; return <div className="manager-row" key={feature.properties[idKey]}><div><b>{feature.properties[nameKey]}</b><span>{subtitle(feature.properties)}</span></div><div className="manager-actions"><button type="button" onClick={() => { setConfirmDelete(''); loadForEdit(kind, feature); }}>Ubah</button><button type="button" className="delete-action" onClick={() => remove(kind, feature)}>{confirmDelete === itemKey ? 'Yakin?' : 'Hapus'}</button></div></div>; })}{!features.length && <div className="manager-empty">Belum ada data.</div>}</div>;

  return <section className="manager-grid">
    <article className="panel manager-card">
      <div className="panel-heading compact"><div><h2>Wilayah kecamatan</h2><p>Batas administrasi berbentuk Polygon.</p></div><span className="count-pill">{districts.length} wilayah</span></div>
      <form className="manager-form" onSubmit={(event) => save('district', event)}>
        <label>Nama kecamatan<input required maxLength="100" value={forms.district.districtName} onChange={(event) => setValue('district', 'districtName', event.target.value)} placeholder="Contoh: Rangkui" /></label>
        {boundaryInput('district')}
        <div className="manager-form-actions"><button className="primary-button">{editing.district ? 'Simpan perubahan' : 'Tambah kecamatan'}</button>{editing.district && <button type="button" className="cancel-edit" onClick={() => resetForm('district')}>Batal</button>}</div>
      </form>
      {itemList('district', districts, 'district_name', 'district_id', () => 'Batas kecamatan')}
    </article>
    <article className="panel manager-card">
      <div className="panel-heading compact"><div><h2>Zona rawan banjir</h2><p>Atur risiko dan poligon kerawanan.</p></div><span className="count-pill">{zones.length} zona</span></div>
      <form className="manager-form" onSubmit={(event) => save('zone', event)}>
        {districtSelect('zone')}
        <label>Nama zona<input required maxLength="100" value={forms.zone.zoneName} onChange={(event) => setValue('zone', 'zoneName', event.target.value)} placeholder="Nama area rawan" /></label>
        <div className="manager-field-row"><label>Tingkat risiko<select value={forms.zone.riskLevel} onChange={(event) => setValue('zone', 'riskLevel', event.target.value)}><option value="LOW">Rendah</option><option value="MEDIUM">Sedang</option><option value="HIGH">Tinggi</option></select></label><label>Kedalaman (cm)<input type="number" min="0" max="65535" value={forms.zone.averageDepthCm} onChange={(event) => setValue('zone', 'averageDepthCm', event.target.value)} /></label></div>
        {boundaryInput('zone')}
        <div className="manager-form-actions"><button className="primary-button">{editing.zone ? 'Simpan perubahan' : 'Tambah zona'}</button>{editing.zone && <button type="button" className="cancel-edit" onClick={() => resetForm('zone')}>Batal</button>}</div>
      </form>
      {itemList('zone', zones, 'zone_name', 'zone_id', (item) => `${item.district_name} · ${item.risk_level}`)}
    </article>
    <article className="panel manager-card">
      <div className="panel-heading compact"><div><h2>Titik evakuasi</h2><p>Kelola lokasi dan kapasitas posko.</p></div><span className="count-pill">{points.length} titik</span></div>
      <form className="manager-form" onSubmit={(event) => save('evacuation', event)}>
        {districtSelect('evacuation')}
        <label>Nama lokasi<input required maxLength="100" value={forms.evacuation.pointName} onChange={(event) => setValue('evacuation', 'pointName', event.target.value)} placeholder="Nama posko / fasilitas" /></label>
        <div className="manager-field-row"><label>Jenis fasilitas<select value={forms.evacuation.facilityType} onChange={(event) => setValue('evacuation', 'facilityType', event.target.value)}><option value="SCHOOL">Sekolah</option><option value="WORSHIP_PLACE">Tempat ibadah</option><option value="GOV_BUILDING">Gedung pemerintah</option><option value="FIELD">Lapangan</option><option value="OTHER">Lainnya</option></select></label><label>Kapasitas<input type="number" min="0" value={forms.evacuation.capacity} onChange={(event) => setValue('evacuation', 'capacity', event.target.value)} /></label></div>
        <div className="manager-field-row"><label>Latitude<input required type="number" step="any" min="-90" max="90" value={forms.evacuation.lat} onChange={(event) => setValue('evacuation', 'lat', event.target.value)} placeholder="-2.13" /></label><label>Longitude<input required type="number" step="any" min="-180" max="180" value={forms.evacuation.lng} onChange={(event) => setValue('evacuation', 'lng', event.target.value)} placeholder="106.12" /></label></div>
        <div className="manager-form-actions"><button className="primary-button">{editing.evacuation ? 'Simpan perubahan' : 'Tambah titik'}</button>{editing.evacuation && <button type="button" className="cancel-edit" onClick={() => resetForm('evacuation')}>Batal</button>}</div>
      </form>
      {itemList('evacuation', points, 'point_name', 'point_id', (item) => `${item.district_name} · kapasitas ${item.capacity}`)}
    </article>
  </section>;
}

function App() {
  const [user, setUser] = useState(null);
  const [authMode, setAuthMode] = useState('');
  const [data, setData] = useState(null);
  const [reports, setReports] = useState([]);
  const [dashboard, setDashboard] = useState(null);
  const [users, setUsers] = useState([]);
  const [page, setPage] = useState('dashboard');
  const [showReport, setShowReport] = useState(false);
  const [pickedLocation, setPickedLocation] = useState(null);
  const [pickingLocation, setPickingLocation] = useState(false);
  const [mapLayers, setMapLayers] = useState({ zones: true, reports: true, evacuation: true, districts: true });
  const [riskFilter, setRiskFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [mobileMenu, setMobileMenu] = useState(false);
  const [userLocation, setUserLocation] = useState(null);
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');
  const [useFallbackTiles, setUseFallbackTiles] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const [viewRole, setViewRole] = useState(null);
  const [showOfficerRequest, setShowOfficerRequest] = useState(false);
  const [officerPromptBanner, setOfficerPromptBanner] = useState(false);
  const [dismissedRejected, setDismissedRejected] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [reviewingUserId, setReviewingUserId] = useState(null);
  const [exportingSql, setExportingSql] = useState(false);
  const [serverAuthMode, setServerAuthMode] = useState('firebase');
  const [authConfigLoaded, setAuthConfigLoaded] = useState(false);
  const [localHasAdmin, setLocalHasAdmin] = useState(true);
  const tileErrorCountRef = useRef(0);
  const profileMenuRef = useRef(null);

  const isRealAdmin = user?.role === 'ADMIN';
  const isRealCitizen = user?.role === 'CITIZEN';
  const effectiveRole = isRealAdmin && viewRole ? viewRole : user?.role;
  const isPreviewing = Boolean(isRealAdmin && effectiveRole && effectiveRole !== 'ADMIN');
  const isViewAdmin = effectiveRole === 'ADMIN';
  const isViewOfficer = effectiveRole === 'OFFICER';
  const isViewStaff = ['ADMIN', 'OFFICER'].includes(effectiveRole);
  const isViewCitizen = effectiveRole === 'CITIZEN';
  const roleSubtitle = isPreviewing
    ? `Admin → ${roleShortNames[effectiveRole]}`
    : (roleNames[user?.role] || user?.role);

  useEffect(() => {
    let active = true;
    api.get('/auth/config')
      .then(({ data: cfg }) => {
        if (!active) return;
        const mode = cfg?.authMode === 'local' ? 'local' : 'firebase';
        setServerAuthMode(mode);
        setLocalHasAdmin(Boolean(cfg?.hasAdmin));
        setApiAuthMode(mode);
        setAuthConfigLoaded(true);
      })
      .catch(() => {
        if (active) setAuthConfigLoaded(true);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!authConfigLoaded || serverAuthMode !== 'firebase' || !auth) return undefined;
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!firebaseUser) {
        setMemoryAuthToken('');
        if (active) {
          setUser(null);
          setViewRole(null);
          setReports([]);
          setDashboard(null);
          setUsers([]);
        }
        return;
      }
      try {
        const idToken = await firebaseUser.getIdToken();
        setMemoryAuthToken(idToken);
        const { data: profile } = await api.get('/auth/me', {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        if (active) {
          setUser(profile);
          if (profile.role !== 'ADMIN') setViewRole(null);
        }
      } catch {
        if (active) {
          setUser(null);
          setViewRole(null);
        }
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [authConfigLoaded, serverAuthMode]);

  const loadData = useCallback(async () => {
    try {
      const mapResponse = await api.get('/map');
      setData(mapResponse.data);
      setError('');
      if (user) {
        const [reportResponse] = await Promise.all([api.get('/reports')]);
        setReports(reportResponse.data);
        if (['ADMIN', 'OFFICER'].includes(user.role)) {
          const dashboardResponse = await api.get('/dashboard');
          setDashboard(dashboardResponse.data);
        } else {
          setDashboard(null);
        }
        if (user.role === 'ADMIN') {
          const userResponse = await api.get('/users');
          setUsers(userResponse.data);
        } else {
          setUsers([]);
        }
      }
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Data peta gagal dimuat. Silakan coba lagi.');
    }
  }, [user]);

  useEffect(() => { loadData(); }, [loadData]);
  useEffect(() => {
    const timer = window.setInterval(loadData, 60_000);
    return () => window.clearInterval(timer);
  }, [loadData]);
  useEffect(() => { if (!toast) return undefined; const timer = setTimeout(() => setToast(''), 3500); return () => clearTimeout(timer); }, [toast]);

  useEffect(() => {
    if (!profileMenuOpen) return undefined;
    function handleOutside(event) {
      if (profileMenuRef.current && !profileMenuRef.current.contains(event.target)) {
        setProfileMenuOpen(false);
      }
    }
    function handleKey(event) {
      if (event.key === 'Escape') setProfileMenuOpen(false);
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [profileMenuOpen]);

  function switchViewRole(targetRole) {
    if (!isRealAdmin) return;
    setViewRole(targetRole === 'ADMIN' ? null : targetRole);
    if (targetRole !== 'ADMIN' && (page === 'users' || page === 'manage')) {
      setPage('dashboard');
    }
    setProfileMenuOpen(false);
    setMobileMenu(false);
    setToast(
      targetRole === 'ADMIN'
        ? 'Kembali ke tampilan Admin.'
        : `Melihat tampilan ${roleNames[targetRole]}.`,
    );
  }
  function signIn(profile, targetRole = 'CITIZEN') {
    setUser(profile);
    setAuthMode('');
    setProfileMenuOpen(false);
    setDismissedRejected(false);
    if (profile.role === 'ADMIN') {
      setLocalHasAdmin(true);
      setOfficerPromptBanner(false);
      if (targetRole === 'OFFICER' || targetRole === 'CITIZEN') {
        setViewRole(targetRole);
        setPage('dashboard');
        setToast(`Selamat datang, ${profile.name} · Membuka tampilan ${roleNames[targetRole]}.`);
      } else {
        setViewRole(null);
        setToast(`Selamat datang, ${profile.name} (Admin).`);
      }
      return;
    }
    setViewRole(null);
    setPage('dashboard');
    if (profile.role === 'OFFICER') {
      setOfficerPromptBanner(false);
      if (targetRole === 'ADMIN') {
        setToast('Masuk sebagai Officer · Petugas. Akun ini belum memiliki akses Admin.');
      } else {
        setToast(`Selamat datang, ${profile.name} (Officer · Petugas).`);
      }
      return;
    }
    if (targetRole === 'OFFICER') {
      setOfficerPromptBanner(true);
      if (profile.officerRequestStatus === 'PENDING') {
        setToast('Pengajuan Officer Anda masih menunggu persetujuan Admin.');
      } else {
        setToast('Akun masih berstatus User. Klik "Ajukan jadi Officer" di banner atas.');
      }
    } else if (targetRole === 'ADMIN') {
      setOfficerPromptBanner(false);
      setToast('Masuk sebagai User · Masyarakat. Akun ini belum memiliki akses Admin.');
    } else {
      setOfficerPromptBanner(false);
      setToast(`Selamat datang, ${profile.name} (User · Masyarakat).`);
    }
  }
  async function signOut() {
    setProfileMenuOpen(false);
    try {
      if (serverAuthMode === 'firebase' && auth) await firebaseSignOut(auth);
    } finally {
      setMemoryAuthToken('');
      setUser(null);
      setViewRole(null);
      setOfficerPromptBanner(false);
      setDismissedRejected(false);
      setShowOfficerRequest(false);
      setReports([]);
      setDashboard(null);
      setUsers([]);
      setPage('dashboard');
      setToast('Anda telah keluar.');
    }
  }
  async function switchAccount() {
    if (serverAuthMode === 'local') {
      setProfileMenuOpen(false);
      setMemoryAuthToken('');
      setUser(null);
      setViewRole(null);
      setOfficerPromptBanner(false);
      setDismissedRejected(false);
      setShowOfficerRequest(false);
      setReports([]);
      setDashboard(null);
      setUsers([]);
      setPage('dashboard');
      setAuthMode('login');
      return;
    }
    if (!auth) {
      setToast('Konfigurasi login Google belum terisi di lingkungan ini.');
      return;
    }
    setProfileMenuOpen(false);
    setSwitchingAccount(true);
    try {
      const credential = await signInWithPopup(auth, googleAuthProvider);
      const idToken = await credential.user.getIdToken();
      setMemoryAuthToken(idToken);
      const { data: session } = await api.post(
        '/auth/session',
        {},
        { headers: { Authorization: `Bearer ${idToken}` } },
      );
      setViewRole(null);
      setOfficerPromptBanner(false);
      setDismissedRejected(false);
      setShowOfficerRequest(false);
      setReports([]);
      setDashboard(null);
      setUsers([]);
      if (session.user.role !== 'ADMIN') setPage('dashboard');
      setUser(session.user);
      setToast(`Beralih ke ${session.user.name} (${roleNames[session.user.role] || session.user.role}).`);
    } catch (requestError) {
      const code = requestError?.code;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setToast('Ganti akun dibatalkan.');
      } else if (code === 'auth/popup-blocked') {
        setToast('Pop-up diblokir browser. Izinkan pop-up lalu coba lagi.');
      } else {
        setToast(requestError.response?.data?.message || 'Gagal mengganti akun. Coba lagi.');
      }
    } finally {
      setSwitchingAccount(false);
    }
  }
  function handleOfficerRequestSubmitted(updated) {
    setUser((current) => (current ? { ...current, ...updated } : current));
    setShowOfficerRequest(false);
    setOfficerPromptBanner(false);
    setDismissedRejected(false);
    setToast('Pengajuan Officer terkirim. Menunggu persetujuan Admin.');
  }
  async function refreshProfileStatus() {
    if (!user) return;
    setCheckingStatus(true);
    try {
      const { data: profile } = await api.get('/auth/me');
      setUser(profile);
      if (profile.role === 'OFFICER') {
        setOfficerPromptBanner(false);
        setPage('dashboard');
        setToast('Selamat! Pengajuan disetujui — sekarang Anda masuk sebagai Officer (Petugas).');
      } else if (profile.role === 'ADMIN') {
        setOfficerPromptBanner(false);
        setToast('Akun Anda berstatus Admin.');
      } else if (profile.officerRequestStatus === 'REJECTED') {
        setDismissedRejected(false);
        setToast('Pengajuan Officer ditolak Admin. Anda dapat mengajukan ulang.');
      } else {
        setToast('Pengajuan masih menunggu persetujuan Admin.');
      }
    } catch (requestError) {
      setToast(requestError.response?.data?.message || 'Gagal memeriksa status akun.');
    } finally {
      setCheckingStatus(false);
    }
  }
  async function reviewOfficer(userId, action) {
    setReviewingUserId(userId);
    try {
      const { data: updated } = await api.patch(`/users/${userId}/officer-request`, { action });
      setUsers((items) => items.map((item) => (
        item.user_id === userId
          ? { ...item, role: updated.role, officer_request_status: updated.officer_request_status }
          : item
      )));
      setToast(
        action === 'APPROVE'
          ? 'Pengajuan disetujui. Akun sekarang menjadi Officer (Petugas).'
          : 'Pengajuan Officer ditolak.',
      );
    } catch (requestError) {
      setToast(requestError.response?.data?.message || 'Gagal memproses pengajuan Officer.');
    } finally {
      setReviewingUserId(null);
    }
  }
  function startReport() {
    if (!user) { setAuthMode('login'); setToast('Masuk terlebih dahulu untuk mengirim laporan.'); return; }
    setPickingLocation(true); setToast('Klik pada peta untuk memilih titik genangan.');
  }
  function pickLocation(latlng) {
    setPickedLocation({ lat: latlng.lat, lng: latlng.lng }); setPickingLocation(false); setShowReport(true);
  }
  async function refreshReports() {
    setShowReport(false); setPickedLocation(null);
    await loadData(); setToast('Laporan berhasil dikirim dan menunggu verifikasi.');
  }
  async function updateStatus(reportId, status) {
    try { await api.patch(`/reports/${reportId}/status`, { status }); await loadData(); setToast(`Status laporan diperbarui: ${statusNames[status]}.`); }
    catch (requestError) { setToast(requestError.response?.data?.message || 'Gagal memperbarui status.'); }
  }
  async function changeRole(userId, role) {
    try {
      const { data: updated } = await api.patch(`/users/${userId}/role`, { role });
      setUsers((items) => items.map((item) => (
        item.user_id === userId
          ? { ...item, role: updated.role, officer_request_status: updated.officer_request_status }
          : item
      )));
      setToast('Hak akses berhasil diperbarui.');
    } catch (requestError) {
      setToast(requestError.response?.data?.message || 'Gagal memperbarui hak akses.');
    }
  }
  async function downloadPhpMyAdminSql() {
    if (!isRealAdmin || exportingSql) return;
    setExportingSql(true);
    try {
      const response = await api.get('/export/phpmyadmin-sql', { responseType: 'blob' });
      const blob = new Blob([response.data], { type: 'application/sql;charset=utf-8' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'floodmap_pangkalpinang_phpmyadmin.sql';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
      setToast('File SQL phpMyAdmin berhasil diunduh. Siap di-import ke Laragon.');
    } catch (requestError) {
      setToast(requestError.response?.data?.message || 'Gagal mengunduh file SQL phpMyAdmin.');
    } finally {
      setExportingSql(false);
    }
  }

  const pendingOfficerRequests = useMemo(
    () => users.filter((item) => item.role === 'CITIZEN' && item.officer_request_status === 'PENDING'),
    [users],
  );
  const scopedReports = useMemo(
    () => (isPreviewing && isViewCitizen ? reports.filter((item) => item.is_mine) : reports),
    [reports, isPreviewing, isViewCitizen],
  );
  const visibleReports = useMemo(() => scopedReports.filter((report) =>
    (statusFilter === 'ALL' || report.status === statusFilter) &&
    `${report.reporter || ''} ${report.description || ''} ${report.district_name || ''}`.toLowerCase().includes(search.toLowerCase()),
  ), [scopedReports, statusFilter, search]);
  const officerQueueReports = useMemo(() => {
    const rank = { PENDING: 0, VERIFIED: 1 };
    return reports
      .filter((report) => report.status === 'PENDING' || report.status === 'VERIFIED')
      .sort((a, b) => rank[a.status] - rank[b.status] || new Date(b.reported_at) - new Date(a.reported_at));
  }, [reports]);
  const recentPanelReports = useMemo(() => {
    if (isViewStaff) return reports.slice(0, 4);
    if (isViewCitizen) return scopedReports.slice(0, 4);
    return (data?.reports?.features || []).slice(0, 4).map((feature) => ({
      report_id: feature.properties.report_id,
      district_name: feature.properties.district_name,
      water_level_cm: feature.properties.water_level_cm,
      description: feature.properties.description,
      reported_at: feature.properties.reported_at,
      status: feature.properties.status,
    }));
  }, [isViewStaff, isViewCitizen, reports, scopedReports, data]);

  const zones = data?.zones?.features?.filter((feature) =>
    (riskFilter === 'ALL' || feature.properties.risk_level === riskFilter) &&
    `${feature.properties.zone_name} ${feature.properties.district_name}`.toLowerCase().includes(search.toLowerCase()),
  ) || [];
  const visibleEvacuationPoints = data?.evacuationPoints?.features?.filter((feature) =>
    `${feature.properties.point_name} ${feature.properties.district_name}`.toLowerCase().includes(search.toLowerCase()),
  ) || [];
  const navItems = isViewOfficer
    ? [
        { key: 'dashboard', label: 'Dashboard Officer', icon: LayoutDashboard },
        { key: 'reports', label: 'Antrean verifikasi', icon: FilePlus2, badge: dashboard?.pending },
        { key: 'map', label: 'Peta banjir', icon: MapIcon },
      ]
    : [
        {
          key: 'dashboard',
          label: isViewAdmin ? 'Dashboard Admin' : isViewCitizen ? 'Dashboard User' : 'Ringkasan',
          icon: LayoutDashboard,
        },
        { key: 'map', label: 'Peta banjir', icon: MapIcon },
        {
          key: 'reports',
          label: isViewCitizen ? 'Laporan saya' : 'Laporan',
          icon: FilePlus2,
          badge: isViewStaff ? dashboard?.pending : null,
        },
        ...(isViewAdmin ? [
          { key: 'manage', label: 'Data peta', icon: MapPin },
          { key: 'users', label: 'Pengguna', icon: Users, badge: pendingOfficerRequests.length },
        ] : []),
      ];

  const eyebrowLabel = isViewAdmin
    ? 'DASHBOARD ADMIN'
    : isViewOfficer
      ? 'DASHBOARD OFFICER · PETUGAS'
      : isViewCitizen
        ? 'DASHBOARD USER · MASYARAKAT'
        : 'PUSAT INFORMASI BANJIR';
  const headingTitle = page === 'users' && isViewAdmin
    ? 'Manajemen Pengguna'
    : page === 'manage' && isViewAdmin
      ? 'Kelola Data Peta'
      : page === 'reports'
        ? (isViewOfficer ? 'Antrean Verifikasi Laporan' : isViewCitizen ? 'Laporan Saya' : 'Laporan Genangan')
        : page === 'map'
          ? 'Peta Banjir'
          : isViewOfficer
            ? 'Posko Verifikasi Petugas'
            : isViewAdmin
              ? 'Panel Kendali Admin'
              : isViewCitizen
                ? 'Pantau banjir, lapor cepat.'
                : 'Pantau kota, jaga sesama.';
  const headingSubtitle = page === 'users' && isViewAdmin
    ? 'Kelola pengguna dan hak akses sistem FloodMap.'
    : page === 'manage' && isViewAdmin
      ? 'Perbarui batas kecamatan, zona rawan, dan titik evakuasi.'
      : page === 'reports'
        ? (isViewOfficer
            ? 'Verifikasi, tolak, atau tandai selesai laporan genangan dari warga.'
            : isViewCitizen
              ? 'Pantau perkembangan status laporan banjir yang Anda kirimkan.'
              : 'Pantau, verifikasi, dan tindak lanjuti laporan warga.')
        : isViewOfficer
          ? 'Pantau antrean laporan warga, lakukan verifikasi lapangan, dan awasi 7 kecamatan Pangkalpinang.'
          : isViewAdmin
            ? 'Pantau laporan banjir, kelola data peta wilayah, dan atur peran User, Officer, serta Admin.'
            : isViewCitizen
              ? 'Lihat kondisi banjir Pangkalpinang, temukan titik evakuasi terdekat, dan lacak laporan Anda.'
              : 'Informasi banjir terkini untuk Pangkalpinang yang lebih siaga.';

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileMenu ? 'mobile-open' : ''}`}>
        <div className="brand">
          <div className="brand-mark"><Droplets size={22} strokeWidth={2.2} /></div>
          <div><strong>flood<span>map</span></strong><small>PANGKALPINANG</small></div>
          <button className="sidebar-close" onClick={() => setMobileMenu(false)} aria-label="Tutup menu"><X size={19} /></button>
        </div>
        <div className="sidebar-caption">MENU UTAMA</div>
        <nav className="main-nav">
          {navItems.map(({ key, label, icon: Icon, badge }) => (
            <button key={key} className={`nav-item ${page === key ? 'active' : ''}`} onClick={() => { setPage(key); setMobileMenu(false); }}>
              <Icon size={18} /><span>{label}</span>{badge > 0 && <b className="nav-badge">{badge}</b>}
            </button>
          ))}
        </nav>
        {isRealAdmin && (
          <>
            <div className="sidebar-caption layer-caption">LIHAT SEBAGAI</div>
            <div className="role-switcher" role="group" aria-label="Pindah tampilan peran">
              {adminSwitchRoles.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={effectiveRole === item.key ? 'active' : ''}
                  onClick={() => switchViewRole(item.key)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </>
        )}
        <div className="sidebar-caption layer-caption">PETA & INFORMASI</div>
        <div className="side-info">
          <div className="side-info-icon"><Activity size={17} /></div>
          <div><b>Pemantauan aktif</b><span>Data peta diperbarui otomatis</span></div>
          <span className="live-dot" />
        </div>
        <div className="sidebar-bottom">
          <div className="help-card"><div className="help-icon"><CircleHelp size={17} /></div><b>Butuh bantuan?</b><p>Hubungi BPBD Pangkalpinang</p><a href="tel:112">Panggilan darurat 112 <ChevronRight size={13} /></a></div>
          {user ? <button type="button" className="profile" title="Keluar dari akun" onClick={signOut}>
            <div className="avatar">{user.name?.slice(0, 1).toUpperCase()}</div>
            <div className="profile-copy"><b>{user.name}</b><span>{roleSubtitle}</span></div><span className="profile-logout-tag">Keluar</span><LogOut className="profile-action" size={16} />
          </button> : <button type="button" className="profile" onClick={() => setAuthMode('login')}>
            <div className="avatar guest"><Users size={16} /></div>
            <div className="profile-copy"><b>Masuk ke akun</b><span>User, Officer &amp; Admin</span></div><LogIn className="profile-action" size={16} />
          </button>}
        </div>
      </aside>

      <main className="main-panel">
        <header className="topbar">
          <div className="topbar-left"><button className="mobile-menu-button" onClick={() => setMobileMenu(true)} aria-label="Buka menu"><Menu size={21} /></button><div className="crumb">Pangkalpinang <ChevronRight size={14} /> <b>{navItems.find((item) => item.key === page)?.label || 'Ringkasan'}</b></div></div>
          <div className="topbar-right">
            <div className="weather-chip"><CloudRain size={16} /><span>Cuaca</span><b>Hujan ringan</b></div>
            <button className="icon-button notification-button" aria-label="Notifikasi"><Bell size={18} /><i /></button>
            <span className="topbar-divider" />
            {user ? (
              <div className="top-user-wrap" ref={profileMenuRef}>
                <button
                  type="button"
                  className={`top-user top-user-button ${profileMenuOpen ? 'open' : ''}`}
                  aria-expanded={profileMenuOpen}
                  aria-haspopup="menu"
                  onClick={() => setProfileMenuOpen((open) => !open)}
                >
                  <div className="avatar top-avatar">{user.name?.slice(0, 1).toUpperCase()}</div>
                  <div><b>{user.name}</b><span>{roleSubtitle}</span></div>
                  <ChevronDown size={15} />
                </button>
                {profileMenuOpen && (
                  <div className="user-menu" role="menu">
                    <div className="user-menu-head">
                      <b>{user.name}</b>
                      {user.email && <small>{user.email}</small>}
                      <span className="user-menu-role">{roleNames[user.role] || user.role}</span>
                    </div>
                    {isRealAdmin && (
                      <div className="user-menu-section">
                        <span className="user-menu-label">Lihat tampilan sebagai</span>
                        <div className="role-switcher compact" role="group" aria-label="Pindah tampilan peran">
                          {adminSwitchRoles.map((item) => (
                            <button
                              key={item.key}
                              type="button"
                              className={effectiveRole === item.key ? 'active' : ''}
                              onClick={() => switchViewRole(item.key)}
                            >
                              {item.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {isRealCitizen && (
                      <button
                        type="button"
                        className="user-menu-item"
                        role="menuitem"
                        disabled={user.officerRequestStatus === 'PENDING'}
                        onClick={() => { setProfileMenuOpen(false); setShowOfficerRequest(true); }}
                      >
                        <ShieldCheck size={14} />
                        <span>
                          {user.officerRequestStatus === 'PENDING'
                            ? 'Pengajuan Officer (Menunggu)'
                            : user.officerRequestStatus === 'REJECTED'
                              ? 'Ajukan ulang jadi Officer'
                              : 'Ajukan jadi Officer'}
                        </span>
                      </button>
                    )}
                    <button type="button" className="user-menu-item" role="menuitem" disabled={switchingAccount} onClick={switchAccount}>
                      <Users size={14} /><span>{switchingAccount ? 'Membuka akun...' : serverAuthMode === 'local' ? 'Ganti akun' : 'Ganti akun Google'}</span>
                    </button>
                    <button type="button" className="user-menu-item danger" role="menuitem" onClick={signOut}>
                      <LogOut size={14} /><span>Keluar (Logout)</span>
                    </button>
                  </div>
                )}
              </div>
            ) : <button type="button" className="login-button" onClick={() => setAuthMode('login')}>Masuk <ChevronRight size={15} /></button>}
          </div>
        </header>

        <div className="page-content">
          {isPreviewing && (
            <div className="preview-banner">
              <Eye size={15} />
              <span>Sedang melihat tampilan <b>{roleNames[effectiveRole]}</b> (akun asli Anda tetap Admin).</span>
              <button type="button" onClick={() => switchViewRole('ADMIN')}>Kembali ke Admin</button>
            </div>
          )}

          {isRealCitizen && user.officerRequestStatus === 'PENDING' && (
            <div className="officer-banner pending">
              <Clock3 size={15} />
              <span>Pengajuan <b>Officer (Petugas)</b> Anda sedang menunggu persetujuan Admin.</span>
              <div className="officer-banner-actions">
                <button type="button" className="banner-secondary" disabled={checkingStatus} onClick={refreshProfileStatus}>
                  <RefreshCw size={12} className={checkingStatus ? 'spin' : ''} />
                  {checkingStatus ? 'Memeriksa...' : 'Cek status'}
                </button>
              </div>
            </div>
          )}

          {isRealCitizen && user.officerRequestStatus === 'REJECTED' && !dismissedRejected && (
            <div className="officer-banner">
              <ShieldCheck size={15} />
              <span>Pengajuan <b>Officer (Petugas)</b> sebelumnya ditolak Admin. Anda dapat mengirim pengajuan ulang.</span>
              <div className="officer-banner-actions">
                <button type="button" className="banner-primary" onClick={() => setShowOfficerRequest(true)}>Ajukan ulang</button>
                <button type="button" className="banner-close" aria-label="Tutup" onClick={() => setDismissedRejected(true)}><X size={14} /></button>
              </div>
            </div>
          )}

          {isRealCitizen && user.officerRequestStatus === 'NONE' && officerPromptBanner && (
            <div className="officer-banner">
              <ShieldCheck size={15} />
              <span>Akun ini masih berstatus <b>User (Masyarakat)</b>. Ajukan peran Officer agar disetujui Admin untuk membuka Dashboard Officer.</span>
              <div className="officer-banner-actions">
                <button type="button" className="banner-primary" onClick={() => setShowOfficerRequest(true)}>Ajukan jadi Officer</button>
                <button type="button" className="banner-close" aria-label="Tutup" onClick={() => setOfficerPromptBanner(false)}><X size={14} /></button>
              </div>
            </div>
          )}

          <div className="page-heading">
            <div><div className="eyebrow"><span className="eyebrow-dot" /> {eyebrowLabel}</div><h1>{headingTitle}</h1><p>{headingSubtitle}</p></div>
            <div className="heading-actions">
              <span className="date-chip"><span className="live-dot" /> DATA LANGSUNG</span>
              {isViewAdmin && page === 'manage' && (
                <button
                  type="button"
                  className="outline-button heading-outline"
                  disabled={exportingSql}
                  onClick={downloadPhpMyAdminSql}
                >
                  <Download size={15} />
                  {exportingSql ? 'Menyiapkan SQL...' : 'Unduh SQL phpMyAdmin'}
                </button>
              )}
              <button className="primary-button" onClick={startReport}><Plus size={17} />Laporkan banjir</button>
            </div>
          </div>

          {error && <div className="error-banner"><CircleHelp size={17} /><span>{error}</span><button onClick={loadData}>Coba lagi</button></div>}

          {!(isViewAdmin && (page === 'users' || page === 'manage')) && (
            isViewOfficer ? (
              <section className="stats-grid">
                <StatCard title="Menunggu verifikasi" value={dashboard?.pending ?? 0} note="Perlu tindakan petugas" icon={Clock3} tone="indigo" trend={dashboard ? `${dashboard.total} total laporan` : null} />
                <StatCard title="Terverifikasi" value={dashboard?.verified ?? 0} note="Aktif di peta publik" icon={ShieldCheck} tone="blue" />
                <StatCard title="Selesai ditangani" value={dashboard?.resolved ?? 0} note="Genangan telah surut" icon={CheckCircle2} tone="soft" />
                <StatCard title="Ditolak" value={dashboard?.rejected ?? 0} note="Tidak valid / duplikat" icon={XCircle} tone="navy" />
              </section>
            ) : isViewCitizen ? (
              <section className="stats-grid">
                <StatCard title="Laporan saya" value={scopedReports.length} note="Terkirim dari akun ini" icon={FilePlus2} tone="indigo" />
                <StatCard title="Zona rawan" value={data?.zones?.features?.length ?? '—'} note="Terpetakan di kota" icon={MapPin} tone="blue" />
                <StatCard title="Terverifikasi" value={data?.reports?.features?.length ?? 0} note="Laporan aktif di peta" icon={ShieldCheck} tone="soft" />
                <StatCard title="Titik evakuasi" value={data?.evacuationPoints?.features?.length ?? '—'} note="Lokasi siap membantu" icon={LocateFixed} tone="navy" />
              </section>
            ) : (
              <section className="stats-grid">
                <StatCard title="Laporan aktif" value={dashboard?.pending ?? (data?.reports?.features?.length ?? '—')} note="Perlu perhatian" icon={Siren} tone="indigo" trend={dashboard ? `${dashboard.total} total laporan` : null} />
                <StatCard title="Zona rawan" value={data?.zones?.features?.length ?? '—'} note="Terpetakan di kota" icon={MapPin} tone="blue" />
                <StatCard title="Terverifikasi" value={dashboard?.verified ?? (data?.reports?.features?.length ?? '—')} note="Laporan terkonfirmasi" icon={ShieldCheck} tone="soft" />
                <StatCard title="Titik evakuasi" value={data?.evacuationPoints?.features?.length ?? '—'} note="Lokasi siap membantu" icon={LocateFixed} tone="navy" />
              </section>
            )
          )}

          {page === 'users' && isViewAdmin ? <>
            {pendingOfficerRequests.length > 0 && (
              <section className="panel officer-queue request-panel">
                <div className="panel-heading">
                  <div>
                    <h2>Pengajuan akses Officer</h2>
                    <p>Setujui untuk mengangkat akun warga menjadi Officer (Petugas), atau tolak jika belum sesuai.</p>
                  </div>
                  <span className="count-pill">{pendingOfficerRequests.length} menunggu persetujuan</span>
                </div>
                <div className="queue-list">
                  {pendingOfficerRequests.map((item) => (
                    <div className="queue-row" key={`req-${item.user_id}`}>
                      <div className="queue-main">
                        <div className="avatar table-avatar">{(item.full_name || '?').slice(0, 1).toUpperCase()}</div>
                        <div className="queue-copy">
                          <div className="queue-title">
                            <b>{item.full_name}</b>
                            <span className="status-label pending">Menunggu Officer</span>
                          </div>
                          <p>{item.officer_request_note || 'Tidak menyertakan catatan instansi.'}</p>
                          <small>
                            {item.email}
                            {item.officer_requested_at && ` · Diajukan ${new Date(item.officer_requested_at).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}`}
                          </small>
                        </div>
                      </div>
                      <div className="queue-actions">
                        <button
                          type="button"
                          className="queue-btn verify"
                          disabled={reviewingUserId === item.user_id}
                          onClick={() => reviewOfficer(item.user_id, 'APPROVE')}
                        >
                          <Check size={14} />Setujui
                        </button>
                        <button
                          type="button"
                          className="queue-btn reject"
                          disabled={reviewingUserId === item.user_id}
                          onClick={() => reviewOfficer(item.user_id, 'REJECT')}
                        >
                          <X size={14} />Tolak
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
            <section className="panel data-panel">
              <div className="panel-heading"><div><h2>Pengguna terdaftar</h2><p>Atur 3 peran akses: User (lapor), Officer (verifikasi &amp; tindak lanjut), dan Admin (kelola peta &amp; akun).</p></div><span className="count-pill">{users.length} akun · {users.filter((u) => u.role === 'ADMIN').length} Admin · {users.filter((u) => u.role === 'OFFICER').length} Officer · {users.filter((u) => u.role === 'CITIZEN').length} User</span></div>
              <div className="table-scroll"><table><thead><tr><th>Nama pengguna</th><th>Nomor telepon / email</th><th>Terdaftar</th><th>Hak akses</th></tr></thead><tbody>
                {users.map((item) => <tr key={item.user_id}><td><div className="table-person"><div className="avatar table-avatar">{(item.full_name || '?').slice(0, 1).toUpperCase()}</div><div><b>{item.full_name}</b>{item.role === 'CITIZEN' && item.officer_request_status === 'PENDING' && <small className="req-tag">Mengajukan Officer</small>}{item.role === 'CITIZEN' && item.officer_request_status === 'REJECTED' && <small>Pengajuan Officer ditolak</small>}</div></div></td><td>{item.phone_number}</td><td>{new Date(item.created_at).toLocaleDateString('id-ID')}</td><td><select className="role-select" value={item.role} disabled={item.user_id === user?.id} onChange={(e) => changeRole(item.user_id, e.target.value)}><option value="CITIZEN">User (Masyarakat)</option><option value="OFFICER">Officer (Petugas)</option><option value="ADMIN">Admin</option></select></td></tr>)}
                {!users.length && <tr><td colSpan="4" className="empty-table">Masuk sebagai admin untuk melihat pengguna.</td></tr>}
              </tbody></table></div>
            </section>
          </> : page === 'manage' && isViewAdmin ? <SpatialManager data={data} onRefresh={loadData} onToast={setToast} /> : <>
            {page === 'dashboard' && isViewOfficer && (
              <section className="panel officer-queue">
                <div className="panel-heading">
                  <div>
                    <h2>Antrean verifikasi cepat</h2>
                    <p>Tinjau laporan masuk dari warga dan perbarui status penanganan secara langsung.</p>
                  </div>
                  <div className="queue-head-actions">
                    <span className="count-pill">{dashboard?.pending ?? 0} menunggu · {dashboard?.verified ?? 0} aktif</span>
                    <button type="button" className="link-button" onClick={() => setPage('reports')}>Semua laporan <ChevronRight size={14} /></button>
                  </div>
                </div>
                <div className="queue-list">
                  {officerQueueReports.slice(0, 6).map((report) => (
                    <div className="queue-row" key={report.report_id}>
                      <div className="queue-main">
                        <div className="avatar table-avatar">{(report.reporter || 'W').slice(0, 1).toUpperCase()}</div>
                        <div className="queue-copy">
                          <div className="queue-title">
                            <b>{report.district_name || 'Pangkalpinang'}</b>
                            <span className="queue-depth">{report.water_level_cm} cm</span>
                            <span className={`status-label ${report.status.toLowerCase()}`}>{statusNames[report.status]}</span>
                          </div>
                          <p>{report.description || 'Genangan terlaporkan warga.'}</p>
                          <small>{report.reporter || 'Warga'} · {new Date(report.reported_at).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}</small>
                        </div>
                      </div>
                      <div className="queue-actions">
                        {report.status === 'PENDING' && (
                          <>
                            <button type="button" className="queue-btn verify" onClick={() => updateStatus(report.report_id, 'VERIFIED')}><Check size={14} />Verifikasi</button>
                            <button type="button" className="queue-btn reject" onClick={() => updateStatus(report.report_id, 'REJECTED')}><X size={14} />Tolak</button>
                          </>
                        )}
                        {report.status === 'VERIFIED' && (
                          <button type="button" className="queue-btn resolve" onClick={() => updateStatus(report.report_id, 'RESOLVED')}><ShieldCheck size={14} />Tandai selesai</button>
                        )}
                      </div>
                    </div>
                  ))}
                  {!officerQueueReports.length && (
                    <div className="queue-empty">
                      <CheckCircle2 size={20} />
                      <span>Belum ada laporan warga yang menunggu verifikasi saat ini.</span>
                    </div>
                  )}
                </div>
              </section>
            )}
            <section className="map-section">
              <div className="map-panel panel">
                <div className="map-topline">
                  <div className="map-title"><div className="map-title-icon"><MapIcon size={18} /></div><div><h2>Peta situasi banjir</h2><p><span className="live-dot" /> Pangkalpinang, Kep. Bangka Belitung</p></div></div>
                  <div className="map-tools"><label className="map-search"><Search size={16} /><input placeholder="Cari kecamatan..." value={search} onChange={(e) => setSearch(e.target.value)} /></label><button className="map-tool-button" aria-label="Lokasi saya" onClick={() => {
                    if (!navigator.geolocation) { setToast('Perangkat tidak mendukung lokasi saat ini.'); return; }
                    navigator.geolocation.getCurrentPosition(
                      (position) => setUserLocation([position.coords.latitude, position.coords.longitude]),
                      () => setToast('Izin lokasi tidak tersedia.'),
                      { enableHighAccuracy: true, timeout: 8000 },
                    );
                  }}><Crosshair size={17} /></button></div>
                </div>
                <div className="map-canvas">
                  {pickingLocation && <div className="map-pick-banner"><MapPin size={16} />Klik peta untuk memilih lokasi laporan <button onClick={() => setPickingLocation(false)}><X size={15} /></button></div>}
                  {!data && !error && <div className="map-loading">Memuat peta dan data geospasial...</div>}
                  <MapContainer center={defaultCenter} zoom={12} scrollWheelZoom className={pickingLocation ? 'map-picking' : ''} zoomControl={false}>
                    <TileLayer
                      key={useFallbackTiles ? 'carto' : 'osm'}
                      attribution={useFallbackTiles ? '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>' : '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'}
                      url={useFallbackTiles ? 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png' : 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'}
                      referrerPolicy="strict-origin-when-cross-origin"
                      eventHandlers={useFallbackTiles ? undefined : {
                        tileload: () => { tileErrorCountRef.current = 0; },
                        tileerror: () => {
                          tileErrorCountRef.current += 1;
                          if (tileErrorCountRef.current >= 3) setUseFallbackTiles(true);
                        },
                      }}
                    />
                    <MapClick active={pickingLocation} onPick={pickLocation} />
                    <MapRecenter center={userLocation} />
                    {mapLayers.districts && data?.districts?.features?.map((feature) => {
                      const matched = search.trim() && feature.properties.district_name.toLowerCase().includes(search.trim().toLowerCase());
                      return <GeoJSON key={`d-${feature.properties.district_id}-${matched ? 'm' : 'n'}`} data={feature} style={matched ? { color: '#1D4ED8', weight: 2.4, fillColor: '#3B82F6', fillOpacity: 0.12 } : { color: '#64748B', weight: 1.4, fillOpacity: 0.04, dashArray: '5 5' }} onEachFeature={(item, layer) => layer.bindPopup(`<b>Kecamatan ${escapeHtml(item.properties.district_name)}</b><br/>Kota Pangkalpinang`)} />;
                    })}
                    {mapLayers.zones && zones.map((feature) => <GeoJSON key={`z-${feature.properties.zone_id}`} data={feature} style={{ color: riskColors[feature.properties.risk_level], weight: 2, fillColor: riskColors[feature.properties.risk_level], fillOpacity: 0.3 }} onEachFeature={(item, layer) => layer.bindPopup(`<b>${escapeHtml(item.properties.zone_name)}</b><br/>Risiko ${escapeHtml(item.properties.risk_level)}<br/>Kedalaman rata-rata ${escapeHtml(item.properties.avg_depth_cm)} cm`)} />)}
                    {mapLayers.reports && data?.reports?.features?.filter((item) => statusFilter === 'ALL' || item.properties.status === statusFilter).map((feature) => {
                      const [lng, lat] = feature.geometry.coordinates;
                      return <CircleMarker key={`r-${feature.properties.report_id}`} center={[lat, lng]} radius={8} pathOptions={{ color: '#fff', weight: 2, fillColor: '#1D4ED8', fillOpacity: 0.95 }}><Popup><b>Laporan genangan · {feature.properties.water_level_cm} cm</b><br />{feature.properties.description || 'Tanpa deskripsi'}<br />{statusNames[feature.properties.status]}</Popup></CircleMarker>;
                    })}
                    {mapLayers.evacuation && visibleEvacuationPoints.map((feature) => {
                      const [lng, lat] = feature.geometry.coordinates;
                      return <CircleMarker key={`e-${feature.properties.point_id}`} center={[lat, lng]} radius={7} pathOptions={{ color: '#fff', weight: 2, fillColor: '#0B1F3A', fillOpacity: 0.95 }}><Popup><b>{feature.properties.point_name}</b><br />{feature.properties.district_name}<br />Kapasitas {feature.properties.capacity} orang</Popup></CircleMarker>;
                    })}
                  </MapContainer>
                  <div className="map-attribution">{useFallbackTiles ? '© OpenStreetMap contributors · © CARTO' : '© OpenStreetMap contributors'}</div>
                  <div className="map-legend"><b>TINGKAT KERAWANAN</b><span><i className="risk-low" />Rendah</span><span><i className="risk-medium" />Sedang</span><span><i className="risk-high" />Tinggi</span><hr /><span><i className="point-report" />Laporan banjir</span><span><i className="point-evac" />Titik evakuasi</span></div>
                  <div className="map-layer-control"><Filter size={15} /><button title="Tampilkan/sembunyikan zona" className={mapLayers.zones ? 'selected' : ''} onClick={() => setMapLayers({ ...mapLayers, zones: !mapLayers.zones })}>Zona</button><button title="Tampilkan/sembunyikan laporan" className={mapLayers.reports ? 'selected' : ''} onClick={() => setMapLayers({ ...mapLayers, reports: !mapLayers.reports })}>Laporan</button><button title="Tampilkan/sembunyikan evakuasi" className={mapLayers.evacuation ? 'selected' : ''} onClick={() => setMapLayers({ ...mapLayers, evacuation: !mapLayers.evacuation })}>Evakuasi</button></div>
                </div>
                <div className="map-footer"><div><Navigation size={15} /><span>Koordinat pusat</span><b>-2.1316, 106.1169</b></div><button onClick={() => setMapLayers({ ...mapLayers, districts: !mapLayers.districts })}>{mapLayers.districts ? <Check size={15} /> : <Plus size={15} />}{mapLayers.districts ? 'Batas kecamatan aktif' : 'Tampilkan batas kecamatan'}</button></div>
              </div>

              <aside className="map-side">
                <section className="panel risk-panel"><div className="panel-heading compact"><div><h2>Kerawanan banjir</h2><p>Zona berdasarkan tingkat risiko</p></div><button className="subtle-select" value={riskFilter} onClick={() => setRiskFilter(riskFilter === 'ALL' ? 'HIGH' : riskFilter === 'HIGH' ? 'MEDIUM' : riskFilter === 'MEDIUM' ? 'LOW' : 'ALL')}>{riskFilter === 'ALL' ? 'Semua' : riskFilter === 'HIGH' ? 'Tinggi' : riskFilter === 'MEDIUM' ? 'Sedang' : 'Rendah'}<ChevronDown size={13} /></button></div>
                  <div className="risk-list">{[['HIGH', 'Tinggi', 'risiko tinggi'], ['MEDIUM', 'Sedang', 'risiko sedang'], ['LOW', 'Rendah', 'risiko rendah']].map(([level, title, caption]) => {
                    const count = data?.zones?.features?.filter((item) => item.properties.risk_level === level).length || 0;
                    return <button key={level} className={`risk-row ${riskFilter === level ? 'risk-current' : ''}`} onClick={() => setRiskFilter(riskFilter === level ? 'ALL' : level)}><i className={`risk-swatch ${level.toLowerCase()}`} /><div><b>{title}</b><span>{caption}</span></div><strong>{String(count).padStart(2, '0')}<small> zona</small></strong></button>;
                  })}</div>
                </section>

                <section className="panel report-panel"><div className="panel-heading compact"><div><h2>{isViewCitizen ? 'Laporan saya' : 'Laporan terbaru'}</h2><p>{isViewCitizen ? 'Riwayat laporan akun Anda' : 'Informasi genangan terkini'}</p></div><button className="link-button" onClick={() => setPage('reports')}>Lihat semua <ChevronRight size={14} /></button></div>
                  <div className="recent-list">{recentPanelReports.map((report) => <div className="recent-item" key={report.report_id}><div className="recent-marker"><Droplets size={15} /></div><div className="recent-copy"><b>{report.district_name || 'Pangkalpinang'}</b><span>{report.water_level_cm} cm · {report.description || 'Genangan terlaporkan'}</span><small><Clock3 size={11} />{new Date(report.reported_at).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}</small></div><span className={`status-dot ${report.status.toLowerCase()}`} /></div>)}
                    {!recentPanelReports.length && <div className="empty-state"><MapPin size={20} /><span>Belum ada laporan ditampilkan.</span></div>}
                  </div><button className="outline-button full" onClick={startReport}><Plus size={16} />Buat laporan baru</button>
                </section>
              </aside>
            </section>

            {page === 'dashboard' && isViewStaff && dashboard?.byDistrict?.length > 0 && <section className="panel analytics-panel">
              <div className="panel-heading"><div><h2>Ringkasan laporan per kecamatan</h2><p>Distribusi laporan banjir di 7 kecamatan Kota Pangkalpinang.</p></div><div className="analytics-icon"><Activity size={17} /></div></div>
              <div className="analytics-list">{dashboard.byDistrict.map((item) => {
                const max = Math.max(...dashboard.byDistrict.map((district) => Number(district.total_reports)), 1);
                return <div className="analytics-row" key={item.district_name}><span>{item.district_name}</span><div className="analytics-track"><i style={{ width: `${Math.max(Number(item.total_reports) / max * 100, item.total_reports ? 8 : 0)}%` }} /></div><b>{item.total_reports}</b></div>;
              })}</div>
            </section>}

            {page === 'reports' && <section className="panel data-panel reports-table-panel">
              <div className="panel-heading"><div><h2>{isViewCitizen ? 'Laporan yang saya kirim' : isViewOfficer ? 'Antrean & riwayat laporan warga' : 'Semua laporan genangan'}</h2><p>{isViewAdmin ? 'Admin: tinjau, verifikasi, dan tindak lanjuti seluruh laporan masuk.' : isViewOfficer ? 'Officer (Petugas): verifikasi, tolak, atau tandai selesai laporan warga.' : user ? 'User (Masyarakat): pantau status laporan yang Anda kirimkan.' : 'Masuk terlebih dahulu untuk melihat dan mengirim laporan genangan.'}</p></div><label className="table-filter"><Filter size={15} /><select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}><option value="ALL">Semua status</option>{Object.entries(statusNames).map(([key, value]) => <option key={key} value={key}>{value}</option>)}</select></label></div>
              <div className="table-scroll"><table><thead><tr><th>Pelapor</th><th>Lokasi</th><th>Ketinggian</th><th>Waktu</th><th>Status</th>{isViewStaff && <th>Tindakan</th>}</tr></thead><tbody>
                {visibleReports.map((report) => <tr key={report.report_id}><td><div className="table-person"><div className="avatar table-avatar">{(report.reporter || 'W').slice(0, 1)}</div><div><b>{report.reporter || 'Warga'}</b><small>{report.description}</small></div></div></td><td>{report.district_name || '—'}</td><td><b>{report.water_level_cm} cm</b></td><td>{new Date(report.reported_at).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}</td><td><span className={`status-label ${report.status.toLowerCase()}`}>{statusNames[report.status]}</span></td>{isViewStaff && <td><div className="row-actions">{report.status !== 'VERIFIED' && <button title="Verifikasi laporan" onClick={() => updateStatus(report.report_id, 'VERIFIED')}><Check size={15} /></button>}{report.status !== 'REJECTED' && report.status !== 'RESOLVED' && <button title="Tolak laporan" onClick={() => updateStatus(report.report_id, 'REJECTED')}><X size={15} /></button>}{report.status === 'VERIFIED' && <button title="Tandai selesai" onClick={() => updateStatus(report.report_id, 'RESOLVED')}><ShieldCheck size={15} /></button>}</div></td>}</tr>)}
                {!visibleReports.length && <tr><td colSpan={isViewStaff ? 6 : 5} className="empty-table">{user ? 'Belum ada laporan untuk filter ini.' : 'Silakan masuk untuk melihat laporan Anda.'}</td></tr>}
              </tbody></table></div>
            </section>}
          </>}

          <footer className="page-footer"><span>© {new Date().getFullYear()} FloodMap Pangkalpinang</span><span>Untuk keadaan darurat, hubungi <a href="tel:112">112</a></span></footer>
        </div>
      </main>
      {authMode && (
        <LoginModal
          mode={authMode}
          authProvider={serverAuthMode}
          hasAdmin={localHasAdmin}
          onClose={() => setAuthMode('')}
          onSuccess={signIn}
          onSwitch={setAuthMode}
        />
      )}
      {showOfficerRequest && isRealCitizen && (
        <OfficerRequestModal
          user={user}
          onClose={() => setShowOfficerRequest(false)}
          onSubmitted={handleOfficerRequestSubmitted}
        />
      )}
      {showReport && pickedLocation && <ReportModal location={pickedLocation} evacuationPoints={data?.evacuationPoints?.features || []} onClose={() => setShowReport(false)} onSubmitted={refreshReports} />}
      {toast && <div className="toast"><Check size={16} />{toast}<button onClick={() => setToast('')}><X size={14} /></button></div>}
    </div>
  );
}

export default App;
