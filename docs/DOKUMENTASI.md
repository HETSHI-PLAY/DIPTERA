# Dokumentasi Teknis Diptera (Unified v2.0)

Dokumen ini menjelaskan arsitektur, alur kerja, sistem keamanan, referensi API, struktur berkas, panduan instalasi, serta prosedur pengujian platform **Diptera**.

---

## 1. Ringkasan & Arsitektur

**Diptera** adalah konsol operasi keamanan terpadu untuk tim SOC / ASOC yang mengintegrasikan **pengiriman form ke n8n**, **Approval Center berbasis web**, serta **Autonomous Wazuh AI Triage** berbasis **Ollama LLM**.

| Aspek | Keterangan |
| --- | --- |
| **Workspace** | Dual workspace terisolasi dalam satu konsol: **ASOC** (*Alpha Reporter v2*) dan **SOC** (*Charlie Reporter*). |
| **Backend** | Server HTTP Node.js (`src/server.js`) dengan REST API, SSE stream (`/api/triage/stream`), dan penyajian aset statis ber-whitelist. |
| **Frontend** | React 19 + TypeScript + Vite 8 dengan design system **Astryx** (`@astryxdesign/core` + `@astryxdesign/theme-neutral`) di `web/`, dibangun ke `dist/` lalu disajikan oleh server Node yang sama. UI lama vanilla JS di `public/` tetap ada sebagai fallback bila `dist/` belum dibangun. |
| **Persistensi** | PostgreSQL (`src/config/db.js`, migrasi otomatis dari JSON) + penyimpanan atomik JSON (`DATA_DIR` untuk state/config triage & fallback). |
| **Integrasi Eksternal** | n8n Form & Webhook Wait, DFIR-IRIS (link & case tracking), Wazuh Indexer OpenSearch/Elasticsearch API, dan Ollama `/api/chat` + `/api/tags`. |
| **Dependensi Runtime** | Hanya `pg` (PostgreSQL driver); utilitas HTTP, crypto, file, dan test memakai modul bawaan Node.js (`node:*`). React, Astryx, Vite, dan TypeScript hanya dipakai saat build (`devDependencies`). |

```text
                         ┌─────────────────────────────────────┐
                         │         Browser Analis (UI)         │
                         │  React 19 + Astryx (dist/ dari web/)│
                         └──────────┬───────────────┬──────────┘
                                    │               │ SSE (/api/triage/stream)
                              REST / Cookie     Direct Form / Execution Poll
                                    ▼               ▼
┌───────────────────┐    ┌──────────────────┐   ┌───────────────────────┐
│   PostgreSQL 16   │◄──►│  Diptera Server  │   │      n8n Server       │
│ users, sessions,  │    │  (src/server.js) │──►│  Alpha / Charlie      │
│ counters, history │    │ + triage engine  │◄──│  Webhook Wait & Form  │
│ approvals/rejects │    └────┬─────────┬───┘   └───────────────────────┘
└───────────────────┘         │         │
                              ▼         ▼
                ┌──────────────────┐  ┌──────────────────┐
                │  Wazuh Indexer   │  │    Ollama LLM    │
                │  /_search _count │  │  /api/chat tags  │
                └──────────────────┘  └──────────────────┘
```

---

## 2. Daftar Fitur & Navigasi UI

Navigasi sidebar konsol dibagi menjadi tiga kelompok (`Operasi`, `Deteksi & Triage`, `Sistem`):

