# Rencana: Woombad bekerja sementara tanpa internet (SPEC 7.35)

Permintaan pemilik (19 Des 2026): PWA tetap bisa dipakai saat offline, lalu menyinkronkan sendiri ke database saat online.

## Keputusan pemilik

| Pertanyaan | Jawaban |
|---|---|
| Cakupan offline | Melihat semua data terakhir, dan mencatat hal rutin: pembayaran, pengeluaran, penghuni baru / check-in. Ubah harga, hapus data, ubah tanggal mulai sewa, undangan dan anggota tetap butuh online. |
| Pemakai | Satu orang di dua perangkat (HP dan iPad). |
| Catatan yang ditolak server | Ditahan dan ditanyakan: masuk daftar "Belum terkirim" dengan alasannya; tidak pernah menimpa data server diam-diam, tidak pernah hilang diam-diam. |

## Keadaan sekarang (hasil pemetaan)

- Service worker (vite-plugin-pwa) sudah menyimpan kerangka aplikasi, jadi aplikasi terbuka saat offline. Data tidak: tidak ada cermin data, tidak ada antrean tulis.
- `src/App.tsx` sengaja memakai `networkMode: 'always'`: simpan saat offline langsung gagal, supaya tidak ada baris ganda.
- Semua baca/tulis lewat satu antarmuka generik `Repo` (`src/lib/repo/types.ts`): `list`, `get`, `insert`, `insertMany`, `update`, `remove`, ditambah beberapa RPC. Id baris dibuat di perangkat (`newId()`), jadi insert bisa diulang dengan aman.
- `LocalRepo` (Mode Demo) sudah meniru aturan server (status tagihan setelah pembayaran, penjaga bentrok kamar).
- Nomor tagihan dihitung di perangkat; database hanya menolak nomor kembar.
- Sesi login disimpan supabase-js di localStorage; token perlu jaringan untuk diperbarui. `ensure_membership` (RPC) dipanggil saat aplikasi dibuka.

## Rancangan

`OfflineRepo` membungkus `SupabaseRepo` (hanya Mode Online; Mode Demo tidak berubah).

1. **Cermin data** di IndexedDB (tanpa pustaka baru): baris tiap tabel organisasi dan waktu sinkron terakhir. Diisi dari setiap `list`/`get` yang berhasil dan dari penyegaran penuh saat online.
2. **Baca saat offline**: `list`/`get` yang gagal karena jaringan dijawab dari cermin dengan aturan filter yang sama seperti `LocalRepo`.
3. **Antrean tulis (outbox)** di IndexedDB: operasi yang diizinkan dicatat berurutan, diterapkan ke cermin (dengan aturan `LocalRepo`), dan layar langsung menampilkannya.
4. **Sinkron**: saat online kembali (event `online`, aplikasi dibuka, tombol "Sinkronkan"), antrean dikirim berurutan. Insert dengan id yang sudah ada dianggap sudah terkirim. Update membawa `updated_at` asal; bila baris di server sudah berubah, operasi ditahan. Penolakan server menghentikan antrean pada operasi itu (urutan dijaga) dan menampilkannya di "Belum terkirim" dengan pilihan kirim ulang atau buang. Gangguan jaringan hanya menunda.
5. **Buka aplikasi saat offline**: sesi dan keanggotaan terakhir dipakai hanya bila server tidak terjangkau; bila server menjawab sesi tidak sah, tetap keluar seperti sekarang. Keluar (sign out) menghapus cermin dan antrean dari perangkat, setelah peringatan bila masih ada catatan belum terkirim.

## Tahap

| Tahap | Isi | Selesai bila |
|---|---|---|
| 1. Lihat saat offline | Cermin data, baca dari cermin, buka aplikasi offline, pita "Offline, data per jam ..". Simpan masih ditolak dengan pesan jelas. | Enam pemeriksaan lulus; uji unit `OfflineRepo`; uji Playwright atau uji komponen untuk pita offline. |
| 2. Catat saat offline | Outbox, operasi rutin yang diizinkan, sinkron otomatis, layar "Belum terkirim", aturan bentrok. **Sudah dibangun (19 Des 2026, SPEC 7.35.4)**: mesin antrean + sinkron, penolakan di awal untuk semua tindakan di luar daftar izin, pita, layar Belum terkirim, konfirmasi Keluar. `breaker` sudah meninjau; temuannya (dua tab, kelompok tindakan, pengembalian baris saat buang, ubahan minimal, nomor tagihan di teks, dasar `updated_at` sesudah pembayaran, tahan kelebihan bayar) sudah diperbaiki. Dua peninjauan berikutnya (19 Des 2026) menemukan lima hal yang sudah diperbaiki: antre = tolak secara bawaan (lingkup online-saja), pemeriksaan awal per tindakan di pengirim dan daftar bagian yang sudah terkirim, tombol Tetap kirim perubahan saya untuk bentrok "diubah dari perangkat lain", cek jaminan di server, nomor tagihan utuh pada Buang. Tinggal: PR. | Uji sinkron dengan server tiruan (idempoten, urutan, penolakan, nomor tagihan kembar, `updated_at` basi); `breaker` pada logika uang dan sinkron. |
| 3. Pengerasan | Foto (KTP, nota) yang diambil offline, batas umur cermin, pesan di Pengaturan. | Diputuskan setelah tahap 2 dipakai pemilik. |

