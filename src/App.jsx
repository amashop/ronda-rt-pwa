import React, { useEffect, useRef, useState } from 'react';
import {
  savePendingReport,
  getPendingReports,
  deletePendingReport
} from './utils/offlineQueue';

const DEFAULT_API_URL =
  'https://script.google.com/macros/s/AKfycbydFyxTWW_9MWDrMpUs4-ArAxb6AVQJ-IO354ufMOUeZCqxat5lrpHafmV_pZJnC8V0XQ/exec';
const API_URL = import.meta.env.VITE_API_URL || DEFAULT_API_URL;

const CUACA_LIST = ['Cerah', 'Mendung', 'Gerimis', 'Hujan'];
const KEADAAN_LIST = ['Aman', 'Waspada', 'Ada Kejadian'];
const ALASAN_IZIN_LIST = ['Sakit', 'Izin Keluarga/Kerja', 'Tukar Jadwal', 'Lain-lain'];
const SESSION_KEY = 'ronda_rt_user';

function mapWmoToCuaca(code) {
  if (code === 0 || code === 1) return 'Cerah';
  if (code === 2 || code === 3 || code === 45 || code === 48) return 'Mendung';
  if ((code >= 51 && code <= 57) || code === 61 || code === 80) return 'Gerimis';
  return 'Hujan';
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export default function App() {
  // Auth state
  const [user, setUser] = useState(() => {
    try {
      const saved = localStorage.getItem(SESSION_KEY);
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [loginHp, setLoginHp] = useState('');
  const [loginPin, setLoginPin] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  // Sesi ronda & kuota pos dari server
  const [sesi, setSesi] = useState({
    dalam_jam_ronda: false,
    sudah_checkin: false,
    sudah_checkout: false,
    sudah_izin: false,
    info_izin: '',
    jumlah_patroli: 0,
    last_action_ms: null,
    kuota_pos: {
      total_hadir: 0,
      kuota_keliling: 0,
      kuota_jaga_pos: 0,
      terisi_keliling: 0,
      terisi_jaga_pos: 0
    }
  });
  const [nowMs, setNowMs] = useState(Date.now());

  // Form laporan
  const [jenisAbsen, setJenisAbsen] = useState('Check-in');
  const [posisiPatroli, setPosisiPatroli] = useState('Keliling');
  const [alasanIzin, setAlasanIzin] = useState('Sakit');
  const [cuaca, setCuaca] = useState('Cerah');
  const [keadaan, setKeadaan] = useState('Aman');
  const [catatan, setCatatan] = useState('');

  const [gps, setGps] = useState({ lat: null, lng: null, acc: null, status: 'Belum diambil' });
  const [cuacaStatus, setCuacaStatus] = useState('Belum diambil');

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [facingMode, setFacingMode] = useState('environment'); // 'environment' (belakang) | 'user' (depan)
  const [photoBase64, setPhotoBase64] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [pendingCount, setPendingCount] = useState(0);

  // State Dashboard Admin
  const [viewMode, setViewMode] = useState('petugas'); // 'petugas' | 'admin'
  const [adminDate, setAdminDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [adminData, setAdminData] = useState(null);
  const [loadingAdmin, setLoadingAdmin] = useState(false);
  const [adminTab, setAdminTab] = useState('petugas'); // 'petugas' | 'log' | 'rekap'

  async function loadAdminDashboard(tgl = adminDate) {
    if (!user) return;
    setLoadingAdmin(true);
    try {
      const res = await kirimKeServer({
        action: 'admin_dashboard',
        no_hp: user.no_hp,
        tanggal: tgl
      });
      if (res.status === 'success') {
        setAdminData(res);
      } else {
        setFeedback({ type: 'err', text: res.message || 'Gagal memuat Dashboard Admin.' });
      }
    } catch {
      setFeedback({ type: 'err', text: 'Gagal terhubung ke server.' });
    } finally {
      setLoadingAdmin(false);
    }
  }

  // Detak timer setiap 1 detik untuk countdown patroli
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // Saat user sudah login: ambil status sesi, GPS, dan antrean offline
  useEffect(() => {
    if (!user) return;
    refreshPendingCount();
    ambilGPS();
    cekStatusServer(user);
    return () => stopCamera();
  }, [user]);

  // Atur pilihan tombol aktif otomatis sesuai state machine
  useEffect(() => {
    if (!sesi.sudah_checkin && !sesi.sudah_izin) {
      if (jenisAbsen !== 'Izin') setJenisAbsen('Check-in');
    } else if (sesi.sudah_checkin && !sesi.sudah_checkout) {
      if (jenisAbsen === 'Check-in' || jenisAbsen === 'Izin') setJenisAbsen('Patroli');
    }
  }, [sesi.sudah_checkin, sesi.sudah_checkout, sesi.sudah_izin]);

  async function kirimKeServer(payload) {
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });
    const text = await res.text();
    return JSON.parse(text);
  }

  async function handleLogin(e) {
    e.preventDefault();
    setFeedback(null);
    if (!loginHp.trim() || !loginPin.trim()) {
      setFeedback({ type: 'err', text: 'Nomor HP dan PIN wajib diisi.' });
      return;
    }

    setLoggingIn(true);
    try {
      const result = await kirimKeServer({
        action: 'login',
        no_hp: loginHp.trim(),
        pin: loginPin.trim()
      });
      if (result.status === 'success') {
        localStorage.setItem(SESSION_KEY, JSON.stringify(result.user));
        setUser(result.user);
        if (result.sesi) setSesi(result.sesi);
        setFeedback(null);
      } else {
        setFeedback({ type: 'err', text: result.message || 'Login gagal.' });
      }
    } catch {
      setFeedback({ type: 'err', text: 'Gagal terhubung ke server. Periksa koneksi internet.' });
    } finally {
      setLoggingIn(false);
    }
  }

  function handleLogout() {
    stopCamera();
    localStorage.removeItem(SESSION_KEY);
    setUser(null);
    setPhotoBase64('');
    setFeedback(null);
    setLoginPin('');
    setViewMode('petugas');
    setAdminData(null);
  }

  async function cekStatusServer(currentUser) {
    try {
      const result = await kirimKeServer({
        action: 'status',
        tim: currentUser.pos,
        nama_petugas: currentUser.nama
      });
      if (result.status === 'success' && result.sesi) {
        setSesi(result.sesi);
      }
    } catch {
      // Abaikan jika sedang offline
    }
  }

  async function refreshPendingCount() {
    try {
      const items = await getPendingReports();
      setPendingCount(items.length);
    } catch {
      setPendingCount(0);
    }
  }

  function ambilGPS() {
    if (!navigator.geolocation) {
      setGps((prev) => ({ ...prev, status: 'Browser tidak mendukung GPS' }));
      return;
    }
    setGps((prev) => ({ ...prev, status: 'Mencari koordinat GPS...' }));
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        setGps({
          lat: latitude,
          lng: longitude,
          acc: Math.round(accuracy),
          status: 'GPS Siap'
        });
        ambilCuacaOtomatis(latitude, longitude);
      },
      (err) => {
        setGps((prev) => ({ ...prev, status: `Gagal GPS: ${err.message}` }));
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  }

  async function ambilCuacaOtomatis(lat, lng) {
    try {
      setCuacaStatus('Memuat cuaca...');
      const res = await fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current_weather=true`
      );
      const data = await res.json();
      if (data?.current_weather) {
        const label = mapWmoToCuaca(data.current_weather.weathercode);
        setCuaca(label);
        setCuacaStatus(`Otomatis: ${label} (${data.current_weather.temperature}°C)`);
      }
    } catch {
      setCuacaStatus('Gagal otomatis, silakan pilih manual');
    }
  }

  async function startCamera(mode = facingMode) {
    try {
      stopCamera(); // Matikan kamera sebelumnya dulu supaya tidak bentrok di HP
      setPhotoBase64('');
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: mode }, width: { ideal: 1280 } },
        audio: false
      });
      streamRef.current = stream;
      setFacingMode(mode);
      setCameraActive(true);
      setTimeout(() => {
        if (videoRef.current) videoRef.current.srcObject = stream;
      }, 100);
    } catch (err) {
      setFeedback({ type: 'err', text: `Kamera gagal dibuka: ${err.message}` });
    }
  }

  function toggleCamera() {
    const nextMode = facingMode === 'environment' ? 'user' : 'environment';
    startCamera(nextMode);
  }

  function stopCamera() {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }

  function ambilFotoDenganWatermark() {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || !user) return;

    const maxW = 1280;
    const scale = video.videoWidth > maxW ? maxW / video.videoWidth : 1;
    const w = Math.round(video.videoWidth * scale);
    const h = Math.round(video.videoHeight * scale);
    canvas.width = w;
    canvas.height = h;

    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, w, h);

    const boxH = Math.max(92, Math.round(h * 0.16));
    ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
    ctx.fillRect(0, h - boxH, w, boxH);

    const fontSize = Math.max(16, Math.round(w * 0.022));
    ctx.font = `bold ${fontSize}px sans-serif`;
    ctx.fillStyle = '#ffffff';

    const waktuStr = new Date().toLocaleString('id-ID', {
      dateStyle: 'medium',
      timeStyle: 'medium'
    });
    const gpsText = gps.lat ? `${gps.lat.toFixed(6)}, ${gps.lng.toFixed(6)}` : 'GPS tidak tersedia';

    const labelJenis =
      jenisAbsen === 'Patroli'
        ? `Patroli (${posisiPatroli})`
        : jenisAbsen === 'Izin'
          ? `Izin (${alasanIzin})`
          : jenisAbsen;

    const padX = Math.round(w * 0.025);
    let y = h - boxH + fontSize + 10;
    ctx.fillText(`${user.pos} | ${labelJenis} | ${waktuStr}`, padX, y);
    y += fontSize + 8;
    ctx.font = `${Math.round(fontSize * 0.9)}px sans-serif`;
    ctx.fillText(`GPS: ${gpsText} | Cuaca: ${cuaca} | Keadaan: ${keadaan}`, padX, y);
    y += fontSize + 6;
    ctx.fillText(`Petugas: ${user.nama} (${user.no_hp})`, padX, y);

    setPhotoBase64(canvas.toDataURL('image/jpeg', 0.78));
    stopCamera();
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setFeedback(null);

    if (jenisAbsen !== 'Izin' && !photoBase64) {
      setFeedback({ type: 'err', text: 'Ambil foto situasi terlebih dahulu.' });
      return;
    }

    let formattedCatatan = catatan.trim() || '-';
    if (jenisAbsen === 'Patroli') {
      formattedCatatan = `[${posisiPatroli}] ${catatan.trim() || 'Situasi kondusif'}`;
    } else if (jenisAbsen === 'Izin') {
      formattedCatatan = `[${alasanIzin}] ${catatan.trim() || 'Berhalangan hadir'}`;
    }

    const payload = {
      action: 'report',
      tim: user.pos,
      jenis_absen: jenisAbsen,
      nama_petugas: user.nama,
      latitude: jenisAbsen === 'Izin' ? '' : gps.lat,
      longitude: jenisAbsen === 'Izin' ? '' : gps.lng,
      cuaca: jenisAbsen === 'Izin' ? '-' : cuaca,
      keadaan: jenisAbsen === 'Izin' ? 'Izin' : keadaan,
      catatan: formattedCatatan,
      tipe_media: photoBase64 ? 'Foto' : '-',
      mime_type: photoBase64 ? 'image/jpeg' : '',
      file_base64: photoBase64 || ''
    };

    setSubmitting(true);
    try {
      const result = await kirimKeServer(payload);
      if (result.status === 'success') {
        setFeedback({
          type: 'ok',
          text:
            jenisAbsen === 'Izin'
              ? `Laporan Izin (${alasanIzin}) tercatat! ID: ${result.id_laporan}`
              : `Terkirim! ID: ${result.id_laporan} | Jarak: ${result.jarak_m ?? '-'} m (${result.status_radius})`
        });
        if (result.sesi) setSesi(result.sesi);
        setPhotoBase64('');
        setCatatan('');
      } else {
        throw new Error(result.message || 'Gagal menyimpan laporan');
      }
    } catch (err) {
      await savePendingReport(payload);
      await refreshPendingCount();
      setFeedback({
        type: 'err',
        text: err.message || 'Sinyal lemah/offline. Laporan disimpan ke antrean lokal.'
      });
      setPhotoBase64('');
    } finally {
      setSubmitting(false);
    }
  }

  async function kirimUlangAntrean() {
    const items = await getPendingReports();
    if (!items.length) return;
    setSubmitting(true);
    let berhasil = 0;
    for (const item of items) {
      try {
        const res = await kirimKeServer(item.payload);
        if (res.status === 'success') {
          await deletePendingReport(item.localId);
          if (res.sesi) setSesi(res.sesi);
          berhasil++;
        }
      } catch {
        break;
      }
    }
    await refreshPendingCount();
    setSubmitting(false);
    setFeedback({
      type: berhasil > 0 ? 'ok' : 'err',
      text:
        berhasil > 0
          ? `${berhasil} laporan tertunda berhasil dikirim.`
          : 'Masih gagal mengirim. Pastikan koneksi internet stabil.'
    });
  }

  // Hitung status tombol (State Machine)
  const belumAbsen = !sesi.sudah_checkin && !sesi.sudah_checkout && !sesi.sudah_izin;
  const canCheckIn = sesi.dalam_jam_ronda && belumAbsen;
  const canIzin = belumAbsen;
  const canPatroli = sesi.sudah_checkin && !sesi.sudah_checkout;
  const canCheckOut = sesi.sudah_checkin && !sesi.sudah_checkout;

  const activeButtonDisabled =
    (jenisAbsen === 'Check-in' && !canCheckIn) ||
    (jenisAbsen === 'Izin' && !canIzin) ||
    (jenisAbsen === 'Patroli' && !canPatroli) ||
    (jenisAbsen === 'Check-out' && !canCheckOut);

  // Hitung timer patroli / jaga pos (30 - 60 menit sejak Check-in, tidak ter-reset)
  let patroliInfo = null;
  if (sesi.sudah_checkin && !sesi.sudah_checkout && sesi.last_action_ms) {
    const elapsedMs = Math.max(0, nowMs - sesi.last_action_ms);
    const min30Ms = 30 * 60 * 1000;
    const max60Ms = 60 * 60 * 1000;
    const modeLabel =
      posisiPatroli === 'Keliling' ? 'Patroli Keliling Aktif' : 'Jaga Pos Aktif';

    if (elapsedMs < min30Ms) {
      patroliInfo = {
        cls: 'badge-ok',
        text: `${modeLabel} • Berjalan: ${formatDuration(elapsedMs)} (rotasi 30 mnt: ${formatDuration(min30Ms - elapsedMs)} lagi)`
      };
    } else if (elapsedMs <= max60Ms) {
      patroliInfo = {
        cls: 'badge-warn',
        text: `${modeLabel} • Sudah ${formatDuration(elapsedMs)} (sisa batas 60 mnt: ${formatDuration(max60Ms - elapsedMs)})`
      };
    } else {
      patroliInfo = {
        cls: 'badge-err',
        text: `${modeLabel} • Sudah lewat 60 mnt (+${formatDuration(elapsedMs - max60Ms)}) — waktunya rotasi!`
      };
    }
  }

  const kuota = sesi.kuota_pos || {
    total_hadir: 0,
    kuota_keliling: 0,
    kuota_jaga_pos: 0,
    terisi_keliling: 0,
    terisi_jaga_pos: 0
  };

  // ================= HALAMAN LOGIN =================
  if (!user) {
    return (
      <div className="container">
        <div className="header">
          <h1>🛡️ Ronda RT Digital</h1>
          <p>Masuk menggunakan No. HP & PIN</p>
        </div>

        {feedback && (
          <div className={`msg ${feedback.type === 'ok' ? 'msg-ok' : 'msg-err'}`}>
            {feedback.text}
          </div>
        )}

        <form onSubmit={handleLogin} className="card">
          <label>Nomor HP</label>
          <input
            type="tel"
            placeholder="Contoh: 081234567890"
            value={loginHp}
            onChange={(e) => setLoginHp(e.target.value)}
            autoComplete="tel"
          />

          <label>PIN (standar: 1234)</label>
          <input
            type="password"
            inputMode="numeric"
            placeholder="Masukkan PIN"
            value={loginPin}
            onChange={(e) => setLoginPin(e.target.value)}
          />

          <button
            type="submit"
            className="btn btn-primary"
            style={{ width: '100%', marginTop: 14, padding: 13 }}
            disabled={loggingIn}
          >
            {loggingIn ? 'Memeriksa...' : 'Masuk'}
          </button>
        </form>
      </div>
    );
  }

  // ================= HALAMAN UTAMA PETUGAS & ADMIN =================
  return (
    <div className="container">
      <div className="header">
        <h1>🛡️ Ronda RT Digital</h1>
        <p>
          <strong>{user.nama}</strong> • {user.pos} ({user.role})
        </p>
        <div className="row" style={{ justifyContent: 'center', marginTop: 8 }}>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ flex: 'none', padding: '6px 12px', fontSize: '0.78rem' }}
            onClick={() => cekStatusServer(user)}
          >
            Refresh Status
          </button>
          {String(user.role || '').toLowerCase() === 'admin' && (
            <button
              type="button"
              className={`btn ${viewMode === 'admin' ? 'btn-primary' : 'btn-secondary'}`}
              style={{ flex: 'none', padding: '6px 12px', fontSize: '0.78rem' }}
              onClick={() => {
                const next = viewMode === 'admin' ? 'petugas' : 'admin';
                setViewMode(next);
                if (next === 'admin') loadAdminDashboard(adminDate);
              }}
            >
              {viewMode === 'admin' ? 'Form Petugas' : 'Dashboard Admin'}
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary"
            style={{ flex: 'none', padding: '6px 12px', fontSize: '0.78rem' }}
            onClick={handleLogout}
          >
            Keluar
          </button>
        </div>
      </div>

      {feedback && (
        <div className={`msg ${feedback.type === 'ok' ? 'msg-ok' : 'msg-err'}`}>
          {feedback.text}
        </div>
      )}

      {pendingCount > 0 && (
        <div className="card">
          <div className="row" style={{ alignItems: 'center', marginTop: 0 }}>
            <span style={{ flex: 1, fontSize: '0.88rem' }}>
              Ada <strong>{pendingCount}</strong> laporan tertunda (offline)
            </span>
            <button
              type="button"
              className="btn btn-warning"
              onClick={kirimUlangAntrean}
              disabled={submitting}
            >
              Kirim Ulang
            </button>
          </div>
        </div>
      )}

      {/* Ringkasan Status, Kuota 50:50 & Timer */}
      <div className="card">
        <div style={{ fontSize: '0.88rem' }}>
          Status Sesi:{' '}
          {sesi.sudah_izin ? (
            <span className="badge-warn">Tercatat Izin: {sesi.info_izin}</span>
          ) : sesi.sudah_checkout ? (
            <span className="badge-ok">Selesai Ronda (Sudah Check-out)</span>
          ) : sesi.sudah_checkin ? (
            <span className="badge-ok">Sedang Bertugas • Foto Patroli: {sesi.jumlah_patroli}x</span>
          ) : sesi.dalam_jam_ronda ? (
            <span className="badge-warn">Belum Check-in (Tombol Check-in & Izin Aktif)</span>
          ) : (
            <span className="badge-err">Di luar jam ronda (aktif 22:45 – 04:30)</span>
          )}
        </div>

        <div style={{ fontSize: '0.82rem', marginTop: 8, opacity: 0.9 }}>
          Hadir {user.pos}: <strong>{kuota.total_hadir}</strong> org • Kuota:{' '}
          <strong>Keliling ({kuota.terisi_keliling}/{kuota.kuota_keliling})</strong> |{' '}
          <strong>Jaga Pos ({kuota.terisi_jaga_pos}/{kuota.kuota_jaga_pos})</strong>
        </div>

        {patroliInfo && (
          <div className="status-box" style={{ marginTop: 8 }}>
            <span className={patroliInfo.cls}>{patroliInfo.text}</span>
          </div>
        )}
      </div>

      {viewMode === 'admin' ? (
        <div>
          <div className="card">
            <div className="row" style={{ marginTop: 0, alignItems: 'center' }}>
              <strong style={{ flex: 1 }}>Filter Tanggal Log</strong>
              <input
                type="date"
                value={adminDate}
                onChange={(e) => {
                  setAdminDate(e.target.value);
                  loadAdminDashboard(e.target.value);
                }}
                style={{ width: 'auto' }}
              />
            </div>

            {adminData?.summary && (
              <div className="row" style={{ marginTop: 12, textAlign: 'center' }}>
                <div className="status-box" style={{ flex: 1 }}>
                  <div style={{ fontSize: '1.2rem', fontWeight: 'bold' }}>{adminData.summary.checkin || 0}</div>
                  <div style={{ fontSize: '0.75rem' }}>Check-in</div>
                </div>
                <div className="status-box" style={{ flex: 1 }}>
                  <div style={{ fontSize: '1.2rem', fontWeight: 'bold' }}>{adminData.summary.patroli || 0}</div>
                  <div style={{ fontSize: '0.75rem' }}>Patroli</div>
                </div>
                <div className="status-box" style={{ flex: 1 }}>
                  <div style={{ fontSize: '1.2rem', fontWeight: 'bold' }}>{adminData.summary.izin || 0}</div>
                  <div style={{ fontSize: '0.75rem' }}>Izin</div>
                </div>
                <div className="status-box" style={{ flex: 1 }}>
                  <div style={{ fontSize: '1.2rem', fontWeight: 'bold' }}>{adminData.summary.checkout || 0}</div>
                  <div style={{ fontSize: '0.75rem' }}>Check-out</div>
                </div>
              </div>
            )}

            <div className="row" style={{ marginTop: 12 }}>
              <button
                type="button"
                className={`btn-chip ${adminTab === 'petugas' ? 'active' : ''}`}
                onClick={() => setAdminTab('petugas')}
              >
                Petugas ({adminData?.petugas_harian?.length || 0})
              </button>
              <button
                type="button"
                className={`btn-chip ${adminTab === 'log' ? 'active' : ''}`}
                onClick={() => setAdminTab('log')}
              >
                Log Harian
              </button>
              <button
                type="button"
                className={`btn-chip ${adminTab === 'rekap' ? 'active' : ''}`}
                onClick={() => setAdminTab('rekap')}
              >
                Rekap & Denda
              </button>
            </div>
          </div>

          {loadingAdmin && <div className="card">Memuat data...</div>}

          {!loadingAdmin && adminData && adminTab === 'petugas' && (
            <div className="card">
              <strong>
                Aktivitas Petugas ({adminData?.petugas_harian?.length || 0} orang)
              </strong>
              {!adminData?.petugas_harian?.length ? (
                <p style={{ fontSize: '0.85rem', opacity: 0.75 }}>
                  Belum ada petugas yang absen pada tanggal ini.
                </p>
              ) : (
                adminData.petugas_harian.map((p, idx) => (
                  <div
                    key={`${p.pos}-${p.nama}-${idx}`}
                    className="status-box"
                    style={{ marginTop: 8, textAlign: 'left', fontSize: '0.82rem' }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <strong>{p.nama}</strong>
                      <span className={p.status === 'Izin' ? 'badge-warn' : 'badge-ok'}>
                        {p.pos} • {p.status}
                      </span>
                    </div>
                    {p.status === 'Izin' ? (
                      <div style={{ marginTop: 4, opacity: 0.9 }}>
                        Keterangan: {p.izin}
                      </div>
                    ) : (
                      <div style={{ marginTop: 4, opacity: 0.9 }}>
                        Check-in: {p.checkin} | Check-out: {p.checkout}
                        <br />
                        Patroli: <strong>{p.keliling}x Keliling</strong> •{' '}
                        <strong>{p.jaga_pos}x Jaga Pos</strong>
                      </div>
                    )}
                    <div style={{ marginTop: 4, fontSize: '0.76rem', opacity: 0.75 }}>
                      Alur: {(p.aktivitas || []).join(' → ')}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {!loadingAdmin && adminData && adminTab === 'log' && (
            <div className="card">
              <strong>
                Log Tanggal {adminData?.tanggal || adminDate} ({adminData?.logs?.length || 0})
              </strong>
              {!adminData?.logs?.length ? (
                <p style={{ fontSize: '0.85rem', opacity: 0.75 }}>
                  Belum ada laporan pada tanggal ini.
                </p>
              ) : (
                adminData.logs.map((row) => (
                  <div
                    key={row.id}
                    className="status-box"
                    style={{ marginTop: 8, textAlign: 'left', fontSize: '0.82rem' }}
                  >
                    <div>
                      <strong>{row.nama}</strong> • {row.pos} ({row.jenis})
                    </div>
                    <div style={{ opacity: 0.85 }}>
                      Jam {row.waktu} • Jarak: {row.jarak} m ({row.status_radius}) • {row.keadaan}
                    </div>
                    <div style={{ opacity: 0.9 }}>Catatan: {row.catatan}</div>
                    {row.file_url && row.file_url !== '-' && (
                      <a
                        href={row.file_url}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: '#38bdf8', fontWeight: 'bold' }}
                      >
                        Lihat Foto di Drive
                      </a>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {!loadingAdmin && adminData && adminTab === 'rekap' && (
            <div className="card">
              <strong>
                Rekap Mingguan • Total Denda: Rp {Number(adminData?.total_denda || 0).toLocaleString('id-ID')}
              </strong>
              {(adminData?.rekap_mingguan || []).map((item, idx) => (
                <div
                  key={`${item.nama}-${idx}`}
                  className="status-box"
                  style={{ marginTop: 8, display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem' }}
                >
                  <div>
                    <strong>{item.nama}</strong> ({item.pos})
                    <div style={{ opacity: 0.8 }}>
                      Hadir: {item.hadir} | Izin: {item.izin} | Patroli: {item.patroli}
                    </div>
                  </div>
                  <div style={{ fontWeight: 'bold', color: item.denda > 0 ? '#f87171' : '#4ade80' }}>
                    {item.denda > 0 ? `Rp ${Number(item.denda).toLocaleString('id-ID')}` : 'Rp 0'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <form onSubmit={handleSubmit}>
          <div className="card">
            <label>Jenis Laporan</label>
            <div className="row">
              <button
                type="button"
                disabled={!canCheckIn}
                className={`btn-chip ${jenisAbsen === 'Check-in' ? 'active' : ''}`}
                style={{ opacity: canCheckIn ? 1 : 0.4 }}
                onClick={() => setJenisAbsen('Check-in')}
              >
                Check-in
              </button>
              <button
                type="button"
                disabled={!canPatroli}
                className={`btn-chip ${jenisAbsen === 'Patroli' ? 'active' : ''}`}
                style={{ opacity: canPatroli ? 1 : 0.4 }}
                onClick={() => setJenisAbsen('Patroli')}
              >
                Patroli
              </button>
              <button
                type="button"
                disabled={!canCheckOut}
                className={`btn-chip ${jenisAbsen === 'Check-out' ? 'active' : ''}`}
                style={{ opacity: canCheckOut ? 1 : 0.4 }}
                onClick={() => setJenisAbsen('Check-out')}
              >
                Check-out
              </button>
              <button
                type="button"
                disabled={!canIzin}
                className={`btn-chip ${jenisAbsen === 'Izin' ? 'active' : ''}`}
                style={{ opacity: canIzin ? 1 : 0.4 }}
                onClick={() => setJenisAbsen('Izin')}
              >
                Izin
              </button>
            </div>

            {jenisAbsen === 'Patroli' && (
              <>
                <label style={{ marginTop: 12 }}>Posisi Patroli</label>
                <div className="row">
                  <button
                    type="button"
                    className={`btn-chip ${posisiPatroli === 'Keliling' ? 'active' : ''}`}
                    onClick={() => setPosisiPatroli('Keliling')}
                  >
                    🚶 Keliling ({kuota.terisi_keliling}/{kuota.kuota_keliling})
                  </button>
                  <button
                    type="button"
                    className={`btn-chip ${posisiPatroli === 'Jaga Pos' ? 'active' : ''}`}
                    onClick={() => setPosisiPatroli('Jaga Pos')}
                  >
                    🏠 Jaga Pos ({kuota.terisi_jaga_pos}/{kuota.kuota_jaga_pos})
                  </button>
                </div>
              </>
            )}

            {jenisAbsen === 'Izin' && (
              <>
                <label style={{ marginTop: 12 }}>Alasan Tidak Hadir</label>
                <div className="row">
                  {ALASAN_IZIN_LIST.map((alasan) => (
                    <button
                      key={alasan}
                      type="button"
                      className={`btn-chip ${alasanIzin === alasan ? 'active' : ''}`}
                      onClick={() => setAlasanIzin(alasan)}
                    >
                      {alasan}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          {jenisAbsen !== 'Izin' && (
            <div className="card">
              <div className="row" style={{ marginTop: 0, alignItems: 'center' }}>
                <strong style={{ flex: 1, fontSize: '0.92rem' }}>📍 Lokasi GPS</strong>
                <button type="button" className="btn btn-secondary" onClick={ambilGPS}>
                  Refresh GPS
                </button>
              </div>
              <div className="status-box">
                {gps.lat ? (
                  <span className="badge-ok">
                    {gps.lat.toFixed(6)}, {gps.lng.toFixed(6)} (±{gps.acc} m)
                  </span>
                ) : (
                  <span className="badge-warn">{gps.status}</span>
                )}
              </div>

              <label>Cuaca ({cuacaStatus})</label>
              <div className="row">
                {CUACA_LIST.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`btn-chip ${cuaca === c ? 'active' : ''}`}
                    onClick={() => setCuaca(c)}
                  >
                    {c}
                  </button>
                ))}
              </div>

              <label>Keadaan Wilayah</label>
              <div className="row">
                {KEADAAN_LIST.map((k) => (
                  <button
                    key={k}
                    type="button"
                    className={`btn-chip ${keadaan === k ? 'active' : ''}`}
                    onClick={() => setKeadaan(k)}
                  >
                    {k}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="card">
            <label>
              {jenisAbsen === 'Izin'
                ? 'Keterangan Izin (misal: diganti Pak Budi / demam)'
                : 'Catatan (Opsional)'}
            </label>
            <textarea
              rows={2}
              placeholder={
                jenisAbsen === 'Izin'
                  ? 'Tuliskan alasan singkat atau nama pengganti...'
                  : 'Misal: Lampu jalan gang 2 padam / situasi kondusif'
              }
              value={catatan}
              onChange={(e) => setCatatan(e.target.value)}
            />
          </div>

          <div className="card">
            <strong style={{ fontSize: '0.92rem' }}>
              {jenisAbsen === 'Izin'
                ? '📷 Foto Bukti (Opsional untuk Izin)'
                : '📷 Kamera & Watermark Otomatis'}
            </strong>
            <canvas ref={canvasRef} style={{ display: 'none' }} />

            {!cameraActive && !photoBase64 && (
              <div className="row">
                <button type="button" className="btn btn-primary" onClick={() => startCamera()}>
                  Buka Kamera
                </button>
              </div>
            )}

            {cameraActive && (
              <>
                <video ref={videoRef} autoPlay playsInline muted />
                <div className="row">
                  <button type="button" className="btn btn-success" onClick={ambilFotoDenganWatermark}>
                    Jepret Foto
                  </button>
                  <button type="button" className="btn btn-primary" onClick={toggleCamera}>
                    🔄 {facingMode === 'environment' ? 'Kamera Depan' : 'Kamera Belakang'}
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={stopCamera}>
                    Batal
                  </button>
                </div>
              </>
            )}

            {photoBase64 && (
              <>
                <img src={photoBase64} alt="Hasil foto watermark" className="preview-img" />
                <div className="row">
                  <button type="button" className="btn btn-secondary" onClick={() => startCamera()}>
                    Ulangi Foto
                  </button>
                </div>
              </>
            )}
          </div>

          <button
            type="submit"
            className="btn btn-success"
            style={{ width: '100%', padding: 14, opacity: activeButtonDisabled ? 0.5 : 1 }}
            disabled={submitting || activeButtonDisabled}
          >
            {submitting
              ? 'Mengirim...'
              : activeButtonDisabled
                ? `Tombol ${jenisAbsen} Sedang Terkunci`
                : jenisAbsen === 'Izin'
                  ? `Kirim Laporan Izin (${alasanIzin})`
                  : `Kirim Laporan ${jenisAbsen}`}
          </button>
        </form>
      )}
    </div>
  );
}