### 2.1 Operasi (`Operasi`)
1. **Antrian (`#tab-queue`)**:
   - Workspace **ASOC** mendukung mode **Reporting** dan **Repeating** (*Markdown Saja*, *Ulang GDoc & Sheets*, *Update IRIS Existing*). Workspace **SOC** memakai alur *Charlie Reporter*.
   - **Strip KPI status (`#stats`)**: `Selesai`, `Proses`, `Antre`, `Gagal`, ditambah badge jumlah di toolbar.
   - **Aksi massal**: `Kirim Semua (N)` / `Jalankan Repeat (N)` (N = kartu idle + gagal), `Tutup semua` / `Buka semua` (`#btn-toggle-all`), `Hapus selesai (N)` (`#btn-clear-done`), dan `Batalkan Berjalan`.
   - **Kartu lipat (accordion)**: header kartu dapat diklik untuk melipat seluruh isi (form, aksi, error, **dan hasil Markdown**) menjadi satu baris berisi nomor, mode, tenant, tiket, ringkasan/case name, Case ID, severity, dan status + durasi. Saat kartu selesai, form disembunyikan otomatis; tombol `Lihat Form` membukanya kembali. Tersedia juga `Duplikat`, `Ulangi (Repeat)` (ASOC), `Salin Case Name`, dan `Tutup Kartu`.
   - **Queue-Aware Auto-Numbering**: nomor tiket per tenant dan IRIS Case ID global otomatis lanjut berurutan antar-kartu, disertai **Shared Bar** sinkronisasi acuan terakhir lintas analis (`POST /api/counters/reserve`).
   - **Ringkasan Laporan Markdown**: setiap kartu selesai menampilkan hasil Markdown ter-render aman (`DipteraMarkdown`) serta tombol **Salin Markdown** & **Salin Case Name**.
2. **Riwayat (`#tab-history`)**:
   - Riwayat laporan per workspace lengkap dengan filter tenant, pencarian, atribusi pembuat & reviewer, tautan langsung ke DFIR-IRIS, status approval/rejection, dan pratinjau **Ringkasan Laporan**.
3. **Approval (`#tab-approvals`)**:
   - Menerima permintaan approval dari n8n (`POST /api/approvals`), menampilkan countdown deadline, pratinjau Markdown laporan & raw alert, kolom catatan/alasan persisten (`approvalDraftReasons`), serta tombol **Approve** / **Deny** (dengan konfirmasi 2-klik pada Approve dan wajib isi alasan pada Deny).
   - **Global Rejection Banner (`#rejection-banner`)**: tampil lintas tab ketika ada case ditolak (`openItems`), menyediakan tombol **Tandai Selesai** untuk langsung me-resume workflow n8n (`Wait Revision or 10 Minutes`) ke siklus approval ulang.

### 2.2 Deteksi & Triage (`Deteksi & Triage`)
1. **AI Triage (`#tab-triage`)**:
   - **Switch ON/OFF Polling Wazuh & AI Ollama** secara terpisah di bar status.
   - Tarik manual dengan pilihan rentang (`15m`, `1h`, `6h`, `Sejak Watermark`, `Rentang Kustom`).
   - Strip telemetri langsung (`#trg-telemetry-strip`: Tahap, Wazuh ditarik, Excluded, Dianalisis AI, Model AI) + status pill `#trg-worker-pill` & `#trg-ai-pill` real-time via SSE.
   - Pengelompokan 2 tahap terisolasi per tenant: pre-grouping lokal `(tenant, ruleId, normalizedPath)` diikuti pengelompokan semantik Ollama micro-batch (`timeoutSec: 120`, auto-retry 1× error transien `503`/timeout/`ECONNRESET`/`ECONNREFUSED`, isolasi *poison batch* lewat *binary split*, commit inkremental `reanalyze_ai`, serta diagnostik `unanalyzedReasons`).
   - Filter tab verdict (**True Positive**, **Perlu Ditinjau**, **False Positive**, **Semua**), pencarian, filter tenant, penggabungan grup (*Merge*), pisah alert (*Split*), hapus alert/grup dengan konfirmasi 2-klik, **Abaikan + Exclude**, serta **Buat Case** yang hanya menghapus grup/alert yang dipromosikan (tidak mereset sisa antrean).
   - **Banner Proteksi Blind Spot**:
     - Saat **Polling Wazuh = OFF**, tampil `#trg-blindspot-banner` lengkap dengan timestamp sejak jeda dan tombol 1-klik **Aktifkan & Tarik Gap** (`resume_catch_up`).
     - Saat **AI Ollama = OFF** atau terdapat grup berstatus `unanalyzed: true`, tampil `#trg-ai-notice-banner` dengan tombol **Lihat Perlu Ditinjau** dan **Analisis Ulang dengan AI** (`reanalyze_ai`).
2. **Tarik 24 Jam (`#tab-triage-24h`)**:
   - Penarikan batch historis terisolasi (`data/triage-24h.json`) tanpa mengganggu watermark antrean utama. Mendukung filter tenant opsional sebelum penarikan, batas `Maks`, progress bar SSE, switch **AI Ollama ON/OFF**, dan analisis ulang AI.
