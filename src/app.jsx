import React, { useEffect, useRef, useState } from 'react';
import {
  savePendingReport,
  getPendingReports,
  deletePendingReport
} from './utils/offlineQueue';

const DEFAULT_API_URL =
  'https://script.google.com/macros/s/AKfycbydFyxTWW_9MWDrMpUs4-ArAxb6AVQJ-IO354ufMOUeZCqxat5lrpHafmV_pZJnC8V0XQ/exec';
const API_URL = import.meta.env.VITE_API_URL || DEFAULT_API_URL;

// Samakan nama Tim dengan kolom Nama_Tim di tab Master_Tim_Pos
const TIM_LIST = ['Pos 1', 'Pos 2', 'Pos 3', 'Pos 4'];
const JENIS_LIST = ['Check-in', 'Patroli', 'Check-out'];
const CUACA_LIST = ['Cerah', 'Mendung', 'Gerimis', 'Hujan'];
const KEADAAN_LIST = ['Aman', 'Waspada', 'Ada Kejadian'];

function mapWmoToCuaca(code) {
  if (code === 0 || code === 1) return 'Cerah';
  if (code === 2 || code === 3 || code === 45 || code === 48) return 'Mendung';
  if ((code >= 51 && code <= 57) || code === 61 || code === 80) return 'Gerimis';
  return 'Hujan';
}

export default function App() {
  const [tim, setTim] = useState(TIM_LIST[0]);
  const [namaPetugas, setNamaPetugas] = useState('');
  const [jenisAbsen, setJenisAbsen] = useState('Check-in');
  const [cuaca, setCuaca] = useState('Cerah');
  const [keadaan, setKeadaan] = useState('Aman');
  const [catatan, setCatatan] = useState('');

  const [gps, setGps] = useState({ lat: null, lng: null, acc: null, status: 'Belum diambil' });
  const [cuacaStatus, setCuacaStatus] = useState('Belum diambil');

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [photoBase64, setPhotoBase64] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [pendingCount, setPendingCount] = useState(0);

  useEffect(() => {
    refreshPendingCount();
    ambilGPS();
    return () => stopCamera();
  }, []);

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

  async function startCamera() {
    try {
      setPhotoBase64('');
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
        audio: false
      });
      streamRef.current = stream;
      setCameraActive(true);
      setTimeout(() => {
        if (videoRef.current) videoRef.current.srcObject = stream;
      }, 100);
    } catch (err) {
      setFeedback({ type: 'err', text: `Kamera gagal dibuka: ${err.message}` });
    }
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
    if (!video || !canvas) return;

    const maxW = 1280;
    const scale = video.videoWidth > maxW ? maxW / video.videoWidth : 1;
    const w = Math.round(video.videoWidth * scale);
    const h = Math.round(video.videoHeight * scale);
    canvas.width = w;
    canvas.height = h;

    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, w, h);

    // Strip watermark transparan di bagian bawah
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

    const padX = Math.round(w * 0.025);
    let y = h - boxH + fontSize + 10;
    ctx.fillText(`${tim} | ${jenisAbsen} | ${waktuStr}`, padX, y);
    y += fontSize + 8;
    ctx.font = `${Math.round(fontSize * 0.9)}px sans-serif`;
    ctx.fillText(`GPS: ${gpsText} | Cuaca: ${cuaca} | Keadaan: ${keadaan}`, padX, y);
    if (namaPetugas.trim()) {
      y += fontSize + 6;
      ctx.fillText(`Petugas: ${namaPetugas.trim()}`, padX, y);
    }

    const compressed = canvas.toDataURL('image/jpeg', 0.78);
    setPhotoBase64(compressed);
    stopCamera();
  }

  async function kirimKeServer(payload) {
    // Menggunakan text/plain agar terhindar dari preflight CORS di Apps Script
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });
    const text = await res.text();
    return JSON.parse(text);
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setFeedback(null);

    if (!namaPetugas.trim()) {
      setFeedback({ type: 'err', text: 'Nama petugas wajib diisi.' });
      return;
    }
    if (!photoBase64) {
      setFeedback({ type: 'err', text: 'Ambil foto situasi terlebih dahulu.' });
      return;
    }

    const payload = {
      tim,
      jenis_absen: jenisAbsen,
      nama_petugas: namaPetugas.trim(),
      latitude: gps.lat,
      longitude: gps.lng,
      cuaca,
      keadaan,
      catatan: catatan.trim() || '-',
      tipe_media: 'Foto',
      mime_type: 'image/jpeg',
      file_base64: photoBase64
    };

    setSubmitting(true);
    try {
      const result = await kirimKeServer(payload);
      if (result.status === 'success') {
        setFeedback({
          type: 'ok',
          text: `Terkirim! ID: ${result.id_laporan} | Jarak: ${result.jarak_m ?? '-'} m (${result.status_radius})`
        });
        setPhotoBase64('');
        setCatatan('');
      } else {
        throw new Error(result.message || 'Gagal menyimpan laporan');
      }
    } catch {
      await savePendingReport(payload);
      await refreshPendingCount();
      setFeedback({
        type: 'err',
        text: 'Sinyal lemah/offline. Laporan disimpan ke antrean lokal — klik "Kirim Ulang" saat sinyal normal.'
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

  return (
    <div className="container">
      <div className="header">
        <h1>🛡️ Ronda RT Digital</h1>
        <p>Check-in, Patroli & Dokumentasi Real-Time</p>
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

      <form onSubmit={handleSubmit}>
        <div className="card">
          <label>Pos / Tim Ronda</label>
          <select value={tim} onChange={(e) => setTim(e.target.value)}>
            {TIM_LIST.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>

          <label>Jenis Laporan</label>
          <div className="row">
            {JENIS_LIST.map((j) => (
              <button
                key={j}
                type="button"
                className={`btn-chip ${jenisAbsen === j ? 'active' : ''}`}
                onClick={() => setJenisAbsen(j)}
              >
                {j}
              </button>
            ))}
          </div>

          <label>Nama Petugas</label>
          <input
            type="text"
            placeholder="Contoh: Budi Santoso"
            value={namaPetugas}
            onChange={(e) => setNamaPetugas(e.target.value)}
          />
        </div>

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

          <label>Catatan (Opsional)</label>
          <textarea
            rows={2}
            placeholder="Misal: Lampu jalan gang 2 padam / situasi kondusif"
            value={catatan}
            onChange={(e) => setCatatan(e.target.value)}
          />
        </div>

        <div className="card">
          <strong style={{ fontSize: '0.92rem' }}>📷 Kamera & Watermark Otomatis</strong>
          <canvas ref={canvasRef} style={{ display: 'none' }} />

          {!cameraActive && !photoBase64 && (
            <div className="row">
              <button type="button" className="btn btn-primary" onClick={startCamera}>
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
                <button type="button" className="btn btn-secondary" onClick={startCamera}>
                  Ulangi Foto
                </button>
              </div>
            </>
          )}
        </div>

        <button type="submit" className="btn btn-success" style={{ width: '100%', padding: 14 }} disabled={submitting}>
          {submitting ? 'Mengirim...' : 'Kirim Laporan Ronda'}
        </button>
      </form>
    </div>
  );
}