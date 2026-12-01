# Diptera — Unified SOC & AI Triage Console

**Diptera** adalah konsol web terpadu untuk tim SOC / ASOC yang menggabungkan:

1. **Multi-Form Intake & Reporting (`ASOC` & `SOC`)** — mengirim banyak alert sekaligus ke workflow **n8n** (*Alpha Reporter v2* & *Charlie Reporter*), penomoran tiket/Case ID otomatis bersama lintas analis, riwayat case, serta pratinjau **Ringkasan Laporan** Markdown.
2. **Approval Center & Global Rejection Banner** — menggantikan approval manual Telegram dengan antrean approval berbasis web yang aman dari klik ganda (`409 Conflict`) dan mendukung revisi instan ke node Wait webhook n8n.
3. **Autonomous Wazuh AI Triage & Live Monitor** — menarik alert dari Wazuh Indexer, menyaring false positive berulang lewat **Daftar Exclude** (terisolasi per tenant + pengunci multi-kondisi `AND-Lock`), mengelompokkan & memberi skor lewat **Ollama LLM**, lalu mempromosikan insiden langsung menjadi Case ke antrean form.

---

## Fitur Utama

### Operasi Form & Laporan (`ASOC` & `SOC`)
- **Workspace Switcher (`ASOC` / `SOC`)**: dua workspace terisolasi dengan counter tiket per tenant, Case ID global, mode **Reporting** / **Repeating**, serta preset repeating (*Markdown Saja*, *Ulang GDoc & Sheets*, *Update IRIS Existing*).
- **Antrian Ringkas & Terukur**: strip KPI status (`Selesai`, `Proses`, `Antre`, `Gagal`), badge jumlah di toolbar, tombol `Kirim Semua (N)`, `Tutup/Buka semua`, dan `Hapus selesai (N)`. Setiap kartu bisa dilipat menjadi satu baris header (termasuk kartu yang sudah selesai), dan form otomatis disembunyikan saat hasil tersedia (`Lihat Form` untuk membuka kembali).
- **Shared Counter & Auto-Numbering (`Queue-Aware`)**: antrean form paralel/berurutan otomatis meneruskan nomor tiket per tenant dan Case ID secara konsisten antar-analis (`POST /api/counters/reserve`).
- **Ringkasan Laporan Markdown**: hasil laporan dari n8n ditampilkan rapi dengan toggle **Pratinjau** (heading, tabel GFM, checklist, code block, sanitasi XSS lewat `src/services/markdown.js`) dan **Teks Markdown**, pada kartu hasil, **Riwayat**, maupun **Approval Center**.
- **Approval Center & Notifikasi Penolakan**: webhook intake `POST /api/approvals` dan `POST /api/rejections` lengkap dengan server-side proxy ke `$execution.resumeUrl`, batas deadline, serta aksi **Tandai Selesai** untuk memicu re-approval langsung.

### Deteksi, AI Triage & Pengendalian Blind Spot
- **Switch ON/OFF Independen**: kontrol langsung untuk **Polling Wazuh** (penarikan otomatis terjadwal) dan **AI Ollama** (analisis LLM) baik di halaman **AI Triage**, **Tarik 24 Jam**, maupun **Pengaturan**.
- **Proteksi Blind Spot Otomatis**:
  - Jika **Polling Wazuh = OFF**, Diptera mencatat `workerPausedAt` dan menampilkan banner peringatan pada **AI Triage** & **Live Wazuh** dengan tombol 1-klik **Aktifkan & Tarik Gap** (menarik alert tertinggal secara kronologis lama→baru dengan pagination).
  - Jika **AI Ollama = OFF**, alert tetap ditarik dan dikelompokkan otomatis ke tab **Perlu Ditinjau** (`unanalyzed: true`) disertai tombol **Analisis Ulang dengan AI**.
- **Ketahanan Inferensi Ollama**: batas timeout default `120s`, auto-retry 1× untuk error transien (`503`/timeout/`ECONNRESET`/`ECONNREFUSED`), isolasi kegagalan parsial (*poison-batch binary split*), commit inkremental `reanalyze_ai`, serta diagnostik `unanalyzedReasons`.
- **Skala Severity Resmi Wazuh**: prompt AI & UI mengikuti standar Wazuh (`0–6 Low`, `7–11 Medium`, `12–14 High`, `15+ Critical`).
- **Daftar Exclude Presisi (Tenant + AND-Lock)**: aturan pengecualian mendukung cakupan **Global** atau khusus **1 Tenant**, dilengkapi pengunci `AND` (`ruleIds`, `httpStatuses`, `srcIps`, `userAgent`, `referer`) serta saran pola otomatis/AI agar tidak menciptakan blind spot terhadap eksploitasi.
- **Tarik 24 Jam, Live Wazuh, Audit Triage & Statistik Triage**: penarikan batch terisolasi, tampilan *1:1 parity* Wazuh Discover dengan Inspector detail alert, audit pelacakan Alert ID→IRIS Case, serta statistik komprehensif per tenant & rule exclude terpicu.