3. **Live Wazuh (`#tab-live-feed`)**:
   - Tampilan *1:1 parity* dokumen Wazuh Indexer dengan kolom field dinamis, status badge Diptera (*Queued*, *Excluded*, *Case Created*, *Dismissed*, *Belum Di-triage*), JSON viewer modal, tombol cepat buat Rule Exclude, serta banner informasi jika Polling Wazuh sedang OFF.
4. **Audit Triage (`#tab-triage-history`)**:
   - Jejak audit lengkap setiap case hasil promosi dari triage/batch 24 jam, mencatat daftar `wazuh_alert_ids`, `iris_case_id`, `ticket_number`, pembuat case, dan tombol tarik ulang dokumen mentah dari Wazuh Indexer.
5. **Daftar Exclude (`#tab-triage-exclusions`)**:
   - Manajemen rule whitelist **Global** atau khusus **1 Tenant** dengan mode `wildcard`, `contains`, `starts_with`, dan `regex`.
   - Dukungan **Multi-Condition AND-Lock** opsional (`ruleIds`, `httpStatuses`, `srcIps`, `userAgent`, `referer`) serta modal pratinjau + **AI Analisis Exclude** sebelum menyimpan aturan agar serangan signature (`31103`–`31110`, `31166`–`31169`) atau login gagal (`401`/`403`) tidak ikut tersembunyi.
6. **Statistik Triage (`#tab-triage-stats`)**:
   - Ringkasan KPI konsisten: *Alert Dianalisis AI* + formula total masuk (`AI + Exclude`), *Case Dibuat* vs jumlah alert dalam case, *Disaring Exclude* + rasio rule aktif, *Alert di Antrean Aktif*, tabel ringkasan per tenant, serta daftar *Rule Exclude Paling Sering Terpicu* (otomatis bersih saat rule dihapus).

### 2.3 Sistem (`Sistem`)
1. **Pengaturan (`#tab-settings`)**: terbagi menjadi 3 sub-tab: **Workspace (ASOC/SOC)**, **Wazuh Indexer**, dan **Ollama AI** (termasuk checkbox sinkron polling/AI, parameter inferensi lanjutan VRAM/sampling dalam `<details>`, serta System Prompt editable).
2. **Manajemen User (`#nav-users`)**: khusus role `Admin` untuk membuat user, mengubah role (`Admin`/`Analyst`), reset password user, atau menghapus user.
3. **Topbar**: switcher workspace `ASOC` / `SOC` (Alt+1 / Alt+2, dengan badge jumlah kartu berjalan), pilihan tema `Gelap` / `Terang` / `Sistem`, tombol akun, dan `Keluar`. Tautan langsung ke Form n8n (`#link-form`) dari UI lama belum dipindahkan ke UI React.

> Label sidebar di UI React: **Antrian**, **Riwayat**, **Approval** (Operasi); **AI Triage**, **Tarik 24 Jam**, **Live Feed Wazuh**, **Audit Triage**, **Exclude Rules**, **Statistik AI** (Deteksi & Triage); **Pengaturan**, **Manajemen User** (Sistem). Setiap item menampilkan badge jumlah bila relevan.

---

## 3. Alur Kerja (Mermaid)

### 3.1 Alur Autonomous Wazuh → Exclude → AI Triage → Case

```mermaid
flowchart TD
    A([Worker Jadwal / Tarik Manual / Catch-Up]) --> B[Query Wazuh Indexer<br/>filter rule.level &amp; @timestamp]
    B --> C[Resolusi Tenant via agent.labels / mapping]
    C --> D{Cocok Aturan<br/>Daftar Exclude Tenant/Global + AND-Lock?}
    D -->|Ya| E[Catat ke excludedAlertMap &amp; dedup ID]
    D -->|Tidak| F[Pre-Grouping Lokal per Tenant<br/>rule.id + normalizedPath]
    F --> G{AI Ollama<br/>aiEnabled = ON?}
    G -->|ON| H[Ollama Micro-Batch LLM<br/>Skala Wazuh 0-6/7-11/12-14/15+]
    G -->|OFF| I[Kelompokkan otomatis ke Perlu Ditinjau<br/>unanalyzed = true tanpa memanggil Ollama]
    H --> J[Antrean AI Triage per Verdict]
    I --> J
    J --> K{Tindakan Analis}
    K -->|Buat Case| L[Kirim ke Antrean Form + Catat Audit Triage<br/>Hanya grup terkait dihapus dari antrean]
    K -->|Abaikan + Exclude| M[Simpan Rule + AND-Lock &amp; Hapus Grup]
    K -->|Analisis Ulang AI| H
```

