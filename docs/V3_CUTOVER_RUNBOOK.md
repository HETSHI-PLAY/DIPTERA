# Runbook UAT Staging & Cutover Diptera v3 Standalone (`:8788` -> `:8787`)

Dokumen ini memandu tim SOC/ASOC menjalankan UAT terkontrol pada staging `:8788` hingga cutover aman ke port produksi `:8787`, termasuk prosedur rollback instan ke Diptera v2.

---

## 1. Checklist UAT Staging (`http://10.20.100.117:8788`)

1. **Verifikasi Otomatis (Sandbox Dry-Run):**
   ```bash
   cd /home/nothrovo/Documents/SGU/Project/DIPTERA-v3
   go test -count=1 -race ./...
   python3 scripts/verify_v3_golden_parity.py
   ```
2. **UAT Browser Tim Analis (2+ Analis Bersamaan):**
   - Buka `http://10.20.100.117:8788`, login dengan akun masing-masing.
   - Uji **Kirim Semua** 4+4 kartu sekaligus antar analis (`ASOC -> A30`, `SOC -> GTX`), konfirmasi nomor tiket atomik bebas bentrok dan kartu kosong otomatis terlewati.
   - Uji panel collapsible **Atur Tahap AI** dan ganti model per tahap.
   - Uji **Approval Center**: *Edit Inline*, sinkron klasifikasi DFIR-IRIS, **Revisi AI Tahap 3**, serta **Approve** untuk melihat 7 channel delivery + proteksi anti-double-send Email (`HTTP 409` pada retry).
   - Uji **Cari Actor** (IPv4, IPv6, CIDR `/24`), IP-Intel, dan tautan **Buka di Neuropetra** (`:3000/ip/<IP>`).
   - Uji **Pipeline Studio**: edit prompt, verifikasi *Version History*, dan uji *Rollback 1-Klik*.
3. **Uji Terkontrol Tenant Live (Opsional di Staging):**
   - Set sementara `SANDBOX_MODE=false` pada staging, hubungkan Google OAuth2 serta masukkan secret `iris_api_key` / `smtp_config` / `telegram_config` di **Pengaturan**, lalu uji 1–2 case non-kritis.

---

## 2. Pra-Cutover Backup (Wajib Sebelum Sentuh `:8787`)

```bash
BACKUP_DIR="/home/nothrovo/backups/diptera-v2-$(date +%Y%m%d_%H%M%S)"
mkdir -p "$BACKUP_DIR"

# 1. Backup penuh database PostgreSQL Diptera v2
docker exec diptera-postgres pg_dump -U diptera -Fc diptera > "$BACKUP_DIR/diptera_v2.dump"

# 2. Backup file environment & volume data v2
cp -a /home/nothrovo/Documents/SGU/Project/DIPTERA/.env "$BACKUP_DIR/.env.v2" 2>/dev/null || true
```

Export juga JSON workflow n8n **Alpha Reporter** & **Charlie Reporter** dari panel n8n sebagai arsip backup sebelum dimatikan.

---

## 3. Cutover Produksi ke Diptera v3 (`:8787`)

1. **Merge `v3-go-standalone` ke `main` di repo utama:**
   ```bash
   cd /home/nothrovo/Documents/SGU/Project/DIPTERA
   git fetch origin
   git merge --no-ff v3-go-standalone -m "chore(release): cutover Diptera v3 Go Standalone"
   ```
2. **Siapkan `DIPTERA_MASTER_KEY` 64-char hex untuk produksi:**
   ```bash
   openssl rand -hex 32
   ```
   Tambahkan ke `.env` produksi (`DIPTERA_MASTER_KEY=...`, `SANDBOX_MODE=false`, dan `PGPASSWORD` sesuai `.env` v2).
3. **Hentikan Diptera v2 dan jalankan Diptera v3 pada `:8787` (reusing volume `diptera_pgdata`):**
   ```bash
   cd /home/nothrovo/Documents/SGU/Project/DIPTERA
   docker compose stop diptera
   docker compose -f docker-compose.v3.yml up -d --build
   ```
   Migrasi SQL non-destruktif (`001`–`004`) berjalan otomatis saat startup tanpa menghapus 10 tabel v2.
4. **Jalankan Backfill Indikator Actor dari Riwayat v2:**
   - Buka `http://10.20.100.117:8787` -> login sebagai Admin -> masuk ke **Cari Actor** -> klik **Backfill Riwayat v2** (atau panggil `POST /api/actors/backfill`).
5. **Konfigurasi Kredensial & OAuth2:**
   - Buka **Pengaturan** -> isi `iris_api_key`, `smtp_config`, `telegram_config` (terenkripsi AES-256-GCM).
   - Hubungkan akun **Google Workspace OAuth2** (`Drive` + `Sheets`) dan pastikan Health Matrix di **Troubleshooting** hijau.
6. **Nonaktifkan Workflow n8n Alpha & Charlie:**
   - Setelah 24–48 jam monitoring stabil di `:8787`, nonaktifkan (*Deactivate*, jangan langsung hapus) workflow Alpha Reporter & Charlie Reporter di n8n.

---

## 4. Prosedur Rollback Instan ke Diptera v2

Jika terjadi kendala kritis saat cutover:

```bash
cd /home/nothrovo/Documents/SGU/Project/DIPTERA
docker compose -f docker-compose.v3.yml stop diptera
# Restore backup dump v2 bila diperlukan, lalu nyalakan container v2 kembali:
docker compose -f docker-compose.yml up -d diptera
```