Setiap tahap: PR sendiri ke `master`, digabung setelah CI hijau.

## Tahap 2: aturan rinci (diputuskan 19 Des 2026)

Tahap 1 sudah live (PR #61).

**Yang boleh saat offline** (daftar izin per tindakan; tindakan lain ditolak di awal dengan "butuh koneksi internet", sebelum ada yang tersimpan):
catat pembayaran sewa dan deposit, buat tagihan berikutnya / perpanjang, biaya tambahan, check-in cepat, sewa baru, tambah/ubah penghuni, tambah/ubah pengeluaran (termasuk hasil pindai di perangkat), tambah/ubah daftar tunggu.

**Tetap butuh online:** semua hapus, batalkan tagihan (void), ubah/hapus pembayaran, check-out dan batal sewa, pindah kamar, ubah tanggal mulai, ubah harga, kos dan kamar, anggota dan undangan, data historis, unggah foto.

**Antrean (outbox):**
- Operasi `insert` / `insertMany` / `update` dicatat berurutan di IndexedDB bersama baris hasilnya, lalu diterapkan ke cermin dengan aturan `LocalRepo` (bentrok kamar, bentuk tagihan). Status tagihan setelah pembayaran dihitung di cermin saja; di server pemicu database yang menghitungnya.
- Selama antrean belum kosong, semua tulisan yang diizinkan masuk antrean (urutan dijaga), tulisan lain ditolak, dan setiap baca (online maupun offline) menampilkan catatan yang belum terkirim di atas data server.
- Kirim: berurutan, satu per satu. Insert yang idnya sudah ada di server = sudah terkirim. Nomor tagihan yang sudah dipakai = diberi nomor berikutnya otomatis. Update membawa `updated_at` asal: bila baris di server sudah berubah dan isinya berbeda, ditahan. Gangguan jaringan = coba lagi nanti. Penolakan lain = antrean berhenti pada operasi itu.
- Operasi yang ditahan tampil di layar "Belum terkirim" dengan alasan dari server; pilihan: kirim ulang atau buang. Membuang juga membuang, setelah konfirmasi yang mendaftar semuanya: semua operasi dari **tindakan** yang sama (satu ketukan = satu kelompok, `runAsOfflineAction`) dan operasi sesudahnya yang bergantung padanya (baris yang sama, id sebagai kunci asing, nomor tagihan tertulis di teks), berantai. Baris yang diubah dikembalikan seperti semula; online dibaca ulang dari server.
- **Ubahan minimal**: yang diantrekan untuk update hanya kolom yang nilainya benar-benar berbeda dari baris saat ini; tanpa selisih, tidak ada yang diantrekan.
- **Tahan kelebihan bayar** (aturan pemilik "tahan dan tanya"): pembayaran sewa antrean tidak dikirim bila tagihannya sudah hilang/void di server, atau bila pembayaran sewa yang sudah ada di server ditambah pembayaran ini melebihi total tagihan (dibayar dari perangkat lain). Ditahan dengan sisa di server; tidak ada yang dikirim.
- **Antre = tolak secara bawaan**: tulisan hanya diantrekan di dalam tindakan offline (`runAsOfflineAction`) dan di luar lingkup online-saja (`runOnlineOnly`). Tindakan yang butuh server (check-out, batal sewa, ..., cabang "Jadikan tetap" dan bayar dengan diskon) berjalan di lingkup itu: bila koneksi putus di tengah, galat jaringan dilempar dan tidak ada yang diantrekan.
- **Pemeriksaan awal per tindakan** (preflight di pengirim): sebelum catatan pertama sebuah tindakan dikirim, semua catatannya yang bisa diperiksa tanpa menulis diperiksa (baris masih ada dan tidak berubah, kamar tidak dipesan perangkat lain, pembayaran sewa tidak melebihi tagihan termasuk yang dimasukkan tindakan yang sama, pembayaran jaminan tidak melebihi jaminan di server). Satu saja gagal = tidak ada yang dikirim; catatan pertama ditahan dengan alasannya. Catatan sisa menyimpan bagian yang sudah terkirim; Buang menyebutnya ("Bagian yang sudah terkirim tetap ada di server: ...").
- **Ditahan karena diubah dari perangkat lain**: tombolnya "Tetap kirim perubahan saya" (konfirmasi per kolom: nilai server sekarang dan nilai Anda); menyetujui membuang dasar `updated_at` supaya hanya kolom Anda yang menimpa baris server. Alasan ditahan punya kode (`holdCode`) di samping teks.
- **Nomor tagihan di teks** dicocokkan utuh (INV-202701-1000 bukan INV-202701-10000), baik saat Buang maupun saat nomor diganti.
- **Dua tab**: antrean dan salinan diubah di bawah kunci antar tab (`navigator.locks`) dan dibaca dari penyimpanan di dalam kunci; perubahan diumumkan lewat `BroadcastChannel`.
- Setelah antrean kosong, cermin disegarkan penuh dari server.
- Keluar dengan antrean berisi: peringatan dulu. Sesi yang berakhir sendiri (token ditolak server) tidak menghapus antrean; antrean dilanjutkan saat akun yang sama masuk lagi.

**Batas yang diketahui tahap 2:** waktu catat di server (`created_at`, log audit) adalah waktu kirim, bukan waktu ketuk; tanggal bayar tetap yang diisi. Foto tidak ikut antrean.

## Batas yang diketahui

- Data penghuni tersimpan di perangkat (IndexedDB) selama masuk; hilang saat keluar. Perangkat yang hilang berarti data itu ikut terbawa, sama seperti sesi login yang tersimpan sekarang.
- Pindai KTP/nota dengan AI, Tanya AI, unggah foto dan tautan foto tetap butuh internet (pindai di perangkat tetap jalan).
- Safari iOS dapat menghapus penyimpanan situs yang lama tidak dibuka; aplikasi meminta penyimpanan tetap (`navigator.storage.persist`).

# Rencana: Catat dari pesan WhatsApp dan anggota "Hanya input" (SPEC 7.36)

Urutan peluncuran:

1. Terapkan tambahan `supabase/schema.sql` (kolom `input_only`, dua fungsi, kebijakan restriktif; tanpa `DROP`) ke database live **sebelum** aplikasi digabung. Tanpa itu saklar "Hanya input" gagal.
2. Pasang Edge Function `parse-intake` (`verify_jwt = false`; berkas `index.ts`, `intake.ts`, `../scan-nota/scan.ts`). Sebelum terpasang, halaman Catat membaca dengan aturan di perangkat.
3. Gabungkan aplikasi, lalu pasang ulang / buka ulang PWA di Android supaya "Bagikan ke Woombad" muncul.

Menyusul bila perlu: jenis `scan_usage` sendiri untuk pembacaan pesan (sekarang 'chat'); membatasi baca pembayaran dan tagihan untuk anggota "Hanya input".

## Tahap 2: percakapan, riwayat 60 hari, bukti bayar (SPEC 7.36)

Urutan peluncuran (tiap langkah sebelum yang berikutnya):

1. Database live, tambahan saja (tanpa `DROP`), dalam satu transaksi dan sudah dilatih di Postgres lokal: tabel
   `intake_messages` dengan RLS dan hak akses, fungsi hapus 60 hari, empat kolom `proof_*` di `payments` dengan batasan
   dan dua pemicu (buat pemicu tanpa `drop trigger`), kebijakan Storage "Hanya input". Lalu `notify pgrst` dan periksa.
2. Jadwal `pg_cron` `purge-intake-messages`; periksa ada di `cron.job`.
3. Pasang `check-proof` (`verify_jwt = false`) dan `parse-intake` versi 2.
4. Gabungkan aplikasi; pastikan perangkat bibi sudah memuat versi baru.
5. **Baru sesudah itu** kebijakan `payments_input_only_insert` (wajib foto): dipasang lebih awal, aplikasi lama tidak
   bisa lagi mencatat pembayaran dari anggota "Hanya input".

Menyusul bila perlu: memberi foto KTP dari percakapan langsung ke pemindai; menggabungkan jawaban berisi tanggal atau lama
saja tanpa AI.


## Perbaikan uang dan foto bukti di Catat (SPEC 7.36)

Setelah digabung: **pasang ulang `parse-intake`** (skema dan petunjuk baru: `paid_amount`, `rent_per_period`,
`amount_owed`, `deposit_included`, `deposit_paid`). Aplikasi baru tetap aman dengan fungsi lama (pesan yang menyebut DP /
belum lunas tidak diisi lunas), dan aplikasi lama mengabaikan isian baru dari fungsi baru; karena itu pasang fungsinya
**sesudah** semua perangkat memuat aplikasi baru, supaya DP dari AI tidak diabaikan aplikasi lama.

Aturan uang gagal aman (SPEC 7.36.3): **`parse-intake` dan `check-proof` harus dipasang ulang dari commit yang memuat
perubahan ini** (`parse-intake`: isian baru `rent_per_period_unit`, petunjuk, batas jumlah; `check-proof`: kelompok yang
berubah tidak ditulis, catatan "kurang/belum/sisa/utang" tidak mengonfirmasi). Daftar berkas fungsi tidak berubah.
Urutannya sama seperti di atas: fungsi sesudah semua perangkat memuat aplikasi baru. Aplikasi baru dengan fungsi lama
tetap aman (`guardPayments` berjalan di aplikasi); aplikasi lama mengabaikan isian baru.

Centang penerimaan uang (SPEC 7.36.3): perubahan ini hanya di aplikasi. `parse-intake` perlu dipasang ulang hanya bila
`supabase/functions/parse-intake/**` berubah, dan di sini **tidak berubah**; perbaikan pembacaan AI ada di `guardPayments`, yang
berjalan di aplikasi.

## Koreksi harga & tanggal, dan Cek uang (SPEC 7.37)

Urutan peluncuran: **database dulu, aplikasi sesudahnya.**

1. Database live, satu transaksi dengan `set local lock_timeout = '5s'`, tanpa `DROP`, sesudah dilatih di Postgres lokal
   (`supabase/tests/run.sh`): kolom `can_correct` + batasannya; `can_correct_terms`, `set_member_can_correct`,
   `revise_checkout` dan hak `execute`; `create or replace` untuk `set_member_role`, `leases_terms_guard`, `redate_lease`;
   dua fungsi dan pemicu `*_correction_guard` (pemicu dibuat tanpa `drop trigger`); kebijakan `invoices_update` dan
   `payments_update` diubah dengan `alter policy` ke `can_correct_terms`. Pemicu penjaga harus ada di transaksi yang sama
   dengan perubahan kebijakan. Lalu `notify pgrst, 'reload schema';` dan periksa objek serta jumlah baris.
2. Gabungkan aplikasi; pastikan perangkat sudah memuat versi baru. Aplikasi yang terbit lebih dulu: saklar izin dan koreksi
   tanggal keluar gagal dengan pesan.
3. Pemilik menyalakan **Boleh koreksi harga & tanggal** untuk staf yang dimaksud.

`quantity` tagihan yang ikut dikoreksi dikerjakan di SPEC 7.38 (di bawah).

## Layar sederhana "Hanya input" (SPEC 7.38)

Urutan peluncuran: **database dulu, aplikasi sesudahnya.**

1. Database live, satu transaksi dengan `set local lock_timeout = '5s'`, tanpa `DROP`, sesudah dilatih di Postgres lokal
   (`supabase/tests/run.sh`): kolom `waitlist.nik` dan `waitlist.tenant_prefill` beserta batasannya; `create or replace`
   untuk `invoices_correction_guard` (kini menerima `quantity`); fungsi `cancel_mistaken_checkin` dan hak `execute`; isi
   `supabase/schema.sql` adalah acuannya. Lalu `notify pgrst, 'reload schema';` dan periksa objek serta jumlah baris.
2. Gabungkan aplikasi; pastikan HP staf sudah memuat versi baru. Aplikasi yang terbit lebih dulu: "Batalkan check-in ini",
   koreksi tanggal yang mengubah jumlah malam, dan simpan daftar tunggu dengan NIK gagal dengan pesan.
3. Pemilik menyalakan **Hanya input** dan **Boleh koreksi harga & tanggal** untuk staf yang dimaksud.

Belum disederhanakan untuk "Hanya input": halaman daftar Sewa, Sewa baru (`/sewa/baru`), dan Pengaturan hanya mendapat
ukuran huruf dan tombol besar.