### 3.2 Alur Approval & Revisi n8n Webhook Wait

```mermaid
sequenceDiagram
    participant N8N as n8n Workflow
    participant DIP as Diptera (/api/approvals & /api/rejections)
    participant UI as Browser Analis

    N8N->>DIP: POST /api/approvals (metadata case + $execution.resumeUrl + deadlineAt)
    DIP-->>N8N: 201 Created
    Note over N8N: Node Wait (On Webhook Call) menunggu keputusan
    UI->>DIP: POST /api/approvals/:id/decide { decision: approve | deny, reason }
    DIP->>N8N: Proxy POST/GET ke resumeUrl (dilindungi mutex withLock + inFlightDecisions)
    alt Approved
        N8N-->>DIP: Lanjut Close IRIS Case & Distribusi Laporan
    else Denied
        N8N->>DIP: POST /api/rejections (alasan + resumeUrl Wait Revision)
        DIP-->>UI: Global Rejection Banner aktif lintas tab
        UI->>DIP: Klik "Tandai Selesai" -> POST /api/rejections/:id/complete
        DIP->>N8N: Proxy revision_completed -> Workflow lanjut ke siklus Approval ulang
    end
```

---

## 4. Keamanan, Autentikasi & Proteksi Data

| Area | Implementasi |
| --- | --- |
| **Autentikasi & Sesi** | Cookie `HttpOnly`, `SameSite=Lax`, flag `Secure` opsional (`COOKIE_SECURE`), token sesi acak 32-byte disimpan sebagai hash `SHA-256` di tabel PostgreSQL `sessions` (`src/middleware/auth.js`). |
| **Hashing Password** | `crypto.scryptSync` (`N=16384, r=8, p=1`) dengan salt acak per user dan perbandingan `crypto.timingSafeEqual`. Plaintext tidak pernah disimpan atau dikirim ke frontend. |
| **Hash Secret & Admin Env** | Mendukung `ADMIN_PASSWORD_HASH` (`scrypt$...`) dan `APPROVAL_API_SECRET_HASH` (`sha256$...` atau `scrypt$...`) agar file `.env` bebas kredensial plaintext. |
| **RBAC & Rate Limiting** | Role `admin` dan `analyst`; proteksi agar admin terakhir tidak bisa dihapus/diturunkan; pembatasan laju percobaan login gagal (`429 Too Many Requests`). |
| **Keamanan Webhook n8n** | Verifikasi header `X-Diptera-Secret` (`timingSafeEqual`), validasi protokol `http:`/`https:`, dan whitelist host opsional melalui `APPROVAL_ALLOWED_HOSTS`. |
| **Sanitasi Markdown & HTML** | `DipteraMarkdown` (`src/services/markdown.js`) meng-escape seluruh tag HTML mentah terlebih dahulu dan memblokir skema URL berbahaya (`javascript:`, `data:`), hanya mengizinkan `http:`, `https:`, `mailto:`, atau anchor `#`/`/`. |
| **Static Server & Container** | Static file whitelist ketat di `src/server.js` (aset `dist/assets/` hanya nama file `[a-zA-Z0-9._-]`), menolak path traversal, header `X-Content-Type-Options: nosniff`, `Cache-Control: no-cache`, dan container Docker multi-stage berjalan sebagai user non-root `node`. |
| **Kebersihan Repo** | `.gitignore` dan `.dockerignore` mengecualikan `.env`, `.env.*`, sertifikat/kunci, folder `data/`, `pgdata/`, dump SQL, `dist/`, workflow n8n lokal, dokumen internal (`update.md`, `finding.md`, `Dokumentasi Diptera.md`, `PERBANDINGAN-PLAYBOOK*.md`), dan file AI agent. |

### 4.1 Endpoint Machine-to-Machine (Tanpa Cookie)