### Keamanan & Autentikasi
- Autentikasi cookie `HttpOnly` + `SameSite=Lax` berbasis sesi **PostgreSQL** (`pg`) dengan fallback penyimpanan atomik JSON.
- Password di-hash menggunakan `crypto.scryptSync` + `crypto.timingSafeEqual`; token sesi di-hash SHA-256.
- RBAC **Admin / Analyst**, manajemen user, rate-limit login (`429`), dukungan `ADMIN_PASSWORD_HASH` & `APPROVAL_API_SECRET_HASH`, dan SSRF allowlist webhook.
- Lihat [Catatan Hardening](docs/DOKUMENTASI.md#43-catatan-hardening-belum-diterapkan) untuk celah yang masih terbuka dan checklist wajib sebelum deploy produksi.

### Teknologi
- **Backend**: Node.js (`src/server.js`) tanpa framework, satu dependensi runtime (`pg`).
- **Frontend**: React 19 + TypeScript + Vite 8 dengan design system **Astryx** (`@astryxdesign/core` + `theme-neutral`) di folder `web/`, dibangun ke `dist/` dan disajikan oleh server yang sama.

---

## Menjalankan Aplikasi

### 1. Konfigurasi `.env`

```bash
cp .env.example .env
```

Variabel utama di `.env`:

| Variabel | Keterangan |
| --- | --- |
| `APP_PORT` / `PORT` | Port HTTP server Diptera (default `8787`). |
| `DEFAULT_WORKSPACE` | Workspace awal (`asoc` atau `soc`). |
| `ASOC_N8N_BASE_URL`, `ASOC_FORM_PATH`, `ASOC_IRIS_BASE_URL` | Endpoint n8n & DFIR-IRIS workspace ASOC. |
| `SOC_N8N_BASE_URL`, `SOC_FORM_PATH` | Endpoint n8n workspace SOC. |
| `AUTH_ENABLED`, `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH` | Autentikasi sesi & akun admin awal (disarankan hash `scrypt$...`). |
| `APPROVAL_API_SECRET_HASH`, `APPROVAL_ALLOWED_HOSTS`, `APPROVAL_REWRITE_RESUME_HOST` | Pengamanan webhook approval n8n. |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `DATABASE_URL` | Koneksi database PostgreSQL. |
| `DATA_DIR` | Direktori data atomik JSON & triage (default `./data` atau `/app/data`). |

Generate hash kredensial tanpa menyimpan plaintext di `.env`:

```bash
npm run hash-credential -- hash "password-kuat-anda"
npm run hash-credential -- hash-secret "secret-webhook-anda"
```

### 2. Menjalankan Secara Lokal (Node.js 22.13+)

```bash
npm install
npm run build        # compile frontend React/Astryx ke dist/
npm start
```

Buka `http://localhost:8787` (atau alamat LAN yang tercetak di terminal). Endpoint `/healthz` mengembalikan `ok`.

Untuk pengembangan frontend dengan hot reload, jalankan `npm start` (backend) lalu `npm run dev:web` (Vite) di terminal kedua. Pemeriksaan tipe: `npm run typecheck`.

> Jika `dist/` belum dibangun, server otomatis jatuh kembali ke UI lama di `public/` (legacy, tidak lagi dikembangkan).

### 3. Menjalankan dengan Docker Compose (Diptera + PostgreSQL)

`Dockerfile` memakai **multi-stage build** (`node:22-alpine`): stage `builder` menjalankan `npm run build`, stage `runner` hanya memasang dependensi produksi, berjalan sebagai user non-root `node`, dan memiliki `HEALTHCHECK` ke `/healthz`.

```bash
cp .env.example .env   # isi POSTGRES_PASSWORD, ADMIN_PASSWORD_HASH, URL n8n/IRIS
docker compose up -d --build
```

> `docker-compose.yml` memiliki nilai fallback (IP LAN internal, `admin123`, `diptera_secret_change_me`). Selalu timpa lewat `.env` sebelum deploy.

Untuk memeriksa status container dan healthcheck:

```bash
docker compose ps
curl http://localhost:8787/healthz
```

---

## Struktur Direktori

```text
diptera/
├── src/
│   ├── server.js               # HTTP server, router API, SSE stream, static whitelist
│   ├── config/
│   │   ├── config.js           # Loader environment & konfigurasi client /config.js
│   │   └── db.js               # Pool PostgreSQL, skema otomatis & migrasi JSON->PG
│   ├── middleware/
│   │   └── auth.js             # Scrypt password hashing, sesi cookie HttpOnly & RBAC
│   └── services/
│       ├── extract.js          # Parser HTML hasil Form Ending n8n (IrisExtract)
│       ├── markdown.js         # Renderer Markdown GFM XSS-safe ke HTML (DipteraMarkdown)
│       ├── numbering.js        # Auto-increment nomor tiket & Case ID (IrisNumbering)
│       └── triage.js           # Engine Wazuh Polling, Live Feed, Exclude AND-Lock, Ollama AI, Catch-Up & Stats
├── web/                        # Frontend React 19 + TypeScript + Astryx (sumber utama UI)
│   ├── index.html              # Entry Vite
│   └── src/
│       ├── App.tsx, main.tsx   # Root aplikasi & bootstrap
│       ├── context/            # AppContext: auth, workspace, antrean kartu, state triage
│       ├── components/         # AppShell (topbar + sidebar), AuthScreen, dialog, modal user/exclude/JSON
│       ├── views/              # Queue, History, Approvals, Triage, Batch24h, LiveFeed, Exclusions, Stats, Settings, Inspector
│       ├── lib/                # Helper API, konstanta workspace, flatten alert
│       ├── styles/diptera.css  # Token & gaya tambahan di atas tema Astryx
│       └── types/              # Tipe TypeScript domain Diptera
├── public/                     # UI lama vanilla JS (fallback bila dist/ belum dibangun) + favicon.svg
├── dist/                       # Hasil build Vite (di-ignore Git)
├── test/                       # 8 suite pengujian otomatis (unit, API, E2E, auth & triage)
├── docs/                       # Dokumentasi teknis (catatan internal di-ignore Git)
├── Dockerfile                  # Multi-stage build (builder -> runner non-root)
├── docker-compose.yml
├── vite.config.ts, tsconfig.json
└── .env.example
```

---

## Pengujian

Menjalankan seluruh **8 suite pengujian otomatis**:

```bash
npm test
```

Cakupan suite di dalam `npm test`:
- `test/diptera-unified.test.js` — migrasi state, isolasi workspace `ASOC`/`SOC`, counter & history.
- `test/approvals.test.js` — intake approval/rejection, proxy `resumeUrl`, proteksi double-decide (`409`), deadline & revisi.
- `test/numbering.test.js` — auto-numbering tiket tenant & Case ID.
- `test/extract.test.js` — parser halaman hasil Form Ending n8n & sanitasi fragmen HTML.
- `test/markdown.test.js` — konversi heading, tabel GFM, checklist, code block, dan proteksi XSS.
- `test/server.test.js` — routing statis, whitelist file, path traversal, `/healthz`, dan `/config.js`.
- `test/auth.test.js` — hashing `scrypt`/SHA-256, login/RBAC, atribusi pembuat/reviewer, dan `.gitignore` hygiene.
- `test/triage.test.js` — 23 skenario lengkap Wazuh polling, pre-grouping, Ollama AI micro-batch, `AND-Lock` exclude per tenant, statistik, promote non-destruktif, switch ON/OFF, `reanalyze_ai`, serta pagination kronologis `resume_catch_up`.

Pemeriksaan frontend tambahan:

```bash
npm run typecheck                          # TypeScript strict, 0 error
npm run build                              # build Vite ke dist/
npm run astryx -- doctor --built web/src   # validasi pemakaian Astryx (target: fail 0)
```

---

## Dokumentasi Lanjutan

- [Dokumentasi Teknis Lengkap](docs/DOKUMENTASI.md) — arsitektur, diagram Mermaid, referensi seluruh endpoint API, model keamanan, catatan hardening, dan panduan operasional.

Dokumen internal berikut hanya tersedia di salinan lokal (di-ignore Git):
- `docs/PERBANDINGAN-PLAYBOOK2.md` — perbandingan & rekomendasi adopsi hybrid Diptera vs Playbook 2 (T-Guard).
- `docs/Dokumentasi Diptera.md` — tabel kronologis temuan & perbaikan.
- `docs/finding.md` — catatan investigasi teknis.
- `docs/update.md` — changelog per modul.
