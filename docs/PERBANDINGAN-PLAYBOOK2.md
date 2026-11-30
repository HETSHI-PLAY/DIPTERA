# Perbandingan & Rekomendasi Arsitektur: Diptera vs Playbook 2 (LLM Selektor Alert Wazuh)

Dokumen ini membandingkan secara objektif arsitektur **Diptera Unified v2.0** ([triage.js](file:///home/hetshi/Projects/diptera/src/services/triage.js), [server.js](file:///home/hetshi/Projects/diptera/src/server.js), [triage-ui.js](file:///home/hetshi/Projects/diptera/public/js/triage-ui.js)) dengan rancangan **Playbook 2 — LLM untuk Pemilihan Alert Wazuh**, mengidentifikasi kelebihan serta kekurangan masing-masing, lalu menetapkan rekomendasi mana yang **sebaiknya diimplementasikan**, **perlu tinjauan**, dan **tidak perlu diimplementasikan**.

---

## 1. Ringkasan Eksekutif

Secara garis besar, keduanya memecahkan masalah yang sama — menyaring ribuan alert Wazuh dengan LLM lokal on-premise agar analis tidak mengalami *alert fatigue* dan tidak melewatkan insiden serius — namun dari sudut pandang berbeda:

- **Diptera unggul sebagai platform operasional *end-to-end***: sudah terintegrasi penuh dari Wazuh Indexer polling (cron + manual + 24h terisolasi + catch-up kronologis), Live Wazuh 1:1 parity, filter presisi **Exclude per Tenant + Multi-Condition AND-Lock**, micro-batch LLM, switch ON/OFF independen + proteksi blind spot, Approval Center, Audit Triage, hingga Statistik.
- **Playbook 2 unggul pada disiplin evaluasi model & rekayasa inference GPU tunggal (A30 24 GB)**: pembagian kuota VRAM terukur dengan Playbook 1 (~6 GB selektor vs ~17 GB penulis laporan), dataset ground truth berlabel T2 (target Recall ≥ 95%), *refusal test* untuk payload berbahaya, dan *fast-path* berbasis skor untuk alert kritikal yang jelas.

**Kesimpulan utama:** Tidak perlu mengganti arsitektur Diptera ke script Python terpisah ala Playbook 2. Strategi optimal adalah pendekatan **Hybrid**: mempertahankan **Diptera** sebagai mesin orkestrasi, filter Exclude AND-Lock, dan antarmuka analis, lalu **mengadopsi disiplin evaluasi, koordinasi VRAM A30, sinyal fast-path, dan mekanisme umpan balik dari Playbook 2** langsung ke dalam Diptera.

---

## 2. Perbandingan Head-to-Head

| Dimensi | Diptera (Implementasi Saat Ini) | Playbook 2 (Desain T-Guard) |
| --- | --- | --- |
| **Orkestrasi & Runtime** | Engine Node.js terpadu (`src/services/triage.js`), API + SSE real-time, persistensi JSON + PostgreSQL. | Script Python eksternal (`opensearch-py`) dipanggil terjadwal tiap jam oleh n8n. |
| **Tahap Penyaringan Awal** | **Daftar Exclude** berbasis tenant/Global + **AND-Lock** (`ruleIds`, `httpStatuses`, `srcIps`, `userAgent`, `referer`) + proteksi signature serangan (`31103`–`31110`, `31166`–`31169`). | Skoring poin statis (`level ≥ 12: +3`, `MISP: +3`, `MITRE: +2`, `agent kritikal: +2`, `>3× rata-rata 7d: +2`, `rule noise: -3`). |
| **Deduplikasi & Pengelompokan** | 2 tahap deterministik tanpa VRAM tambahan: `(tenant, ruleId, normalizedPath)` + pengelompokan semantik `group_key` lintas agent per tenant. | Embedding vector (`bge-m3`, ~1,2 GB VRAM) pada `rule.description + full_log` dengan ambang cosine ≥ `0,90`. |
| **Pola Panggilan LLM** | Micro-batch terisolasi per tenant (`microBatchSize` default 8 kandidat per request) + *binary split recovery* jika JSON terpotong + lock sekuensial. | 1 alert/perwakilan per request LLM dengan `num_ctx: 8192`, `temperature: 0`, dan maks `OLLAMA_NUM_PARALLEL=2`. |
| **Koordinasi VRAM (Playbook 1)** | Belum ada kuota VRAM terkoordinasi; default model Q8_0 (`12B`) dengan `numCtx: 12288`, tanpa kebijakan eksplisit berbagi VRAM 24 GB. | Sangat terstruktur: GPU A30 24 GB dibagi (~6 GB Q4 selektor + ~17 GB penulis laporan, `OLLAMA_MAX_LOADED_MODELS=2`, Flash Attention, KV Cache Q8). |
| **Format Klasifikasi & Output** | 3-tier verdict (`TRUE_POSITIVE`, `NEEDS_REVIEW`, `FALSE_POSITIVE`), `group_key`, `incident_title`, `ai_reasoning`, plus flag `unanalyzed` dan Skala Wazuh resmi (`0–6 / 7–11 / 12–14 / 15+`). | Biner (`pilih: true/false`), `alasan`, `mitre`, `keyakinan` (0–100); prinsip prompt *"Jika ragu, pilih"*. |
| **Enrichment Konteks** | Sampel URL, HTTP status, User-Agent, Referer, MITRE dari log Wazuh + `tenantMapping`. | Integrasi **MISP IOC** (+3), daftar **agent kritikal** (+2), **MITRE prioritas** (+2), serta baseline frekuensi 7 hari (+2). |
| **Evaluasi & Kualitas Model** | Uji fungsional & kontrak JSON terotomasi (`22/22` skenario dengan mock Ollama), belum ada dataset ground-truth T2 / angka recall terukur. | Ketat: dataset JSONL 1 minggu berlabel analis T2, uji 200 zona abu-abu, target **Recall ≥ 95%**, uji penolakan 10 payload berbahaya (**0 refusal**), dan pin digest model. |
| **Kontrol Operasional & Blind Spot** | Switch **ON/OFF** independen Polling Wazuh & AI Ollama, banner peringatan blind spot, `resume_catch_up` kronologis, `reanalyze_ai`, Tarik 24 Jam, Live Wazuh 1:1 parity, Audit Triage & Statistik. | Rollback manual di n8n dengan mematikan node LLM dan melewatkan semua zona abu-abu ke analis (`ollama stop <model>`). |

---

## 3. Kelebihan & Kekurangan Masing-Masing

### 3.1 Diptera Saat Ini

**Kelebihan:**
1. **Satu Konsol Terpadu & Real-Time**: Polling Wazuh, filtering, AI triage, Tarik 24 Jam, Live Wazuh *1:1 parity*, Inspector alert, promosi Case ke n8n, Approval Center, Audit Triage, hingga Statistik berada di satu tempat dengan pembaruan SSE langsung.
2. **Keamanan Exclude Jauh Lebih Presisi**: Pengecualian berbasis `tenant + path/regex + AND-Lock` (HTTP status + User-Agent + Source IP + Rule ID) jauh lebih aman dari *blind spot* dibanding pengurangan poin `-3` berbasis Rule ID semata.
3. **Efisiensi Token & Korelasi Kampanye Lintas Agent**: Micro-batching per tenant menyusutkan ribuan alert berulang menjadi sedikit kandidat terkompresi dan menyatukan serangan sejenis antar-server di tenant yang sama.
4. **Penanganan Error, Blind Spot & Skalabilitas UI Tangguh**: Deduplikasi ID persisten, fallback ke *Needs Review (Unanalyzed)* saat AI error/OFF, switch ON/OFF independen, `catchUpGap()` berpaginasi kronologis, dan *binary split recovery* saat JSON LLM terpotong.
5. **Tata Kelola Operasional Lengkap**: Sudah memiliki autentikasi PostgreSQL `scrypt`, RBAC Admin/Analyst, Audit Triage (`wazuh_alert_ids`), dan Statistik Triage.

**Kekurangan:**
1. **Belum Ada Benchmark Recall & Refusal Test Nyata**: Kualitas model pada traffic produksi (berapa % serangan sungguhan yang tertangkap vs terlewat, serta apakah model menolak log berisi payload berbahaya) belum diukur dengan dataset berlabel Analis T2.
2. **Belum Ada Manajemen Koeksistensi VRAM GPU A30 (Playbook 1 & 2)**: Saat workflow penulis laporan di Playbook 1 jalan di GPU yang sama (24 GB VRAM), model Q8_0 12B dengan `numCtx: 12288` milik Diptera berisiko memicu *VRAM eviction* atau terjatuh ke CPU (melambat drastis).
3. **Alert Kritis Jelas Masih Menunggu Antrean LLM**: Alert `rule.level >= 12` (atau signature kritis / IOC MISP) belum memiliki *fast-path* di kode untuk langsung masuk *True Positive* tanpa membuang waktu & VRAM ke Ollama.
4. **Switch `AI Ollama = OFF` Belum Mengirim Sinyal Unload (`keep_alive: 0`)**: Menonaktifkan AI di Diptera menghentikan request baru, tetapi VRAM Ollama tetap tertahan selama `keep_alive` belum kedaluwarsa (`ollama ps` masih terlihat aktif).
5. **Belum Ada Sinyal External Threat Intel (MISP) & Skor Confidence**: Diptera belum mencocokkan `srcip`/hash/domain ke MISP secara otomatis dan belum mencatat skor keyakinan model serta koreksi analis secara terstruktur untuk tuning bulanan.

---

### 3.2 Playbook 2 (Desain T-Guard)

**Kelebihan:**
1. **Disiplin Ilmiah Berbasis Metrik Keamanan**: Mensyaratkan ground-truth 1 minggu + uji 200 zona abu-abu + target objektif **Recall ≥ 95%** dan **0 Penolakan** sebelum model boleh dipakai produksi.
2. **Perencanaan Resource Hardware yang Matang**: Menghitung kapasitas VRAM GPU A30 24 GB secara eksplisit (`~6 GB + ~17 GB`), menyetel `OLLAMA_FLASH_ATTENTION=1`, `OLLAMA_KV_CACHE_TYPE=q8_0`, dan mewajibkan pin digest model (`ollama list`).
3. **Fail-Safe & Recall-First**: Prinsip *"Jika ragu, pilih"* serta kegagalan API otomatis memasukkan alert ke daftar terpilih mencegah *false negative* fatal.
4. **Enrichment Konteks Sebelum LLM**: Memanfaatkan kecocokan MISP dan daftar agent kritikal sebagai sinyal faktual deterministik sebelum meminta pertimbangan AI.

**Kekurangan:**
1. **Pembuangan Alert Otomatis (`skor < 2`) Terlalu Berisiko**: Mengabaikan seluruh alert di bawah skor 2 hanya karena tidak cocok dengan bobot statis (atau terkena penalti `-3` *"rule noise"* tanpa AND-Lock) berpotensi membuka *blind spot* baru bagi serangan *low-and-slow* atau tenant yang daftar agent kritikalnya belum diperbarui.
2. **Pemborosan VRAM & Kompleksitas Ekstra pada Embedding `bge-m3`**: Menahan model `bge-m3` (~1,2 GB) di VRAM sepanjang waktu hanya untuk dedup cosine sangat mahal ketika GPU juga dipakai Playbook 1, padahal deduplikasi deterministik Diptera memakai 0 GB VRAM dan jauh lebih cepat.
3. **Skoring 1-per-1 Lebih Lambat Saat Lonjakan Alert**: Menilai perwakilan 1-per-1 dengan konteks `8192` per panggilan berisiko antrean menumpuk saat terjadi *burst scanning* ratusan endpoint unik, serta kehilangan kemampuan mengelompokkan variasi path berbeda dalam satu kampanye.
4. **Orkestrasi Terpecah (n8n Cron + Script Python)**: Memecah pipeline ke script Python terpisah menghilangkan pengalaman *real-time* UI (progress bar SSE, switch ON/OFF 1-klik, catch-up kronologis interaktif, Tarik 24 Jam terisolasi, maupun tombol Analisis Ulang langsung dari tab antrean).
5. **Output Biner (`pilih: true/false`) Kurang Kaya**: Tidak membedakan langsung antara *True Positive* mendesak vs *Perlu Ditinjau* vs *False Positive*, dan tidak menghasilkan `group_key` lintas server.

---

## 4. Matriks Perbandingan & Rekomendasi Implementasi

Tabel berikut memetakan secara langsung kondisi **Diptera Saat Ini** vs **Saran Playbook 2**, lengkap dengan status keputusan (*Implementasikan*, *Perlu Tinjauan*, atau *Tidak Perlu*).

| Aspek / Mekanisme | Diptera (Saat Ini) | Saran Playbook 2 | Keputusan | Alasan Ringkas |
| --- | --- | --- | --- | --- |
| **Koordinasi VRAM GPU A30 (24 GB)** | Default model Q8 (`12B`), `numCtx: 12288`, belum ada kuota VRAM terkoordinasi dengan Playbook 1. | Kuota VRAM ≤ 6 GB (`Q4_K_M`), `OLLAMA_MAX_LOADED_MODELS=2`, `FLASH_ATTENTION=1`, `KV_CACHE_TYPE=q8_0`, pin *digest*. | **Implementasikan** | Mencegah rebutan VRAM & *fallback* ke CPU saat Playbook 1 (17 GB) berjalan bersamaan. |
| **Dataset Evaluasi, Recall ≥ 95% & Refusal Test** | Hanya ada unit/integration test dengan mock Ollama (`22/22` skenario), belum ada benchmark ground truth T2. | Dataset JSONL 1 minggu + uji 200 zona abu-abu, target **Recall ≥ 95%**, serta uji 10 payload berbahaya (**0 penolakan**). | **Implementasikan** | Memberikan pembuktian objektif akurasi model & memastikan model tidak menolak menganalisis payload serangan. |
| **Fast-Path Alert Kritikal Jelas** | Semua alert yang lolos Exclude tetap mengantre ke LLM (termasuk `rule.level >= 12` & signature serangan jelas). | Alert berisiko tinggi (`level ≥ 12`, MISP, agent kritikal) langsung dipilih di kode (`skor ≥ 5`) tanpa LLM. | **Implementasikan** | Mempercepat deteksi insiden kritikal ke milidetik & menghemat VRAM LLM (tanpa membuang alert skor rendah). |
| **Prompt Recall-First & Skor Keyakinan** | Prompt sudah memetakan skala Wazuh & 3-tier verdict, namun belum ada metrik `confidence (0–100)` dan `temperature: 0`. | Prompt eksplisit *"jika ragu, pilih"*, field `keyakinan (0–100)`, `temperature: 0`, dan batas timeout gagal aman. | **Implementasikan** | Menekan *false negative* ke minimal & memudahkan analis mengurutkan prioritas tinjauan. |
| **Unload VRAM saat AI Dimatikan** | Switch **AI Ollama = OFF** menghentikan request baru, namun model tetap di `ollama ps` sampai `keep_alive` habis. | Melepas model secara eksplisit (`ollama stop <model>` / unload) saat LLM dinonaktifkan. | **Implementasikan** | Kirim `keep_alive: 0` saat **AI = OFF** agar VRAM langsung bebas untuk Playbook 1. |
| **Feedback Koreksi Analis (Kalibrasi)** | Analis dapat *Abaikan + Exclude* atau *Buat Case*, tetapi salah-klasifikasi AI belum dicatat khusus untuk evaluasi bulanan. | Analis dapat menandai keputusan salah di Diptera untuk bahan kalibrasi bobot/prompt bulanan. | **Implementasikan** | Menutup loop pembelajaran agar akurasi AI & aturan Exclude makin presisi dari bulan ke bulan. |
| **Enrichment MISP IOC (`srcip`/Hash/Domain)** | Hanya membaca field internal log Wazuh & `tenantMapping`. | Cocokkan IOC ke MISP read-only dengan cache TTL (+3 poin). | **Perlu Tinjauan** | Bergantung pada kebersihan feed MISP internal (hindari *false positive* IP CDN/shared & latensi query). |
| **Anomali Frekuensi `> 3× Rata-Rata 7 Hari`** | Belum menghitung baseline statistik 7 hari per `(agent, rule)`. | Query agregasi 7 hari OpenSearch untuk menambah +2 poin bila lonjakan > 3× rata-rata. | **Perlu Tinjauan** | Berpotensi membebani OpenSearch tiap siklus & memicu noise pada *scheduled job* rutin tenant. |
| **Pilihan Model (`nemotron-bolt` vs `heretic` vs `redsage-8b`)** | Konfigurasi model bebas diisi di Pengaturan Ollama (default 12B Q8). | Uji 3 kandidat Q4 pada dataset 200 zona abu-abu; pilih resmi kecuali kalah recall/refusal. | **Perlu Tinjauan** | Keputusan model harus mengikuti hasil benchmark Fase 6 langsung di GPU target, bukan asumsi. |
| **Konkurensi `OLLAMA_NUM_PARALLEL=2`** | Lock sekuensial per batch di `triage.js` (maks 1 panggilan aktif). | Maksimal `OLLAMA_NUM_PARALLEL=2` saat berbagi GPU dengan Playbook 1. | **Perlu Tinjauan** | Aman tetap 1 paralel/sekuensial bila GPU A30 (24 GB) juga menahan model penulis 17 GB + KV cache. |
| **Orkestrasi Script Python + Cron n8n Terpisah** | Engine Node.js terpadu (`src/services/triage.js`) + SSE real-time + UI **AI Triage / 24h / Live Wazuh / Stats / Catch-Up**. | Script Python (`opensearch-py`) dijalankan terpisah oleh jadwal cron n8n tiap jam. | **Tidak Perlu** | Mundur secara arsitektural: mengorbankan switch ON/OFF instan, progress SSE, Live Wazuh, & *Catch-Up Gap*. |
| **Deduplikasi Embedding `bge-m3` (~1,2 GB VRAM)** | Pre-grouping deterministik `(tenant, ruleId, normalizedPath)` berjalan < 5 ms dengan **0 GB VRAM**. | Muat model `bge-m3` (~1,2 GB VRAM) untuk menghitung cosine similarity ≥ 0,90. | **Tidak Perlu** | Boros VRAM ketika kapasitas GPU sangat ketat dibagi bersama Playbook 1. |
| **Drop Otomatis `Skor < 2` & Penalti `-3` Rule Noise** | **Daftar Exclude per Tenant + AND-Lock** (kunci Rule ID + Status + IP + UA + Referer + proteksi signature). | Drop langsung `skor < 2` dan penalti `-3` hanya berdasarkan kecocokan daftar Rule ID. | **Tidak Perlu** | Membuka *blind spot* serangan injeksi/brute-force yang memakai Rule ID web umum yang sama. |
| **Output Biner (`pilih: true/false`) & Request 1-per-1** | 3-tier verdict (`TRUE_POSITIVE`, `NEEDS_REVIEW`, `FALSE_POSITIVE`), `group_key` lintas server, + micro-batching ber-*auto-split*. | Keputusan biner `pilih: true/false` per satu alert/perwakilan. | **Tidak Perlu** | 3-tier verdict + micro-batch jauh lebih cepat saat *burst* dan memisahkan prioritas kerja analis di UI. |

---

### 4.1 Lebih Baik Diimplementasikan (Prioritas Tinggi)

Fitur dari Playbook 2 berikut memberikan dampak keamanan & performa terbesar dan sangat cocok diintegrasikan **langsung ke Diptera**:

| Item Adopsi | Cara Implementasi Terbaik di Diptera | Manfaat Utama |
| --- | --- | --- |
| **1. Tata Kelola VRAM GPU A30 & Pin Model** | Terapkan konfigurasi systemd Ollama dari Fase 1 (`OLLAMA_MAX_LOADED_MODELS=2`, `FLASH_ATTENTION=1`, `KV_CACHE_TYPE=q8_0`); pakai model selektor Q4 ≤ 6 GB di Diptera bila berbagi GPU dengan Playbook 1; simpan *digest* model pada Pengaturan Ollama. | Mencegah tabrakan VRAM dengan model penulis laporan (Playbook 1) dan menjamin 100% eksekusi di GPU. |
| **2. Evaluasi Recall ≥ 95% & Uji Penolakan Payload** | Bangun skrip CLI uji offline (`test/eval-triage.js` / dataset JSONL berlabel T2 + minimal 10 log payload berbahaya `webshell`/`SQLi`/`reverse shell`) sebelum mengganti model Ollama atau System Prompt di produksi. | Pembuktian objektif bahwa model Diptera tidak melewatkan serangan dan tidak menolak menilai log berbahaya (*0 refusal*). |
| **3. Rule-Based Fast-Path Kritikal** | Di `src/services/triage.js`, alert dengan `rule.level >= 12`, signature serangan kritikal (`ATTACK_SIGNATURE_RULE_IDS`), atau kecocokan agent kritikal + MITRE prioritas langsung masuk `TRUE_POSITIVE` dengan tag sinyal alasan tanpa menunggu antrean Ollama — **tanpa pernah membuang skor rendah**. | Mengurangi beban VRAM Ollama secara drastis dan mempercepat deteksi insiden kritis ke hitungan milidetik. |
| **4. Prompt Recall-First & Field `keyakinan`** | Tambahkan instruksi eksplisit *"jika konteks ragu atau tidak cukup bukti traffic normal, pilih `NEEDS_REVIEW` dan JANGAN paksa `FALSE_POSITIVE`"* + field opsional `confidence` (0–100) + `temperature: 0` di profil produksi. | Menekan *false negative* ke level terendah dan membantu analis mengurutkan prioritas tinjauan. |
| **5. Unload VRAM Otomatis Saat `AI Ollama = OFF`** | Ketika analis menekan switch **AI Ollama = OFF**, kirim request ringan (`keep_alive: 0` ke `/api/chat` atau opsi unload) ke Ollama untuk model triage aktif agar VRAM segera dibebaskan bagi Playbook 1. | Menghilangkan kebingungan saat memeriksa `ollama ps` dan langsung membebaskan VRAM ketika AI dimatikan. |
| **6. Pencatatan Koreksi Analis (Feedback Loop)** | Tambahkan status koreksi sederhana (misal *AI Salah Klasifikasi*) saat analis memindahkan/mengabaikan grup, tersimpan ke log JSONL untuk kalibrasi prompt & Exclude bulanan. | Peningkatan akurasi berkelanjutan berbasis data riil SOC. |

---

### 4.2 Perlu Tinjauan Sebelum Diputuskan (Kondisional)

| Item Playbook 2 | Hal yang Harus Ditinjau | Keputusan yang Disarankan |
| --- | --- | --- |
| **1. Integrasi MISP IOC Read-Only (+3)** | Apakah instance MISP organisasi sudah bersih dari *false-positive IOC* (IP CDN/shared hosting) dan latensi API-nya cukup cepat? | Implementasikan hanya setelah audit kualitas feed MISP dan pastikan cache TTL lokal + *circuit breaker* dipasang di `triage.js` agar Wazuh polling tidak macet bila MISP lambat. |
| **2. Sinyal Anomali Frekuensi (`> 3× rata-rata 7 hari`)** | Menghitung baseline historis 7 hari per `(agent, rule)` menambah beban query OpenSearch cukup besar di setiap siklus dan berisiko memicu false alarm pada *cron job* mingguan/sinkronisasi akademik. | Tunda atau batasi hanya sebagai sinyal informasi tambahan untuk kandidat zona abu-abu, bukan pemicu otomatis *True Positive*. |
| **3. Pilihan Kandidat Model (`nemotron-bolt` vs `nemotron-heretic-q4` vs `redsage-8b-q4`)** | Perbandingan antara versi resmi NVIDIA vs modifikasi Heretic vs RedSage 8B. | Jangan menebak — jalankan benchmark Fase 6 di server A30 memakai dataset Fase 2, lalu ikuti aturan ketat Playbook 2: pakai versi tidak resmi hanya jika versi resmi gagal uji penolakan atau recall. |
| **4. Konkurensi `OLLAMA_NUM_PARALLEL=2` vs Lock Sekuensial Diptera** | Diptera memakai lock sekuensial agar 1 model selesai cepat tanpa berebut KV cache dengan permintaan lain. | Jika GPU A30 berbagi VRAM ketat dengan Playbook 1 (model 17 GB), pertahankan **sekuensial (1 paralel)** untuk selektor Diptera atau gunakan `numCtx: 8192` agar memori tidak meluap ke RAM. |

---

### 4.3 Tidak Perlu Diimplementasikan (Kurang / Redundan / Berisiko)

| Item Playbook 2 | Alasan Tidak Perlu Diimplementasikan |
| --- | --- |
| **1. Memindahkan Pipeline ke Script Python + Cron n8n Terpisah** | Redundan dengan engine `src/services/triage.js` yang sudah lebih lengkap, mengorbankan UI real-time SSE, **Tarik 24 Jam**, **Live Wazuh**, switch **ON/OFF** instan, dan proteksi **Catch-Up Gap** kronologis. |
| **2. Deduplikasi Embedding `bge-m3` (~1,2 GB VRAM)** | Mengkonsumsi ~1,2 GB VRAM secara permanen padahal pre-grouping lokal Diptera (`tenant + ruleId + normalizedPath`) + normalisasi parameter dinamis berjalan deterministik dalam < 5 ms dengan 0 GB VRAM. |
| **3. Drop Otomatis Alert `Skor < 2` & Penalti `-3` Rule Noise** | Berbahaya secara keamanan (*blind spot*). Pengurangan poin `-3` berdasarkan Rule ID saja mengulangi kelemahan *universal exclusion* — misalnya serangan injeksi atau brute-force pada rule web rate-based ikut hilang jika kebetulan tidak kena MISP. **Daftar Exclude per Tenant + AND-Lock** milik Diptera jauh lebih aman. |
| **4. Mengganti 3-Tier Verdict (`TP` / `Needs Review` / `FP`) Menjadi Biner (`pilih: true/false`)** | Menurunkan ketajaman operasional analis di antrean UI. Sistem 3-tier memungkinkan analis langsung mengeksekusi tab **True Positive**, meninjau tab **Perlu Ditinjau**, dan membersihkan tab **False Positive** secara massal. |
| **5. Mengganti Micro-Batching ke Panggilan 1-per-1 Mutlak** | Mengurangi throughput saat terjadi lonjakan ratusan variasi URL serangan dalam 1 siklus polling, sementara Diptera sudah memiliki pengaman *auto-split* batch jika respons terpotong. |

---

## 5. Rancangan Alur Hybrid yang Direkomendasikan

Menggabungkan kekuatan **Diptera** (orkestrasi, Exclude AND-Lock, UI operasional, switch ON/OFF & catch-up) dengan keunggulan **Playbook 2** (koordinasi VRAM A30, *fast-path* kritikal, dan benchmark Recall ≥ 95%):

```mermaid
flowchart TD
    A([Wazuh Polling / Catch-Up Chronological]) --> B[Daftar Exclude Tenant-Scoped + AND-Lock<br/>Proteksi signature serangan]
    B -->|Cocok Exclude| C[Catat ke excludedAlertMap]
    B -->|Lolos Exclude| D[Pre-Grouping Lokal per Tenant<br/>0 GB VRAM, deterministik]
    D --> E{Fast-Path Aturan Kritikal<br/>level >= 12 / Signature Kritis / MISP tervalidasi?}
    E -->|Ya| F[Langsung TRUE_POSITIVE + Sinyal Faktual<br/>Tanpa tunggu antrean LLM]
    E -->|Zona Abu-Abu| G{AI Ollama = ON?}
    G -->|OFF| H[Kelompokkan otomatis ke Perlu Ditinjau<br/>Kirim keep_alive: 0 untuk lepas VRAM]
    G -->|ON| I[Ollama Q4 <= 6 GB teruji Recall >= 95% & 0 Refusal<br/>Micro-Batch + Prompt Recall-First + Confidence]
    I --> J[Antrean Diptera 3-Tier<br/>True Positive / Perlu Ditinjau / False Positive]
    F --> J
    H --> J
    J --> K[Analis Verifikasi -> Buat Case -> n8n / Playbook 1<br/>Koreksi analis dicatat untuk evaluasi bulanan]
```

### Peta Jalan Implementasi Disarankan
1. **Tahap 1 (Segera — Tanpa Ubah Arsitektur)**: Terapkan konfigurasi VRAM Ollama A30 (`MAX_LOADED_MODELS=2`, Flash Attention, KV Cache Q8), siapkan dataset berlabel T2 + uji 10 payload berbahaya (*refusal test*) untuk memilih & mem-pin digest model Q4 terbaik, dan tambahkan opsi kirim `keep_alive: 0` saat tombol **AI Ollama = OFF** ditekan di Diptera.
2. **Tahap 2 (Jangka Pendek di `triage.js`)**: Tambahkan **Fast-Path Kritikal** (`rule.level >= 12` / signature kritis langsung masuk `TRUE_POSITIVE` dengan sinyal transparan) serta skor `confidence` & mekanisme log koreksi analis dari UI.
3. **Tahap 3 (Opsional Setelah Audit Data)**: Evaluasi integrasi **MISP cache read-only** sebagai enrichment tambahan apabila feed IOC internal sudah terkurasi bersih.