| Endpoint | Proteksi |
| --- | --- |
| `POST /api/approvals`, `POST /api/rejections` | Header `X-Diptera-Secret` — **hanya jika** `APPROVAL_API_SECRET` / `APPROVAL_API_SECRET_HASH` diisi. Bila keduanya kosong, endpoint terbuka. |
| `POST /api/n8n-callback` | **Belum ada autentikasi.** Siapa pun yang menjangkau port aplikasi dapat mengirim callback. |

### 4.2 Checklist Wajib Sebelum Deploy Produksi

1. Isi `ADMIN_PASSWORD_HASH` (`npm run hash-credential -- hash "<password>"`) dan kosongkan `ADMIN_PASSWORD`; jika tidak, admin awal memakai `admin123`.
2. Isi `APPROVAL_API_SECRET_HASH` (`npm run hash-credential -- hash-secret "<secret>"`) dan `APPROVAL_ALLOWED_HOSTS`.
3. Pasang reverse proxy HTTPS (Nginx/Caddy/Traefik) lalu set `COOKIE_SECURE=true`.
4. Batasi port `8787` dan `5432` dengan firewall hanya untuk subnet internal / proxy.
5. Ganti `POSTGRES_PASSWORD` dari nilai fallback `diptera_secret_change_me`.

### 4.3 Catatan Hardening (Belum Diterapkan)

Hasil audit autentikasi per 30 November 2026. Item berikut **belum** diperbaiki di kode:

| Prioritas | Temuan | Lokasi | Saran |
| --- | --- | --- | --- |
| Tinggi | `POST /api/n8n-callback` tanpa autentikasi dapat mengubah status/markdown riwayat. | `src/server.js` | Wajibkan `X-Diptera-Secret` seperti endpoint approval. |
| Tinggi | Endpoint approval/rejection terbuka bila secret kosong (default compose). | `checkApprovalSecret()` | Tolak request bila secret belum dikonfigurasi saat `AUTH_ENABLED=true`. |
| Tinggi | Rate-limit login memakai `X-Forwarded-For` tanpa validasi proxy, sehingga bisa di-bypass dengan mengganti header. | `POST /api/auth/login` | Tambah opsi `TRUST_PROXY`; tanpa itu pakai `req.socket.remoteAddress`. |
| Tinggi | Fallback `admin123` dan `COOKIE_SECURE=false`. | `docker-compose.yml`, `auth.js` | Tolak start bila password default dipakai di produksi. |
| Sedang | RBAC hanya membatasi `/api/users`. Role `analyst` masih bisa mengubah config Wazuh/Ollama, `DELETE /api/history`, `DELETE /api/approvals`, `POST /api/triage/purge`, dan `test-wazuh` / `test-ollama` ke URL bebas (potensi SSRF internal). | `src/server.js` | Batasi endpoint konfigurasi & destruktif ke `admin`. |
| Sedang | `/config.js` publik tanpa login (IP n8n/IRIS internal, tenant, nomor tiket & case terakhir). | `src/server.js` | Kirim konfigurasi minimal sebelum login. |
| Rendah | Password minimal 6 karakter, `POST /api/auth/password` tanpa rate-limit, timing enumeration username, `Access-Control-Allow-Origin: *`, belum ada `X-Frame-Options` / `Referrer-Policy`. | `auth.js`, `sendJson()` | Naikkan minimal ke 12, dummy-scrypt saat user tidak ada, batasi CORS, tambah security headers. |

---

## 5. Referensi API Backend (`src/server.js`)

### 5.1 Autentikasi & Manajemen User
- `GET /api/auth/me` — cek status login & profil user aktif.
- `POST /api/auth/login`, `POST /api/auth/logout`, `POST /api/auth/password` — login, logout, ganti password sendiri.
- `GET /api/users`, `POST /api/users`, `PATCH /api/users/:id`, `DELETE /api/users/:id` — manajemen akun khusus `Admin`.

### 5.2 Shared State, Counter, Riwayat & Callback n8n
- `GET /api/state` — snapshot state kedua workspace (`ASOC`/`SOC`), counter bersama, serta ringkasan approval/rejection terbuka.
- `POST /api/counters/sync`, `POST /api/counters/reserve` — sinkronisasi dan reservasi atomik nomor tiket/Case ID.
- `GET/POST/DELETE /api/history` & `GET/PATCH/DELETE /api/history/:id` — CRUD riwayat case.
- `POST /api/n8n-callback` — webhook callback hasil akhir workflow n8n.

### 5.3 Approval Center & Rejection Notification
- `POST /api/approvals`, `GET /api/approvals`, `DELETE /api/approvals`
- `GET /api/approvals/:id`, `PATCH /api/approvals/:id`, `DELETE /api/approvals/:id`, `POST /api/approvals/:id/decide`
- `POST /api/rejections`, `GET /api/rejections`, `GET/PATCH/DELETE /api/rejections/:id`, `POST /api/rejections/:id/complete`

### 5.4 Autonomous Wazuh AI Triage & Live Feed
- `GET/POST /api/triage/config` — baca/simpan konfigurasi Wazuh, Ollama, `workerEnabled`, dan `aiEnabled` (`data/triage-config.json`).
- `POST /api/triage/test-wazuh`, `POST /api/triage/test-ollama` — uji konektivitas serta muat daftar model Ollama.
- `POST /api/triage/worker` — kontrol eksekusi worker & AI melalui parameter `action`:
  - `start` / `pause`: nyalakan atau jeda polling otomatis Wazuh (`workerPausedAt` dicatat saat jeda).
  - `ai_on` / `ai_off`: nyalakan atau matikan pemanggilan Ollama LLM.
  - `poll_now`: tarik manual sekali (`range`: `15m`/`1h`/`6h`/`watermark`/`custom`, `from`, `to`, `size`).
  - `catch_up` / `resume_catch_up`: tarik gap alert secara kronologis (`sort: asc`, berpaginasi) sejak waktu jeda/watermark.
  - `reanalyze_ai`: analisis ulang grup berstatus `unanalyzed: true` pada `queue` atau `batch24h`.
- `GET /api/triage/queue`, `GET /api/triage/stats`, `GET /api/triage/live`, `GET /api/triage/stream` (SSE).
- `POST /api/triage/merge`, `/split`, `/remove-alerts`, `/dismiss`, `/ignore-exclude`, `/reset`, `/purge`, `/promote`.
- `GET /api/triage/batch24h`, `POST /api/triage/batch24h/{run,cancel,clear,merge,split,remove-alerts,dismiss,ignore-exclude,promote}`.
- `GET/POST/PATCH/DELETE /api/triage/exclusions`, `/api/triage/exclusions/suggest`, `/api/triage/exclusions/ai-suggest`.
- `GET /api/triage/history`, `POST /api/triage/history/:id/fetch-wazuh`.

---

## 6. Struktur Berkas & Modul

| Berkas | Tanggung Jawab |
| --- | --- |
| `src/server.js` | HTTP/SSE server, routing API, static file server ber-whitelist, proxy webhook resume. |
| `src/config/config.js` | Pembaca `.env` & pembangun `/config.js` (`window.DIPTERA_CONFIG`). |
| `src/config/db.js` | Pool PostgreSQL, DDL otomatis, dan migrasi JSON → PostgreSQL. |
| `src/middleware/auth.js` | Manajemen sesi, password hashing `scrypt`, verifikasi secret hash, RBAC & CLI `hash-credential`. |
| `src/services/triage.js` | Engine Wazuh Indexer polling, Live Feed, Daftar Exclude AND-Lock, Ollama micro-batch, `catchUpGap`, `reanalyzeUnanalyzed`, Batch 24h & Stats. |
| `src/services/markdown.js` | Renderer Markdown GFM XSS-safe ke HTML (`DipteraMarkdown.renderMarkdownSafe`). |
| `src/services/extract.js` | Parser halaman hasil Form Ending n8n (`IrisExtract`). |
| `src/services/numbering.js` | Helper kenaikan angka terakhir ber-prefix/zero-padding (`IrisNumbering`). |
| `public/index.html`, `public/css/*`, `public/js/*` | UI lama vanilla JS — hanya fallback bila `dist/` belum dibangun, tidak lagi dikembangkan. |
| `web/src/App.tsx`, `web/src/main.tsx` | Root React: memuat tema Astryx, AuthScreen, AppShell, dan routing view. |
| `web/src/context/AppContext.tsx` | State global: auth, workspace ASOC/SOC, kartu antrean + persist `localStorage`, counter bersama, polling state, snapshot triage, toast & modal. |
| `web/src/components/AppShell.tsx` | Topbar, switcher workspace & tema, sidebar navigasi dengan badge jumlah, Shared Bar counter, dan Global Rejection Banner. |
| `web/src/components/*` | `AuthScreen`, `CopyButton`, `DoubleConfirmButton`, `MarkdownView`, `NativeDialog`, serta modal `UserModal`, `ExcludePreviewModal`, `RawJsonModal`. |
| `web/src/views/QueueView.tsx` | Antrian form: KPI status, aksi massal, kartu lipat, submit/polling n8n, recheck, hasil Markdown. |
| `web/src/views/*View.tsx` | `History`, `Approvals`, `Triage` (+ `TriageGroupCard`), `Batch24h`, `LiveFeed`, `Inspector`, `Exclusions`, `TriageHistory`, `TriageStats`, `Settings`. |
| `web/src/lib/api.ts`, `web/src/types/diptera.ts` | Konstanta workspace, default Ollama, helper URL/format waktu, polling visibilitas, dan tipe domain TypeScript. |
| `web/src/styles/diptera.css` | Token aksen workspace & gaya tambahan dalam `@layer diptera` di atas tema Astryx. |
| `vite.config.ts`, `tsconfig.json`, `Dockerfile` | Konfigurasi build Vite/TypeScript dan multi-stage Docker (`builder` → `runner`). |

---

## 7. Instalasi, Pengujian & Catatan Operasional

### 7.1 Instalasi & Jalankan

```bash
cp .env.example .env
# Edit .env (gunakan npm run hash-credential untuk ADMIN_PASSWORD_HASH & APPROVAL_API_SECRET_HASH)
npm install
npm run build        # compile web/ (React + Astryx) ke dist/
npm start            # lokal: http://localhost:8787
# pengembangan UI: npm run dev:web (Vite) di terminal terpisah
# atau menggunakan Docker Compose (multi-stage, build frontend di dalam image):
docker compose up -d --build
```

### 7.2 Pengujian Otomatis (`npm test`)

```bash
npm run typecheck                          # TypeScript, 0 error
npm run build                              # Vite build
npm run astryx -- doctor --built web/src   # validasi Astryx (fail: 0)
npm test
```

Seluruh **8 suite test**:
1. `test/diptera-unified.test.js` (`8/8`) — konsolidasi & isolasi ASOC/SOC, counter, callback.
2. `test/approvals.test.js` (`9/9`) — lifecycle approval/rejection, double-decide `409`, deadline, secret & workflow check.
3. `test/numbering.test.js` (`7/7`) — unit test penomoran otomatis.
4. `test/extract.test.js` (`12/12`) — unit test parser HTML n8n + sanitasi.
5. `test/markdown.test.js` (`5/5`) — rendering heading, tabel GFM, checklist, code block & proteksi XSS.
6. `test/server.test.js` (`7/7`) — whitelist aset statis (termasuk `dist/`), `/healthz`, `/config.js`, proteksi path traversal & LAN IP.
7. `test/auth.test.js` — hash kredensial `scrypt`/SHA-256, sesi RBAC, atribusi pembuat/reviewer, dan `.gitignore`.
8. `test/triage.test.js` (`23/23`) — polling Wazuh, fallback Ollama error, micro-batch & split JSON recovery, pre-grouping, live feed parity, exclude AND-Lock per tenant, stats & pruning, promote non-destruktif, switch Polling/AI ON-OFF, `reanalyze_ai`, serta `resume_catch_up`.

### 7.3 Catatan Operasional Penting (`ollama ps`)
- Menyetel switch **AI Ollama = OFF** di Diptera menghentikan seluruh permintaan baru ke Ollama (`/api/chat`) dari mesin triage Diptera (`useAi = false`).
- Jika saat dicek langsung di server lewat `ollama ps` model masih terlihat ter-load di VRAM, hal tersebut normal karena **Ollama server menahan model di memori sesuai durasi `keep_alive`** (misalnya `2m` atau sesuai proses lain seperti workflow n8n yang memakai model yang sama) — model akan otomatis unload saat timer `keep_alive` habis selama tidak ada permintaan baru yang masuk.
