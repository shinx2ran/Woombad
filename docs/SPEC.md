# Woombad – Spesifikasi & Kontrak Modul

Woombad adalah PWA (web app yang bisa di-"install" di Android & iPhone) untuk mengelola kos:
penyewa, sewa, tagihan, pembayaran (DP / lunas), add-on, pengeluaran, laporan keuangan, dan ekspor.
Backend: Supabase (Postgres + Auth + Storage, free tier). Tanpa Supabase, aplikasi berjalan dalam
**Mode Demo** (data di localStorage).

## 1. Arsitektur

```
Browser (React 19 + Vite 8 + Tailwind 4, PWA)
 ├─ src/app        shell, router, auth gate, property switcher
 ├─ src/features/* satu folder per modul (UI + hooks + logika khusus UI)
 ├─ src/domain/*   fungsi murni (tanpa React, tanpa I/O): billing, finance, occupancy, period, ktp, export
 ├─ src/hooks      useAuth, useOrg (org + repo + filter kos), useTable/useInsert/useUpdate/useRemove
 ├─ src/lib/repo   Repo generik: SupabaseRepo | LocalRepo (localStorage). Semua agregasi di client.
 ├─ src/lib/auth   SupabaseAuth | LocalAuth
 └─ src/types/db.ts  tipe baris semua tabel + label Bahasa Indonesia
supabase/schema.sql  tabel, trigger, RLS, storage bucket
```

Prinsip:
- **Semua logika bisnis di `src/domain`** sebagai fungsi murni dengan unit test (Vitest). UI hanya memanggilnya.
- **Repo generik** (`list/get/insert/insertMany/update/remove` per tabel). Volume data kos kecil (ribuan baris),
  jadi filter & agregasi dilakukan di browser. Jangan menulis SQL/RPC baru untuk fitur.
- **Setiap baris punya `org_id`** (diisi otomatis oleh `OrgRepo`). RLS Supabase = `is_org_member(org_id)`.
- **Uang = integer Rupiah**, tanggal = `'YYYY-MM-DD'` (lokal). Jangan pakai `new Date('YYYY-MM-DD')` (UTC!).
  Gunakan helper di `src/domain/period.ts` dan `src/lib/format.ts`.

## 2. Model data (ringkas)

| Tabel | Arti | Catatan |
|---|---|---|
| properties | Kos (bangunan) | user akan punya ≥2 kos; `payment_info` = info rekening/QRIS untuk teks pengingat; `logo_path` = logo kos (bucket `logos`) untuk tagihan digital |
| rooms | Kamar | harga default harian/mingguan/bulanan; `status` hanya `active`/`maintenance`; hunian diturunkan dari leases |
| addon_catalog | Katalog add-on | contoh: kasur tambahan, parkir, laundry; `property_id` null = semua kos |
| tenants | Penyewa | data KTP (NIK, nama, TTL, alamat, …) + **telepon diisi manual (KTP tidak memuat nomor HP)** |
| leases | Sewa / kontrak | `period_type`, `price_per_period`, `deposit_amount`, `start_date`, `end_date`, `status`, `checkout_date`, `planned_checkout_date` (Rencana keluar, 7.8), `vehicle_plate` (No. kendaraan, 7.11) |
| lease_addons | Add-on per sewa | `per_period` (dikali jumlah periode) atau `one_time` (hanya di tagihan pertama) |
| invoices | Tagihan | mencakup `quantity` periode dari `period_start` s/d `period_end` (inklusif); `total = base + addons + extra - discount` |
| payments | Pembayaran | `kind`: `rent` (lawan tagihan, = pendapatan), `deposit` (uang jaminan, bukan pendapatan), `other`; `method` termasuk `deposit` = **potong jaminan** |
| expenses | Pengeluaran | kategori: gaji, perbaikan, listrik/air/internet, perlengkapan, pajak, promosi, lainnya, serta **pengembalian jaminan** & **pengembalian sewa** (bukan biaya operasional; wajib `lease_id`) |

Status tagihan **diturunkan dari pembayaran** (`deriveInvoiceStatus`): `paid` (Lunas) jika dibayar ≥ total,
`partial` (DP/Sebagian) jika 0 < dibayar < total, `unpaid` jika 0. `void` manual. Trigger DB menjaga konsistensi;
aplikasi juga harus meng-update `invoices.status` setelah mencatat/menghapus pembayaran (supaya Mode Demo konsisten).

Alur kos yang dimodelkan:
1. Penyewa masuk → buat **sewa** (pilih kamar, periode, harga, deposit, add-on) → otomatis buat **tagihan pertama**
   (quantity bebas: 3 hari, 2 minggu, 1 bulan) + opsional catat **deposit**.
2. Penyewa bayar → catat **pembayaran** (bisa DP; sisa dibayar nanti) → status tagihan otomatis.
3. Mendekati `coveredThrough` → dashboard menampilkan "jatuh tempo" → klik **"Buat tagihan berikutnya"** →
   `end_date` sewa otomatis diperpanjang ke `period_end` tagihan baru.
4. Penyewa keluar → **checkout**: status `ended`, `checkout_date`, penyelesaian uang jaminan (dikembalikan = expense
   `deposit_refund`; dipotong = payment `method='deposit'`). Lihat invarian 2b.

## 2a. Definisi keuangan (basis kas)

| Istilah | Definisi | Fungsi |
|---|---|---|
| **Pendapatan** | Pembayaran `kind ∈ {rent, other}` menurut `paid_at`, **dikurangi** pengeluaran kategori `rent_refund` menurut `expense_date`. Termasuk pembayaran `method = 'deposit'` (potong jaminan): itu konversi kewajiban menjadi pendapatan. | `summarizeFinance.revenue`, `rentRevenue`, `otherRevenue` |
| **Pengeluaran operasional** | Semua `expenses` kecuali kategori `deposit_refund` dan `rent_refund` (keduanya pengembalian uang, bukan biaya). | `summarizeFinance.expenses` |
| **Laba bersih** | Pendapatan − Pengeluaran operasional | `netProfit`, `margin` |
| **Ditagihkan** | `total_amount` tagihan non-void dengan `due_date` dalam rentang (**basis jatuh tempo**, bukan periode sewa). | `billed` |
| **Terkumpul / Tingkat penagihan** | Dari himpunan tagihan yang sama: `Σ min(dibayar, total)`; rasio = terkumpul / ditagihkan (0..1). | `collected`, `collectionRate` |
| **Piutang** | Tagihan non-void dengan `due_date ≤ akhir rentang` dan `total − dibayar(kind rent) > 0` — **diturunkan dari pembayaran**, bukan dari kolom `status`. `overdue` = yang `due_date < hari ini`. | `outstanding`, `overdue`, `outstandingInvoices` |
| **Uang jaminan** | Diterima = payment `kind='deposit'`; Dipotong = payment rent/other dengan `method='deposit'`; Dikembalikan = expense `deposit_refund` (+`lease_id`); Dipegang = diterima − dipotong − dikembalikan. Tidak pernah masuk pendapatan/pengeluaran operasional. | `depositBalance`, `depositsHeld` |
| **Arus kas vs laba** | Grafik arus kas memakai pendapatan & pengeluaran operasional. Lembar **Ringkasan** ekspor memuat rekonsiliasi kas: kas masuk = pendapatan tunai + jaminan diterima − potong jaminan; kas keluar = pengeluaran operasional + pengembalian. | `buildSummarySheet` |
| **Filter kos** | `financePropertyIds` dari `useOrg()`: `undefined` = semua kos (termasuk pengeluaran **Bersama** `property_id = null`); `[id]` = satu kos, pengeluaran bersama **dikecualikan** dan jumlahnya dilaporkan di `sharedExpensesExcluded` agar UI bisa menampilkan catatan. **Jangan** mengirim `propertyFilterIds` ke fungsi domain. | semua fungsi `src/domain/finance.ts`, `export.ts` |
| **Perbandingan periode** | Periode berjalan dibandingkan dengan periode sebelumnya **sampai hari yang sama** (`comparableRanges` → `isPartial`), label "vs periode lalu (s/d tanggal yang sama)". | `period.comparableRanges`, `comparePeriods` |

Keterangan lain: **hunian historis** menghitung sewa `ended` sampai **hari sebelum** `checkout_date` (hari checkout kamar sudah kosong, jadi bisa disewakan lagi di hari yang sama; tanpa `checkout_date` dipakai `end_date` inklusif) dan sewa `active` sejak `start_date` tanpa batas atas (penyewa masih di kamar sampai checkout); sewa `cancelled` tidak pernah menghuni. Sewa yang **sudah lunas dan berakhir ≤7 hari** (`isPaidUpAndEnding`) ditampilkan sebagai *akan berakhir / berakhir segera*, bukan *jatuh tempo*. Kamar dengan sewa aktif yang `start_date` di masa depan = **Dipesan** (reserved), bukan kosong. Status `maintenance` kamar tidak bersejarah (berlaku ke semua tanggal).

## 2b. Invarian aplikasi (harus ditegakkan modul `leases`)

Postgres tidak bisa menjaga aturan berikut; UI wajib:

1. **Status tagihan** selalu di-update dengan `deriveInvoiceStatus` setelah setiap insert/hapus pembayaran rent dan setiap perubahan `total_amount`. `total_amount` tidak boleh lebih kecil dari yang sudah dibayar (tolak dengan pesan Indonesia).
2. **Void** tagihan hanya jika `paidAmountFor == 0`. Jika sudah ada pembayaran: hapus/pindahkan pembayaran dulu (admin), atau kecilkan `total_amount` lewat `discount_amount` (DP hangus tetap pendapatan).
3. **Hapus tagihan** hanya jika tidak ada pembayaran (DB akan menolak: `payments.invoice_id` RESTRICT). Lebih disukai void, bukan hapus (nomor tagihan tidak boleh dipakai ulang).
4. **Batalkan sewa** (`cancelled`): semua tagihan unpaid di-void; jika ada tagihan partial, pengguna harus memilih: **kembalikan** (tagihan *ditutup*, tidak di-void, karena DB menolak void tagihan yang sudah ada pembayarannya (2b.2): sisa yang belum dibayar menjadi `discount_amount`, `total_amount` = yang sudah dibayar, status paid, catatan "DP dikembalikan (<alasan>)"; lalu satu expense `rent_refund` + `lease_id` sebesar yang sudah dibayar, keterangan memuat nomor tagihan, tidak pernah dua kali untuk tagihan yang sama) atau "anggap hangus" (diskon = sisa, status jadi paid). Data dibaca ulang dari server lalu semua perubahan tagihan ditulis lebih dulu, sebelum pengeluaran/pembayaran apa pun, agar penolakan database tidak meninggalkan data setengah jadi. Pembayaran deposit diselesaikan: kembalikan (expense `deposit_refund`) atau potong (payment `other`, method `deposit`).
5. **Checkout** (`ended`): `checkout_date` wajib = hari penyewa keluar (malam itu sudah tidak dihuni, 7.3); tagihan yang `period_start >= checkout_date` (termasuk yang mulai **pada** hari checkout) dianggap sesudah checkout: unpaid di-void, partial diputuskan seperti 2b.4 (kembalikan / anggap hangus), lunas dibiarkan (dicatat sebagai catatan); sisa tagihan yang mulai sebelum checkout tetap piutang (boleh dipotong jaminan: payment rent, method `deposit`). Deposit yang dipegang **wajib** diselesaikan: dikembalikan (expense `deposit_refund`, `lease_id`), dipotong untuk kerusakan (payment `kind='other'`, `method='deposit'`, catatan "Potongan jaminan: …"), atau dipotong untuk sewa (payment rent method deposit). `end_date` = min(end_date, checkout_date − 1) (malam terakhir, 7.3), tidak sebelum `start_date`.
6. **Pembayaran** rent selalu `invoice_id` terisi; deposit/other selalu `invoice_id = null` (DB: `(kind = 'rent') = (invoice_id is not null)`). `property_id` pembayaran = `property_id` tagihan/sewa.
7. **Kelebihan bayar**: `validateRentPayment` menolak jumlah > sisa. Form menawarkan: "Catat kelebihan Rp X sebagai Pemasukan Lain" (payment `other`, `lease_id`) atau "Jadikan diskon tagihan berikutnya" (isi `discount_amount` pada draft tagihan berikutnya lewat catatan sewa). **Kekurangan yang disepakati** ("kurang 50 ribu, anggap lunas"): tambahkan `discount_amount` sebesar selisih lalu status menjadi paid.
8. **Double-booking**: saat membuat/mengubah sewa, tolak kamar yang punya sewa non-cancelled yang tumpang tindih dengan `[start_date, end_date]` (`leaseOverlaps`). Kamar dengan sewa aktif berawal di masa depan ditampilkan **Dipesan**. Sejak 7.7 database juga menjaganya (trigger `leases_overlap_guard`, dua HP sekaligus): sewa aktif baru dan perpanjangan ditolak bila mengambil malam **mulai hari ini (WIB)** yang sudah dipegang sewa lain di kamar itu ('Kamar sudah terisi atau dipesan pada tanggal itu.'); riwayat, pindah kamar, koreksi tanggal mulai, checkout dan pembatalan tidak diperiksa (lihat 7.7).
9. **Pindah kamar** dalam kos yang sama: ubah `room_id` (+ `price_per_period` bila beda) pada sewa aktif dan tambahkan catatan otomatis "Pindah dari A1 ke B2 pada <tanggal>" di `leases.notes`; pindah antar kos = checkout + sewa baru. Cek double-booking berlaku (aturan dialog `moveRoomAvailability`, diulang pada data segar tepat sebelum disimpan sejak 7.7: kamar yang baru dipesan/diisi dari HP lain ditolak dengan alasannya). Sejak 7.32 kamar yang dipesan untuk nanti boleh dituju selama sewa ini selesai sebelum tamu pemesan datang.
10. **Perpanjangan**: jumlah periode (`quantity`) yang menentukan `end_date` (`end_date = period_end` tagihan terakhir). Jika pengguna memasukkan tanggal akhir, tampilkan jumlah periode hasil `periodsToCover` dan tanggal akhir hasil perhitungan, minta konfirmasi bila berbeda. Pro-rata ("tambah 2 minggu saja" pada sewa bulanan) memakai `periodEnd` + `baseAmount` pada `InvoiceDraftInput`.
11. **Nomor tagihan**: `nextInvoiceSequence` dari seluruh tagihan org (termasuk void). Pada error unik (dua perangkat bersamaan), ulangi dengan nomor berikutnya.
12. **Jatuh tempo**: `due_date = period_start`; status `overdue` baru setelah `graceDays` (default 3) lewat; dashboard tidak menampilkan sewa yang sama dua kali (due/overdue vs akan berakhir).

## 3. Kontrak untuk modul fitur (`src/features/<nama>`)

Setiap modul **hanya** mengubah file di foldernya sendiri. Modul meng-export `RouteObject[]` dari `routes.tsx`
(path relatif terhadap `/`, mis. `'penyewa'`, `'penyewa/:id'`). Navigasi utama ada di `src/app/AppShell.tsx`
(`NAV_ITEMS`) dan tidak perlu diubah.

Gunakan:
- `useOrg()` → `{ org, role, repo, properties, selectedPropertyId, propertyFilterIds, isLocalMode }`.
  **Hormati filter kos global**: tampilkan data yang `property_id ∈ propertyFilterIds` (untuk expenses, saat
  "Semua kos" tampilkan juga `property_id = null`).
- `useTable(table, opts)`, `useRow(table, id)`, `useInsert/useUpdate/useRemove(table, alsoInvalidate[])`
  dari `src/hooks/useTable.ts`. Setelah mutasi yang memengaruhi tabel lain (mis. payment → invoices, leases),
  masukkan tabel tersebut ke `alsoInvalidate` atau panggil `useInvalidate()`.
- Komponen UI dari `src/components/ui` (Button, Input, Select, Textarea, MoneyInput, Card, StatCard, Badge,
  InvoiceStatusBadge, LeaseStatusBadge, Modal, ConfirmDialog, PageHeader, EmptyState, LoadingState, ErrorState,
  DataTable, useToast). Ikon dari `lucide-react`.
- Format: `formatRupiah`, `formatDate`, `todayISO`, `whatsappLink` dari `src/lib/format.ts`.
- Logika: fungsi di `src/domain/*` (lihat JSDoc di tiap file). **Jangan** menduplikasi perhitungan di UI.
- Peran: `role === 'staff'` tidak boleh melihat tombol hapus untuk data keuangan dan tidak melihat Laporan.

Catatan mode Supabase vs Demo:
- Di mode **Supabase**, `invoices.status` dijaga oleh trigger DB setiap ada pembayaran; UI cukup meng-*invalidate*
  `invoices`. Di mode **Demo** (lokal) tidak ada trigger, jadi UI harus menulis `status` hasil `deriveInvoiceStatus`.
  Cara aman untuk keduanya: panggil `repo.update('invoices', id, { status })` hanya jika `repo.mode === 'local'`.
- Peran **staf** di mode Supabase tidak boleh meng-update `invoices` (RLS) dan hanya boleh **mencatat** `payments`/
  `expenses`; mengubah/menghapusnya khusus pemilik/admin (lihat 6.2; kecuali staf yang diberi "Boleh koreksi harga &
  tanggal", 7.37). UI menyembunyikan tombol tersebut untuk staf dan menampilkan pesan dari `translateDbError` bila server
  menolak.
- Hapus tagihan/sewa/kos yang masih dirujuk data lain ditolak (DB RESTRICT; `LocalRepo` meniru aturan ini).

Konvensi kode:
- Bahasa UI: **Bahasa Indonesia** (label, pesan error, empty state). Kode/komentar boleh Inggris.
- Mobile-first (lebar 360px harus nyaman), tabel boleh `hideOnMobile` untuk kolom sekunder; aksi utama berupa
  tombol besar; form di `Modal` (bottom-sheet di HP).
- Navigasi HP: tab bawah memuat 5 menu (Dashboard, Sewa, Penyewa, Pengeluaran, Laporan); Pengaturan lewat ikon ⚙️ di atas, dan
  Kos & Kamar lewat kartu pintasan paling atas di Pengaturan (`KosShortcutCard`). Di layar ≥ 768px semua menu ada di sisi kiri.
- TypeScript strict, `erasableSyntaxOnly` (tanpa `enum`, tanpa parameter properties), `verbatimModuleSyntax`
  (`import type`). Import router dari `'react-router'` (v8; API sama dengan v6/v7: `Link`, `useNavigate`, …).
- Dependensi sudah terpasang: react-router, @tanstack/react-query, recharts, tesseract.js, write-excel-file,
  date-fns (+ `date-fns/locale` → `id`), zod, lucide-react, clsx. **Jangan menambah dependensi.**
- Tidak ada `any` kecuali sangat perlu; tidak ada `console.log` di kode final.

### Ruang lingkup tiap modul

**dashboard** (`/dashboard`): StatCard hunian (terisi/total, %), pendapatan bulan ini, pengeluaran bulan ini,
laba bersih, piutang (outstanding). Daftar "Perlu perhatian": sewa `overdue` & `due_soon`
(`summarizeLeaseBilling`) dengan tombol cepat **Catat pembayaran** / **Buat tagihan berikutnya** (link ke modul sewa),
sewa yang akan berakhir ≤7 hari (`expiringLeases`), kamar kosong (`vacantRooms`). Grafik kecil arus kas 6 bulan.

**properties** (`/kos`, `/kos/:propertyId`): CRUD kos; di dalam kos: CRUD kamar (nama, lantai, 3 harga, status,
catatan) dengan indikator terisi/kosong (dari leases aktif) dan penyewa saat ini; katalog add-on (CRUD).
Hapus kos hanya jika tidak ada kamar; hapus kamar hanya jika tidak ada sewa.

**tenants** (`/penyewa`, `/penyewa/:id`): daftar + pencarian (nama/NIK/HP) + filter kos; form penyewa lengkap;
**Scan KTP** (opsional): ambil foto/pilih gambar → kompres & grayscale di canvas → tesseract.js (`ind`+`eng`)
→ `parseKtpText` → `ktpFieldsToTenant` → prefill form (user mengoreksi) → opsional unggah foto ke bucket `ktp`
(hanya mode Supabase). Tampilkan progres OCR dan catatan bahwa **nomor HP tetap diisi manual**. Detail penyewa:
data diri, tombol WhatsApp, riwayat sewa & pembayaran (read-only, link ke modul sewa).

**leases** (`/sewa`, `/sewa/baru`, `/sewa/:id`): daftar sewa aktif/selesai dengan ringkasan billing
(`summarizeLeaseBilling`: dibayar s/d, sisa tagihan, status). Wizard **sewa baru**: pilih kos → kamar kosong →
penyewa (atau buat cepat) → periode & harga (prefill dari kamar) → deposit → add-on (dari katalog) → jumlah periode
pertama → ringkasan → simpan (lease + lease_addons + invoice pertama via `buildInvoiceDraft` + opsional payment
deposit/rent). Detail sewa: info, add-on, daftar tagihan (status badge; baris tagihan lunas menulis "dibayar <tanggal pembayaran
terakhir>", yang belum lunas/dibatalkan "jatuh tempo <tanggal>": `invoiceDueText`), **Buat tagihan berikutnya**,
**Catat pembayaran** (validasi `validateRentPayment`, metode, tanggal, DP/lunas otomatis), ubah/void tagihan,
hapus pembayaran (admin), **Checkout** (deposit dikembalikan), **Batalkan** sewa. Setiap mutasi meng-update
`invoices.status` via `deriveInvoiceStatus` dan `leases.end_date` sesuai aturan.

**expenses** (`/pengeluaran`): daftar dengan filter bulan/rentang, kos, kategori; total per filter; CRUD
(tanggal, kos atau "Bersama", kategori, jumlah, deskripsi, vendor, opsional foto struk ke bucket `receipts`).
Mode cepat untuk pengeluaran rutin (gaji bulanan): tombol "Duplikat ke bulan ini".

**reports** (`/laporan`): pemilih preset **Harian / Mingguan / Bulanan / Tahunan** + rentang kustom, navigasi
◀ ▶, filter kos. KPI (`summarizeFinance`) + perbandingan periode sebelumnya (`comparePeriods`). Grafik recharts:
arus kas per bucket (`cashflowSeries`), pengeluaran per kategori (donut, `expensesByCategory`), laba per kos
(`profitByProperty`), tren hunian (`occupancySeries`), metode bayar. Tabel piutang (`outstandingInvoices`).
**Ekspor**: pilih lembar (Ringkasan, Pembayaran, Tagihan, Pengeluaran, Penyewa) → **XLSX** (write-excel-file,
import dari `'write-excel-file'` default/browser) atau **CSV** (`toCsv`, pemisah `;` default, opsi `,`).
Grafik harus terbaca di HP (tinggi ~220px, legend ringkas, tooltip Rupiah).

**settings** (`/pengaturan`): nama organisasi (admin), daftar anggota + undang dengan kode (lihat 6.1; ubah peran oleh
pemilik, admin hanya menghapus staf), **Kredit Claude** (pemilik/admin: biaya tiap Scan nota dan perkiraan sisa kredit, 7.17), info mode (Demo vs Online) + tombol **Reset data demo**
(mode lokal), petunjuk install PWA (Android: "Tambahkan ke layar utama"; iPhone: Safari → Bagikan → Tambahkan ke
Layar Utama), tombol keluar, versi aplikasi.

## 4. Pengujian

- `npm test` (Vitest) untuk `src/domain/**`. Target: setiap fungsi publik diuji termasuk kasus tepi
  (akhir bulan, tahun kabisat, qty > 1, tagihan void, bayar lebih, deposit, rentang kosong).
- `npm run typecheck` dan `npm run build` harus bersih.
- `npm run e2e` (Playwright) smoke test di Mode Demo.

## 5. Perubahan v0.2 (umpan balik pemilik setelah mencoba)

### 5.1 Urutan penyewa menurut jatuh tempo / nomor kamar
- Halaman **Sewa** punya kontrol urutan: **Jatuh tempo terdekat** (default: `nextDueDate` naik; terlambat otomatis di
  atas), **Nomor kamar** (nama kos lalu nama kamar, urutan alami A1 < A2 < A10 via `compareRoomNames`), **Nama penyewa**.
  Pilihan disimpan di `useSearchParams` (`?urut=`). Tanggal jatuh tempo berikutnya tampil jelas di setiap kartu.
- Dashboard **Perlu perhatian**: toggle kecil **Tanggal | Kamar** untuk urutan di dalam tiap grup.

### 5.2 Perpanjangan dengan jenis periode berbeda (harian → mingguan/bulanan)
- Deposit saat beralih ke mingguan/bulanan: lihat 7.12.
- `invoices.period_type` (baru, nullable) menyimpan jenis periode tagihan itu; `null` = jenis sewa saat itu.
  Label satuan tagihan memakai `invoice.period_type ?? lease.period_type`.
- `InvoiceDraftInput` mendapat override `periodType?: PeriodType` dan `pricePerPeriod?: number`; `InvoiceDraft`
  mendapat `period_type`. Saat jenis berbeda dari `lease.period_type`, rantai tagihan tidak lagi selaras grid →
  `billedPeriodCount` = null → periode berikutnya mulai **sehari setelah** `period_end` terakhir (aturan fallback yang
  sudah ada). Bila `periodStart` dioverride, berlaku seperti biasa.
- Modal **Buat tagihan berikutnya**: pilihan jenis periode (segmented Harian/Mingguan/Bulanan, default jenis sewa);
  mengganti jenis mengisi ulang harga dari tarif kamar untuk jenis itu (bisa diubah). Saat simpan: tagihan dibuat dengan
  `period_type`; jika jenis atau harga berubah dan centang **"Jadikan jenis/harga tetap sewa ini"** aktif (default aktif
  bila jenis berubah), `leases.period_type` dan `price_per_period` ikut diperbarui dan `leases.notes` mendapat catatan
  otomatis "Ganti ke Bulanan Rp X mulai <tanggal>".

### 5.3 Check-in cepat dengan KTP / Paspor
- Modul bersama `src/features/scanner/` (dipindah dari `tenants`): `DocumentScanner` (kamera/galeri → OCR → deteksi
  otomatis **KTP** (NIK ditemukan) atau **Paspor** (MRZ ditemukan) → pratinjau hasil) dengan `onApply(prefill, image)`
  di mana `prefill: ScanPrefill` (lihat `src/features/scanner/types.ts`). `/penyewa?new=1&scan=1` membuka form penyewa
  dengan pemindai langsung terbuka (setara `/sewa/baru?scan=1`). Untuk paspor, lencana **nomor paspor terverifikasi**
  (check digit nomor) adalah sinyal paling andal; check digit gabungan sering gagal karena OCR menghilangkan karakter `<`.
- Domain `src/domain/passport.ts`: `parsePassportMrz(ocrText)` untuk MRZ TD3 (2 baris × 44 karakter): nama belakang,
  nama depan, nomor paspor, kewarganegaraan (alpha-3), tanggal lahir, jenis kelamin, kedaluwarsa, validasi check digit
  (toleran terhadap O/0, I/1, S/5 dari OCR). `passportToTenant(parsed)` → `TenantPrefill`-like dengan `id_type='passport'`.
- `tenants.id_type` ('ktp'|'passport'|'other'), `id_number`, `nationality` (baru). Form penyewa menampilkan NIK untuk KTP,
  nomor paspor + kewarganegaraan untuk paspor.
- Wizard **Sewa baru** diurutkan ulang untuk check-in: (1) **Penyewa** dengan tombol besar **Scan KTP / Paspor** (dan
  pilih penyewa lama), (2) Kos & kamar, (3) **Jenis sewa** sebagai tiga tombol besar Harian/Mingguan/Bulanan dengan tarif
  kamar, jumlah periode, **Harga disepakati** (lihat 5.4), (4) Add-on (tertutup default), (5) **Pembayaran**: Lunas / DP /
  Belum bayar + deposit, No. kendaraan opsional (7.11), catatan, lalu simpan. `?scan=1` langsung membuka pemindai (dashboard: tombol cepat **Check-in**).

### 5.4 Harga bisa dinegosiasi
- Tarif kamar = **harga standar**; sewa menyimpan **harga disepakati** (`price_per_period`). Semua form harga dapat diubah
  dan menampilkan "Harga standar Rp X" sebagai petunjuk; bila berbeda tampilkan selisih ("Diskon Rp Y" / "Lebih Rp Y").
- Detail sewa menampilkan "Harga disepakati Rp X · standar Rp Y". Modal perpanjangan selalu mengizinkan harga khusus untuk
  tagihan itu (override `pricePerPeriod`), dengan centang untuk menjadikannya harga tetap sewa (5.2).

## 6. Peluncuran online (v0.3) — keamanan sebelum go-live

Hasil penilaian keamanan: orang luar tidak dapat membaca/mengubah data (245 uji serangan pada PostgreSQL). Celah yang
tersisa ada pada **pendaftaran & undangan** (siapa cepat dia dapat), **pembatasan staf**, **riwayat perubahan**, dan
**cadangan**. Bagian ini adalah kontrak untuk perbaikan sebelum peluncuran.

### 6.1 Keanggotaan berbasis kode (tanpa email)
- **Kode** = 8 karakter dari alfabet `ABCDEFGHJKMNPQRSTUVWXYZ23456789` (tanpa 0/O/1/I/L), ditampilkan `ABCD-EFGH`.
  Klien menormalkan (`normalizeCode`: huruf besar, buang non-alfanumerik) sebelum dikirim. Server hanya menyimpan
  `encode(sha256(convert_to(kode_normal,'UTF8')),'hex')` (fungsi bawaan Postgres; **jangan** pakai pgcrypto — di Supabase
  pgcrypto ada di skema `extensions`).
- **Kode pemilik (setup code)**: tabel `public.app_settings (id int primary key default 1 check (id = 1),
  setup_code_hash text, setup_code_used_at timestamptz)`. Diisi oleh operator lewat
  `select public.set_setup_code('ABCD-EFGH')` — fungsi ini **tidak** di-grant ke `authenticated`/`anon` (hanya postgres /
  service_role). Tidak ada RLS policy untuk tabel ini (tak terbaca klien).
- **Pendaftaran tidak lagi membuat organisasi atau menerima undangan otomatis.** Trigger `on_auth_user_created` dan
  fungsi `accept_invitations_for`, `handle_new_user`, `add_member_by_email` dihapus.
- `ensure_membership() returns uuid`: hanya mengembalikan keanggotaan yang ada (owner dulu, lalu yang tertua). Bila tidak
  ada: `raise exception using errcode = 'WB001', message = 'Akun ini belum menjadi anggota. Masukkan kode dari pemilik kos.'`
  (klien memetakan `WB001` → `NotMemberError` → layar **Masukkan kode**).
- `join_with_code(p_code text) returns uuid` (security definer, untuk `authenticated`):
  1. Batasi percobaan: tabel `public.join_attempts (user_id uuid, attempted_at timestamptz default now())`; bila ≥ 10
     kegagalan dalam 1 jam terakhir untuk `auth.uid()` → `'Terlalu banyak percobaan. Coba lagi dalam 1 jam.'`.
  2. Cocokkan undangan: `invitation_codes.code_hash` sama (undangan terkait `accepted_at is null`, `expires_at > now()` → insert
     `organization_members (org_id, user_id, email dari auth.users, role)` (on conflict do nothing), set `accepted_at`,
     `accepted_by`, kembalikan org_id.
  3. Bila belum ada organisasi sama sekali dan hash cocok dengan `app_settings.setup_code_hash` yang belum dipakai →
     buat organisasi 'Kos Saya' (`created_by` = user) + member `owner`, set `setup_code_used_at`, kembalikan org_id.
  4. Selain itu catat kegagalan di `join_attempts` dan **kembalikan `null` tanpa exception** (exception akan
  membatalkan transaksi sehingga catatan kegagalan ikut hilang). Klien memetakan `null` →
  'Kode tidak valid atau sudah kedaluwarsa.'. Kode kosong/terlalu pendek juga dihitung sebagai kegagalan.
- `create_invitation_with_access(p_org_id uuid, p_role text, p_label text, p_input_only boolean, p_can_correct boolean)`:
  sama dengan `create_invitation`, ditambah dua pilihan untuk kode staf yang langsung berlaku saat anggota bergabung
  (7.40). `create_invitation` tetap ada untuk versi aplikasi lama dan membuat kode tanpa keduanya.
- `create_invitation(p_org_id uuid, p_role text, p_label text) returns table(code text, expires_at timestamptz)`:
  admin saja; role `admin`/`staff`; kode acak dari `gen_random_uuid()` (bawaan PG13+), kedaluwarsa 7 hari; simpan
  `invitations (org_id, label, role, invited_by, expires_at)` + hash di tabel terpisah
  `public.invitation_codes (invitation_id uuid primary key references invitations on delete cascade, code_hash text unique
  not null)` — RLS aktif tanpa policy dan **tanpa grant**, jadi hash tidak pernah terkirim ke klien (juga tidak ikut cadangan).
  `invitations.email` menjadi nullable, kolom baru `label text`, `expires_at timestamptz not null default now() + interval
  '7 days'`, `accepted_by uuid`. Admin boleh `select`/`delete` undangan organisasinya (sudah ada). Maksimal 20 undangan aktif
  per organisasi.
- `set_member_role(p_org_id uuid, p_user_id uuid, p_role text) returns void`: **owner saja**; role owner/admin/staff;
  tolak menurunkan **owner terakhir** ('Tidak dapat mengubah peran pemilik terakhir.'). Policy `members_update` dihapus —
  tidak ada update langsung ke `organization_members`.
- `remove_member` tetap (admin tidak dapat menghapus pemilik; pemilik terakhir tidak dapat dihapus).
- Kode undangan hanya berlaku selama pembuatnya masih pemilik/admin: `remove_member` dan `set_member_role` (turun ke staf)
  mengakhiri kode yang belum dipakai milik orang itu (`expires_at = now()`).
- Kode dianggap terpakai (`accepted_at`/`accepted_by`) hanya bila keanggotaan baru benar-benar dibuat; anggota yang sudah
  ada dan memasukkan kode itu hanya mendapat org id-nya, kode tetap berlaku untuk orang yang dituju.

### 6.2 Pembatasan staf (ditegakkan database)
- `properties`: insert/update/delete **admin saja** (termasuk `payment_info` = rekening di pengingat WhatsApp).
- `addon_catalog` (daftar harga tambahan): insert/update/delete **admin saja**.
- `rooms`: staf boleh update kecuali kolom harga (`price_daily/weekly/monthly`) → trigger menolak
  'Hanya pemilik/admin yang dapat mengubah harga kamar.'; insert/delete kamar admin saja.
- `leases`: staf boleh update (perpanjang, checkout, pindah kamar) **kecuali** `price_per_period`, `deposit_amount`,
  `period_type` → 'Hanya pemilik/admin yang dapat mengubah harga atau jenis sewa.'; `start_date` → 'Hanya pemilik/admin yang dapat
  mengubah tanggal mulai sewa.' (7.6)
- **Pengecualian "Boleh koreksi harga & tanggal"** (7.37): staf dengan `organization_members.can_correct` boleh mengubah
  `price_per_period`, `deposit_amount`, `period_type` dan `start_date` sewa, dan meng-update `payments` serta `invoices`
  sebatas kolom angka, tanggal, metode, dan catatan; pembayaran hanya selama sewanya berjalan. Untuk staf tanpa izin itu semua batasan di bagian ini tetap.
- `payments` & `expenses`: update **admin saja** (`payments` juga staf berizin koreksi, 7.37) (hapus kebijakan "pemilik baris"); trigger BEFORE INSERT memaksa
  `created_by = auth.uid()` bila `auth.uid()` tidak null; `created_by` dan `org_id` tidak dapat diubah lewat update.
  Karena itu foto struk pengeluaran baru diunggah **sebelum** insert dan `receipt_path` ikut di insert (staf tidak bisa
  update); bila insert gagal, file dihapus lagi (best-effort).
- `tenants.property_id` dan `expenses.property_id`: `on delete set null (property_id)` (PostgreSQL 15+) agar menghapus kos
  tidak ikut mengosongkan `org_id`.
- `invoices`: insert oleh non-admin dengan `status = 'void'` diperlakukan sebagai tagihan biasa (status diturunkan dari
  pembayaran) — ubah `invoices_recalc_trigger`.
- UI menyembunyikan aksi yang ditolak untuk staf dan tetap menampilkan pesan `translateDbError` bila server menolak.

### 6.3 Riwayat perubahan (audit log)
- Tabel `public.audit_log (id uuid pk default gen_random_uuid(), org_id uuid not null references organizations on delete
  cascade, table_name text not null, row_id uuid, action text check in ('insert','update','delete'), changed_by uuid
  default auth.uid(), changed_at timestamptz not null default now(), old_data jsonb, new_data jsonb)`, indeks
  `(org_id, changed_at desc)`.
- Trigger AFTER INSERT/UPDATE/DELETE (security definer) pada `payments, invoices, expenses, leases, lease_addons,
  properties, rooms, addon_catalog, tenants, organization_members, invitations, organizations`. Lewati bila organisasinya
  sudah tidak ada (penghapusan berantai oleh operator).
- RLS: `select` untuk `is_org_admin(org_id)`; **tidak ada** policy insert/update/delete; `grant select` saja ke
  `authenticated`. Tak seorang pun (termasuk pemilik lewat aplikasi) dapat mengubah/menghapus riwayat.
- Urutan list di klien memakai `orderBy: { column: 'changed_at' }` (tabel ini tidak punya `created_at`).
- UI: Pengaturan → **Riwayat perubahan** (owner/admin): 100 perubahan terakhir — kapan, siapa (email anggota), apa
  (tabel + aksi + ringkasan kolom yang berubah, mis. "Pembayaran Rp 1.500.000 → Rp 1.000.000"). Mode demo: kartu
  menjelaskan riwayat hanya tersedia di mode online.
- **Pulihkan** (undo hapus, `src/features/settings/audit/restore.ts`, `useRestoreDeleted`): baris yang dihapus tersimpan utuh
  di `old_data`; memulihkan = `repo.insert` baris itu lagi dengan id lama (tanpa `org_id/created_at/updated_at/created_by`),
  lewat RLS, trigger dan cek FK yang sama seperti insert biasa; riwayat mencatatnya sebagai *insert*. Tabel yang didukung:
  tenants, rooms, properties, addon_catalog, payments, expenses, lease_addons, waitlist. **Bukan invoices**: hapus tagihan juga
  menarik `end_date` sewa dan nomornya dipakai tagihan berikutnya, jadi tagihan dibuat ulang lewat Tagih. Pembayaran sewa tidak
  dikembalikan ke tagihan yang sudah dibatalkan. Struk pengeluaran split yang masih dipakai baris lain tetap dipertahankan.
  Kos yang dipulihkan tidak membawa kembali add-on katalognya (cascade) maupun tautan penyewa/pengeluaran/daftar tunggu (set
  null); pesan sukses menyebutkannya. Entri delete menampilkan
  tombol **Pulihkan** (dialog konfirmasi), atau lencana **Dipulihkan** bila ada insert baris yang sama sesudahnya. Baris yang
  sudah ada kembali → "sudah dipulihkan"; rujukan yang ikut hilang (FK) → "pulihkan itu dulu". Berkas (foto KTP, struk,
  logo) sudah dihapus dari storage dan tidak kembali: kolom path dikosongkan dan pengguna diberi tahu.
- **Urungkan** segera setelah hapus (kedua mode): toast "… dihapus." membawa tombol **Urungkan** selama 10 detik
  (`ToastOptions.action`) di hapus kamar, penyewa, kos, add-on, dan pengeluaran; jalurnya sama (`offerUndo`).

### 6.3a Satu berkas skema
- Belum ada database online, jadi **tidak ada migrasi 0003**: `supabase/schema.sql` adalah versi lengkap dan harus
  bisa dijalankan pada database kosong, dijalankan dua kali, maupun di atas skema v0.2 (`alter table ... add column if
  not exists`, `drop ... if exists`). Ketiga skenario diuji di `supabase/tests`.

### 6.4 Penyimpanan foto
- Hapus trigger `tenants_delete_ktp` / `expenses_delete_receipt` beserta fungsinya: Supabase versi baru menolak
  `delete from storage.objects` langsung, sehingga hapus penyewa akan gagal. Aplikasi menghapus **baris dulu**, lalu file
  lewat Storage API (`repo.removeFile`, best-effort + peringatan bila gagal). Urutan ini mencegah foto hilang ketika
  penghapusan baris ditolak (mis. penyewa masih punya sewa). Berlaku untuk penyewa (`ktp_image_path`) dan pengeluaran
  (struk); juga hapus foto lama saat foto KTP/struk diganti.

### 6.5 Cadangan & pindah dari Mode Demo
- Pengaturan → Data (mode online, owner/admin): **Unduh cadangan lengkap (JSON)** — semua tabel organisasi (kecuali
  `audit_log` opsional), format `{ version: 1, exportedAt, orgName, tables: { <tabel>: Row[] } }`; foto tidak termasuk
  (dijelaskan). Teks lama tentang "Dashboard → Database → Backups" dihapus: paket gratis Supabase **tidak** punya cadangan.
- Mode demo: **Pulihkan dari JSON** memvalidasi berkas dengan zod (semua tabel array, baris punya `id`), otomatis
  mengunduh data saat ini sebelum menimpa, dan aplikasi punya error boundary dengan tombol "Reset data di perangkat ini"
  bila data rusak. Mode demo meminta `navigator.storage.persist()` dan menampilkan pengingat bila cadangan terakhir > 7 hari.
- **Impor dari Mode Demo** (mode online, owner/admin, organisasi baru): pilih berkas cadangan demo → pratinjau per kos →
  pilih kos yang diimpor (+ opsi pengeluaran Bersama) → sisipkan dengan urutan dependensi (properties, rooms,
  addon_catalog, tenants, leases, lease_addons, invoices, payments, expenses), `org_id` diganti, `id` UUID dipertahankan,
  `created_by` dikosongkan; baris dengan id non-UUID atau dari organisasi lain dilewati. Hasil: ringkasan jumlah baris.

- Tambahan v0.3: impor boleh diulang ke organisasi yang sudah berisi (baris dengan id yang sudah ada dilewati); impor
  juga bisa langsung dari data Mode Demo di browser yang sama (tanpa berkas); data contoh bawaan
  Mode Demo tidak ikut secara default; cadangan online tidak memuat `invitation_codes` (tanpa grant); pulihkan/reset
  mengunduh data saat ini lebih dulu; data perangkat yang rusak berhenti di layar galat (unduh / reset), tidak ditimpa.

### 6.6 Konfigurasi publik untuk build
- URL Supabase & *publishable key* (`sb_publishable_…`) bersifat publik (dilindungi RLS). Kunci anon lama (JWT) tidak
  dipakai: membatalkan kunci lama berarti mematikan semua kunci lama sekaligus.
  `scripts/check-public-config.mjs` menolak build bila `.env.production` memuat kunci rahasia. CI membangun dengan variabel
  kosong (Mode Demo) agar e2e tidak bergantung pada database live. Disimpan di `.env.production` (di-commit,
  pengecualian di `.gitignore`). Workflow deploy hanya mengoper secrets bila tidak kosong (secret kosong tidak boleh
  menimpa `.env.production`). Kunci `service_role` **tidak pernah** di-commit.

## 7. Perubahan v0.4

### 7.1 Daftar sewa ringkas
- Halaman **Sewa** menampilkan satu baris padat per sewa (`LeaseRow`, tinggi ±56px, 8+ baris per layar HP) di dalam satu
  kartu: chip nomor kamar, nama penyewa, baris kecil "sisa Rp X / lunas s/d tanggal / belum ditagih · jenis periode · kos
  (hanya saat Semua kos)" (jumlah di depan agar tidak terpotong di HP), lalu blok **sisa hari** (`remainingDays`: angka
  besar + keterangan pendek, mis. "20 hari / terlambat", "Hari ini / jatuh tempo", "3 hari / check-out") dan menu
  aksi (Bayar, Tagihan berikutnya, Kirim tagihan,
  Pengingat WhatsApp, Profil penyewa). Di layar lg+ (≥1024px; di md sidebar menyisakan terlalu sedikit ruang) ada kolom tambahan Dibayar s/d dan Sisa tagihan. Tab Selesai/Batal
  menampilkan lencana status + "Checkout/Berakhir <tanggal>" sebagai ganti sisa hari.
- Urutan (`?urut=`): `jatuh-tempo` = **Sisa hari paling sedikit** (default; terlambat di atas), `jatuh-tempo-terjauh` =
  **Sisa hari paling banyak** (tanpa tanggal tetap di bawah; di tab Selesai = selesai paling lama dulu), `kamar` = **Nomor
  kamar**, `nama` = **Nama penyewa**. Teks pengingat WhatsApp dibangun oleh `leaseReminderText` (dipakai baris & detail).

### 7.2 Tagihan digital (gambar) & logo kos
- **Kirim tagihan** (menu baris di Sewa: tagihan terbuka tertua, jika tidak ada tagihan non-void terakhir; menu per tagihan di
  detail sewa; otomatis terbuka setelah **Buat tagihan berikutnya**) membuat gambar PNG tagihan di browser: `buildInvoiceDocument`
  (`src/domain/invoiceDocument.ts`, murni: baris sewa/add-on/listrik-denda, diskon, total, dibayar, sisa, status dari pembayaran) →
  `layoutInvoice` (`src/features/invoices/invoiceLayout.ts`, murni & diuji: daftar op gambar pada halaman 1080 px, tinggi mengikuti
  isi) → `renderInvoiceImage` (canvas → PNG). Isi: logo + nama/alamat kos, TAGIHAN + nomor + pil status, penyewa/kamar/periode/jatuh
  tempo/tanggal terbit, rincian, total, sudah dibayar & sisa, daftar pembayaran, kotak **Pembayaran ke** (hanya selama masih ada sisa),
  catatan (hanya bila dicentang **Sertakan catatan tagihan di gambar**: catatan bisa memuat keterangan internal seperti "Sisa
  dianggap hangus"), "Dibuat <tanggal> · Woombad".
- Tautan wa.me hanya membawa teks, jadi gambar diserahkan ke **lembar bagikan** OS (`navigator.share` dengan berkas; Android Chrome /
  PWA terpasang dan iOS Safari) dan pemilik memilih WhatsApp + kontak; teks pengantar = `invoiceShareText`. Cadangan: **Unduh gambar**
  dan **Kirim teks saja via WhatsApp**; browser tanpa dukungan berbagi berkas diberi penjelasan.
- **Logo kos** (`properties.logo_path`, bucket privat `logos`, 1 MB, PNG/JPEG/WebP; pemilik/admin lewat form kos): diperkecil di browser
  (sisi panjang ≤ 600 px, PNG/WebP tetap PNG agar transparan, `logoImage.ts`), baris disimpan dulu lalu berkas diunggah dan
  `logo_path` di-update; berkas lama dihapus best-effort (6.4), begitu pula saat kos dihapus. Policy storage: bucket `logos` hanya
  dapat ditulis/dihapus oleh **pemilik/admin** (`is_org_admin`, mengikuti aturan kos 6.2), dibaca semua anggota. `useKosLogo`
  mengunduh & men-cache logo per path (batas 8 detik, gagal → tanpa logo, dicoba lagi setelah 30 detik; mode demo: tanpa logo).

### 7.3 Tanggal check-out
- Data tidak berubah: `invoices.period_end`, `leases.end_date`, `coveredThrough`/`paidThrough`, `new_lease_end_date` dan akhir segmen
  linimasa tetap **malam terakhir** (inklusif); periode berikutnya mulai keesokan harinya. Hanya tampilan & input yang berubah.
- Semua jenis periode: **akhir sewa ditampilkan sebagai hari check-out** = malam terakhir + 1 (2 malam dari 15 Okt = "15 Okt – 17 Okt 2026",
  1 bulan = "15 Okt – 15 Nov") lewat helper `src/lib/format.ts`: `checkoutISO`/`lastNightISO`, `formatCheckout`, `formatStay`. Label "Check-out
  menjadi" / "Check-out" (sewa aktif); "Dibayar s/d" tetap, nilainya hari check-out; `checkout_date` sewa `ended` ditampilkan apa adanya
  (`leaseEndDisplay`: daftar, detail sewa, dan lembar kamar, juga untuk sewa `ended` yang masih menghuni sampai `checkout_date`).
- **Input**: tanggal akhir yang diketik pengguna ("atau sampai tanggal check-out", "Sampai tanggal (check-out)" pada periode khusus) dibaca
  sebagai hari check-out (minimal mulai + 1) dan dihitung/disimpan sebagai check-out − 1 (`lastNightISO`) untuk `periodsToCover`, `periodEnd`
  dan pro-rata. **Tanggal pembatalan** dan tanggal checkout juga hari check-out: `end_date` = min(end_date, tanggal − 1), tidak sebelum
  `start_date` (`cancelledLeaseEndDate`). Sewa `cancelled` dengan `end_date <= start_date` (`isCancelledWithoutStay`: dibatalkan paling
  lambat sehari setelah mulai; `end_date` hanya dijepit ke `start_date` demi constraint DB) **tidak punya malam menginap**: akhirnya
  ditampilkan sebagai hari mulai ("Berakhir 20 Okt", juga urutan tab selesai), riwayat penyewa "20 Okt 2026 · belum menginap", riwayat
  perubahan tanpa baris Check-out, linimasa tanpa malam belum ditagih, dan modal pembatalan menulis "Belum ada malam menginap" untuk tanggal
  yang sama (penyewa yang sudah menginap di-checkout, bukan dibatalkan). Hitungan hari "sampai sewa berakhir" (`remainingDays`, `dueLabel`) dihitung ke hari check-out ("4 hari / check-out"; tanggalnya sudah tampil di "lunas s/d" baris yang sama).
- Logika: `isPaidUpAndEnding` memakai hari check-out (`checkoutISO(end_date)` di [hari ini, hari ini + 7]), jadi pada hari check-out sewa lunas
  tampil "Hari ini / check-out", bukan "jatuh tempo hari ini"; checkout membatalkan juga tagihan yang mulai **pada** `checkout_date` (2b.5).

### 7.4 Tombol cepat (papan kamar)
- **Dirilis** (Okt 2026): setelah diuji pemilik sebagai fitur percobaan, papan kamar tampil di Dashboard untuk semua peran (bila
  kos yang dipilih punya kamar); saklar "Fitur percobaan" (`woombad.quickButtons`) dan label "Percobaan" dihapus. Papan dimuat
  bersama Dashboard (bukan `lazy`) dan hanya menunggu tabel yang juga dimuat `useDashboardData` (`useBoardData`), jadi papan muncul
  bersamaan dengan angka ringkasan, tidak menyusul lalu mendorong halaman ke bawah; Check-in cepat memakai hook yang sama, jadi
  formnya langsung siap. Nama kamar panjang ("Kamar 12") dibungkus sampai dua baris (bukan dipotong jadi "Kama…"); nama yang
  butuh lebih dari dua baris berakhir "…".
- **Papan kamar** di Dashboard (`RoomBoard`, `boardModel.ts`): satu kotak per kamar kos yang dipilih, warna dari fungsi yang sama dengan
  Kos & Kamar (`roomDisplayState`) dan daftar sewa (`summarizeLeaseBilling`). Hitungan = hari sampai jatuh tempo berikutnya
  (`daysUntilDue`; sewa lunas: hari check-out = awal periode berikutnya, 7.3): **< 0 → merah penuh "Telat"** sejak hari pertama
  lewat jatuh tempo (permintaan pemilik; daftar sewa tetap memakai masa tenggang "tenggang"), **0 → jingga-merah "Hari ini"** (lebih lembut dari merah penuh), **1–7 → oranye "N hari"**,
  > 7 → biru "Terisi"; lalu Kosong, Dipesan, Perbaikan.
- Di bawah nomor kamar: **nama penyewa** (atau tamu yang memesan) versi pendek (`shortTenantName`): kata pertama setelah
  sapaan yang diketik di depan nama ("Pak Budi Santoso" → "Budi"; Pak/Bu/Kak/Bang/Mas/Mbak/Hj./dr. …), dua kata bila kata
  pertama inisial atau dua huruf ("M. Rizki", "Ho Wei"); terlalu panjang → dipotong "…". Nama lengkap ada di label kotak
  (pembaca layar) dan di lembar aksi. Kamar kosong tanpa nama.
- **Aksi** kamar terisi = tautan ke halaman sewa yang membuka dialog yang sudah ada: `/sewa/:id?action=bayar|tagih|checkout`; semua aturan
  (jaminan, tagihan setelah checkout, peran staf) tetap dari dialog itu. Kamar Telat / jatuh tempo ≤ 7 hari juga mendapat tombol hijau
  **Kirim pengingat WhatsApp** (`wa.me` dengan teks `leaseReminderText`, sama dengan "Pengingat WhatsApp" di daftar sewa); tanpa HP
  penyewa, papan meminta HP diisi dulu.
- **Check-in cepat** kamar kosong (`quickCheckIn.ts`, `QuickCheckInModal`): **Harian / Mingguan / Bulanan / Tahunan** (tahunan =
  bulanan × 12, dengan **bonus bulan gratis** opsional: "bayar 12 bulan, bonus 1" → sewa & tagihan 13 bulan, tagihan 13 × harga
  dikurangi diskon 1 × harga, catatan tagihan "bonus 1 bulan", harga kontrak tetap); nama (HP boleh kosong, "HP belum diisi"
  diingatkan di papan), **No. kendaraan** opsional (7.11), jumlah periode, total (bawaan tarif kamar × jumlah). Harga per periode = total ÷ jumlah dibayar, dibulatkan;
  bila tidak pas, `baseAmount` = total + diskon. Bayar: lunas (bawaan), **DP**, atau belum; bulanan/tahunan juga **uang jaminan**
  (`leases.deposit_amount`, pembayaran `kind: 'deposit'` "Uang jaminan" bila sudah diterima, metode sama). Disimpan lewat
  `useRencanaActions.bookStay` (cek kamar segar lalu `saveStayBooking`: penyewa → sewa → `insertFromDraft` → pembayaran → status
  tagihan → pembayaran deposit); kamar ditahan untuk bulan bonus juga. Add-on tetap lewat Form lengkap. Nama yang sama dengan
  penyewa lama ditawarkan supaya data tidak dobel. Ketersediaan kamar dicek dengan `roomAvailability` (`validateStayBooking`).

### 7.5 Ubah pembayaran & tagihan, dengan riwayat
- **Ubah pembayaran** (owner/admin, dan staf berizin koreksi 7.37; RLS `payments` update memakai `can_correct_terms`): tombol ✏️ di samping 🗑️ pada daftar Pembayaran di detail
  sewa (`EditPaymentModal`, aturan di `paymentEdit.ts`). Yang bisa diubah: **jumlah, tanggal bayar, metode, catatan**. Tagihan yang
  dibayar dan jenisnya (sewa / jaminan / lainnya) tetap; salah tagihan = hapus lalu catat ulang lewat Bayar.
  - Jumlah > 0 dan, untuk pembayaran sewa, paling banyak sisa tagihan **tanpa** pembayaran ini (tidak boleh lebih bayar).
  - Jaminan yang diterima tidak boleh turun di bawah yang sudah dipakai/dikembalikan (`depositBalance`).
  - Pembayaran "Potong jaminan" (metode `deposit`) terkunci jumlah & metodenya; metode lain tidak bisa diubah menjadi `deposit`.
  - Staf berizin koreksi: hanya selama penyewanya masih menyewa (sewa `active`; 7.37.2), tanggal bayar tidak boleh sesudah hari ini, metode tidak bisa menjadi "Lainnya", dan total tagihan tidak
    bisa menjadi Rp 0 (7.37.2); perubahan besar ditanya dulu (7.37.4).
  - Setelah simpan, status tagihan dihitung ulang (trigger `payments_recalc` online; `syncInvoiceStatus` di Mode Demo).
- **Ubah tagihan** sekarang juga mengubah **Harga sewa (tagihan ini)** (`base_amount`) bila salah ketik; total = harga sewa + add-on +
  listrik/denda/lainnya − diskon, tidak boleh di bawah yang sudah dibayar. Harga sewa di kontrak (`price_per_period`) tidak berubah,
  jadi tagihan berikutnya tetap memakai harga lama; ubah kontrak lewat Ubah sewa bila harganya memang berubah.
- **Riwayat perubahan** di bawah kedua dialog (`RecordHistory`): 20 baris `audit_log` terakhir untuk baris itu (6.3) — Dibuat / Diubah /
  Dihapus, kapan, oleh siapa, dan kolom yang berubah (mis. "Jumlah: Rp 360.000 → Rp 300.000", "Sewa dasar: …"). Hanya Mode Online dan hanya terlihat
  owner/admin (RLS `audit_log`); Mode Demo menampilkan keterangan bahwa riwayat tidak dicatat.

### 7.6 Ubah tanggal mulai sewa
- **Masalah**: pemilik salah input tanggal mulai sewa dan baru sadar berbulan-bulan kemudian; semua tagihan sejak itu dibuat dari
  tanggal yang salah. Koreksi ini memindahkan seluruh jadwal tagihan ke tanggal mulai yang benar.
- **Siapa/apa**: pemilik/admin, dan staf berizin koreksi (7.37); menu disembunyikan untuk staf lain;
  `useLeaseActions.redateLease` menolak mereka sebelum membaca/menulis apa pun; database juga menolak. Hanya sewa `active` (termasuk pesanan yang belum mulai). Sewa `ended`/`cancelled`: menu tidak ada
  dan aksi menolak 'Sewa yang sudah selesai atau dibatalkan tidak bisa diubah tanggal mulainya.' (check-out & pengembalian uang adalah
  kejadian nyata).
- **Pintu masuk**: detail sewa → **Lainnya → Ubah tanggal mulai** ("Salah input tanggal mulai? Semua periode tagihan ikut digeser").
- **Dialog** (`RedateLeaseModal`): tanggal mulai sekarang, input tanggal yang benar, lalu **pratinjau langsung** sebelum menyimpan:
  setiap tagihan (yang void abu-abu) dengan periode lama → baru (`formatStay`, konvensi check-out 7.3), jatuh tempo lama → baru,
  jumlah periode & malam, jumlah uang dan status bayar (tidak berubah); check-out sewa lama → baru; **Dibayar s/d** lama → baru;
  tagihan berikutnya; keadaan penyewa hari ini sebelum/sesudah ("Setelah diubah: telat 14 hari · sisa Rp …" / "lunas s/d 1 Nov · …",
  `leaseStateText` dari `summarizeLeaseBilling` + `remainingDays`, sama dengan daftar sewa); peringatan bila ada tagihan di luar grid;
  galat bentrok kamar yang menyebut penyewa lain dan tanggalnya. **Alasan** (opsional) ikut catatan otomatis di `leases.notes`:
  "Tanggal mulai dikoreksi dari <lama> ke <baru> (<hari ini>)" + ": <alasan>". Simpan nonaktif selama tidak valid, belum berubah, atau
  sedang menyimpan.
- **Perencana murni** `src/features/leases/redate.ts` → `planLeaseRedate(lease, invoices, newStart, { leases, tenants })` →
  `{ lease: { start_date, end_date }, invoices (sebelum/sesudah), patches (id, period_start, period_end, due_date), mode, deltaDays,
  warnings, error, conflict }`:
  - `mode 'grid'` bila `billedPeriodCount(lease, invoices) !== null` (semua tagihan non-void di grid dari tanggal mulai lama): tagihan
    non-void ke-k (k += quantity) mendapat `periodBounds(newStart, type, k, quantity)`; tagihan void yang juga tepat di posisi grid k
    tanggal mulai lama (`start == addPeriods(lama, type, k)` dan akhir cocok dengan quantity) diperlakukan sama, selainnya digeser
    `deltaDays`. Hasilnya `billedPeriodCount` sama dengan sebelumnya, jadi **Tagih** berikutnya melanjutkan grid baru (akhir bulan
    29/30/31 dan Februari tetap berjangkar, 5.2 / `periodBounds`).
  - `mode 'shift'` selain itu (periode khusus/pro-rata, ganti jenis periode, celah): semua `period_start`/`period_end` digeser
    `deltaDays = newStart − lama` hari kalender, dengan peringatan "Ada tagihan dengan periode khusus, jadi semua tanggal digeser N
    hari." Susunan relatif tetap, sehingga `nextPeriodBounds` tetap mulai sehari setelah tagihan terakhir (tanpa tumpang tindih atau
    celah; diuji untuk jangkar 29/30/31, Februari & kabisat).
  - `due_date` mempertahankan selisih harinya dari `period_start` tagihan itu.
  - `end_date`: bila sama dengan `period_end` tagihan non-void terakhir → ikut `period_end` barunya; selain itu batas check-out
    (`end_date + 1`) dipetakan seperti batas tagihan (indeks grid bila titik grid tanggal lama, selain itu + `deltaDays`); tidak pernah
    sebelum tanggal mulai baru.
  - Pembayaran, `paid_at`, jumlah, nomor tagihan, status, add-on, deposit: tidak berubah. Harian, mingguan, bulanan.
  - Ditolak: tanggal sama ('Tanggal mulai sama dengan sebelumnya.'), tanggal kosong/tidak valid, sewa tidak aktif, dan rentang baru
    `[newStart, end_date baru]` yang bentrok dengan sewa non-cancelled lain di kamar yang sama (`leaseOverlaps`, konvensi 7.3:
    sewa `ended` menempati sampai malam sebelum `checkout_date`) → 'Bentrok dengan sewa <nama> di kamar ini (<tanggal>). Pilih
    tanggal lain.'; tidak ada yang ditulis. Hanya bentrok yang **dibuat oleh koreksi ini** yang ditolak: sewa lain di kamar itu yang
    sudah tumpang tindih dengan rentang tersimpan `[start_date, end_date]` diabaikan. Itu riwayat kamar: **Pindah kamar** (2b.9)
    mengganti `room_id` pada baris sewa yang sama dan kamar baru hanya diperiksa sejak tanggal pindah, sehingga penyewa sebelumnya
    di kamar baru selalu tampak tumpang tindih dengan seluruh masa sewa. Sama di perencana, `LocalRepo.redateLease`, dan
    `redate_lease`.
- **Penulisan atomik** lewat `repo.redateLease(input)` (antarmuka `Repo`, satu operasi): online satu fungsi SQL
  `public.redate_lease(p_lease_id uuid, p_expected_start date, p_new_start date, p_new_end date, p_invoices jsonb, p_note text default
  null)` — **security invoker** (RLS tetap berlaku; satu-satunya RPC fitur, pengecualian prinsip bagian 1 demi atomisitas). Fungsi:
  mengunci baris sewa (`for update`) dan tagihannya; wajib `can_correct_terms` organisasi sewa (7.37); menolak status selain `active`,
  `start_date <> p_expected_start` atau `p_invoices` yang bukan tepat semua tagihan sewa (masing-masing sekali) dengan SQLSTATE
  **WB002** (aplikasi: `StaleWriteError` → `LEASE_DATA_CHANGED_MESSAGE`); memeriksa ulang bentrok kamar; memperbarui semua tagihan
  (hanya yang tanggalnya berubah) dan sewa (+ catatan) dalam satu transaksi; jumlah/status tidak disentuh. `grant execute` ke
  `authenticated`. `leases_terms_guard` juga menolak perubahan `start_date` oleh yang tidak lolos `can_correct_terms` (7.37). Mode Demo: `LocalRepo.redateLease` dengan pemeriksaan & pesan yang sama, semua divalidasi sebelum baris
  pertama berubah dan dikembalikan bila penyimpanan gagal. Sebelum menulis, aksi membaca ulang sewa, tagihan, dan sewa di kamar itu;
  bila berbeda dari yang dipratinjau (`redateDataChanged`) ditolak dengan `LEASE_DATA_CHANGED_MESSAGE`. Setelahnya `leases` +
  `invoices` di-invalidate. Layar lama di perangkat lain: **Tagih/Perpanjang** (`issueInvoice`), **Checkout**, dan **Batalkan**
  membaca ulang sewa sebelum menulis dan menolak dengan `LEASE_DATA_CHANGED_MESSAGE` bila `start_date` tersimpan bukan lagi yang
  ditampilkan (jadwal lama akan menyisakan malam yang tidak ditagih atau membatalkan tagihan yang salah). Bila aplikasi terbit
  sebelum `schema.sql` dijalankan ulang di proyek (PostgREST `PGRST202`, fungsi belum ada), simpan menampilkan 'Fitur ini belum
  aktif di server. Minta operator memperbarui database.'; tidak ada yang ditulis. Urutan rilis: jalankan ulang `schema.sql` dulu,
  baru push ke `master`.
- **Riwayat**: trigger audit mencatat update sewa dan setiap tagihan; **Riwayat perubahan** tagihan menampilkan "Awal periode",
  "Check-out periode", "Jatuh tempo" lama → baru (urutan itu).
- **Uji**: `redate.test.ts` (grid bulanan/mingguan/harian, lebih awal & lebih lambat, jangkar akhir bulan, kabisat, void, shift +
  kesinambungan periode berikutnya, aturan `end_date`, jatuh tempo, bentrok, tanggal sama, sewa selesai), `redateLease.test.tsx`
  (aksi dengan `LocalRepo`), `RedateLeaseModal.test.tsx`, `supabaseRepo.redate.test.ts`, `supabase/tests/26-redate.sql`,
  `e2e/redate.spec.ts` (360 px, Mode Demo).

### 7.7 Rencana check-in & daftar tunggu
- **Masalah**: kos penuh (31 kamar, kebanyakan bulanan); tamu harian/mingguan menelepon untuk tanggal tertentu. Pemilik ingin
  cepat tahu kamar mana yang kosong, memesannya tanpa dobel check-in, dan mencatat orang yang belum dapat kamar.
- **Cek kamar & pesan** (`/rencana`, modul `src/features/rencana`; pintu masuk: tombol cepat Dashboard **Cek kamar kosong**,
  tombol **Cek kamar** di `/sewa`, dan **Pesan tanggal lain** pada lembar kamar Kosong/Dipesan di papan kamar, terisi kamar itu).
  Isian (disimpan di alamat: `?jenis=harian|mingguan|bulanan&mulai=&jumlah=&maks=&kos=&kamar=&tunggu=`, `rencanaParams.ts`): jenis
  Harian/Mingguan/Bulanan (bawaan Harian), tanggal check-in (bawaan hari ini), jumlah malam/minggu/bulan (`CountInput`), harga
  maks. **per malam/minggu/bulan** (opsional); kos = filter kos global (`propertyFilterIds`). Hari check-out tampil langsung (7.3).
- **Perhitungan murni** `availability.ts` → `findAvailability({ rooms, leases, request, today, propertyIds?, roomId?, tenants? })`:
  - Malam yang dipegang sewa (`leaseHold`): `cancelled` tidak; `ended` sampai `checkout_date − 1` (`end_date` bila kosong);
    pesanan **harian/mingguan** yang belum mulai (aktif, `start_date` > hari ini) `[start_date, end_date]`; tamu harian/mingguan
    yang sedang menginap `[start_date, end_date]` (diharapkan keluar di hari check-out; ditandai "masih menginap"); **penyewa
    bulanan — yang sudah tinggal maupun yang baru dipesan (Dipesan) — tanpa Rencana keluar, dan tamu yang hari check-out-nya
    sudah lewat tanpa checkout, memegang kamar mulai `start_date` sampai checkout dicatat** (sewa aktif tanpa batas atas, 2a;
    pesanan bulanan tertulis "Dipesan Zaki mulai 1 Nov (bulanan)") — kamar penyewa bulanan tidak ditawarkan sebagai kosong
    sesudah bulan pertamanya, sebelum maupun sesudah ia masuk, sampai ia bilang akan keluar: **Rencana keluar** (7.8) membatasi
    pegangannya sampai malam sebelum hari keluar itu (tidak pernah kurang dari `end_date`), dan bila masa yang sudah ditagih
    berakhir sebelum tanggal yang dicari kamarnya tampil di **Bisa kosong** (7.8). Sewa tanpa malam
    (checkout di hari mulai) tidak memegang apa pun. Kamar perbaikan tidak pernah ditawarkan. **Check-in hari ini** mengikuti
    aturan Check-in cepat (7.4): kamar yang tamunya ber-check-out hari ini tetapi checkout-nya belum dicatat tidak ditawarkan
    ("Ditempati Hendra sampai check-out dicatat", `stillCheckedIn`); untuk tanggal sesudahnya kamar itu tetap ditawarkan dengan
    catatan "masih menginap". Aturan ini tidak pernah lebih longgar dari penjaga database (yang memakai `end_date` untuk sewa aktif).
  - (1) **Kosong untuk seluruh tanggal**: harga = tarif kamar × jumlah (harian × malam, mingguan × minggu, bulanan × bulan; tanpa
    tarif: "Harga belum diatur", total diketik di lembar pesan); urutan **paling pas**: sisa malam kosong terkecil sebelum pesanan
    berikutnya setelah check-out (tanpa pesanan berikutnya paling akhir), lalu malam menganggur terkecil sebelum check-in (dihitung
    sejak hari ini), lalu harga, lalu nama kamar; alasan satu baris ("Pas sebelum pesanan 12 Nov", "Sisa 3 malam sebelum pesanan
    15 Nov"; tanpa pesanan sesudahnya: "Kosong mulai 5 Nov (setelah Sari check-out)" selama ada tamu yang menginap atau dipesan
    sebelum itu, "Kosong mulai 21 Nov (Budi akan keluar)" sesudah Rencana keluar, dan "Kosong sampai seterusnya" **hanya** untuk
    kamar yang kosong sejak hari ini, 7.8) + catatan tamu sebelumnya ("Sari masih menginap, jadwal check-out 5 Nov", "Budi masih
    menginap, rencana keluar 21 Nov", "Langsung setelah Sari check-out"). Kamar di atas harga maks. tidak ditampilkan (dihitung `overBudget`); kamar tanpa tarif tetap tampil.
  - (2) **Hampir cocok** (maks. 5, malam kosong terbanyak dulu): alasan persis dari rentang kosong terpanjang ("Kosong 5–9 Nov,
    lalu dipesan Budi", "Ditempati Sari sampai 7 Nov, lalu kosong 7–12 Nov").
  - (3) Tidak ada yang kosong: keadaan kosong yang jelas + tombol **Masukkan ke daftar tunggu** (form terisi tanggal, jenis,
    jumlah, harga maks.). Untuk satu kamar (`?kamar=`) kamar yang tidak kosong tampil dengan penyebabnya ("Dipesan Budi 27–29 Okt").
  - Sejak 7.8 ada kelompok **Bisa kosong** di antara (1) dan (2); urutan tampil: Kosong untuk seluruh tanggal, Bisa kosong, Hampir
    cocok.
  - Setiap kamar punya **strip 14 hari** mulai tanggal check-in (`availabilityStrip`: kosong / terisi / dipesan / hari check-out,
    malam yang dipilih bergaris; hari Rencana keluar juga "hari check-out") dengan teks pengganti untuk pembaca layar (`stripText`).
- **Pesan** → lembar `BookingSheet`: nama penyewa dengan pencocokan penyewa lama seperti Check-in cepat (`tenantsNamed` +
  `resolveTenantChoice`), HP opsional ("HP belum diisi" diingatkan), total (terisi dari tarif, bisa diubah; per malam/minggu/bulan
  tampil), DP opsional (jumlah + Tunai/Transfer/QRIS; sama dengan total = lunas), catatan; untuk check-in hari ini juga No.
  kendaraan opsional (7.11; tamu tanggal nanti mengisinya di halaman sewa saat datang). Simpan lewat **jalur yang sama dengan
  Check-in cepat**: `saveQuickCheckIn` diperumum menjadi `saveStayBooking` (semua jenis periode, tanggal mulai kapan saja, DP
  bertanda 'DP' seperti wizard): penyewa (bila baru) → sewa `active` (`start_date` = check-in) → tagihan pertama lewat
  `insertFromDraft` → pembayaran → status tagihan. Check-in hari ini = Check-in cepat; tanggal nanti = **Dipesan** di papan kamar,
  Kos & Kamar, dan detail sewa (lencana "Dipesan · mulai 27 Okt"). Tepat sebelum menulis, `useRencanaActions.bookStay` membaca
  ulang kamar dan sewa-sewanya (`stayConflict`) dan menolak dengan nama pesanan yang menghalangi ("Kamar A3 sudah tidak kosong pada
  tanggal itu: dipesan Budi 27–29 Okt. Pilih kamar atau tanggal lain."; check-in hari ini ke kamar yang tamunya belum dicatat
  check-out: "Kamar 102 masih ditempati Hendra: check-out-nya belum dicatat. Catat check-out dulu, lalu coba lagi."); penolakan
  penjaga database di detik terakhir diberi nama yang sama. Pesanan untuk entri daftar tunggu juga membaca ulang entrinya lebih
  dulu: entri yang sudah dipesan, dibatalkan atau dihapus di HP lain ditolak sebelum apa pun ditulis ("Entri daftar tunggu ini
  sudah dipesan, dibatalkan atau dihapus di HP lain. Muat ulang lalu periksa."), jadi satu orang tidak terpesan dua kali di dua
  kamar dan tautan `lease_id` tidak tertimpa. Tamu tidak datang: pemilik/admin membuka sewanya → **Batalkan sewa** (tanggal hari itu; 2b.4, 7.3 "belum menginap").
- **Daftar tunggu** (`/daftar-tunggu`; dari tombol di `/sewa`, dari `/rencana`, dan kartu Dashboard "Daftar tunggu: N orang ·
  M ada kamar cocok" yang hanya tampil bila N > 0). Tabel `public.waitlist`: `id, org_id, property_id` (null = kos mana saja),
  `name` (wajib), `phone`, `wanted_from` (null = secepatnya), `period_type`, `quantity ≥ 1`, `max_price` (per unit), `room_note`,
  `notes`, `status` waiting|booked|cancelled (bawaan waiting), `lease_id` (diisi saat dipesan; FK ke leases on delete set null),
  `created_by` (dipaksa `auth.uid()`), `created_at/updated_at`; FK komposit `(org_id, …)`; RLS: select/insert/update anggota
  (staf termasuk), delete pemilik/admin; trigger `set_updated_at`, `keep_org_id`, `set_created_by`, `audit_row_change`; ikut
  `export_backup`, cadangan JSON, impor Mode Demo (mengikuti kosnya; tanpa kos seperti baris lain di luar kos; `lease_id` yang
  sewanya tidak ikut dikosongkan) dan Riwayat perubahan. Bila aplikasi terbit sebelum `schema.sql` dijalankan ulang, halaman
  menjelaskannya dan cadangan/impor melewatkan tabel ini.
  - Daftar: Menunggu dulu (secepatnya paling atas, lalu tanggal terdekat), chip **Menunggu / Sudah dipesan / Batal**. Kartu: nama,
    HP (wa.me) atau gelembung oranye "HP belum diisi" yang membuka form di Nomor HP, yang diinginkan (`wantText`), preferensi,
    kecocokan langsung dari `availability.ts` ("Kamar cocok: A3, B1 (Rp 360.000)" / "Belum ada kamar"; hanya kelompok kosong —
    kamar Bisa kosong hanya petunjuk "+2 bisa kosong", 7.8, dan tidak dihitung di kartu Dashboard). Aksi: **Kabari** (WhatsApp:
    sapaan, kamar, tanggal dengan check-out, harga, nama kos; `kabariText`), **Pesan** (membuka `/rencana` terisi, termasuk kos
    entri (`kos=`): planner hanya mencari di kos itu seperti kecocokannya, dengan chip "Hanya <kos>" untuk melepasnya; setelah
    pesanan tersimpan entri menjadi `booked` dengan `lease_id` dalam alur yang sama), **Ubah**, **Batal** (`cancelled`; bisa
    diaktifkan lagi; Batal/Aktifkan lagi membaca ulang entri dan menolak entri yang sudah dipesan di HP lain); **Hapus** hanya
    pemilik/admin. Form: nama, HP, kos, mulai (tanggal atau Secepatnya), jenis + jumlah, harga maks.,
    preferensi, catatan.
- **Penjaga database** `public.leases_overlap_guard` (BEFORE INSERT OR UPDATE ON leases, security definer; "hari ini" = tanggal
  WIB `(now() at time zone 'Asia/Jakarta')::date`, bukan `current_date` server UTC, sehingga tidak pernah mulai lebih lambat dari
  pemeriksaan aplikasi; pemanggil yang memang tidak boleh menulis baris itu — bukan anggota organisasinya, atau kamar organisasi
  lain — dilewati tanpa pemeriksaan sehingga RLS (42501) / FK (23503) menolak seperti biasa dan tidak membocorkan apakah kamar itu
  terisi): mengambil
  `pg_advisory_xact_lock` per kamar (HP kedua menunggu HP pertama selesai, lalu melihat barisnya), lalu menolak dengan SQLSTATE
  **WB003** 'Kamar sudah terisi atau dipesan pada tanggal itu.' bila tulisan membuat tumpang tindih **baru** dengan sewa
  non-cancelled lain di kamar yang sama (aturan `leaseOverlaps`; `ended` sampai `checkout_date − 1`). Hanya malam mendatang:
  INSERT sewa `active` → `[greatest(start_date, hari ini), end_date]`; UPDATE yang mempertahankan kamar, `start_date` dan status
  `active` sambil memperpanjang `end_date` (Perpanjang/Tagih) → `[greatest(end_date lama + 1, hari ini), end_date baru]`. Tidak
  diperiksa: pindah kamar (aplikasi, 2b.9), koreksi tanggal mulai (`redate_lease` memeriksa sendiri, setelah mengambil kunci
  kamar yang sama sehingga koreksi dan pemesanan kamar itu pada saat yang sama tidak saling lolos), baris riwayat
  ended/cancelled (impor), memperpendek, checkout, batal. Bukan RPC (pengecualian prinsip bagian 1 seperti 7.6 demi dua HP
  sekaligus). `LocalRepo` meniru aturan yang sama dengan hari ini perangkat (`overlappingLease` + `guardedNights` di
  `domain/occupancy.ts`, pesan `LEASE_OVERLAP_MESSAGE`; `translateDbError` memetakan WB003). **Perpanjang/Tagih** memeriksa aturan
  yang sama pada data segar **sebelum** tagihan dibuat, jadi perpanjangan yang ditolak tidak meninggalkan tagihan dan menyebut
  pesanannya ("Kamar ini sudah dipesan Budi mulai 5 Nov 2026, jadi sewa ini tidak bisa diperpanjang sampai 12 Nov 2026 …").
  Urutan rilis: jalankan ulang `schema.sql` dulu, baru push ke `master`.
- **Uji**: `availability.test.ts` (rentang harian/mingguan/bulanan, hari check-out dipakai lagi, sewa ended dengan
  checkout_date, pesanan mendatang, perbaikan, urutan paling pas, teks hampir cocok, harga, akhir bulan & kabisat, strip),
  `waitlist.test.ts`, `occupancyGuard.test.ts`, `localRepo.guard.test.ts`, `useRencanaActions.test.tsx` (pesanan + tagihan + DP,
  Dipesan, penolakan saat kamar diambil HP lain, tautan daftar tunggu, staf boleh memesan & mengelola tetapi tidak menghapus,
  perpanjangan ke pesanan ditolak tanpa tagihan), `supabase/tests/27-rencana.sql` (penjaga insert/perpanjangan termasuk dua sesi
  dblink bersamaan, riwayat boleh, pindah kamar & redate tidak terganggu, RLS daftar tunggu per peran & lintas organisasi, riwayat
  perubahan, `export_backup`; sejak tinjauan: tanggal WIB apa pun zona sesi, orang luar/organisasi lain mendapat 42501/23503
  bukan WB003, balapan `redate_lease` vs pemesanan lewat dblink), `e2e/rencana.spec.ts` (360 px, Mode Demo, jam tetap).

### 7.8 Rencana keluar & "Bisa kosong"
- **Masalah** (data live: 31 kamar terisi semua; 28 sewa bulanan — 26 dibayar s/d akhir Okt–Nov 2026, 2 s/d Juni 2027 — 2
  mingguan, 1 harian): karena penyewa bulanan dianggap terus memperpanjang sampai checkout dicatat (7.7), mencari 1 malam pada
  24 Des 2026 hanya menawarkan 3 kamar harian/mingguan, dan menulis "Kosong sampai seterusnya" di samping "<nama> masih menginap,
  jadwal check-out 30 Okt". Keputusan pemilik: kamar bulanan yang masa bayarnya berakhir sebelum tanggal yang dicari tampil di
  kelompok terpisah **Bisa kosong**; memesannya mensyaratkan Rencana keluar penyewa itu dicatat lebih dulu.
- **Data**: kolom `public.leases.planned_checkout_date date` (nullable) = **hari check-out** yang dikatakan penyewa (7.3: malam itu
  kamar sudah kosong); constraint `leases_planned_checkout_check`: `null` atau `> start_date`. Bukan syarat sewa: semua anggota
  (termasuk staf, pekerjaan meja depan) boleh mengisi/menghapusnya, `leases_terms_guard` tidak memeriksanya, RLS sama dengan kolom
  sewa lain. Tidak ada perubahan pada `leases_overlap_guard`: pesanan sesudah `end_date` penyewa bulanan memang sudah diizinkan
  database; aplikasi yang mensyaratkan Rencana keluar dulu. Skema hanya bertambah (tanpa DROP): `alter table … add column if not
  exists` + do-block yang menambah constraint bernama bila belum ada. Ikut `export_backup`, cadangan JSON, impor Mode Demo (kolom
  `date`; cadangan lama tanpa kolom = `null`; baris dengan rencana ≤ mulai dilewati seperti baris tidak valid lain), Riwayat
  perubahan ("Rencana keluar: – → 21 Nov 2026"), `LocalRepo` (bawaan `null` untuk baris lama, constraint ditiru dengan pesan
  `PLANNED_CHECKOUT_BEFORE_START_MESSAGE`), `translateDbError` (nama constraint → pesan itu; kolom belum ada di server,
  PGRST204/42703 → 'Fitur ini belum aktif di server. …'). Tipe: `Lease.planned_checkout_date?: string | null` (opsional: baris
  lama tidak membawanya; tidak ada = tanpa rencana). Data contoh Mode Demo: Dewi Lestari (B2) bulanan, dibayar s/d malam
  sebelum hari ini + 21, rencana keluar hari ini + 21.
- **Rencana keluar** (detail sewa → **Lainnya → Rencana keluar**, untuk sewa bulanan aktif atau sewa aktif yang sudah punya
  rencana; juga **Tandai akan keluar** di Bisa kosong): lembar `PlannedCheckoutModal` — "Ditagih s/d (check-out)", rencana sekarang,
  input **Tanggal keluar (check-out)** dengan bawaan rencana yang ada, atau `end_date + 1`, atau hari ini bila hari itu sudah lewat
  (`defaultPlannedCheckout`); galat bila ≤ tanggal mulai (`plannedCheckoutError`); keterangan bila sebelum masa yang ditagih
  berakhir ("Cek kamar menawarkan kamar ini mulai <check-out tagihan>, atau sejak checkout dicatat") atau sesudahnya ("Malam … belum
  ditagih", `plannedCheckoutNote`); peringatan bila tanggal sudah lewat; **Simpan** dan **Batalkan rencana keluar**. Aksi
  `useLeaseActions.setPlannedCheckout(lease, day | null)`: membaca ulang sewa, menolak sewa yang sudah tidak aktif
  (`PLANNED_CHECKOUT_INACTIVE_MESSAGE`) dan tanggal ≤ mulai segar, menulis hanya kolom itu, invalidate `leases` (juga bila
  ditolak). Tagihan, `end_date`, kamar, harga tidak berubah; checkout tetap dicatat saat penyewa benar-benar keluar.
  **Pesanan yang bergantung pada rencana**: membatalkan rencana atau memundurkannya mengembalikan malam sesudah masa yang ditagih
  kepada penyewa, `[max(end_date + 1, hari ini), rencana baru − 1]` (tanpa batas bila dibatalkan; `plannedCheckoutHeldNights`).
  Bila sewa lain di kamar itu (pesanan yang dibuat karena rencana itu membebaskan kamar) memegang salah satu malam itu
  (`overlappingLease`, yang paling awal), aksi menolak sebelum menulis dan menyebut pesanan itu (`plannedCheckoutBookedMessage`:
  'Rencana keluar tidak bisa dibatalkan: kamar A1 sudah dipesan Sari mulai 1 Des 2026. Pindahkan atau batalkan pesanan itu
  dulu.' / 'Kamar A1 sudah dipesan Sari mulai 1 Des 2026, jadi tanggal keluar paling lambat 1 Des 2026. Pindahkan atau batalkan
  pesanan itu dulu bila penyewa tetap tinggal.'; lembar tetap terbuka, pesan sebagai toast). Memajukan rencana, atau tepat di
  hari check-in pesanan itu, selalu diterima. Online dan Mode Demo memakai jalur yang sama (penjaga database dan `LocalRepo` tidak
  memeriksa kolom ini).
- **Tampil di mana**: lencana "Akan keluar 21 Nov" (`plannedCheckoutBadge`; sesudah harinya lewat tanpa checkout: "Rencana keluar
  20 Okt lewat", merah) di judul detail sewa (+ baris "Rencana keluar" di Info sewa), baris ketiga di daftar sewa
  (`lease-planned-checkout`), papan kamar (kotak "Keluar 21 Nov" menggantikan "Terisi", atau "N hari" bila ia keluar paling lambat
  pada jatuh tempo itu; Telat/Hari ini tetap; lembar kamar "Akan keluar 21 Nov"), dan baris Dashboard **Akan berakhir**.
  **Checkout**: tanggal bawaan = rencana keluar bila ada ("Sesuai rencana keluar penyewa."). **Tagih/Perpanjang**: bila rencana
  keluar ≤ awal periode yang akan ditagih, peringatan "Penyewa berencana keluar <tgl>. …" (tidak memblokir, tidak mengubah tagihan).
- **Ubah tanggal mulai** (7.6): rencana keluar tidak ikut bergeser; mulai baru ≥ rencana keluar ditolak sebelum menulis apa pun —
  perencana (`redatePlannedCheckoutMessage`: 'Rencana keluar penyewa 15 Sep 2026 tidak sesudah tanggal mulai yang baru. Ubah atau
  batalkan rencana keluar dulu.'), `LocalRepo.redateLease`, dan database (constraint menggagalkan seluruh `redate_lease`, satu
  transaksi; pesan diterjemahkan).
- **Perencana** (`availability.ts`): sewa **bulanan** aktif dengan rencana keluar memegang `[start_date, max(rencana − 1, end_date)]`
  (tidak pernah lebih longgar dari penjaga database, yang memegang sampai `end_date` selama checkout belum dicatat); hari rencana
  keluar itu kosong (dipakai ulang di hari check-out) dan tampil "hari check-out" di strip; bila hari rencana itu sendiri sudah
  lewat tanpa checkout ia kembali memegang tanpa batas — juga bila rencana itu jatuh sebelum akhir masa yang ditagih (sama dengan
  lencana merah "Rencana keluar … lewat"); bila hari itu hari ini, check-in hari ini mengikuti aturan Check-in cepat (belum
  ditawarkan sampai checkout dicatat). Tanpa rencana: bergulir seperti 7.7, **kecuali** masa yang ditagih (`end_date`) berakhir
  sebelum check-in: kamar masuk **`maybeFree`** bila semua pegangan yang mengambil malam menginap adalah penyewa bulanan semacam itu
  dan, seolah ia keluar di hari check-out masanya, tidak ada pegangan lain yang mengambil malam menginap (`maybeFreeHold`); di dalam
  harga maks. Untuk check-in hari ini penyewa yang masih di kamar tidak pernah tampil di Bisa kosong (aturan Check-in cepat:
  hanya mencatat checkout-nya yang membebaskan kamar, sama seperti sesudah rencana keluar hari ini). Catatan kamar kosong sesudah
  rencana keluar memakai tanggal rencana penyewa sendiri; bila rencana itu sebelum akhir masa yang ditagih: "Budi masih menginap,
  rencana keluar 10 Nov (ditagih s/d 1 Des)" (kamar ditawarkan mulai 1 Des). Kamar itu tetap tercantum di `taken` (belum kosong) dan pemeriksaan ulang pesanan (`stayConflict`) tetap menolaknya.
  Urutan: dibayar s/d paling awal, lalu nama kamar. Setiap entri: kamar, penyewa (tautan ke sewa), "dibayar s/d <check-out>" (atau
  "ditagih s/d … · sisa Rp …" bila belum lunas), "belum diperpanjang N hari" bila hari check-out masanya sudah lewat (`lapsedDays`),
  harga menginap; aksi **Tanya perpanjang** (WhatsApp, teks `extensionQuestionText` dari Dashboard; tanpa HP: "HP belum diisi" ke
  profil penyewa) dan **Tandai akan keluar** (lembar Rencana keluar); tidak ada **Pesan**. Setelah disimpan data dibaca ulang dan
  kamar langsung pindah ke kelompok kosong bila rencana keluar ≤ check-in (atau ke Hampir cocok bila sesudahnya). Tampil 8 pertama +
  **Tampilkan semua (N)**. Judul: "Bisa kosong — penyewa bulanan belum konfirmasi (N)"; keadaan kosong menambahkan "N kamar bisa
  kosong bila penyewa bulanannya keluar". Satu kamar (`?kamar=`): kartu Bisa kosong menggantikan kartu "tidak kosong".
- **Daftar tunggu**: kecocokan hanya kelompok kosong; `WaitlistMatch.maybeFree` → petunjuk "+N bisa kosong" (`maybeFreeText`) di
  samping kecocokan; kartu Dashboard tetap menghitung kelompok kosong saja.
- **Rilis**: jalankan SQL kolom + constraint (tanpa DROP) di proyek live lebih dulu, baru push ke `master` (aplikasi lama mengabaikan
  kolom itu; aplikasi baru sebelum SQL: menyimpan rencana keluar menampilkan 'Fitur ini belum aktif di server. …').
- **Uji**: `availability.keluar.test.ts` (kasus pemilik: 31 kamar, 1 malam 24 Des; rencana keluar sebelum/sesudah menginap, hari
  check-out dipakai ulang, rencana sebelum akhir tagihan (+ catatannya), rencana lewat (juga yang sebelum akhir tagihan), check-in
  hari ini (juga tanpa Bisa kosong), strip, syarat Bisa kosong, urutan, kata "Kosong mulai …"), `plannedCheckout.test.tsx` (aksi
  pemilik & staf, penolakan, batal/mundur di atas pesanan ditolak, constraint Mode Demo, redate, Checkout, peringatan Tagih, lembar),
  `plannedCheckoutUtils.test.ts`, `boardModel.keluar.test.ts`, `plannedCheckout.data.test.ts` (data contoh, baris
  lama, impor, riwayat, `translateDbError`), `supabase/tests/28-keluar.sql` (kolom + constraint, staf boleh, organisasi lain/orang
  luar ditolak RLS, penjaga pesanan tidak berubah, redate ditolak & rencana tidak bergeser, riwayat, `export_backup`; di ketiga
  skenario), `e2e/keluar.spec.ts` (360 px, Mode Demo, jam tetap 24 Okt 2026; membatalkan/memundurkan rencana Budi di atas pesanan yang
  dibuat karenanya ditolak, memajukannya diterima). `e2e/rencana.spec.ts` kini mengharapkan "Kosong mulai
  27 Okt (setelah Hendra Wijaya check-out)" alih-alih "Kosong sampai seterusnya" untuk kamar yang tamunya masih menginap.

### 7.9 Transisi halaman & jendela
- **Permintaan pemilik**: perpindahan halaman dan jendela semulus iOS/iPadOS (dan Android). Tanpa pustaka tambahan: View
  Transitions API peramban (Safari 18+, Chrome 111+, Firefox 144+) untuk halaman, Web Animations untuk keluarnya jendela, CSS untuk
  masuknya. Tanpa API atau dengan **Kurangi gerakan** (`prefers-reduced-motion: reduce`): semuanya langsung seperti sebelumnya.
  Satu gaya (iOS) untuk iPhone, iPad dan Android: transisi bawaan Android juga geser horizontal, tab Material = fade through.
- **Gerak halaman** (`src/app/pageMotion.ts`, murni): kedalaman halaman = 1 untuk bagian menu (`dashboard`, `sewa`, `penyewa`,
  `kos`, `pengeluaran`, `laporan`, `pengaturan`), lebih dalam untuk halaman yang dibuka darinya (`sewa/:id`, `sewa/baru`,
  `penyewa/:id`, `kos/:id`; `rencana` dan `daftar-tunggu` dihitung 2). `push` = lebih dalam atau tautan silang (sewa → penyewa,
  rencana → daftar tunggu); `pop` = kembali ke daftar bagiannya sendiri (`sewa/:id` → `sewa`) atau lebih dangkal; `tab` = antar
  bagian menu (juga dari halaman detail ke bagian lain), dan login/daftar ↔ aplikasi; `none` = path sama (hanya search params).
  Langkah riwayat mundur memutar kebalikan langkah yang menuju ke situ (push → pop), maju memutarnya ulang; arah dari
  `history.state.idx`.
- **Router** (`src/app/pageTransitions.ts`, `installPageTransitions(router)` di `routes.tsx`): path dibaca **tanpa basename**
  (`withoutBasename`; GitHub Pages menyajikan aplikasi di `/Woombad/` dan state router menyimpan awalan itu). Membungkus
  `router.navigate` (dipakai `<Link>`, `<NavLink>`, `useNavigate`, `<Navigate>`, `setSearchParams`): path berubah →
  `viewTransition: true` + `flushSync: true` (React Router menggambar halaman baru langsung di dalam
  `document.startViewTransition` miliknya sendiri; tanpa `flushSync` ia mengantrekan perubahan untuk render berikutnya, dan
  ketukan cepat beruntun dapat membuat antrean React Router 8.4 menggambar halaman lama di atas yang terbaru — layar tertinggal
  dari URL; uji stres: 1–2 dari 80 putaran sebelum, 0 dari 250 sesudah; React Router membuang `flushSync` pada kunjungan
  pertama ke halaman lazy, yang tetap lewat antrean — ditutup pengaman di bawah), kecuali dari `/`
  (pengalihan saat aplikasi dibuka: belum ada yang bisa digeser) dan kecuali tautan yang membuka jendela saat halaman tiba
  (`?action=` di sewa, `?new=1` di Penyewa/Pengeluaran, `?isi=hp`, `?impor=demo`) atau kamera (`?scan=1`): halaman langsung
  berganti seperti dulu lalu jendelanya naik (dalam geseran ia terbuka di bawah bilah yang diam, yang menutupi bagian bawahnya);
  path sama → tanpa transisi (render sinkron tetap, `flushSync` perencana tetap berlaku) dan `preventScrollReset: true`, kecuali
  tepat setelah perubahan halaman yang belum digambar (mis. `<Navigate>` penjaga sesudah navigate logout/login sendiri): ia ikut
  transisi itu, supaya perubahan lama tidak tergambar menimpanya (lokasi yang tampil = URL = state router); pilihan eksplisit
  pemanggil menang. Navigasi `replace` yang diberi `flushSync` di sini dijalankan satu microtask kemudian: `<Navigate>` penjaga
  memanggilnya dari effect React, tempat React tidak bisa flush (di mode pengembangan ia mencatat galat). Pelanggan `router.subscribe`
  menulis `html[data-page-motion]` **hanya** untuk perubahan yang menjalankan transisi (halaman yang menghapus parameternya
  sendiri saat dibuka, `?action=` / `?new=1`, tidak mengubah geseran yang sedang berjalan menjadi `none`); bila peramban sudah
  menganimasikan gestur kembali (`popstate.hasUAVisualTransition`, Safari) → `none`, dan animasi keluar dijeda sampai halaman
  yang dibukanya tergambar (peramban sudah menggeser halaman lama beserta jendelanya). `document.startViewTransition` dibungkus:
  janji `ready` / `finished` / `updateCallbackDone` dari transisi yang dilewati ditangkap (bukan galat); transisi `none`
  (mis. React Router memutar ulang transisi untuk langkah mundur yang hanya mengubah search params) langsung `skipTransition()`;
  selain itu, di awal callback (snapshot halaman lama sudah diambil, termasuk jendela yang sedang tertutup) salinan jendela dihapus
  dan animasi keluar dijeda (`pauseExitAnimations`) sampai halaman baru selesai digambar — jendela yang tertutup karena halaman
  berganti, atau ditutup lalu langsung pindah halaman setelah **Simpan**, ikut bergeser bersama halaman lama. Back/forward
  memakai pasangan yang direkam React Router; langkah ini tetap lewat antrean React Router (tidak bisa `flushSync`), jadi
  sebagai pengaman: 150 ms setelah setiap transisi berakhir, bila tidak ada transisi lain berjalan, halaman yang digambar
  AppShell (`reportRenderedLocation`) bukan lokasi router, tidak ada navigasi berjalan, **dan** keadaan itu masih sama pada
  pemeriksaan 150 ms berikutnya (langkah mundur yang sebentar lagi digambar tampak sama sesaat; menggambar ulang saat itu
  menghilangkan pemulihan gulirnya), `router.revalidate()` membuat RouterProvider menggambar keadaan router sekarang (tanpa
  transisi, tanpa mengubah riwayat; aplikasi tidak memakai loader); halaman baru (bukan langkah riwayat) lalu digulir ke atas. Callback React Router yang menunggu render
  dibatasi 1 detik (`UPDATE_LIMIT_MS`): layar tidak membeku sampai batas 4 detik peramban.
- **Riwayat & gulir**: `<ScrollRestoration/>` di AppShell — halaman baru mulai dari atas, kembali memulihkan posisi (kunci
  `location.key`). `seedHistoryKey()` sebelum `createBrowserRouter`: dokumen yang baru dibuka (muat ulang, tautan langsung,
  aplikasi terpasang) mendapat kunci riwayat sendiri, bukan `'default'` bersama, sehingga tidak mewarisi posisi gulir halaman
  lain. `previousPathname()` (path entri riwayat sebelumnya yang dilihat tab ini) dipakai `BackLink` (`src/app/BackLink.tsx`):
  **← Semua sewa / Semua penyewa / Semua kos** kembali di riwayat (`navigate(-1)`: halaman tergeser keluar, daftar kembali ke posisi
  gulirnya, riwayat tidak bertambah) bila entri sebelumnya adalah daftar itu; bila tidak, membuka daftar seperti biasa.
- **CSS** (`src/index.css`, bagian Motion): kurva `--ease-ios` `cubic-bezier(0.32, 0.72, 0, 1)` (Ionic iOS, Vaul); bila
  `linear()` didukung, pegas tanpa pantulan yang diukur dari frame iOS (selisih < 1%). `push` 450 ms (iOS ±500 ms; selama
  transisi halaman tidak bisa diketuk): halaman baru dari `translateX(100%)` dengan bayangan kiri tipis, halaman lama ke `-33%`
  dan redup ±10% (opacity 0,9 di atas hitam); `pop` kebalikannya (halaman lama di atas); mulai md (ada menu kiri, `w-60` = 15rem) kedua snapshot dipotong
  (`clip-path: inset(0 0 0 15rem)`) dan digeser selebar kolom isi (`--page-slide: calc(100% - 15rem)`), seperti split view iPad
  (tanpa itu bagian snapshot di bawah menu kiri ikut bergeser sebagai pita kosong); `tab`: halaman baru memudar masuk 220 ms
  di atas halaman lama yang diam (tanpa kedip putih). Bilah atas (`app-header`), menu bawah (`app-tabbar`), menu kiri
  (`app-sidebar`, kini `sticky` setinggi layar), toast (`app-toasts`) dan banner "Versi baru siap" (`app-update`) punya
  `view-transition-name` sendiri: diam (grup tanpa animasi; pada push/pop langsung keadaan baru, yang hanya ada di halaman lama
  bertahan sampai geseran selesai). Selama jendela terbuka atau salinannya tampil (`:root:has([aria-modal='true'],
  body > [data-exit-copy])`) bilah atas, menu bawah dan menu kiri tanpa nama: mereka ikut snapshot halaman (redup di bawah
  latar jendela), tidak tergambar terang di atasnya. Bilah atas putih penuh selama transisi (`:active-view-transition`; efek blur
  tidak ikut snapshot di Safari/Firefox). Jangan merender Modal/overlay `fixed` di dalam elemen bernama itu (nama transisi =
  stacking context permanen).
- **Jendela** (`Modal.tsx`, `motion.ts`): masuk — lembar naik dari bawah 500 ms (HP), dialog memudar dari `translateY(8px)
  scale(0.96)` 300 ms (≥ sm), latar gelap memudar dengan waktu & kurva yang sama; keluar — `ExitAnimation` (class component:
  `getSnapshotBeforeUpdate` saat `open` → false, `componentWillUnmount` bila komponen pemegangnya hilang) menyalin DOM jendela
  sesaat sebelum React menghapusnya (`copyForExit`: nilai isian, centang, canvas, posisi gulir; tanpa `id`/`for`/`name`/
  `data-testid`), memasang salinan di shadow root **tertutup** (dengan CSS halaman sebagai constructed stylesheet, disiapkan saat
  jendela terbuka dan HP senggang: `prepareExitStyles`) dalam host `aria-hidden` + `inert` + `pointer-events: none`, z-index 49
  (di bawah jendela yang baru dibuka), menganimasikannya (lembar turun 400 ms `EASE_IOS` = `cubic-bezier(0.32, 0.72, 0, 1)` sampai
  melewati bawah layar — juga lembar yang ditutup saat keyboard terbuka, yang dipasang di atas keyboard; dialog memudar ke skala
  0,98 180 ms dipercepat; latar gelap ikut) lalu menghapusnya (paling lambat 1 detik). Selama lembar masih naik, ketukan pada latar
  gelap diabaikan (ketukan kedua dari ketuk-ganda tombol pembukanya tidak langsung menutupnya); Esc dan X tetap langsung. Jendela aslinya hilang seketika: aplikasi tidak
  menunggu animasi; pembaca layar, ketukan, fokus, kueri DOM aplikasi dan locator e2e tidak melihat salinan. Tanpa salinan:
  jendela berisi video/iframe (kamera), Kurangi gerakan, tanpa Web Animations (jsdom), atau selama halaman baru digambar. Uji coba
  StrictMode (unmount percobaan) tidak memutar apa pun. Kolom yang langsung fokus (autoFocus) tetap: lembar tetap naik.
- **Toast**: masuk turun dari atas 350 ms; ditutup/kedaluwarsa → salinan di posisinya memudar ke atas 200 ms (z-index 60).
- **Uji**: `pageMotion.test.ts` (aturan gerak), `pageTransitions.test.ts` (opsi navigasi, path sama, pilihan eksplisit,
  back/forward, gestur peramban, tanpa API / kurangi gerakan, pembungkus `startViewTransition` termasuk transisi `none` yang
  diputar ulang React Router, basename `/Woombad`, pengalihan dari `/`, riwayat untuk BackLink, `seedHistoryKey`, uninstall),
  `pageTransitions.exit.test.tsx` (kembali dengan lembar terbuka: geseran kita dan gestur Safari, tanpa salinan di atas halaman
  baru), `motion.test.tsx` (salinan jendela/toast, shadow root tertutup, tanpa salinan saat kurangi gerakan / tanpa API / dijeda,
  pembatalan, ketukan latar gelap selama lembar naik). Playwright punya tiga proyek: `phone` (seluruh suite dengan Kurangi gerakan: langkah dan tangkapan layar tepat),
  `phone-motion` (gerak menyala: `transitions`, `quick-buttons`, `redate`, `rencana`, `keluar`, `kendaraan`, `undo-delete`) dan `pages-motion`
  (`transitions.spec.ts` pada build ber-basename `/Woombad/` di port 4174, `dist-sub`). Tangkapan layar proyek `phone` di folder
  biasa, proyek gerak di subfolder bernama proyeknya (bingkai di tengah animasi tidak menimpa yang tepat). `e2e/transitions.spec.ts`: tab/push/pop dan
  jumlah transisi, bilah tetap bernama, halaman baru di atas, kembali & **Semua sewa** memulihkan gulir tanpa menambah riwayat,
  dokumen baru tidak mewarisi gulir, tanggal Cek kamar tanpa transisi dan tanpa gulir, lembar naik/turun dan salinannya tak
  terlihat locator selama ia ada (dibaca sekali, tidak diulang) dan ketukan menembusnya, tautan di dalam lembar terbuka tanpa salinan
  sama sekali (penghitung `MutationObserver`), ketukan cepat beruntun (transisi yang dilewati dihitung selesai saat `ready`
  ditolak), Kurangi gerakan.

### 7.10 Layar pembuka "EG Kost"
- **Permintaan pemilik**: ganti "Menyiapkan aplikasi…" dengan animasi pembuka seperti logo G saat Pixel menyala, berupa tulisan
  **EG Kost** yang bergerak dan bercahaya oranye–kuning, meredup-terang seperti detak jantung lampu signature Mazda.
- **Tampilan** (`index.html`, HTML + CSS + SVG di dalam halaman, tanpa skrip aplikasi, jadi tampil sejak bingkai pertama):
  latar gelap hangat (`#0b0a08`, gradasi radial); empat titik (oranye tua, amber, kuning, peach) berputar mengelilingi tengah lalu
  bertemu (0–0,95 s, seperti titik warna boot Pixel); tulisan "EG Kost" (sistem font, EG tebal 800, Kost 600) tergambar
  garis demi garis (`stroke-dashoffset`, 0,25–1,0 s; `text-rendering: geometricPrecision`, karena WebKit tanpa itu memperkecil
  pola garis teks SVG menurut skala layar), lalu terisi (0,65–1,05 s); isi dan garisnya satu cahaya oranye–kuning yang terus
  bergeser (gradien `userSpaceOnUse`, `animateTransform` 3 s); cahaya di belakangnya (salinan tulisan yang di-blur + halo radial)
  berdenyut "lub-dub, istirahat" tiap 1,8 s mulai 0,9 s; garis cahaya di bawah tulisan memanjang dari tengah (0,85 s) dan ikut
  berdenyut;
  "Menyiapkan aplikasi…" kecil muncul di bawah setelah 3,5 s (hanya terlihat bila pemuatan lama). **Kurangi gerakan**: logo
  jadi, cahaya tetap, tanpa titik, garis, denyut, atau kilau yang bergerak. Seluruh layar `aria-hidden` (teks loading aplikasi
  dengan `role="status"` ada di bawahnya).
- **Kapan hilang** (`src/app/bootSplash.ts`, `BootSplash.tsx`): layar loading memegangnya (`BootSplashHold` di
  `FullPageLoading` saat masih spinner — penjaga login/aplikasi, `OrgProvider`, dan kini juga `/reset-sandi` serta `/gabung`
  selama sesi dimuat (sebelumnya halaman kosong) — dan di `hydrateFallbackElement` AppShell: tautan langsung ke halaman lazy
  yang kodenya masih dimuat); `BootSplashReady` di akar menjalankan pemeriksaan setelah render pertama (login, halaman error:
  langsung tidak dipegang). Saat tak ada lagi yang memegang: pada start pertama tunggu sampai `BOOT_MIN_MS` = 2,65 s sejak
  bingkai pertama layar itu sendiri (`currentTime` animasi halo `bs-halo` yang berulang — jam animasi yang sudah selesai berhenti di akhirnya; tanpa Web Animations: sejak awal halaman) — tulisan sudah
  tergambar dan terisi, lalu satu denyut penuh (permintaan pemilik: 1,5 s lebih lama dari 1,15 s semula), mulai memudar saat
  lampu redup sebelum denyut berikutnya — lalu memudar 0,45 s (ketukan langsung sampai ke aplikasi) dan dihapus; dengan Kurangi
  gerakan langsung dihapus tanpa menunggu. Layar error server (3 s / 20 s) melepas pegangan, jadi tidak tertutup. Layar loading
  berikutnya (sesudah login) memunculkannya lagi hanya bila berlangsung > 400 ms (salinan bersih, tanpa waktu minimum); ia
  memudar masuk dengan transisi opacity yang sama dengan saat keluar, jadi bila dilepas di tengah ia berbalik dengan mulus.
- **Warna bilah status**: `meta theme-color` di `index.html` = `#0b0a08` selama layar pembuka; kembali `#0f766e` saat ia
  hilang (dan gelap lagi bila muncul kembali). Manifest PWA `background_color` = `#0b0a08`, jadi layar pembuka bawaan Android
  (ikon di atas warna latar) menyambung gelap ke layar ini.
- **Uji**: `bootSplash.test.ts` (waktu minimum dihitung dari bingkai pertama layar, start lambat tanpa tambahan, Kurangi gerakan, beberapa pegangan, StrictMode,
  pegangan saat memudar, muncul lagi hanya untuk loading yang lama, halaman tanpa layar pembuka), `e2e/splash.spec.ts` (tampil
  "EG Kost" dan bilah status gelap, hilang ≥ 2,65 s animasinya dengan memudar dan bilah status teal kembali; tautan langsung ke halaman lazy
  yang kodenya lambat — tanpa service worker — tetap tertutup sampai halaman itu tergambar; Kurangi gerakan: hilang tanpa memudar).

### 7.11 Nomor kendaraan (plat)
- **Permintaan pemilik**: nomor polisi kendaraan penyewa di keterangan sewa, tampil di papan kamar; isian opsional di Check-in
  cepat. Data awal: 12 plat dari pemilik untuk 12 sewa aktif (C1, B3, B2, A10, D10, D5, D06, D09, A13, A11, A3, A7).
- **Data**: kolom `public.leases.vehicle_plate text` (nullable, tanpa bawaan, tanpa constraint). Di sewa, bukan di penyewa:
  Pindah kamar memperbarui sewa yang sama, jadi platnya ikut; menginap berikutnya mulai kosong. Bukan syarat sewa: semua anggota
  (termasuk staf) boleh mengisi/mengubah/mengosongkannya, `leases_terms_guard` dan `leases_overlap_guard` tidak memeriksanya, RLS
  sama dengan kolom sewa lain. Skema hanya bertambah (`alter table … add column if not exists`, tanpa DROP). Ikut
  `export_backup`, cadangan JSON, impor Mode Demo (kolom `text`; cadangan lama = `null`), Riwayat perubahan ("No. kendaraan: – →
  KB 1442 GZ"), `LocalRepo` (bawaan `null` untuk baris lama), `translateDbError` (kolom belum ada di server, PGRST204/42703 →
  `VEHICLE_PLATE_NOT_DEPLOYED_MESSAGE`, menyebut No. kendaraan). Tipe: `Lease.vehicle_plate?: string | null`. Data contoh Mode
  Demo: Budi (1 plat) dan Rizky (2 plat).
- **Penulisan** (`src/domain/plate.ts`, `normalizePlate`): apa pun yang diketik disimpan seperti plat ditulis — huruf besar, titik
  dan strip jadi spasi, spasi di antara huruf dan angka, spasi ganda dirapatkan ("KB.1442.Gz." → "KB 1442 GZ", "b1251sga" →
  "B 1251 SGA"); beberapa kendaraan dipisah koma (juga `;`, `/`, `&`, `+`, baris baru, atau plat utuh berurutan dengan spasi/"dan":
  "KB1442GZ B1251SGA") dan disimpan "KB 1442 GZ, B 1251 SGA", plat yang sama sekali saja; yang tidak terbaca sebagai plat utuh
  disimpan seperti diketik; kosong → `null`. Database tidak menormalkan: SQL langsung harus menulis bentuk yang sama.
- **Isian** (`PlateInput`, sama di mana-mana): label "No. kendaraan (plat)", contoh "mis. KB 1442 GZ", petunjuk "Boleh
  dikosongkan. Lebih dari satu kendaraan: pisahkan dengan koma.", keyboard huruf besar (`autoCapitalize="characters"`), tanpa
  koreksi ejaan, maks. 60 karakter; saat keluar dari isian teksnya langsung ditulis ulang seperti yang akan disimpan. Ada di
  **Check-in cepat** (setelah Nomor HP; ringkasan menulis "Kendaraan KB 1442 GZ"), **BookingSheet** untuk check-in hari ini, dan
  wizard **Sewa baru** (di atas Catatan sewa). Penyimpanan baru mengirim kolom ini **hanya bila ada plat**
  (`...(plate ? { vehicle_plate } : {})`), jadi check-in tanpa plat tetap jalan di server yang kolomnya belum ada.
  `useRencanaActions.bookStay` meneruskan `vehiclePlate` ke `saveStayBooking`.
- **Halaman sewa**, kartu **Info sewa**: baris **No. kendaraan** (plat atau "Belum diisi"; sewa yang sudah selesai hanya bila ada,
  sebagai riwayat) dengan tombol pensil (sewa aktif), juga **Lainnya → No. kendaraan** → lembar `VehiclePlateModal` (isi/ubah;
  kosongkan untuk menghapus; Simpan nonaktif bila hasilnya sama dengan yang tersimpan) → `useLeaseActions.setVehiclePlate(lease,
  plat | null)`: membaca ulang sewa dan menolak sewa yang sudah selesai/dibatalkan di HP lain (`VEHICLE_PLATE_INACTIVE_MESSAGE`),
  menulis hanya kolom itu, semua peran. Plat ditampilkan tanpa terpotong di tengah (`PlateList`: putus baris hanya di antara plat).
- **Papan kamar**: plat di bawah status kotak, satu baris per kendaraan (paling banyak dua, lalu "+N"), 9 px rapat
  (`tracking-tighter`, warna penuh supaya kontras di kotak merah); kotak tanpa padding samping supaya plat terlebar ("KB 1829 GN",
  ±49 px) muat utuh di kotak 52 px pada HP 360 px. Label kotak untuk pembaca layar ditambah ", kendaraan …". Lembar aksi kamar
  menampilkan semua plat dengan ikon mobil di bawah nama penyewa.
- **Cari di daftar Sewa**: kotak cari juga menemukan plat, diketik dengan atau tanpa spasi ("kb1442", "1442 gz"; `plateMatches`:
  per plat, huruf/angka saja, minimal 4 karakter supaya cari kamar "B1"/"A10" tidak memunculkan plat); baris yang ditemukan lewat
  platnya menampilkan plat itu (`LeaseRow` `plate`, `data-testid="lease-plate"`), supaya jelas kenapa ia muncul.
- **Uji**: `plate.test.ts`, `quickCheckIn.test.ts` (plat dinormalkan; tanpa plat kolom tidak dikirim), `useRencanaActions.test.tsx`
  (bookStay meneruskan plat), `vehiclePlate.test.tsx` (setVehiclePlate termasuk staf, lembar isian), `leaseUtils.test.ts` (cari
  plat), `vehiclePlate.data.test.ts` (seed, Mode Demo, impor, riwayat, pesan galat), DB `supabase/tests/29-kendaraan.sql`
  (struktur, semua anggota boleh, RLS, riwayat, cadangan), `e2e/kendaraan.spec.ts` (juga dengan gerak; papan 360 px: plat utuh,
  label, lembar; Check-in cepat dengan & tanpa plat; isi/ubah/kosongkan di halaman sewa dan lewat Lainnya; Sewa baru menyimpan
  plat; cari plat di daftar Sewa; tanpa error konsol).

### 7.12 Deposit saat perpanjangan harian → mingguan/bulanan
- **Permintaan pemilik**: tamu harian biasanya tanpa deposit, tetapi saat diperpanjang menjadi mingguan atau bulanan harus ada
  deposit; dialog Perpanjang belum menanyakannya (kasus nyata: D1, harian 29 Okt lalu mingguan Rp 1.000.000 mulai 30 Okt, deposit
  Rp 0 → diisi Rp 200.000 lewat SQL operator, belum dicatat diterima).
- **Buat tagihan berikutnya** (`NextInvoiceModal`): bila **Jenis periode** diganti ke Mingguan atau Bulanan (dari jenis lain),
  muncul kotak **Uang jaminan (deposit)** (`data-testid="extension-deposit"`), terisi deposit yang disepakati sekarang (biasanya
  Rp 0), dengan keterangan "Sudah diterima Rp X" bila ada. Bila 0: peringatan kuning "Belum ada deposit. Harian biasanya tanpa
  deposit, tetapi sewa mingguan sebaiknya memakai deposit." (dari jenis lain: "Belum ada deposit. Sewa bulanan sebaiknya memakai
  deposit."; tidak memblokir: pemilik boleh membebaskan deposit). Bila deposit melebihi yang sudah diterima: kotak centang
  **Deposit Rp <selisih> sudah diterima** ("Sisa deposit …" bila sebagian sudah diterima) + **Metode deposit**
  (Tunai/Transfer/QRIS/Lainnya). Tercentang otomatis hanya setelah jumlah deposit diketik di dialog ini; deposit lama yang belum
  dibayar tidak pernah dicatat diterima tanpa dicentang. Tetap harian:
  tidak ditanya. Staf: hanya keterangan "hanya pemilik/admin yang dapat mengisinya" (deposit disepakati adalah syarat sewa,
  `leases_terms_guard`).
- **Simpan**: `issueInvoice({ …, depositAmount })` menulis `deposit_amount` dalam update sewa yang sama dengan perpanjangan (jenis,
  harga, check-out; menolak staf dengan "Hanya pemilik/admin yang dapat mengubah deposit yang disepakati." sebelum menulis apa
  pun; tidak berubah bila sama). Lalu, bila dicentang, `recordDeposit` mencatat selisihnya sebagai pembayaran `kind: 'deposit'`
  "Uang jaminan" hari ini dengan metode itu. Gagal di langkah itu: tagihan dan sewa tetap tersimpan, pesan menunjuk **Lainnya →
  Catat deposit diterima**. Toast: "… Sewa kini Mingguan Rp 1.000.000 / minggu. Deposit Rp 200.000, diterima Rp 200.000
  (Transfer)." atau "Deposit Rp 200.000 belum diterima."; bila sebagian sudah diterima sebelumnya: "… sisa diterima Rp X" / "… sisa
  Rp X belum diterima".
- **Uji**: `extensionDeposit.test.tsx` (tidak ditanya saat tetap harian; peringatan saat 0; D1: sewa, tagihan, dan pembayaran
  deposit dalam sekali simpan; belum diterima; 0 tetap tersimpan; deposit sebagian sudah diterima → hanya sisanya, dengan kata
  "sisa"; deposit lama belum dibayar tidak tercentang; peringatan mingguan → bulanan; pencatatan deposit gagal → tagihan & sewa
  tetap, pesan menunjuk Catat deposit diterima; staf ditolak sebelum menulis; deposit sama tidak mengubah apa pun), `e2e/perpanjang-deposit.spec.ts` (Hendra 102 harian → mingguan dengan
  deposit Rp 200.000 transfer di HP 360 px).

### 7.13 Bayar & perpanjang
- **Alasan** (tinjauan 3 Nov 2026, data langsung): 35 dari 36 tagihan sejak 14 Okt dibayar pada hari tagihan itu dibuat, 9 dengan
  tanggal bayar mundur; penyewa menyerahkan uang lalu pemilik "melanjutkan sebulan". Sebelumnya: tagihan dibuat, lembar kirim
  tagihan terbuka, ditutup, lalu Catat pembayaran: 7 ketukan di 3 lembar.
- **Lembar**: `NextInvoiceModal` dengan `payNow` (judul **Bayar & perpanjang**): isinya sama dengan **Buat tagihan berikutnya**
  (jenis periode, harga, jumlah/tanggal check-out, periode khusus, deposit 7.12, tambahan & diskon, peringatan rencana keluar 7.8),
  ditambah kotak **Sudah dibayar lunas Rp <total>** (`data-testid="pay-now"`, tercentang), **Metode bayar** (Tunai/Transfer/QRIS/
  Lainnya; bawaan Tunai) dan **Tanggal bayar** (bawaan hari ini, boleh mundur, tidak boleh sesudah hari ini). Tombol **Simpan &
  perpanjang**. Centang dihapus: lembar biasa (tombol **Buat tagihan**, tagihan belum dibayar); dibayar sebagian dicatat sesudahnya
  lewat **Catat pembayaran**. Lembar biasa tanpa `payNow` tidak berubah. Masih ada tagihan lama yang belum lunas: kotak kuning
  (`data-testid="pay-now-open-invoices"`) menyebut nomornya dan sisanya, "Pembayaran di sini untuk periode berikutnya. Untuk
  melunasi tagihan itu, tutup lembar ini dan pakai Catat pembayaran." (membayar di muka tetap boleh).
- **Simpan**: `issueInvoice` (semua pemeriksaan lama: tanggal mulai bergeser, bentrok kamar, staf, deposit), lalu
  `recordRentPayment` sebesar total tagihan baru (tagihan baru belum punya pembayaran) dengan metode dan tanggal itu; deposit
  yang dicentang diterima dicatat dengan tanggal bayar yang sama. Langkah sesudah tagihan yang gagal disebut beserta tempat
  menyelesaikannya: "Tagihan X dibuat, tetapi pembayaran sewanya gagal dicatat: … Catat lewat Catat pembayaran." (deposit: seperti
  7.12; keduanya: "… Selain itu, …"; sewa tercatat tetapi deposit gagal: "dibuat dan lunas, tetapi …"). Tagihan tertulis tetapi
  update sewa sesudahnya gagal (`InvoiceIssuedError`): pesan itu ditambah "Pembayaran sewanya belum dicatat: catat lewat Catat
  pembayaran." dan lembar ditutup, supaya mengulang tidak menagih (dan membayar) periode lain. Toast sukses: "Tagihan X
  lunas, Rp 250.000 diterima (Tunai). Sewa diperpanjang, check-out …". Sesudahnya lembar **Kirim tagihan** terbuka seperti biasa,
  kini dengan gambar dan teks berstatus LUNAS (kwitansi). Staf boleh (pekerjaan meja depan).
- **Pintu masuk** (tautan `/sewa/:id?action=bayar-perpanjang`, `leaseActionLink(…, 'bayar-perpanjang')`, hanya sewa aktif):
  **Papan kamar**: kamar terisi tanpa tagihan terbuka menampilkan **Bayar & perpanjang** (utama, selebar lembar) di atas
  **Perpanjang** (hanya tagihan) dan **Check-out**; kamar dengan sisa tagihan tetap **Bayar**. **Perlu perhatian**: baris tanpa
  tagihan terbuka (periode berikutnya belum ditagih) menampilkan **Bayar & perpanjang** menggantikan **Bayar** (yang di sana hanya
  membuka Catat pembayaran tanpa tagihan untuk dibayar). **Halaman sewa**: tanpa tagihan terbuka, tombol abu-abu **Catat
  pembayaran** diganti **Bayar & perpanjang**; juga **Lainnya → Bayar & perpanjang**.
- **Uji**: `bayarPerpanjang.test.tsx` (lembar biasa tidak berubah; sekali simpan: tagihan, pembayaran lunas tunai hari ini, sewa
  diperpanjang, lembar kirim menerima tagihan; 2 malam transfer kemarin; centang dihapus; tanggal sesudah hari ini ditolak sebelum
  menulis; harian → mingguan dengan deposit; pembayaran gagal; deposit gagal sesudah sewa tercatat; staf; tagihan lama terbuka
  disebut; update sewa gagal → lembar ditutup tanpa pembayaran), `e2e/bayar-perpanjang.spec.ts`
  (juga dengan gerak; papan → lembar → LUNAS di lembar kirim → tombol di halaman sewa; baris Perlu perhatian).

### 7.14 Cek harga (salah ketik angka nol)
- **Alasan**: sewa A13 tersimpan dengan harga Rp 1 / bulan (25 Okt 2026); tagihan tahunannya Rp 12 dan perbaikannya butuh SQL
  operator. Formulir tidak mempertanyakan harga yang mustahil.
- **Aturan** (`src/domain/priceCheck.ts`, `implausiblePrice(harga, tarif kamar untuk jenis yang sama, satuan)`): harga per
  malam/minggu/bulan **di bawah 10 %** tarif kamar ("jauh di bawah tarif kamar (Rp X). Kurang angka nol?"), **lebih dari 5×** tarif
  kamar ("Kelebihan angka nol?"), atau **di bawah Rp 50.000** ("sangat kecil"; berlaku juga tanpa tarif kamar). Batas bawah kini inklusif (≤ 10 % dan ≤ Rp 50.000, lihat 7.36.3); batas 5× tetap eksklusif.
  **Kamar tanpa tarif** untuk jenis itu (1 Jan 2027, `PRICE_BAND`): ditanya bila di luar Rp 50.000–1.000.000 per malam,
  Rp 200.000–5.000.000 per minggu, atau Rp 400.000–10.000.000 per bulan.
  Harga sewa nyata EG Kost (Rp 1,5–2,8 jt terhadap tarif 1,8 jt) tidak ditanya. Harga 0 tetap ditangani pemeriksaan "harus lebih
  dari 0" formulirnya.
- **Tampilan** (`PriceConfirm` + `usePriceConfirm`): kotak kuning (`data-testid="price-confirm"`) di bawah isian harga dengan
  centang besar **Harga ini memang benar**. Simpan menunggu centang itu atau harga yang diperbaiki (tidak ada yang ditolak); simpan
  yang tertahan memfokuskan centang itu dan menulis "Centang bila harganya memang benar, atau perbaiki harganya.". Centang berlaku
  untuk harga itu saja: harga lain ditanya lagi; dibuka ulang, ditanya lagi.
- **Di mana**: **Sewa baru** (harga disepakati; daftar galat "Harga perlu dicek: …"), **Check-in cepat** dan lembar **Pesan /
  Check-in** Rencana (harga per periode dari total ÷ jumlah, terhadap tarif kamar), **Buat tagihan berikutnya / Bayar & perpanjang**
  (harga per periode; Rp 0 juga ditolak di Periode khusus bila jenis/harga dijadikan tetap sewa ini), **Pindah kamar** (hanya
  harga baru, bila berbeda dari harga sewa; harga baru Rp 0, isian dikosongkan, ditolak "Harga per bulan harus lebih dari 0.").
  Sewa baru yang hanya tertahan pertanyaan harga memfokuskan centangnya. Tidak di Ubah tagihan, tarif kamar, atau Ubah harga
  massal.
- **Uji**: `priceCheck.test.ts` (A13; kurang/kelebihan nol; harga nyata lolos; batas eksklusif; lantai Rp 50.000; tanpa tarif),
  `bayarPerpanjang.test.tsx` (simpan menunggu centang; centang per harga; tarif kamar yang terisi tidak ditanya; Rp 0 tetap di
  Periode khusus ditolak), `moveRoomPrice.test.tsx` (tarif kamar baru, dikosongkan ditolak, kurang nol menunggu centang, harga
  sama, staf),
  `e2e/bayar-perpanjang.spec.ts` (Check-in cepat Rp 18.000 / malam; Sewa baru Rp 1 / bulan).

### 7.15 Checkout: deposit disepakati yang belum tercatat diterima
- **Alasan** (data langsung 3 Nov 2026): 5 sewa aktif dengan deposit disepakati tanpa pembayaran deposit tercatat (Rp 3.500.000).
  Penyelesaian checkout hanya mengembalikan deposit yang **tercatat diterima** (`depositBalance().held`), jadi ia akan menawarkan
  Rp 0 tanpa penjelasan.
- **CheckoutModal**: bila `depositBalance().shortfall > 0`, baris merah (`data-testid="checkout-deposit-shortfall"`) di atas
  penyelesaian deposit: "**Deposit disepakati Rp X, tercatat diterima Rp Y.** Pengembalian di bawah hanya menghitung deposit yang
  tercatat diterima. Bila uang jaminannya memang sudah dipegang, catat dulu." dengan tombol **Catat deposit diterima**
  (`onRecordDeposit`): halaman sewa membuka `DepositModal` (jumlah terisi sisa yang belum diterima) dan kembali ke checkout setelah
  ditutup (disimpan atau batal). Yang sudah diisi di checkout tetap (tanggal checkout, keputusan tagihan DP, potongan sewa/
  kerusakan bila masih muat); pengembalian dihitung ulang dari deposit yang kini dipegang. Membuka checkout dengan cara lain
  tetap mulai dari awal. Tanpa `onRecordDeposit` kalimatnya
  menunjuk **Lainnya → Catat deposit diterima**. Checkout tidak pernah diblokir olehnya (deposit mungkin memang tidak pernah
  diambil).
- **Uji**: `checkoutDeposit.test.tsx` (belum ada / sebagian / semua tercatat; tanpa deposit; tanpa pintasan; tidak memblokir),
  `e2e/bayar-perpanjang.spec.ts` (Hendra mingguan dengan deposit belum diterima → checkout dengan tanggal diketik → catat →
  kembali: baris hilang, tanggal tetap).

### 7.16 Scan nota (pengeluaran dari foto)
- **Permintaan pemilik**: staf EG Kost mencatat pengeluaran di kertas (satu halaman per bulan: tanggal, keterangan, jumlah,
  total di bawah). Tombol **Scan nota** membaca foto halaman itu, atau nota toko, dan mengisi pengeluarannya otomatis.
  Alasan tambahan (tinjauan 3 Nov 2026): 0 pengeluaran operasional tercatat, jadi Laporan "laba" = pendapatan.
- **Pembaca**: tulisan tangan tidak terbaca oleh OCR di browser (tesseract.js, dipakai Scan KTP), jadi foto dibaca Claude
  (vision) lewat Edge Function **`scan-nota`** (`supabase/functions/scan-nota/`). Model `claude-opus-5-5`, effort `medium`,
  keluaran terstruktur (`output_config.format` JSON schema, `SCAN_SCHEMA`), `fallbacks: "default"` (beta
  `server-side-fallback-2026-07-01`: permintaan yang ditolak pengaman model diulang otomatis di model cadangan), SDK
  `npm:@anthropic-ai/sdk@1.6.0`. Kunci API hanya di secret Edge Function **`ANTHROPIC_API_KEY`**; tidak pernah di aplikasi
  atau repo. Prompt, skema, dan pemeriksaan hasil (`parseScanOutput`: jumlah bilangan bulat positif, tanggal di luar kalender
  → null, kategori tak dikenal → Lainnya) ada di `scan.ts` tanpa impor, dipakai bersama oleh fungsi (Deno) dan aplikasi.
- **Yang dibaca**: daftar tulisan tangan → satu baris per pengeluaran (judul, nama bulan, dan baris total dilewati; total di
  bawah daftar → `written_total`, total daftar lain di halaman diabaikan); nota toko → satu baris (total dibayar, ringkasan
  barang, toko sebagai vendor). Per baris: hari/bulan/tahun seperti tertulis (null bila tidak ada), keterangan Indonesia yang
  rapi (singkatan ditulis lengkap: bh → buah, bks → bungkus, bwh → bawah), teks persis yang terbaca, jumlah rupiah
  ("500.000" → 500000, "30rb" → 30000), kategori operasional (Listrik/air/internet, Perbaikan, Perlengkapan, Gaji, Pajak,
  Promosi, Lainnya; pengembalian tidak pernah), vendor, dan **tidak jelas** bila sulit dibaca. Foto bukan catatan
  pengeluaran → `unreadable` dengan alasannya.
- **Fungsi**: CORS untuk `https://shinx2ran.github.io` (+ localhost). Urutan: sesi pengguna (`auth.getUser(token)`; tanpa
  sesi → 401, sebelum apa pun), kunci API ada (503 `not_configured`), isi permintaan (org uuid, foto base64 ≤ 8 juta
  karakter, JPG/PNG/WebP), keanggotaan org dengan token pengguna sendiri (`organization_members`, RLS; bukan anggota → 403),
  lalu Claude (satu percobaan, batas waktu 130 dtk, di bawah batas 150 dtk platform). Galat Claude dipetakan ke pesan
  Indonesia oleh `describeScanFailure` (`scan.ts`, diuji): kredit habis (402 / `billing_error` / 400 "credit balance") →
  503 "Kredit API Claude habis…", kunci salah 401/403 → 503, model tidak tersedia 404 → 503, sibuk 429/529 → 429, terlalu besar
  413, waktu habis 504, koneksi 502; 400 dipilah menurut pesannya: menyebut workspace (kunci pribadi dari Console baru, bukan
  kunci workspace; terjadi 7 Nov 2026) → 503 "Kunci API Claude harus milik sebuah workspace…", menyebut API key → 503,
  menyebut image → 400 "Foto ini tidak dapat diproses. Ambil ulang fotonya…", lainnya → 502 tanpa meminta foto ulang (hanya
  masalah foto yang meminta foto ulang); pesan pemilik menunjuk ke platform.claude.com. `stop_reason` refusal → 422,
  max_tokens → 502. Setiap balasan Claude (terbaca, ditolak, terpotong, atau hasil tak terpakai) dicatat
  biayanya ke tabel `scan_usage` dan ke log fungsi (`scan-nota usage`; lihat 7.17). Dideploy dengan **`verify_jwt = false`**: proyek memakai
  kunci `sb_publishable_`, dan pemeriksaan JWT bawaan Edge Functions hanya mengenal kunci lama (dokumen Supabase); fungsi
  memeriksa sesi sendiri. Kunci publik dibaca dari `SUPABASE_PUBLISHABLE_KEYS.default`, lalu `SUPABASE_ANON_KEY`, lalu header
  `apikey`. Tidak menulis pengeluaran apa pun ke database; hanya baris biaya `scan_usage` (7.17), dengan kunci rahasia proyek.
- **Aplikasi** (`ScanNotaModal`, `scanNota.ts`): tombol **Scan nota** di Pengeluaran (header dan saat kosong), di form
  **Catat pengeluaran** (kotak di atas: menutup form, membuka scan), dan `/pengeluaran?scan=1`. Foto (kamera atau galeri)
  diperkecil ke JPEG ≤ 2000 px (cukup untuk tulisan tangan, biaya per scan terduga), dikirim, lalu **diperiksa sebelum
  disimpan**: ringkasan "N baris terbaca · jumlah Rp X" dan **cek total**: jumlah semua baris (dicentang atau tidak)
  dibandingkan total di kertas ("Sama dengan total di kertas" atau "selisih Rp X: periksa angka yang ditandai"), **hanya
  untuk daftar tulisan tangan** (`totalToCheck`; total nota toko adalah angka baris itu sendiri, jadi ditulis "Cocokkan
  jumlahnya dengan total di nota."); "Dicentang: N baris · Rp X"; catatan pembaca; pilihan **Kos** untuk semua baris (bawaan: filter kos, atau satu-satunya kos; "Semua kos" → wajib dipilih;
  "Bersama" boleh); per baris: centang simpan, tanggal, keterangan, jumlah, kategori, label "Periksa: tulisan kurang jelas",
  "Mungkin sudah tercatat", "Bulan diperkirakan", dan teks yang terbaca di foto. Baris tidak jelas atau tidak lengkap terbuka
  otomatis. **Tanggal**: tahun yang tidak tertulis = tahun terbaru (tahun depan, ini, atau lalu) yang tidak lebih dari 7 hari ke
  depan (Oktober dibaca 7 Nov 2026 → 2026; Desember dibaca Januari → tahun lalu; 2 Januari dibaca 28 Desember → tahun
  depan); baris tanpa bulan memakai **satu bulan untuk seluruh scan** (`monthForUndatedLines`: bulan yang paling sering ditulis
  baris lain; tanpa bulan sama sekali: bulan lalu bila ada hari yang belum lewat bulan ini, selain itu bulan ini), dengan
  petunjuk "Bulan tidak tertulis: diisi Oktober 2026. Periksa."; tanggal yang tidak ada → kosong (wajib diisi).
  **Duplikat**: daftar pengeluaran dibaca ulang dari server setelah scan; baris dengan tanggal dan jumlah sama dengan
  pengeluaran yang sudah ada ditampilkan tetapi tidak dicentang (scan halaman yang sama dua kali tidak menggandakan biaya);
  satu pengeluaran tercatat hanya menjawab satu baris, dan pengembalian ke penyewa tidak pernah dianggap sama; daftar gagal
  dibaca → semua baris dicentang dengan catatan "Daftar pengeluaran belum termuat: periksa sendiri…". **Foto ulang** dari
  layar periksa: hasil sebelumnya tetap ada ("Kembali ke hasil sebelumnya") sampai foto baru selesai dibaca. **Simpan N pengeluaran**:
  baris dicentang wajib bertanggal, berjumlah > 0, berketerangan (merah + dibuka bila tidak); `saveScannedExpenses`
  mengunggah foto sekali ("Simpan foto ini sebagai bukti di setiap baris", bawaan aktif) dan menulis semua baris dalam satu
  `insertMany` dengan `receipt_path` yang sama (hapus satu baris kemudian tidak menghapus foto selama baris lain memakainya);
  unggah gagal → baris tetap tersimpan tanpa foto + peringatan; insert ditolak → foto dihapus lagi. Semua anggota (staf
  juga) boleh; riwayat perubahan mencatat setiap baris. Halaman pindah ke bulan baris yang disimpan.
- **Pesan galat di aplikasi** (`toScanError`): hanya balasan fungsi sendiri (`{ error, message }`) ditampilkan apa adanya;
  404 dari gateway → "Scan nota belum tersedia di server"; galat gateway lain (bahasa Inggris) → pesan umum Indonesia.
- **Deploy**: README langkah 2.5 (`--no-verify-jwt`), sebelum perubahan aplikasi di-push ke `master`.
- **Mode Demo**: tidak ada server: setelah memilih foto, layar periksa menampilkan **contoh rekaan** (`DEMO_SCAN_RESULT`,
  bukan data pemilik) dengan keterangan jelas, supaya alurnya bisa dicoba; foto tidak dikirim.
- **Biaya & privasi**: berbayar per scan di akun API Anthropic pemilik (perkiraan US$0,05–0,15 per foto; harga Opus 5.5
  $4 / $20 per juta token masuk/keluar; biaya tiap scan terlihat di aplikasi, 7.17). Kredit API menjadi batas belanja: kredit bulanan paket Claude Max (US$100, organisasi
  Console ditautkan di claude.ai → Settings → Billing), atau kredit prabayar tanpa isi ulang otomatis; habis → permintaan
  ditolak, tidak ditagih. Kunci harus kunci **workspace** (kunci pribadi ditolak Anthropic dengan 400). Foto catatan
  pengeluaran dikirim ke Anthropic untuk dibaca.
- **Uji**: `supabase/functions/scan-nota/scan.test.ts` (skema: semua objek tertutup dan semua properti wajib, tanpa batasan
  angka, tanpa kategori pengembalian; parse: daftar, nota, tanggal di luar kalender, kategori tak dikenal, total 0,
  `unreadable`, angka berupa teks/pecahan/negatif ditolak; galat: kredit habis dua bentuk, kunci pribadi tanpa workspace,
  hanya 400 tentang gambar meminta foto ulang), `scanNota.test.ts` (tanggal: tahun, Desember di Januari, 7 hari ke
  depan, tanpa bulan, tanggal tidak ada; baris, duplikat, cek total, draf; pemanggilan fungsi, pesan galat fungsi, belum
  dideploy, tanpa koneksi, hasil rusak), `saveExpense.test.ts` (`saveScannedExpenses`: satu unggahan + satu insert, unggah
  gagal, insert ditolak tanpa foto tertinggal, tanpa foto), `e2e/scan-nota.spec.ts` (juga dengan gerak; HP 360 px, Mode Demo:
  8 baris, cek total, salah baca → selisih, kos wajib, simpan 7, pindah ke Oktober, scan ulang → 7 "Mungkin sudah tercatat";
  dari form Catat; tanggal kosong ditolak). Fungsi diperiksa dengan `deno check`.

### 7.17 Kredit Claude (biaya tiap scan dan sisa kredit)
- **Permintaan pemilik** (7 Nov 2026): melihat langsung di Woombad berapa biaya tiap Scan nota dan saldo/batas kredit
  dalam US$. Anthropic **tidak menyediakan saldo kredit lewat API**, dan Admin API tidak tersedia untuk akun individu
  (organisasi Console pemilik), jadi **biaya tiap scan tepat** (token × harga) tetapi **sisa kredit adalah perkiraan**:
  kredit bulanan dikurangi biaya scan yang tercatat sejak kredit diperbarui, dengan tautan ke saldo pasti di
  `platform.claude.com/settings/billing`.
- **Biaya per scan** (`scanCost`, `scan.ts`, diuji): `usage.iterations` bila ada (fallback server: setiap percobaan dengan
  harga modelnya sendiri; top-level `usage` hanya percobaan terakhir, tidak pernah dijumlahkan dengan iterations), selain
  itu top-level `usage`. Harga per juta token (`SCAN_PRICES`, dicek 7 Nov 2026): Opus 5.5 $4 masuk / $20 keluar (tulis cache
  5 m $5, 1 j $8, baca $0,20); Opus 5 dan Opus 4.8 $5 / $25 (cache $6,25 / $10 / $0,50). Model di luar tabel dihargai paling
  mahal (`priced: false`). Penolakan sebelum keluaran apa pun hanya ditagih untuk kategori `bio`, `frontier_llm`,
  `reasoning_extraction`; yang sudah mengeluarkan teks selalu ditagih; kategori tak diketahui dianggap ditagih. Dibulatkan ke
  6 desimal (mikro-US$). Token keluar termasuk thinking.
- **Tabel `scan_usage`**: satu baris per balasan Claude (penolakan yang tidak ditagih tercatat US$0): `org_id` (cascade), `user_id` (pengguna yang scan; null
  bila akunnya dihapus), `created_at`, `model` (model yang menjawab), `input_tokens`, `output_tokens` (dijumlah semua
  percobaan yang ditagih), `cost_usd numeric(12,6)`, `outcome` (`ok` / `refused` / `max_tokens` / `invalid`), `kind` dan
  `lines` (hanya untuk `ok`, CHECK), `attempts jsonb` (rincian per percobaan). Indeks `(org_id, created_at desc)`.
  **RLS**: hanya pemilik/admin yang boleh SELECT (`is_org_admin`); tidak ada policy insert/update/delete, `authenticated`
  hanya punya SELECT, jadi anggota tidak bisa memalsukan atau menyembunyikan biaya. Fungsi menulis dengan kunci rahasia
  (`SUPABASE_SECRET_KEYS.default`, klien terpisah tanpa token pengguna) yang hanya punya SELECT + INSERT (`revoke all`
  dulu: default privilege proyek memberi `service_role` semua hak). Tidak masuk `audit_log` (tabelnya sendiri catatan
  tambah-saja). Ikut `export_backup` dan cadangan JSON online (opsional seperti `audit_log`); tidak ikut impor Mode Demo,
  Pulihkan di Riwayat perubahan, maupun Pulihkan dari JSON di Mode Demo (`backupToLocalDb` mengosongkannya: biaya nyata
  dari cadangan online tidak boleh tampil sebagai contoh).
- **Fungsi** (`index.ts`): setelah balasan apa pun dari Claude, sebelum setiap `return`: log `scan-nota usage` (outcome,
  model, token, `cost_usd`, `fell_back`, jenis, baris; tanpa foto atau isi) dan `EdgeRuntime.waitUntil` insert `scan_usage`
  (batas 5 dtk; gagal hanya dicatat di log, scan tetap berhasil). Balasan sukses menambah `cost: { cost_usd, fell_back }`.
  Waktu habis atau galat jaringan tidak menghasilkan baris (tidak ada `usage`), walau Anthropic mungkin tetap menagih.
- **Pengaturan** (kolom di `organizations`, bawaan untuk Claude Max): `claude_credit_monthly_usd numeric(10,2)` ≥ 0 (bawaan
  100) dan `claude_credit_renewal_day smallint` 1–31 (bawaan 1; 29–31 = hari terakhir bulan yang lebih pendek). Hanya
  pemilik/admin yang bisa mengubah (policy `org_update` yang sudah ada); setiap perubahan tercatat di Riwayat perubahan
  ("Kredit Claude per bulan: US$100,00 → US$5,00"). Perkiraan menganggap kredit diperbarui tiap bulan; **0 = hanya kredit
  prabayar** (tidak diperbarui): kartu menampilkan "Biaya scan siklus ini" tanpa sisa, batang, atau peringatan habis, dan
  menunjuk ke Console untuk saldonya.
- **Perkiraan** (`src/domain/scanCredit.ts`, diuji): siklus = tanggal pembaruan terakhir ≤ hari ini (tanggal lokal) s/d
  sebelum pembaruan berikutnya; scan masuk siklus menurut tanggal lokalnya; dijumlah dalam mikro-US$ (bulat). Sisa = kredit −
  biaya siklus ini (bisa negatif), rata-rata per scan, "cukup untuk sekitar N scan lagi", dan siklus sebelumnya.
- **Tampilan** (pemilik/admin saja, seperti Laporan dan Riwayat; staf tidak melihatnya):
  - Layar periksa Scan nota: "Biaya scan ini: US$0,092" di kotak ringkasan (Mode Demo: "(contoh)"; fallback: "· termasuk
    model cadangan"). Disembunyikan bila fungsi lama tidak mengirim biaya.
  - **Pengaturan → Kredit Claude** (kartu setelah Anggota): "Sisa kredit (perkiraan)" (hijau; kuning < 10 %; merah ≤ 0 +
    peringatan "Perkiraan kredit habis…"), batang sisa, "dari US$100,00 · diperbarui tiap tgl N (berikutnya …)", "Sejak …: N
    scan · US$X · rata-rata …", siklus sebelumnya, tombol **Lihat saldo pasti di Claude Console** (tab baru), penjelasan bahwa
    angkanya perkiraan, form **Pengaturan kredit** (Kredit per bulan US$ 0–9999, Tanggal pembaruan 1–31, Simpan; hanya kolom yang berubah yang dikirim), dan
    **Scan terakhir** (dua siklus; jumlah baris + jenis atau Ditolak/Terlalu panjang/Hasil tidak terpakai, badge Model
    cadangan, biaya, siapa, kapan, model; 20 per halaman). Tabel/kolom belum ada di server → pesan "database server belum
    diperbarui" (PGRST205/PGRST204). Biaya belum termuat (memuat, atau gagal dimuat: offline, sesi habis) → angka "…"/"–" abu-abu
    tanpa batang, tanpa "Belum ada scan", dengan pesan merah; tidak pernah menampilkan seluruh kredit sebagai sisa.
- **Mode Demo**: tidak ada server dan tidak ada kredit terpakai; setiap scan contoh mencatat baris contoh US$0,08 (2.500
  token masuk, 3.500 keluar) di data demo supaya alurnya bisa dicoba, dengan keterangan kuning di kartu.
- **Uji**: `scan.test.ts` (biaya: satu percobaan, model bertanggal, fallback dijumlah per percobaan tanpa top-level, penolakan
  gratis/ditagih per kategori, keluaran parsial, model tak dikenal, cache; baris `scan_usage`; `parseScanCostReply`),
  `scanCredit.test.ts` (siklus: tgl 1, pertengahan bulan, tahun baru, 29–31; mikro-US$; ringkasan, bawaan, hari pembaruan,
  minus, penjumlahan tepat), `scanNota.test.ts` (balasan dengan/ tanpa biaya), `supabase/tests/31-biaya-scan.sql` (70
  pemeriksaan: struktur, hak kunci rahasia tambah-saja, anggota tidak bisa menulis, hanya pemilik/admin membaca, pengaturan
  hanya pemilik/admin + CHECK, riwayat, akun dihapus, `export_backup`), `e2e/scan-nota.spec.ts` (biaya di layar periksa, kartu
  Kredit Claude: sisa, siklus, daftar, tautan Console, ubah kredit & tanggal, tetap setelah muat ulang; staf tidak melihat
  biaya maupun kartu).

### 7.18 Ringkasan WhatsApp dari papan kamar
- **Permintaan pemilik** (7 Nov 2026): tombol di Papan kamar yang membuka WhatsApp (Business) dengan ringkasan kamar, untuk
  dikirim ke istri atau grup WhatsApp data kos (staf), mis. "kamar 5d (pak beni) telat 2 hari (bulanan)", "kamar 3a (mulan)
  habis sewa hari ini (harian)".
- **Isi** (`boardSummaryText`, `src/features/quick/boardSummary.ts`, murni, dari ubin `buildBoard` yang sama dengan warna papan,
  mengikuti filter kos): judul `*<kos>* · <hari>, d MMM yyyy` (nama organisasi bila lebih dari satu kos tampil; blok per kos
  `_<kos>_`, kos tanpa berita dilewati), lalu bagian:
  - **Telat bayar**: ubin merah, paling lama telat dulu: "Kamar 5D (Pak Beni) telat 2 hari (bulanan)"; rencana keluar hari ini
    ditambahkan "· rencana keluar hari ini".
  - **Hari ini**: jatuh tempo hari ini ("habis sewa" untuk harian, "jatuh tempo" untuk mingguan/bulanan), rencana keluar hari
    ini (menggantikan baris jatuh tempo), penyewa yang mulai hari ini ("check-in hari ini"; sewa yang mulai hari ini adalah
    ubin terisi sejak hari pertama, bukan "Dipesan"; bila pembayaran pertamanya masih terbuka ditambah "· belum lunas", bukan
    "habis sewa"; "lunas" karena ringkasan tagihan hanya tahu sisa yang terutang, dan staf mungkin sudah menerima DP).
  - Checkout yang dicatat lebih awal (status `ended`, `checkout_date` masih di depan): tidak pernah "telat"/"jatuh tempo";
    "keluar hari ini" (Hari ini) atau "keluar 10 Nov" (Segera, ≤ 7 hari).
  - Jatuh tempo **sebelum** rencana keluar (keduanya ≤ 7 hari): uangnya yang jadi judul, rencananya ikut: "jatuh tempo 2 hari
    lagi (bulanan) · rencana keluar 12 Nov" (ubin tetap oranye karena itu). Rencana keluar ≤ 7 hari dilaporkan apa pun warna
    ubin, juga di kamar perbaikan.
  - **Tidak dilaporkan, disengaja**: pergantian penyewa di hari yang sama (rencana keluar lama = mulai sewa baru; papan hanya
    memegang satu sewa per kamar, jadi hanya satu yang tampil) dan rencana keluar yang sudah lewat tanpa checkout (sudah
    merah di lembar kamar).
  - **Segera**: ubin oranye (1–7 hari), paling dekat dulu: "besok" / "N hari lagi"; rencana keluar dalam 7 hari ("rencana keluar
    24 Nov") dilaporkan apa pun warna ubinnya (juga ubin biru "Keluar 24 Nov"), diurutkan menurut hari keluarnya.
  - Kamar **perbaikan** yang masih ada penyewanya dilaporkan seperti kamar terisi (telat tetap telat), ditandai "· perbaikan".
  - Nama kamar "Kamar 12" tidak menjadi "Kamar Kamar 12"; nama penyewa seperti diketik; jenis sewa dalam kurung. Ada yang perlu
    ditangani: pesan ditutup "Mohon ditindaklanjuti." (permintaan pemilik). Tanpa berita: "Semua kamar aman hari ini ✅" saja.
- **Tampilan**: tombol **Ringkasan WA** (hijau, ikon kirim) di kepala kartu Papan kamar, untuk semua anggota (staf juga bisa
  melapor). Pesan dibuat saat tombol ditekan, dengan tanggal saat itu (papan yang dibiarkan terbuka lewat tengah malam tidak
  mengirim tanggal kemarin). Lembar **Kirim ringkasan ke WhatsApp**: kotak pesan yang bisa diubah, **Buka WhatsApp**
  (`https://api.whatsapp.com/send?text=…` tanpa nomor: WhatsApp atau WhatsApp Business menanyakan kontak/grup; bukan `wa.me`,
  yang pengalihannya mengubah emoji ✅ menjadi "�"; nonaktif bila pesan kosong, tetap `role="link"` agar pembaca layar
  mendengar nonaktif), **Bagikan…** (Web Share, hanya bila didukung; iPhone dengan WhatsApp dan WhatsApp Business terpasang
  selalu membuka satu aplikasi tetap, jadi petunjuknya menyarankan Bagikan… untuk memilih Business), **Salin** (`copyText`;
  gagal → teks ditandai dengan petunjuk). Gagalnya penyegaran data di latar belakang tidak lagi membongkar papan (dan lembar
  yang sedang diedit) selama data lama masih ada (`useBoardData`, `useDashboardData`: galat fatal hanya tanpa data).
- **Uji**: `boardSummary.test.ts` (contoh pemilik, hari ini dan segera berurutan, telat + keluar hari ini, beberapa kos, tanpa
  berita, nama kamar, tautan), `e2e/ringkasan-wa.spec.ts` (HP 360 px, Mode Demo 15 Okt: judul, blok kos, 102 habis sewa hari ini,
  satu baris per ubin merah, tautan api.whatsapp.com = isi kotak, ubah pesan, kosong → nonaktif (juga sebagai link); satu kos →
  judul kos tanpa blok).

### 7.19 Scan KTP lewat Claude (pilihan pembaca) dan Scan KTP di check-in cepat
- **Permintaan pemilik** (8 Nov 2026): Scan KTP memakai Claude, bukan tesseract, atau setidaknya bisa memilih; dan Scan KTP
  tersedia di check-in. Latar: pada 24 kartu uji sintetis Claude membaca 100 % kartu benar, tesseract di browser ±79 %
  (lihat riset 7 Nov 2026); tesseract tetap ada untuk yang tidak mau mengirim foto keluar HP dan untuk offline.
- **Edge Function `scan-ktp`** (`supabase/functions/scan-ktp/`, `index.ts` + `ktp.ts`; `verify_jwt = false`, bentuk yang sama
  dengan `scan-nota`: sesi + keanggotaan diperiksa sendiri, `ANTHROPIC_API_KEY`, batas foto, pemetaan galat
  `describeScanFailure`, biaya `scanCost`, baris `scan_usage` lewat `usageRow` dari `scan-nota/scan.ts`). Claude Opus 5.5,
  structured outputs `KTP_SCAN_SCHEMA`: `kind` (`ktp` / `passport` / `unknown`), `ktp` (16 kolom e-KTP seperti tercetak,
  huruf besar; NIK 16 digit; `tanggal_lahir` YYYY-MM-DD; `jenis_kelamin` L/P; `gol_darah` null untuk "-"; `rt_rw` NNN/NNN;
  `kota`: "KOTA X" → "X", "KABUPATEN X" → "KAB. X"; tempat/tanggal penerbitan diabaikan), `passport` (7 kolom MRZ: nama
  belakang, nama depan, nomor, kewarganegaraan alpha-3, tgl lahir, L/P, kedaluwarsa), `unclear` (nama kolom yang diragukan)
  dan `notes` (bahasa Indonesia). `parseKtpScanOutput` memeriksa ulang: NIK bukan 16 digit, tanggal tidak ada di kalender,
  jenis kelamin bukan L/P, gol. darah di luar A/B/AB/O → null (tidak pernah menebak); teks dirapikan huruf besar satu spasi.
  Bentuk lain yang tidak ambigu dirapikan, bukan dibuang: tanggal tanpa nol di depan, dengan `/` atau `.`, atau dalam urutan
  kartu (DD-MM-YYYY) → YYYY-MM-DD; RT/RW "003 / 005", "RT 003 RW 005" atau "RT/RW : 003/005" → "003/005" (RW lebih dulu,
  mis. "RW 005 RT 003", ditolak, bukan ditukar); pengisi `<` dari baris MRZ menjadi spasi di nama dan hilang dari
  kewarganegaraan ("ERIKA<<MARIA" → "ERIKA MARIA", "D<<" → "D").
  Balasan 200: `{ result, model, usage, cost }`. Penolakan: 422 "Pastikan isinya KTP atau halaman data paspor".
  Log hanya hitungan (`scan-ktp usage`), tidak pernah isi kartu.
  **Perbaikan 10 Nov 2026**: skema awal memakai 25 kolom nullable (`anyOf` dengan null) dan ditolak API pada scan nyata pertama
  ("too many parameters with union types", batas 16), sehingga setiap scan gagal 502. Skema sekarang tanpa union sama sekali:
  objek `ktp` dan `passport` selalu ada, kolom yang tidak terbaca berupa string kosong; `parseKtpScanOutput` mengubah '' menjadi
  null dan hanya menyimpan objek sesuai `kind`. Uji skema menolak `anyOf`/null.
- **`scan_usage.kind`** diperluas: `ktp` / `passport` / `unknown` (CHECK bernama `scan_usage_kind_check`; pada instalasi
  yang sudah punya tabel, blok `do` di `schema.sql` menjatuhkan CHECK lama dan memasang yang baru; `lines` = jumlah kolom
  terbaca). Kartu **Kredit Claude** menulis "16 data · KTP" dan subjudulnya menyebut Scan KTP.
- **Pengaturan organisasi** `organizations.ktp_scan_engine text not null default 'claude' check in ('claude','tesseract')`
  (hanya pemilik/admin yang boleh mengubah: `org_update`; semua anggota membaca). Kartu **Pengaturan → Scan KTP**
  (`KtpScanCard`, pemilik/admin): dua pilihan radio **Claude (lebih akurat)** / **Di HP saja (gratis)**, tersimpan saat
  dipilih (`repo.raw.update('organizations')` + invalidasi `membership`), masuk riwayat perubahan ("Pembaca Scan KTP:
  Claude → Di HP"). Server lama tanpa kolom: pesan `KTP_SCAN_ENGINE_NOT_DEPLOYED_MESSAGE`; Mode Demo: kolom berdefault
  `claude` (`COLUMN_DEFAULTS`), nilai lain ditolak.
- **Panel scanner** (`DocumentScanner`, dipakai form penyewa, wizard Sewa baru dan check-in cepat): saklar **Pembaca
  dokumen** Claude / Di HP di panel awal, mulai dari default organisasi, bisa diganti per scan oleh siapa pun (biaya ±US$0,03–
  0,06 per foto, tertulis di bawah saklar bersama persetujuan "Foto dikirim ke Anthropic (Claude)"). Offline: selalu Di HP
  dengan catatan (`effectiveEngine`), kecuali contoh Claude di Mode Demo, yang tidak butuh jaringan. Jalur Claude (`recognizeDocumentWithClaude`, `src/features/scanner/claudeScan.ts`):
  foto diskalakan ke JPEG 2000 px (`prepareScanImage`, JPEG yang sama jadi foto dokumen) → fungsi → `interpretClaudeScan`:
  KTP lewat `ktpFieldsToTenant` yang sama dengan pembaca HP (nama Title Case, alamat digabung), paspor langsung ke
  `id_type 'passport'` + nomor + kewarganegaraan + jenis kelamin + tgl lahir (tanpa lencana digit kontrol MRZ: Claude tidak
  memverifikasinya), `unknown` → prefill kosong. Keyakinan = bagian kolom kunci yang terbaca dan tidak diragukan. Hasil
  `DocumentScanResult` membawa `engine`, `unclear` (baris formulir yang diragukan, ditandai "Claude kurang yakin, periksa"),
  `notes` ("Catatan Claude: …") dan `cost` ("Biaya scan ini: US$…", hanya pemilik/admin). Lencana **Dibaca Claude** /
  **Dibaca di HP**; panel "Lihat data yang terbaca" menampilkan kolom apa adanya. Mode Demo: Claude menampilkan kartu contoh
  sintetis (`DEMO_KTP_SCAN_RESULT`, "Budi Santoso", NIK 3273012505900002 yang digit 7–12-nya cocok dengan tanggal lahir
  dan jenis kelamin) dengan biaya contoh US$0,03 (3.000 token masuk × $4 + 900 keluar × $20 per juta), tercatat sebagai
  baris `scan_usage` contoh. Galat fungsi ditampilkan apa adanya; fungsi belum di-deploy: "Scan KTP lewat Claude belum
  tersedia di server. Hubungi pemilik, atau pilih \"Di HP\"".
- **Check-in cepat** (`QuickCheckInModal`): tombol **Scan KTP / Paspor** membuka panel scanner (kamera langsung); Terapkan
  mengisi **Nama penyewa** dan menyimpan seluruh hasil scan untuk penyewa baru yang dibuat (`StayBookingInput.tenantPrefill`
  → `applyScanPrefill(EMPTY_TENANT_FORM, …)` lalu `formToTenantPayload`; nama yang diketik tetap menentukan). Mode Online:
  foto dokumen diunggah ke bucket `ktp` untuk penyewa yang baru dibuat (`BookStayResult.createdTenant`), gagal unggah tidak
  membatalkan check-in. NIK hasil scan yang sudah dimiliki penyewa lama memilih penyewa itu ("NIK ini milik penyewa lama …",
  tombol **Bukan dia?** untuk tetap membuat penyewa baru); nomor paspor hasil scan berlaku sama (`tenantByDocument`).
  Selama ada hasil scan, **tidak ada pemilihan otomatis menurut nama** (`resolveScanTenant`): sewa jatuh ke pemilik nomor
  itu, ke penyewa lama bernama sama yang dipilih dengan tangan, atau ke **penyewa baru**; pilihan "Nama ini sudah ada" mulai
  di "Orang lain (penyewa baru)" dengan petunjuknya, juga setelah nama diubah. Penyewa lama bernama sama dengan nomor sejenis
  (NIK, atau nomor paspor) yang lain tidak ditawarkan (`sameNameCandidates`). Tanpa scan, aturannya tetap seperti 7.4. Penyewa
  lama yang dipilih (lewat nomor atau dengan tangan) hanya **dilengkapi**: kolom yang masih kosong di datanya diisi dari scan
  (`scanFillsTenant`: jenis kelamin, tempat/tanggal lahir, alamat, agama, status, pekerjaan; identitas hanya bila belum ada
  NIK maupun nomor dokumen, paspor tanpa kewarganegaraan terbaca mempertahankan yang tercatat; nama dan isi yang sudah ada
  tidak pernah diubah), foto diunggah bila ia belum punya; ringkasan menulis "Dari scan melengkapi NIK, tempat lahir, …".
  Ini juga dijalankan bila sewa sudah tersimpan tetapi langkah berikutnya gagal. Ringkasan penyewa baru menulis "Dokumen KTP
  · NIK … · data penyewa diisi dari scan". **Scan ulang** menambah ke hasil sebelumnya (`mergeScanPrefill`: yang dicentang
  menang, yang tidak dicentang tetap; ganti jenis identitas membuang nomor jenis lama) dan mempertahankan pilihan penyewa
  selama nomornya sama; panel scanner diberi isi scan sebelumnya sehingga peringatan "… akan dihapus" muncul. **Hapus hasil
  scan** (di bawah tombol scan) membuang hasil scan dan fotonya; nama yang diketik dan pilihan penyewa tetap.
- **Uji**: `supabase/functions/scan-ktp/ktp.test.ts` (skema, pembersihan, paspor, bentuk salah), `scanner/claudeScan.test.ts`
  (interpretasi KTP/paspor/unknown, keyakinan, tanda ragu, kartu contoh konsisten), `scanner/engine.test.ts`,
  `DocumentScanner.test.tsx` (saklar, jalur Claude, offline, Mode Demo, staf tanpa biaya, galat), `KtpScanCard.test.tsx`,
  `quickCheckIn.test.ts` (prefill ke penyewa baru, paspor, penyewa lama tak diubah), `supabase/tests/31-biaya-scan.sql` blok H
  (jenis baru, CHECK tunggal bernama, pengaturan pembaca: pemilik ya, staf/org lain tidak, nilai lain ditolak, riwayat),
  `e2e/scan-ktp.spec.ts` (HP 360 px, Mode Demo: saklar, review Claude, Terapkan ke form, kartu Pengaturan, kartu Kredit,
  check-in cepat dengan dan tanpa penyewa lama ber-NIK sama).
- **Peluncuran**: deploy `scan-ktp` (`index.ts`, `ktp.ts`, dan `../scan-nota/scan.ts` yang diimpornya) dengan
  `verify_jwt = false`; jalankan ulang `schema.sql` (kolom `ktp_scan_engine`, CHECK `scan_usage_kind_check` yang baru:
  langkah ini berisi `drop constraint`, jadi dijalankan pemilik di SQL Editor, bukan lewat operator). Sebelum CHECK diperluas,
  Scan KTP tetap jalan, hanya biayanya ditolak database dan tinggal di log fungsi.

### 7.20 Kamar yang dipesan tetap bisa disewakan sampai tamunya datang
- **Permintaan pemilik** (10 Nov 2026): "kamar yang dipesan jauh hari seharusnya masih bisa disewakan untuk orang lain", contoh:
  kamar 10A dipesan tanggal 15, saat ini kosong, harus tetap bisa dipesan/di-check-in dari papan.
- **Penyebab**: `roomAvailability` (Check-in cepat, Sewa baru) menganggap kamar dengan sewa aktif yang mulai di masa depan
  "Dipesan" untuk tanggal mana pun sebelum mulainya, walau masa tinggal baru selesai sebelum tamu pemesan datang. Perencana
  Rencana (7.7, `stayConflict`/`roomHolds`) dan trigger database `leases_overlap_guard` sudah menghitung per malam dan tidak berubah.
- **Aturan baru** (`roomAvailability(…, fixedEndToday)`, `src/features/leases/leaseUtils.ts`): untuk masa tinggal baru yang
  malam terakhirnya diketahui, pesanan yang mulai **sesudah** malam terakhir itu **dan sesudah hari ini** tidak menghalangi:
  kamar disewakan sampai tamu pemesan datang (check-out di hari tamu itu check-in, sama seperti trigger database). Sewa yang
  sudah mulai per hari ini (penyewanya sudah tinggal di kamar) tetap menghalangi, juga untuk masa tinggal yang tanggalnya
  dimundurkan; tanpa tanggal check-in yang sah (dikosongkan) aturan lama berlaku. Masa tinggal yang mengambil malam
  pertama pesanan tetap "Dipesan", dengan alasan bertanggal: "Kamar 10A dipesan mulai 15 Nov 2026: check-out paling lambat
  15 Nov 2026. Kurangi lamanya, atau pilih kamar lain." Sewa aktif lain yang belum di-check-out tetap memegang kamar (celah di
  antara dua pesanan baru terbuka setelah tamu pertama dicatat check-out). **Pindah kamar** (2b.9, `LifecycleModals`,
  `useLeaseActions.moveRoom`) awalnya tetap memakai aturan lama (`fixedEnd` mati, dengan alasan penyewa yang pindah biasanya
  terus memperpanjang); pemilik memintanya diubah, lihat **7.32**.
- `nextReservation(leases, roomId, date)` (`src/domain/occupancy.ts`): sewa yang memegang malam berikutnya kamar itu sesudah
  tanggal: dari sewa yang mulai sesudah tanggal itu dan memegang minimal satu malam (pesanan aktif, atau pesanan yang sudah
  di-check-out lebih dulu tetapi masih memegang malam sampai checkout-nya, seperti trigger menghitungnya), yang mulai paling
  awal. Dipakai dengan tanggal = yang lebih akhir dari tanggal check-in dan hari ini, jadi penyewa yang sudah tinggal bukan
  "pesanan".
- **Papan kamar**: ubin ungu menulis "Dipesan 15 Nov" (`BoardTile.bookedFrom`; label pembaca layar "Dipesan mulai 15 Nov, kosong
  sampai itu"); lembar kamarnya menulis "Kosong sampai 15 Nov: bisa disewakan maks 5 malam (check-out paling lambat 15 Nov)."
  (`freeUntil` = malam berikutnya yang dipegang siapa pun, `nextReservation`, biasanya hari tamu pemesan datang; `freeNights` =
  hari dari hari ini sampai itu) dan tombol **Check-in cepat (sebelum pesanan)**, di samping
  **Pesan tanggal lain**. Pesanan yang mulai hari ini tetap ubin terisi (7.18), jadi tombolnya hanya ada selama minimal satu
  malam masih bebas.
- **Check-in cepat**: di bawah jumlah malam dan tanggal tertulis "Kamar ini dipesan mulai 15 Nov 2026: check-out paling lambat
  15 Nov (maks 5 malam)." selama masa tinggalnya muat; yang tidak muat ditolak dengan alasan bertanggal di atas.
- **Sewa baru**: kartu kamar menulis "Dipesan mulai 15 Nov" di bawah status (Kosong bila masa tinggal muat, Dipesan bila tidak),
  dan galat kamar memakai alasan bertanggal yang sama.
- **Uji**: `leaseUtils.test.ts` (muat / tidak muat / check-out di hari tamu datang / dua pesanan / pindah kamar tetap lama /
  pesanan batal), `occupancy.test.ts` (`nextReservation`), `quickCheckIn.test.ts` (5 malam boleh, 6 malam ditolak dengan
  tanggal, bulanan), `boardModel.test.ts` (`bookedFrom`, `freeNights`), `e2e/kamar-dipesan.spec.ts` (HP 360 px, Mode Demo 10 Nov:
  kamar dipesan 15 Nov → ubin "Dipesan 15 Nov", lembar "maks 5 malam", 6 malam ditolak, 5 malam tersimpan dengan check-out 15 Nov;
  pesanan besok → "maks 1 malam"; Sewa baru: bulanan Dipesan, harian Kosong, keduanya "Dipesan mulai 11 Nov").

### 7.21 Lembar kamar: penyewa sekarang dan pemesan dibedakan
- **Permintaan pemilik** (10 Nov 2026): saat nomor kamar diketuk, jelas siapa yang memesan dan siapa penyewa saat ini.
- `BoardTile.upcoming` (`buildBoard`): pesanan berikutnya kamar itu (sewa aktif yang mulai sesudah hari ini, `nextReservation`)
  dan penyewanya, di setiap ubin. Lembar kamar: kamar terisi berlabel **Penyewa sekarang** di atas nama; kamar dipesan menulis
  **Sekarang kosong**; kotak ungu **Dipesan oleh** (kamar dipesan) / **Pesanan berikutnya** (kamar terisi) dengan nama pemesan,
  "Mulai 15 Nov 2026 · 15 Nov – 17 Nov 2026 (harian)" dan tautan **Lihat pesanan**. Uji: `e2e/kamar-dipesan.spec.ts`.

### 7.22 Pindah kamar dari papan, juga sambil ganti jenis sewa
- **Permintaan pemilik** (10 Nov 2026): fitur pindah kamar, mis. tamu harian 3 hari di B3 lalu pindah **mingguan** ke A10, atau
  pindah selama masa sewa masih ada dari B3 ke A10.
- **Pindah biasa** (jenis sewa tetap) sudah ada sejak 2b.9 (`MoveRoomModal`, `useLeaseActions.moveRoom`: `room_id` sewa yang sama
  berubah, catatan otomatis, tagihan tidak berubah) tetapi hanya di menu Lainnya halaman sewa. Sekarang lembar kamar terisi di
  **Papan kamar** punya tombol **Pindah kamar** (`/sewa/:id?action=pindah`).
- **Pindah sambil ganti jenis sewa**: sebuah sewa tidak bisa berganti `period_type`, jadi dialog Pindah kamar punya pilihan
  **Jenis sewa di kamar baru** (Harian / Mingguan / Bulanan, jenis sewa sekarang bertanda "(tetap)"). Memilih jenis lain
  menampilkan penjelasan dan tombol **Lanjut: check-out**, lalu dua langkah berurutan memakai dialog yang sudah ada (tidak ada
  logika uang baru): (1) **Checkout penyewa** sewa lama dengan tanggal = tanggal pindah (`CheckoutModal.initialDate`; jaminan dan
  tagihan diselesaikan seperti checkout biasa); (2) setelah berhasil (`onDone`) form **Sewa Baru** terbuka dengan penyewa, kamar
  tujuan, jenis sewa dan tanggal check-in terisi (`/sewa/baru?tenant=&room=&jenis=&mulai=`). Di mode ini kamar tujuan cukup kosong
  pada tanggal pindah (pesanan sesudahnya tidak menghalangi, 7.20); lamanya diperiksa form Sewa Baru. Batal di langkah 1 tidak
  mengubah apa pun; bila langkah 2 ditinggalkan, sewa lama sudah selesai dan sewa baru bisa dibuat kapan saja dari Sewa Baru.
- **Uji**: `e2e/pindah-kamar.spec.ts` (HP 360 px: pindah biasa dari papan; ganti ke mingguan → checkout → Sewa Baru terisi).

### 7.23 Ubin dua warna: terisi dan sudah dipesan berikutnya
- **Permintaan pemilik** (10 Nov 2026, kamar A10: masih ditempati, sudah dipesan mulai 11 Nov): ubin kamar terisi yang punya
  pesanan berikutnya (`BoardTile.upcoming`, bukan ubin "Dipesan") mendapat **garis ungu** di bawah warna ubinnya sendiri; legenda
  menulis "Garis ungu: ada pesanan berikutnya (n)" dan label pembaca layar ", ada pesanan mulai 11 Nov".

### 7.24 Pindah sambil ganti jenis sewa: sisa malam yang sudah dibayar
- **Permintaan pemilik** (10 Nov 2026): tamu bayar 3 malam di 3B, pindah ke 10A sebagai mingguan setelah 2 malam: masih ada 1
  malam terbayar. Pemilik memakai dua cara, tergantung tamunya, jadi dialog **Pindah kamar** menawarkan keduanya.
- `unusedPaidRent(leaseId, invoices, payments, moveDate)` (`src/features/leases/moveCredit.ts`, murni): dari tagihan **lunas**
  (pembayaran sewa ≥ total, total > 0, bukan void) yang malam terakhirnya ≥ tanggal pindah: `nights` = malam sejak tanggal pindah
  s/d `period_end`; `amount` = Σ ⌊dibayar × malam tersisa / malam tagihan itu⌋ (dibulatkan ke bawah, tidak pernah melebihi yang
  dibayar); `paidThrough` = malam terbayar terakhir; `resumeOn` = hari berikutnya. Tagihan belum lunas/sebagian tidak dihitung
  (ditutup aturan checkout sendiri). Contoh: Rp 450.000 untuk 10–12 Nov, pindah 12 Nov → 1 malam, Rp 150.000, s/d 12 Nov, mulai 13 Nov.
- **Dialog** (hanya saat jenis sewa diganti dan ada sisa): kotak "Sisa 1 malam sudah dibayar (Rp 150.000), sampai malam 12 Nov"
  dengan dua tombol (tombol "Lanjut: check-out" tidak tampil):
  - **Pakai dulu: mingguan mulai 13 Nov**: sewa lama dipindah ke kamar tujuan sekarang (`moveRoom`, harga tetap), lalu lembar
    checkout terbuka bertanggal 13 Nov (checkout lebih awal: kamar tetap dipegang sampai hari itu), lalu form Sewa Baru dengan
    tanggal check-in 13 Nov dan harga penuh.
  - **Potong Rp 150.000 dari harga mingguan**: checkout bertanggal hari pindah, lalu Sewa Baru mulai hari itu dengan
    `?potong=150000&malam=1`: tagihan pertama memakai `discount_amount` (catatan "Potongan sisa 1 malam sewa sebelumnya yang sudah
    dibayar"), baris "Potongan sisa 1 malam sewa lama − Rp 150.000" di ringkasan, bisa dihapus; potongan tidak pernah melebihi
    tagihan pertama (sisanya disebut, tidak dibawa). Uang yang sudah diterima di sewa lama tidak diubah: total kas = yang lama +
    tagihan baru setelah potongan.
- Checkout tidak mengembalikan sewa lunas di muka secara otomatis (hanya catatan), jadi potongan tidak terhitung dua kali.
- **Dari review**: nilai sisa hanya dari **sewa** (`base_amount − discount_amount`; add-on, denda dan biaya lain tidak dikembalikan);
  hanya rangkaian malam terbayar yang **tidak terputus** sejak tanggal pindah yang dihitung (celah tagihan belum lunas memutusnya);
  "Pakai dulu" nonaktif dengan alasannya bila pesanan kamar tujuan mulai sebelum sewa lama selesai (aturan pindah biasa, 7.32;
  sebelum 7.32: bila kamar itu dipesan kapan pun sesudahnya); setelah checkout,
  sisa dihitung ulang untuk tanggal checkout yang benar-benar dipakai (bila diubah di lembar checkout), jadi tidak ada malam yang
  dibayar atau dipotong dua kali; lembar checkout menulis langkahnya ("Langkah 2 dari 3 …" / "… jangan dicatat lagi sebagai
  Pengembalian Sewa"); membatalkan checkout setelah "Pakai dulu" memberi tahu apa yang belum; potongan yang melebihi tagihan
  pertama disebut berikut dua jalan keluarnya (tambah periode, atau kembalikan dan catat Pengembalian Sewa).
- **Uji**: `moveCredit.test.ts` (contoh pemilik, pembulatan ke bawah, hanya tagihan lunas, beberapa tagihan), `e2e/pindah-kamar.spec.ts`
  (3 malam Rp 450.000 lalu hari ke-3: kotak sisa; Potong → total = harga minggu − 150.000; Pakai dulu → pindah, checkout 13 Nov,
  Sewa Baru 13 Nov tanpa potongan).

### 7.25 Pesanan yang sudah waktunya masuk, penyewa sebelumnya belum check-out
- **Laporan pemilik** (11 Nov 2026, kamar A10): tamu harian 10 Nov belum dicatat check-out, pesanan mingguan mulai 11 Nov. Dua
  sewa memegang kamar di hari yang sama; papan hanya menampilkan satu, dan garis ungu (7.23) hilang karena pesanan itu tidak
  lagi "mulai setelah hari ini".
- `roomDisplayState`: dari sewa yang memegang kamar hari ini, penghuninya adalah yang **mulai paling awal** (bukan urutan data).
- `buildBoard`: sewa aktif lain di kamar itu yang juga memegang hari ini menjadi `upcoming` dengan `waiting: true` (didahulukan
  dari `nextReservation`). Ubin tetap bergaris ungu; lembar kamar menulis "Tamu berikutnya sudah waktunya masuk", namanya, dan
  "Penyewa sekarang belum dicatat check-out. Catat check-out-nya supaya kamar ini tampil atas nama tamu ini."
- Setelah check-out penyewa sebelumnya dicatat, tamu yang dipesan menjadi penghuni dan garis ungu hilang.

### 7.26 Deposit: di Ubah pembayaran, dan untuk semua jenis sewa di check-in cepat
- **Permintaan pemilik** (11 Nov 2026, sewa mingguan Rp 1.000.000 + deposit Rp 200.000): deposit tidak bisa dicatat dari **Ubah
  pembayaran**, dan check-in cepat tidak punya kolom deposit (kolomnya hanya muncul untuk bulanan/tahunan).
- **Check-in cepat**: "Uang jaminan (deposit)" + "Deposit sudah diterima" tampil untuk harian, mingguan, bulanan dan tahunan.
- **Ubah pembayaran** (pembayaran sewa, sewa aktif, bukan potong jaminan; bukan untuk anggota "Hanya input", 7.38.2): kolom "Deposit diterima (uang jaminan)" (awal 0).
  Saat disimpan, deposit dicatat sebagai pembayaran **terpisah** (`kind='deposit'`, catatan "Uang jaminan") dengan tanggal dan
  metode pembayaran itu; pembayaran sewanya tidak berubah kecuali kolom lain juga diubah. Simpan aktif bila deposit > 0 walau
  kolom lain tidak berubah. Ringkasan: "Sewa Rp X + deposit Rp Y = diterima Rp Z".
- **Catat deposit diterima** (menu Aksi sewa) tampil untuk setiap sewa aktif, juga yang dibuat tanpa deposit.
- `recordDeposit(..., agreedAfter)`: hanya untuk sewa **tanpa deposit disepakati (0)**, `leases.deposit_amount` menjadi total
  deposit diterima (pemilik/admin; `leases_terms_guard`; dibaca dari sewa tersimpan, bukan dari layar). Sewa yang sudah punya
  deposit disepakati tidak diubah (menambah deposit setelah potong jaminan bukan kesepakatan baru). Sewa ditulis lebih dulu,
  baru pembayarannya, supaya gagal di tengah tidak membuat deposit tercatat dua kali saat dicoba lagi. Staf: deposit tetap
  tercatat dan dipegang, yang disepakati tidak berubah. Deposit bukan pendapatan (2a) dan diselesaikan saat check-out.
- "Catat deposit diterima" tidak lagi mengusulkan jumlah bila tidak ada kekurangan (dulu: jumlah yang disepakati).

### 7.27 Ringkasan WA: check-in yang sudah lunas punya blok sendiri
- **Laporan pemilik** (12 Nov 2026, D2 Riana: harian 12–14 Nov, lunas): barisnya "check-in hari ini" berada di bawah judul "Hari
  ini" bersama "jatuh tempo hari ini", sehingga terbaca seolah jatuh tempo hari ini, padahal masih 3 hari lagi.
- Tamu yang check-in hari ini dan **sudah lunas**: blok **Check-in hari ini** di akhir pesan, baris "Kamar D2 (Riana Minsi) ·
  harian · lunas, check-out 15 Nov" (mingguan/bulanan: "jatuh tempo <tgl>"). Yang **belum lunas** tetap di "Hari ini"
  ("check-in hari ini (harian) · belum lunas").
- Blok itu hanya informasi: "Mohon ditindaklanjuti." hanya ditulis bila ada baris di Telat bayar / Hari ini / Segera; pesan yang
  hanya berisi check-in lunas ditutup "Semua kamar aman hari ini ✅".

### 7.28 Tata letak tablet: daftar tagihan, menu aksi, kolom tanggal
- **Laporan pemilik** (15 Nov 2026, iPad): di halaman sewa (potret) baris tagihan terjepit dan menu "⋯"-nya terpotong; di
  dialog Bayar & perpanjang (lanskap) kolom tanggal keluar dari kotaknya dan isi dialog bergeser.
- **Tagihan di halaman sewa**: tabel baru dipakai dari `lg` (1024 px). Di bawah itu (tablet potret: di samping sidebar tersisa
  ± 540 px) dipakai daftar seperti di HP.
- **Menu aksi** (`ActionMenu`): digambar di atas halaman (portal, `position: fixed`) pada tempat tombolnya (`menuPlacement.ts`):
  di bawah tombol, atau di atasnya bila ruang di bawah < 240 px dan di atas lebih lega; tidak keluar layar; tingginya dibatasi
  ruang yang ada. Tidak lagi terpotong oleh tabel/kartu yang bisa digulir. Tertutup oleh ketuk di luar dan Escape; saat halaman digulir menu mengikuti tombolnya.
- **Kolom tanggal/jam di iOS** (`index.css`, hanya iOS WebKit): tanpa tampilan bawaan Safari, sehingga lebar, tinggi dan
  perataannya sama dengan kolom lain. `Field` boleh menyusut di dalam grid (`min-w-0`); isi dialog tidak bisa digulir ke samping.

### 7.29 Tanya AI
- **Permintaan pemilik** (20 Nov 2026): tombol/halaman "Tanya AI" untuk bertanya ke Claude tentang data kos, proyeksi
  pendapatan sewa, dan hal lain.
- **Halaman `/tanya`** (pemilik/admin; staf: "Tidak memiliki akses"): percakapan biasa. Empat pertanyaan contoh, kotak
  pertanyaan (maks 4.000 huruf; jawaban lama yang ikut dikirim maks 80.000), "Percakapan baru". Jawaban teks polos. Percakapan hanya hidup di halaman itu (hilang saat
  dimuat ulang), maks 24 pesan. Pintu masuk: sidebar (layar lebar), tombol **Tanya AI** di Aksi cepat Dashboard, dan di Laporan.
- **Ringkasan data** (`src/features/tanya/snapshot.ts`, murni): dibuat aplikasi dari baris yang sudah dimiliki anggota itu (RLS
  yang menentukan isinya) dengan fungsi yang sama dengan Laporan dan Papan kamar: total bulanan dari bulan pertama yang punya pembayaran, pengeluaran atau data historis yang dihitung (minimal 6, maksimal 60 bulan; `summarizeFinance`), total per tahun (jumlah bulan-bulan itu) dan, bila ada data historis, keterangan bahwa data historis sudah disaring sehingga tidak tumpang tindih dengan pembayaran Woombad,
  hunian hari ini, tiap kamar (penyewa, jenis, dibayar s/d, jatuh tempo, sisa tagihan, deposit dipegang), tunggakan per
  tagihan (`outstandingInvoices`, seperti Piutang di Laporan: termasuk penyewa yang sudah keluar, tanpa sewa batal), pesanan
  mendatang, sewa berakhir 60 hari, baris pembayaran dan pengeluaran 120 hari (maks 400 baris), dan **proyeksi bulan ini**:
  `proyeksi_dasar = pendapatan sudah diterima + tagihan belum lunas yang jatuh tempo ≤ akhir bulan (tunggakan lama ikut;
  tagihan bulan depan tidak) + perpanjangan diharapkan`.
  Perpanjangan (belum ditagih): penyewa yang sedang menempati, tanpa tunggakan; setiap periode (bulan/minggu) yang mulai
  ≤ akhir bulan dan sebelum hari rencana keluar, dihitung sejak jatuh tempo berikutnya (yang sudah lewat ikut dihitung).
  Harian tidak dihitung (didaftar terpisah dengan malam tersisa). Mengikuti filter kos; ganti kos = percakapan baru.
  Ringkasan dibuat sekali per percakapan.
- **Yang tidak ikut dikirim**: NIK/nomor paspor, alamat, nomor HP, e-mail, foto dokumen, catatan penyewa. Nama penyewa ikut.
  Halaman menuliskannya, juga perkiraan biaya dan bahwa jawaban AI bisa keliru.
- **Edge Function `tanya-ai`** (`supabase/functions/tanya-ai`, pola yang sama dengan `scan-nota`/`scan-ktp`): anggota yang masuk,
  peran owner/admin (diperiksa dengan token pemanggil), `verify_jwt = false`, kunci `ANTHROPIC_API_KEY`. Claude
  (`claude-opus-5-5`, effort medium, fallback bawaan) menerima instruksi (`chat.ts`) + ringkasan (blok sistem kedua, di-cache) +
  percakapan. **Tanpa tool dan tanpa akses database**: Claude hanya membaca ringkasan dan tidak bisa mengubah apa pun. Teks
  yang diketik orang di dalam data diperlakukan sebagai data, bukan perintah.
- **Biaya**: tiap jawaban dicatat di `scan_usage` dengan `kind = 'chat'`, `lines` = nomor pertanyaan dalam percakapan; tampil di
  Pengaturan → Kredit Claude ("Tanya AI · pertanyaan ke-n") dan di bawah jawaban. Daftar `kind` di database perlu diperlebar
  (blok `scan_usage_kind_check` di `supabase/schema.sql`, memakai `drop constraint`: dijalankan pemilik); sebelum itu Tanya AI
  tetap jalan, hanya baris biayanya ditolak database dan tinggal di log function.
- **Mode Demo**: tidak ada yang dikirim; jawabannya contoh berlabel yang dibaca dari ringkasan data itu sendiri.

### 7.30 Check-in cepat: kolom No. KTP (NIK)
- **Permintaan pemilik** (22 Nov 2026): NIK tidak wajib, tetapi bisa diisi lewat scan Claude atau diketik manual. Sewa baru dan
  form penyewa sudah punya kolom NIK opsional; check-in cepat belum (scan mengisinya tanpa terlihat).
- **Kolom "No. KTP (NIK)"** di bawah Nama penyewa, selalu tampil: opsional (kosong = penyewa disimpan tanpa NIK). Placeholder
  "16 digit", keyboard angka. Spasi, titik dan tanda hubung diabaikan ("3273-0125-…"). Validasi sama dengan form penyewa
  (`validateTenantForm`): 16 digit, hanya angka; NIK salah menahan simpan ("NIK harus 16 digit (saat ini n digit).") dan kolomnya
  difokuskan. Petunjuk: "Boleh dikosongkan. Ketik manual, atau isi lewat Scan KTP di atas."; saat mengetik "n dari 16 digit.";
  dari scan "Terisi dari scan: cocokkan dengan kartunya."; penyewa lama tanpa nomor "Penyewa lama ini belum punya NIK: isi untuk
  melengkapi datanya."; penyewa lama dengan nomor "Penyewa lama ini tercatat dengan NIK …. Isi hanya bila tamunya orang lain."
- Setelah scan **paspor**, kolom menjadi "Nomor paspor" (huruf besar, aturan nomor paspor form penyewa).
- **Scan**: nomor yang diterapkan di review mengisi kolom; nomor yang dibiarkan tidak dicentang membiarkan isi kolom (kecuali scan
  jenis dokumen lain). Review scan menerima isi kolom sebagai data sekarang: nomor ketikan yang berbeda tidak dicentang otomatis.
  Kolom bisa diubah setelah scan; yang disimpan adalah isi kolom. "Hapus hasil scan" mengosongkan kolom hanya bila isinya nomor yang
  dimasukkan scan (atau nomor paspor); nomor yang diketik (juga yang hanya dikonfirmasi scan) tetap.
- **Sewa baru** (pemilik/admin/staf biasa) memakai pencocokan yang sama: tab "penyewa baru" dengan NIK / nomor milik
  penyewa lama menyimpan sewa atas nama penyewa lama itu, dengan pemberitahuan dan **Bukan dia?**.
- **Pencocokan penyewa** (`stayIdentity`, `resolveScanTenant`; hanya nomor yang valid ikut): nomor (scan atau ketikan) milik penyewa
  lama → sewa atas namanya ("NIK ini milik penyewa lama …", "Bukan dia?"). Tanpa scan dan tanpa nomor: nama yang cocok memilih
  penyewa lama seperti sebelumnya. Tanpa scan dengan NIK ketikan: satu-satunya penyewa bernama sama dipilih otomatis hanya bila ia
  belum punya nomor identitas apa pun (NIK maupun paspor) dan tercatat dengan jenis identitas yang sama (pemegang paspor tidak
  diberi NIK lewat nama saja), lalu NIK itu ditambahkan ke datanya ("Ditambahkan ke data penyewa: NIK";
  petunjuk pilihan: "NIK ini ditambahkan ke data penyewa lama ini. Pilih "Orang lain" bila bukan dia."); penyewa yang dipilih dengan
  tangan tetap dipilih selama nomornya tidak berbeda, dan tidak pernah diganti diam-diam oleh penyewa lain bernama sama (pilihan
  untuk ejaan nama sebelumnya tidak dihitung, seperti tanpa nomor). Petunjuk "…-nya ditambahkan ke datanya" hanya bila penyewa
  bernama sama memang belum punya nomor. Penyewa
  lama yang sudah punya nomor lain: "… tercatat dengan …; NIK yang diketik tidak disimpan.". Dengan scan aturan SPEC 7.19 tetap:
  tidak ada pilihan lewat nama saja; mengetik lalu menghapus isi kolom tidak dianggap memilih. "Orang lain"/"Bukan dia?" diingat
  untuk nomor saat itu dipilih, dan batal hanya bila datang nomor lain milik penyewa lama (spasi tambahan, menghapus lalu mengetik
  ulang digit, atau Hapus hasil scan lalu scan kartu yang sama tidak); toast "sewa dicatat atas namanya" hanya bila sewa memang ke dia.
- Ringkasan: "Dokumen KTP · NIK …" (ditambah "· data penyewa diisi dari scan" bila ada scan). Tidak ada perubahan database.

### 7.31 Biaya tambahan (charge) pada sewa
- **Permintaan pemilik** (28 Nov 2026): "tambahkan biaya tambahan (charge) pada tenant, kadang ada yang late checkout ada tambahan
  biaya". Biaya sekali (late checkout, kerusakan, kebersihan, tamu menginap, …) yang bukan sewa suatu periode.
- **Penyimpanan**: tagihan sendiri dengan `invoices.invoice_type = 'charge'` (kolom baru, default `'rent'` untuk semua tagihan
  lama; `invoices_invoice_type_check`, `invoices_charge_shape_check`): `period_start = period_end = due_date =` tanggal biaya,
  `period_type null`, `quantity 1`, `base_amount 0`, `addons_amount 0`, `extra_amount = total_amount =` jumlah (> 0),
  `discount_amount 0`, `notes =` keterangan, nomor `INV-YYYYMM-NNNN` biasa (urutan bulan tanggal biaya). Dibayar seperti tagihan
  lain: pembayaran `kind 'rent'` pada tagihan itu (CHECK `payments`), metode tunai/transfer/QRIS, atau `deposit` (potong jaminan).
  Trigger status tagihan tidak berubah. Helper: `isChargeInvoice`, `rentInvoices` (`src/domain/billing.ts`).
- **Tidak pernah menjadi cakupan sewa**: semua aturan periode memakai `rentInvoices` saja: `activeInvoicesSorted`,
  `latestCoveredThrough`, `billedPeriodCount`, `chainAnchor`, `nextPeriodBounds`/`nextPeriodStart`, `buildInvoiceDraft`
  (tagihan pertama, add-on sekali), `summarizeLeaseBilling` (dibayar s/d, ditagih s/d, jatuh tempo, status, `outstanding`;
  biaya terbuka di `chargesOutstanding`), linimasa tagihan, sinkron/penyusutan `end_date`, `futureInvoicesAtCheckout` (biaya tidak
  dibatalkan saat check-out dan tidak butuh admin), `planLeaseRedate` (biaya ikut dikirim dengan tanggal tetap), `unusedPaidRent`
  (pindah kamar). Papan kamar, dashboard, daftar sewa dan pengingat WA tetap hanya soal sewa.
- **Dialog "Biaya tambahan"** (semua peran; sewa aktif atau sudah berakhir, bukan batal): Keterangan (pilihan cepat Late checkout,
  Kerusakan, Kebersihan, Tamu menginap, Lainnya; wajib, maks 200 huruf), Jumlah (> 0), Tanggal (default hari ini, tidak sebelum
  mulai sewa), Pembayaran: Tunai / Transfer / QRIS (lunas sekarang), Potong jaminan (hanya bila jaminan dipegang ≥ jumlah),
  atau Bayar nanti. Simpan: tagihan biaya → pembayaran (bila dibayar; tanggal bayar hari ini, catatan "Biaya tambahan") → status
  tagihan. Pembayaran gagal setelah tagihan tersimpan: "Biaya tersimpan, tetapi pembayarannya gagal … bayar dari daftar tagihan".
  Pintu masuk: menu **Lainnya → Biaya tambahan** di halaman sewa, dan tombol **Tambah biaya tambahan** di dialog Checkout (kembali
  ke Checkout setelah disimpan; pembagian jaminan lalu melihat biaya yang belum dibayar sebagai tagihan terbuka).
- **Tampilan**: baris tagihan biaya "Biaya tambahan · <keterangan>" dengan tanggalnya (tanpa "n malam"); bayar dari baris itu
  seperti tagihan lain. Kartu Sisa tagihan = sewa + biaya terbuka ("termasuk biaya tambahan Rp X"). Pembayaran pada biaya diberi
  label "Biaya tambahan". Kirim tagihan (gambar/WA): "Biaya tambahan: <keterangan>", tanpa periode.
- **Laporan**: pembayaran biaya masuk **Pendapatan lain** (bukan Sewa); piutang memuat biaya yang belum dibayar; ekspor menandai
  jenisnya. **Tanya AI**: tunggakan per tagihan berjenis `sewa` / `biaya tambahan` (dengan keterangan), pembayaran biaya berjenis
  `biaya tambahan`, kamar menyebut biaya tambahan yang belum dibayar.
- **Ubah** (pemilik/admin): dialog "Ubah biaya tambahan" berisi Keterangan, Jumlah dan Diskon dengan Tanggal yang tetap; tanpa
  Harga sewa/Listrik/Denda. Total harus di atas Rp 0 (diskon sampai habis ditolak: batalkan tagihannya) dan tidak di bawah yang
  sudah dibayar. Ubah pembayaran pada biaya diberi label "Biaya tambahan" dan tidak menawarkan "Deposit diterima". Pelanggaran
  bentuk biaya dari database (`invoices_charge_shape_check`) tampil sebagai "Biaya tambahan harus lebih dari Rp 0 dan tanpa harga
  sewa; batalkan tagihannya bila tidak jadi ditagih."; Mode Demo memeriksa hal yang sama. Pengingat WA dari Laporan → Piutang
  untuk biaya: "Tagihan kamar X untuk Biaya tambahan: <keterangan> · <tanggal> sebesar …", tanpa periode. Ubah tanggal mulai:
  toast menghitung tagihan yang benar-benar bergeser (biaya tidak). Impor cadangan: tagihan sewa tidak mengirim `invoice_type`.
- **Batalkan sewa**: biaya yang belum dibayar ikut dibatalkan seperti tagihan lain (aturan 2b.4 tidak berubah). Catatan penutup yang
  ditulis aplikasi di bawah keterangan biaya yang sudah dibayar sebagian ("Sisa dianggap hangus (…)" / "DP dikembalikan (…)")
  tetap internal: keterangan = baris pertama `notes` (`chargeNote`), jadi gambar tagihan, teks WA dan kolom Keterangan hanya
  memakai baris itu, dan Ubah biaya tambahan menyimpan baris penutup apa adanya.
- **Hak**: anggota mana pun boleh menambah biaya dan membayarnya (RLS insert invoices/payments yang sudah ada); mengubah,
  membatalkan atau menghapusnya tetap hanya pemilik/admin. Database live: kolom ditambah (tanpa DROP) setelah disetujui pemilik;
  sebelum itu menyimpan biaya menampilkan "Biaya tambahan belum bisa disimpan: database server belum diperbarui…".

### 7.32 Pindah kamar ke kamar yang kosong sekarang tetapi dipesan nanti
- **Permintaan pemilik** (28 Nov 2026, tangkapan layar dialog Pindah kamar): David (mingguan di B3, check-out 3 Des) mau pindah
  ke D10. D10 kosong dan baru dipesan mulai 10 Des, tetapi daftar Kamar tujuan menulis "D10 · Dipesan" dan tidak bisa dipilih:
  "seharusnya masih bisa pindah ke 10D karena status 10D kosong".
- **Penyebab**: 7.20 membuka kamar yang dipesan nanti untuk Check-in cepat dan Sewa baru, tetapi Pindah kamar sengaja dibiarkan
  memakai aturan lama (pesanan kapan pun sesudahnya = "Dipesan").
- **Aturan baru** (`moveRoomAvailability(room, leases, lease, tanggalPindah, hariIni)`, `src/features/leases/leaseUtils.ts`,
  dipakai dialog dan pemeriksaan data segar `useLeaseActions.moveRoom`, jadi keduanya tidak bisa berbeda): kamar tujuan harus
  kosong dari tanggal pindah sampai **malam terakhir yang dipegang** sewa itu (`moveStayEnd` = `end_date`; malam sebelum
  **Rencana keluar** (7.8) bila rencana itu lebih akhir, karena `setPlannedCheckout` pun menolak rencana seperti itu di kamar
  yang dipesan sebelumnya; atau tanggal pindah bila keduanya sudah lewat). Pesanan yang mulai **sesudah** malam itu **dan sesudah hari ini** tidak menghalangi
  (aturan 7.20). Pesanan yang mulai pada malam yang masih dipegang sewa ini tetap "Dipesan"; tamu yang mulai hari ini = "Terisi"
  (7.18); kamar perbaikan dan bentrok jadwal tetap ditolak; tanpa tanggal pindah yang sah aturan lama berlaku.
- **Data segar**: `moveRoom` membaca ulang **sewa yang dipindah** (bukan hanya kamar tujuan) tepat sebelum menyimpan, karena
  malam terakhirnya kini menentukan boleh-tidaknya: sewa yang baru diperpanjang dari HP lain dinilai dengan `end_date` terbaru;
  sewa yang sudah check-out, batal atau sudah pindah ke kamar lain ditolak ("Sewa ini baru saja diubah dari perangkat lain
  (check-out, batal atau sudah pindah kamar). Muat ulang, lalu periksa lagi."); sewa yang ternyata **sudah di kamar tujuan**
  (ketukan kedua saat simpan pertama masih berjalan) dianggap selesai tanpa menulis apa pun; catatan pindah ditambahkan pada
  catatan terbaru.
- **Rencana keluar yang menghalangi**: bila sebuah kamar ditolak hanya karena Rencana keluar sewa ini melewati pesanannya
  (`moveBlockedByPlan`), dialog menulis kotak kuning "Sewa ini punya Rencana keluar 20 Des 2026, jadi kamar yang dipesan
  sebelum tanggal itu tidak bisa dipilih. Ubah atau batalkan Rencana keluar dulu bila penyewa memang keluar lebih awal."
  (`data-testid="move-plan-note"`). **"Pakai dulu"** (7.24) tidak menghitung Rencana keluar (`ignorePlan` /
  `moveRoom(…, { checkoutFollows: true })`): sewa lama langsung di-check-out di akhir malam yang sudah dibayar, jadi rencananya
  ikut berakhir.
- **Yang tetap menjaga pesanan**: trigger `leases_overlap_guard` (7.7) menolak perpanjangan/tagihan berikutnya yang mengambil
  malam tamu pemesan ("Kamar sudah terisi atau dipesan pada tanggal itu."). Jadi penyewa yang dipindahkan harus check-out atau
  dipindahkan lagi paling lambat di hari tamu pemesan datang; untuk penyewa bulanan itu berarti tagihan bulan berikutnya ditolak
  bila melewati tanggal itu (pakai Periode khusus sampai tanggal itu, atau pindahkan lagi).
- **Dialog Pindah kamar**: pilihan kamar menulis "D10 (Lt. 1) · Kosong s/d 10 Des" (bisa dipilih) atau "· Dipesan mulai 1 Des"
  (pesanan mulai sebelum sewa ini selesai; `moveRoomOptionLabel`). Pesanan yang disebut (`moveNextBooking`): untuk "Kosong"
  = `nextReservation` sesudah tanggal pindah/hari ini; untuk "Dipesan" = sewa aktif paling awal yang mulai sesudah tanggal
  pindah, yaitu yang benar-benar menolak (pada tanggal pindah mundur bisa berupa tamu yang sudah masuk sejak itu). Setelah kamar seperti itu dipilih (pindah biasa): kotak ungu "Kamar D10 dipesan mulai 10 Des 2026:
  sewa ini bisa di sini sampai check-out paling lambat 10 Des. Perpanjangan atau tagihan yang melewati tanggal itu ditolak."
  (`moveBookingNote`, `data-testid="move-booking-note"`). Petunjuk di bawah daftar: "Hanya kamar kosong yang bisa dipilih. Kamar
  yang dipesan untuk nanti tetap bisa dipakai sampai tamunya datang." Ganti jenis sewa (7.22) sudah memakai aturan 7.20 dan
  kini memakai label yang sama; catatannya diserahkan ke Sewa baru. "Pakai dulu" (7.24) ikut aturan baru; bila tidak bisa,
  alasannya menyebut tanggal pesanan yang menghalangi ("Kamar ini dipesan mulai 14 Nov, sebelum sewa lama selesai, …") atau
  "Kamar ini tidak kosong sampai sewa lama selesai, …" bila penyebabnya bukan pesanan.
- **Papan kamar** sesudah pindah: kamar terisi dengan garis ungu "ada pesanan berikutnya" (7.23), tanpa perubahan kode.
- **Data live**: sewa David dipindahkan ke D10 pada 28 Nov 2026 atas permintaan pemilik (satu baris `leases`: `room_id` dan
  catatan "Pindah dari B3 ke D10 pada 2026-11-28"; harga mingguan kedua kamar sama, tagihan dan pembayaran tidak disentuh).
- **Uji**: `leaseUtils.test.ts` (`moveRoomAvailability`: kasus David/D10, pesanan di malam terakhir, sewa lewat masa tagih,
  tamu mulai hari ini, perbaikan, tanpa tanggal, tanggal pindah mundur, Rencana keluar), `moveRoomBooked.test.tsx` (label, catatan, simpan, ganti jenis sewa),
  `useRencanaActions.test.tsx` (data segar: ditolak / lolos, lalu perpanjangan ke malam pemesan ditolak penjaga; sewa yang
  diperpanjang, di-check-out atau sudah dipindah dari HP lain),
  `e2e/pindah-dipesan.spec.ts` (HP 360 px: dipesan 14 Nov ditolak, dipesan 20 Nov bisa, papan menandai pesanan berikutnya).

### 7.33 Perbaikan hasil audit fitur (29 Nov 2026)
- **Permintaan pemilik**: "recheck fitur app, apakah ada yg perlu diimprove?", lalu "kerjakan semua". Audit: lima pemeriksa
  (alur harian di HP/iPad, uang & laporan, keamanan data, keandalan, fitur yang belum ada), tiap temuan diperiksa ulang, lalu
  dua belas butir di bawah. Yang sengaja TIDAK dikerjakan: Rencana/Daftar tunggu (belum dipakai), rekap kas per petugas (baru
  dua akun), mode tanpa sinyal, status "perlu dibersihkan", pengingat otomatis.

#### 7.33.1 Dashboard di tablet
- iPad potret (820 px; di samping sidebar tersisa ± 580 px): empat kolom angka baru dari `lg` (dulu `md`), Aksi cepat
  membungkus ke baris berikutnya (di samping sapaan baru dari `xl`). Nilai `StatCard` (`src/components/ui/Card.tsx`, dipakai
  semua halaman) menyusut mengikuti lebar kartunya (cqw) dan baru membungkus bila tetap tidak muat: tidak pernah terpotong.
- Uji: `e2e/tablet-layout.spec.ts` (Dashboard 820x1180, 1024x768, 360x780: tanpa gulir samping, tanpa angka terpotong).

#### 7.33.2 Pembayaran sewa tidak tercatat dua kali tanpa sengaja
- **Alasan**: bila sambungan putus sesudah pembayaran tersimpan, dialog bilang gagal dan ketukan kedua mencatatnya lagi; HP
  kedua atau layar lama juga bisa mencatat pembayaran yang sama; "Potong jaminan" hanya diperiksa di dialog.
- `recordRentPayment` (`useLeaseActions.ts`) membaca data segar sebelum menulis apa pun: tagihan masih ada, tidak batal,
  `total_amount` sama, dan jumlah pembayaran sewanya sama dengan yang di layar (`assertInvoiceUnchanged(invoice, payments,
  strict)`); bila tidak: `LEASE_DATA_CHANGED_MESSAGE`, tanpa menulis. Jalur "anggap lunas" tetap membandingkan semua komponen
  tagihan, dan semua pemeriksaan dilakukan sebelum diskonnya ditulis. Potong jaminan: jaminan dipegang dihitung ulang dari
  baris segar (`depositBalance`) dan harus menutup jumlahnya ("Jaminan yang dipegang hanya Rp X.").
- Sesudah baris pembayaran tersimpan, aksi tidak pernah melapor gagal: galat sinkron status diabaikan (trigger database
  menghitung status), tabel selalu dimuat ulang. Bila hanya baris kelebihan (Pemasukan Lain) yang gagal: tetap sukses dengan
  `excessWarning` ("Pembayaran sewa Rp A sudah dicatat, tetapi kelebihan Rp B mungkin gagal dicatat … Periksa dulu di
  Pemasukan Lain; bila belum ada, catat kelebihannya sendiri.").
- Contoh: tagihan Rp 1.500.000, DP Rp 500.000 di layar; HP lain mencatat Rp 300.000; layar lama membayar Rp 500.000: jumlah
  segar 800.000 ≠ 500.000 → ditolak. Uji: `useLeaseActions.test.tsx` ("a rent payment is never recorded twice by accident").

#### 7.33.3 Pengembalian jaminan tidak dicatat dua kali
- Form Pengeluaran, kategori **Pengembalian Uang Jaminan** dengan sewa terpilih: "Jaminan dipegang Rp X (diterima Rp A, sudah
  dikembalikan atau dipotong Rp B)" (`depositHeldForRefund`, `depositRefundSummary`; pengeluaran yang sedang diubah tidak
  ikut dihitung; X tidak pernah di bawah 0). Jumlah di atas X ditolak: "Melebihi jaminan yang dipegang (Rp X). Pengembalian
  saat checkout sudah tercatat otomatis." Diperiksa lagi saat Simpan pada data segar (`depositRefundGuard`; sewa yang tidak
  ditemukan: ditolak).
- Kategori **Pengembalian Sewa**: catatan (tidak memblokir) "Sudah ada pengembalian sewa Rp 300.000 pada 3 Nov 2026."
- Contoh: diterima 500.000, checkout sudah mengembalikan 500.000 → dipegang 0 → pengembalian baru ditolak. Jaminan 1.000.000,
  potong jaminan 200.000 → dipegang 800.000 → 800.000 boleh, 800.001 ditolak. Checkout, batal sewa dan impor tidak lewat
  form ini dan tidak berubah. Uji: `expenseUtils.test.ts`, `e2e/audit-lain.spec.ts`.

#### 7.33.4 Peringatan penyewa kembar
- `findTenantMatches(tenants, { phone, nik, idNumber }, excludeId)` (`tenantUtils.ts`): penyewa lain dengan no. HP sama
  (`normalizePhone`: 0812…, 62812…, +62 812… satu nomor) atau NIK / nomor dokumen sama (tanpa spasi, tanpa beda huruf
  besar). Kosong tidak pernah cocok. Saat Simpan (`TenantFormModal`, baru maupun ubah): kotak kuning "Sudah ada penyewa
  dengan no. HP ini: Budi Santoso." + tautan **Buka penyewa itu**; tombol menjadi **Tetap simpan** (ketukan kedua menyimpan);
  mengubah HP/nomor mengulang. Check-in cepat tidak berubah.
- Hapus penyewa yang punya foto dokumen menambah: "Foto dokumennya ikut terhapus permanen dan tidak bisa dikembalikan."
- Uji: `tenantUtils.test.ts` (`findTenantMatches`), `e2e/audit-lain.spec.ts`.

#### 7.33.5 Halaman sewa: tombol utama dan urutan Lainnya
- Sewa aktif yang masih punya sisa (termasuk biaya tambahan terbuka): **Catat pembayaran** menjadi tombol utama
  (`data-testid="lease-primary-action"`), **Buat tagihan berikutnya** tombol kedua; tanpa sisa seperti semula.
- **Lainnya**, urutan baru: Perpanjang, Bayar & perpanjang, Checkout, Biaya tambahan, Catat deposit diterima, Pindah kamar,
  Rencana keluar, No. kendaraan, Ubah tanggal mulai, Batalkan sewa (syarat dan label tiap butir tidak berubah).
- Tombol Pengingat WA tetap ikon di HP (dengan teks, baris tombol 360 px menjadi tiga baris). Uji: `e2e/audit-sewa.spec.ts`.

#### 7.33.6 Keluar akun minta konfirmasi; tab "Biaya"
- Ikon keluar di header HP dan "Keluar" di sidebar membuka `ConfirmDialog` "Keluar dari akun?" (Keluar / Batal).
- Tab bawah `/pengeluaran` berlabel **Biaya** (dulu "Keluar", sama dengan keluar akun). Uji: `e2e/audit-lain.spec.ts`.

#### 7.33.7 "Belum ditagih (telat)"
- **Alasan**: pemilik menagih saat dibayar, jadi penyewa yang masa bayarnya habis tidak punya tagihan; papan menyebutnya
  "Telat bayar", tetapi Piutang (kartu Dashboard, KPI, tabel, ekspor) hanya menghitung tagihan.
- `unbilledLateRent(leases, invoices, payments, today)` (`src/domain/billing.ts`): sewa aktif yang penyewanya di kamar.
  `dueDate` = malam pertama yang belum ditagih (`coveredThrough` + 1, atau `start_date`; bukan `nextDueDate`, yang pada sewa
  bertagihan terbuka adalah jatuh tempo tagihan itu dan sudah ada di Piutang). Dihitung hanya bila `dueDate` < hari ini
  (seketat tagihan terlambat; jatuh tempo hari ini belum "telat"). `periods` = awal periode (`addPeriods(dueDate, jenis, k)`)
  yang ≤ hari ini dan sebelum Rencana keluar (maks 60; harian = per malam). `amount` = periods × harga sewa (tanpa add-on,
  jadi selalu "±"/perkiraan). Sewa yang juga punya tagihan terbuka tetap dihitung. `expectedRenewals` (Tanya AI) tidak diubah.
- Contoh: bulanan Rp 1.700.000 ditagih s/d 26 Nov, hari ini 29 Nov → jatuh tempo 27 Nov, 1 periode, Rp 1.700.000, telat 2
  hari. Jatuh tempo 27 Okt → 2 periode, Rp 3.400.000. Mingguan Rp 850.000 jatuh tempo 20 Nov → 2 periode. Harian Rp 180.000
  jatuh tempo 27 Nov → 3 malam, Rp 540.000.
- **Tampilan** (angka Piutang berbasis tagihan tidak berubah; ini selalu baris tersendiri, per hari ini): kartu Dashboard
  "Belum ditagih (telat): ± Rp 3.400.000 · 2 kamar" (`unbilled-late`); KPI Laporan (`kpi-unbilled-late`); tabel Piutang:
  baris bertanda "Belum ditagih" dengan tautan sewa dan pengingat WA (`unbilledReminderText`: "Sewa kamar X sejak <tanggal>
  belum dibayar (N bulan), perkiraan ± Rp …, belum termasuk tambahan seperti listrik bila ada."), dua total terpisah; ekspor
  Ringkasan: baris "Belum ditagih (telat), perkiraan".
- Uji: `unbilledLate.test.ts`, `unbilledReminder.test.ts`, `e2e/audit-laporan.spec.ts`.

#### 7.33.8 Riwayat perubahan: filter, lebih dari 100 baris, nama pelaku tersimpan
- Kartu Riwayat perubahan (pemilik/admin, online): **Dari / Sampai** (hari WIB, bawaan 7 hari terakhir; `wibDayBounds`,
  `wibTodayISO`), **Jenis data**, **Orang**, saklar **Tampilkan perubahan otomatis** (baris trigger "Tanpa perubahan isi"
  tersembunyi bawaan). Disaring di server (`auditListOptions`); 100 baris, **Muat lebih banyak** sampai 1000, lalu
  "persempit tanggalnya". **Pulihkan** memeriksa "sudah dipulihkan" dengan query tersendiri di luar filter
  (`restoreCheckOptions`). Mode Demo tidak mencatat riwayat (kartu hanya menjelaskannya).
- **Database** (`supabase/schema.sql`): kolom baru `audit_log.changed_by_email`, diisi trigger `audit_row_change` dari
  `auth.users` saat perubahan terjadi (null untuk operator dan akun tanpa e-mail; pencariannya tidak pernah menggagalkan
  perubahan yang dicatat; tidak bisa ditulis lewat API). Baris lama milik anggota yang masih ada diisi sekali. Jadi nama
  pelaku tetap ada sesudah anggotanya dihapus. `actorLabel` memakai e-mail di baris, lalu daftar anggota, lalu "Mantan
  anggota". Penerapan ke database live: aditif (satu kolom, `create or replace function`, satu `update`), tanpa DROP.
- Uji: `auditFilter.test.ts`, `AuditCard.test.tsx`, `supabase/tests/33-riwayat-email.sql`, `e2e/audit-riwayat.spec.ts`.

#### 7.33.9 Pendapatan sewa per jenis sewa dan per kamar
- Laporan, mengikuti periode dan filter kos (`src/domain/rentReport.ts`, `RentBreakdownCards.tsx`). Pendapatan sewa = persis
  `summarizeFinance().rentRevenue` (pembayaran `kind = 'rent'` menurut `paid_at`, biaya tambahan tidak termasuk,
  pengembalian sewa tidak dikurangkan), jadi total kedua kartu = angka "Sewa" di kartu Pendapatan.
- **Per jenis sewa**: Harian, Mingguan, Bulanan (pendapatan, jumlah bayar, %). Jenis = `period_type` tagihan, atau sewa.
- **Per kamar**: pendapatan, malam terisi, % hunian, rata-rata per malam terisi; urut pendapatan, kamar tanpa pendapatan di
  bawah. Kamar = kamar sewa saat ini ("Sewa yang pindah kamar dihitung di kamar terakhirnya."). Malam terisi = malam dalam
  [awal periode, min(akhir periode, hari ini)] yang ada sewa di kamar (aturan `isLeaseActiveOn`; sewa digabung per interval,
  satu malam tidak dihitung dua kali: `mergedNightCount`). Berbasis kas: pembayaran di muka menaikkan rata-rata periode itu.
- Ekspor lembar Pembayaran: kolom "Jenis sewa". Uji: `rentReport.test.ts` (termasuk pembanding hitung malam per malam dan
  "kedua tabel sama dengan rentRevenue"), `export.test.ts`, `e2e/audit-laporan.spec.ts`.

#### 7.33.10 Checkout: malam yang sudah dibayar tetapi belum terpakai
- `CheckoutModal`, kotak informasi (`checkout-unused`; `checkoutUnused.ts`, memakai `unusedPaidRent`): "Sudah dibayar sampai
  malam 7 Des: 28 malam (Rp 1.400.000) belum terpakai bila check-out 10 Nov. Aplikasi tidak mengembalikannya otomatis: bila
  disepakati dikembalikan, catat sebagai pengeluaran 'Pengembalian Sewa' pada sewa ini." Hanya informasi. Catatan lama
  "Sudah lunas untuk periode sejak hari checkout" kini hanya memuat tagihan yang tidak sudah dihitung kotak itu.
- Contoh: bulanan Rp 1.500.000, tagihan 8 Nov – 7 Des (30 malam) lunas, checkout 10 Nov → 10 Nov – 7 Des = 28 malam,
  floor(1.500.000 × 28 / 30) = Rp 1.400.000. Uji: `checkoutUnused.test.ts`, `checkoutUnusedModal.test.tsx`,
  `e2e/audit-sewa.spec.ts`.

#### 7.33.11 Laporan di HP
- 360 px: semua tab tanpa gulir samping (grid grafik `minmax(0,1fr)`), "Ringkasan per kos" menampilkan Laba tanpa geser
  (Pengeluaran pindah ke bawah nama kos), pemilih periode tidak menempel di HP (menempel dari `md`), `describeDelta` tidak
  menampilkan selisih bila periode pembanding 0. Uji: `reportRange.test.ts`, `e2e/audit-laporan.spec.ts`.

#### 7.33.12 Cadangan foto (ZIP)
- Pengaturan → Data (online, pemilik/admin): **Unduh foto KTP & struk (ZIP)** (`photoBackup.ts`, `PhotoBackupButton.tsx`):
  foto KTP/paspor penyewa, struk pengeluaran dan logo kos, diambil paling banyak 4 sekaligus (batas 60 detik per foto), satu
  ZIP (fflate, tanpa kompresi) berisi `ktp/…`, `struk/…`, `logo/…` dan `daftar.csv`; file yang gagal dilewati dan dihitung
  ("40 foto diunduh, 3 gagal"); tanpa foto: "Belum ada foto untuk diunduh."; di atas ± 300 MB berhenti dengan pesan. Nama
  file `woombad-foto-cadangan-online-YYYY-MM-DD.zip`. Cadangan JSON dan salinan server mingguan tetap hanya baris tabel;
  teks cadangan dan pengingatnya menyebut foto diunduh terpisah. Mode Demo tidak menyimpan foto, jadi tanpa tombol.
- Uji: `photoBackup.test.ts` (membuka ZIP-nya), `PhotoBackupButton.test.tsx`, `e2e/audit-foto.spec.ts`.


### 7.34 Data historis: pemasukan dari aplikasi sebelumnya (13 Des 2026)
- **Permintaan pemilik**: pemasukan yang dulu dicatat di aplikasi lain (KelolaPro) dimasukkan "sebagai data historis,
  sehingga kita bisa mengecek pendapatannya", tanpa baris yang tercatat dua kali. Urutan dari pemilik: disaring dulu,
  pemilik menyatakan datanya benar, baru diimpor.
- **Mengapa tabel sendiri**: di file lama periode sewa saling tumpang dan nama kamar tidak selalu cocok, jadi baris-baris
  itu tidak dapat dijadikan sewa, tagihan dan pembayaran Woombad tanpa mengarang data. Tabel `history_income` menyimpan
  tiap baris apa adanya; kos, kamar dan penghuni lama berupa teks.

#### 7.34.1 Tabel `history_income`
- Kolom: `org_id`; `property_id` (boleh kosong = bukan salah satu kos; kos dihapus → menjadi kosong); `source` (mis.
  `kelolapro`) dan `source_ref` (nomor baris di file asal; unik per organisasi + `source`, jadi impor ulang tidak
  menggandakan); `paid_at`; `period_start`, `period_end` (boleh kosong); `property_label`, `room_label`, `tenant_name`,
  `note` (teks dari file asal); `amount` (bigint, tidak boleh 0, boleh negatif = uang dikembalikan); `status`; `remark`;
  `created_at`, `updated_at`.
- `status`: `counted` = **Dihitung**; `review` = **Perlu dicek** (tetap dihitung, ditandai untuk diputuskan pemilik);
  `excluded` = **Tidak dihitung** (mis. tercatat dua kali, atau sudah ada sebagai pembayaran Woombad). `remark` wajib
  diisi bila status bukan `counted`.
- **Hak**: semua anggota membaca (sama dengan pembayaran, supaya Dashboard staf menunjukkan angka yang sama); hanya
  pemilik/admin mengubah, dan hanya kolom `status` dan `remark` (grant per kolom); tidak ada tambah atau hapus lewat
  aplikasi (impor dikerjakan operator dengan SQL). Riwayat perubahan mencatat perubahan dan penghapusan, bukan
  penambahan (impor ratusan baris tidak membanjiri Riwayat).
- Cadangan: tabel ikut di `export_backup()`, "Unduh cadangan lengkap" dan cadangan Mode Demo; cadangan lama tanpa tabel
  ini tetap dapat dipulihkan (tabel kosong). Impor Mode Demo → online tidak membawa tabel ini.

#### 7.34.2 Angka
- Baris `counted` dan `review` adalah pendapatan pada tanggal `paid_at`: `FinanceSummary.historyRevenue`, dan
  `revenue = rentRevenue + otherRevenue + historyRevenue − rentRefunds`.
- **Masuk** ke: kartu Pendapatan, Laba Bersih dan Margin, pembanding periode, grafik arus kas (Laporan dan Dashboard),
  Ringkasan per kos (baris tanpa kos masuk baris "Bersama"), lembar Ringkasan ekspor, ringkasan untuk Tanya AI.
- **Tidak masuk** ke: `rentRevenue` (kartu per jenis sewa dan per kamar tetap = pembayaran Woombad), pendapatan per
  metode bayar, penagihan, piutang, uang jaminan, jumlah pembayaran.
- Filter satu kos: baris tanpa kos tidak dihitung (seperti pengeluaran Bersama).
- Contoh: bulan Maret, pembayaran Woombad sewa Rp 3.000.000, data historis tiga baris Rp 1.500.000 (`counted`),
  Rp 1.600.000 (`review`), Rp 1.500.000 (`excluded`) → `historyRevenue` = Rp 3.100.000, Pendapatan = Rp 6.100.000.

#### 7.34.3 Tampilan
- **Laporan**: kartu Pendapatan menambah "· Historis Rp …" bila bukan 0; kartu "Dasar pajak" menambah baris "Ditambah
  pemasukan historis (aplikasi sebelumnya): Rp …" bila bukan 0; kartu **Data historis** (hanya bila organisasi punya
  baris historis) menampilkan jumlah yang dihitung dalam periode itu dan tautan **Buka data historis**. Bila tabel gagal
  dimuat, Laporan dan Dashboard tetap tampil dan Laporan memberi peringatan "Data historis tidak dapat dimuat. Angka di
  halaman ini belum termasuk data historis."
- **Halaman** `/laporan/historis` (pemilik/admin; staf melihat "Tidak memiliki akses" seperti Laporan), mengikuti filter kos:
  empat angka (Dihitung, Perlu dicek, Tidak dihitung, Total di sumber, masing-masing dengan jumlah baris); tabel
  **Per bulan** (Bulan, Baris, Dihitung, Tidak dihitung, dengan pilihan tahun dan baris total); **Rincian** dengan
  saringan status, bulan (ketuk baris bulan) dan pencarian (penghuni, kamar, catatan, alasan), 50 baris per halaman,
  urut tanggal. Tiap baris: tanggal, kamar, penghuni, periode, jumlah, status dan alasannya.
- **Ubah status** (pemilik/admin): pilih Dihitung / Perlu dicek / Tidak dihitung dan isi alasan (wajib selain Dihitung).
  Angka halaman ini, Laporan dan Dashboard langsung mengikuti.
- Mode Demo: beberapa baris contoh dua tahun sebelum tahun berjalan (tidak mengubah angka contoh tahun ini dan tahun lalu).
- Uji: `historyIncome.test.ts`, `finance.test.ts`, `supabase/tests/34-data-historis.sql`, `HistoryIncomePage.test.tsx`,
  `e2e/data-historis.spec.ts`.

### 7.35 Bekerja sementara tanpa internet (19 Des 2026)
- **Permintaan pemilik**: aplikasi tetap bisa dipakai saat internet putus, lalu menyinkronkan sendiri saat online
  kembali. Rencana lengkap dan keputusan pemilik ada di `docs/PLAN.md`. Dikerjakan dalam tiga tahap: **tahap 1 =
  melihat data saat offline (7.35.1 sampai 7.35.3)**, **tahap 2 = mencatat hal rutin saat offline lewat antrean tulis
  (7.35.4)**, tahap 3 (pengerasan: foto yang diambil offline, batas umur salinan) menunggu pemakaian tahap 2.
- **Hanya Mode Online.** Mode Demo tidak berubah (datanya memang di perangkat): antrean tidak pernah dibuat atau
  dijalankan, dan tidak ada tampilan baru yang muncul di Mode Demo.

#### 7.35.1 Cermin data di perangkat
- Aplikasi menyimpan salinan data terakhir yang dibaca di IndexedDB (`woombad-offline`, tanpa pustaka baru): per
  tabel, baris menurut id dan waktu sinkron. Sumbernya: setiap `list`/`get` yang berhasil, dan penyegaran penuh.
- **Tabel yang disalin**: semua tabel kecuali `audit_log` dan `scan_usage` (besar, terus bertambah, tidak dibutuhkan
  offline). Dua tabel itu tidak ikut penyegaran penuh, tidak diisi dari `list`/`get`, dan offline tetap gagal dengan
  galat jaringan seperti sebelumnya. Yang disalin: `organizations`, `organization_members`, `invitations`, `properties`,
  `rooms`, `addon_catalog`, `tenants`, `leases`, `lease_addons`, `invoices`, `payments`, `expenses`, `waitlist`,
  `history_income`.
- **Aturan mengisi**: hanya daftar yang satu-satunya saringannya organisasi (atau tanpa saringan), tanpa batas tanggal
  dan tanpa `limit`, yang **mengganti** isi tabel itu dan menandainya "pernah didaftar penuh" (baris organisasi lain
  tidak disentuh); daftar yang disaring hanya **menambah/memperbarui** baris menurut id, tidak pernah membuang dan
  tidak menandai tabel; `get` menyimpan barisnya, atau membuangnya bila server menjawab "tidak ada". Offline, baris
  yang tidak tersimpan dijawab "tidak ada" hanya bila tabelnya pernah didaftar penuh; kalau belum, hasilnya galat
  jaringan yang asli. Tulisan yang berhasil (tambah, ubah, hapus) ikut memperbarui salinan, supaya baris yang dihapus
  tidak muncul lagi.
- **Jawaban yang datang terlambat tidak ditulis**: tiap pengosongan (keluar, ganti pengguna) menaikkan satu penghitung
  generasi, dan tiap tulisan ke salinan (daftar, `get`, penyegaran penuh, keanggotaan) membawa generasi saat
  permintaannya dikirim; bila sudah berubah, jawaban itu dibuang. Penyegaran penuh berhenti di tabel berikutnya.
  Pengosongan berjalan di antrean yang sama dengan tulisan. Tiap tabel juga punya penghitung tulisan lokal: daftar
  atau `get` yang diminta **sebelum** tambah/ubah/hapus yang kemudian berhasil tidak menimpa baris yang lebih baru
  (dilewati; bacaan berikutnya menyegarkan).
- **Urutan**: bacaan dari salinan memakai urutan yang sama dengan server, termasuk urutan kedua `id` menaik bila
  nilai urutan sama (Mode Demo tidak berubah).
- **Penyegaran penuh**: setelah organisasi diketahui dan aplikasi online, semua tabel organisasi dibaca penuh satu
  kali per aplikasi dibuka, lagi saat peramban kembali online, dan paling sering tiap 10 menit selama aplikasi terlihat.
  Tidak menghambat layar dan tidak menampilkan galat. Tabel yang tidak boleh dibaca anggota dilewati; gangguan
  jaringan menghentikan putaran itu. Bila baris anggota sendiri kembali kosong (permintaan tanpa login sah), salinan
  tidak diganti. Waktu penyegaran penuh terakhir disimpan.
- **Membaca saat offline**: bila peramban offline, atau permintaan gagal karena **jaringan** (bukan penolakan izin atau
  validasi), jawaban diambil dari salinan dengan aturan saringan, urutan dan `limit` yang sama seperti Mode Demo
  (`applyListOptions`). Tabel yang belum pernah terisi oleh daftar menghasilkan galat jaringan yang asli. Galat izin
  atau validasi tidak pernah dijawab dari salinan: yang dihitung galat jaringan hanya galat yang pesannya memang
  berbunyi gagal mengambil (`isFetchFailure`), bukan sekadar karena peramban melapor offline. Tulis, RPC dan file:
  lihat 7.35.4 (tahap 2); tautan foto (`getFileUrl`) tetap butuh internet.
- Penyimpanan yang rusak atau tidak tersedia tidak pernah merusak bacaan online (jatuh ke memori, galatnya diabaikan).
  Membuka IndexedDB yang tidak menjawab dibatasi sekitar 2 detik, lalu jatuh ke memori; `adoptUser` dan pembacaan
  keanggotaan di jalur start tidak menunggu salinan lebih dari 2,5 detik.
  `navigator.storage.persist` diminta juga di Mode Online (Safari iOS dapat menghapus data situs yang lama tidak dibuka).

#### 7.35.2 Membuka aplikasi saat offline
- **Keanggotaan**: setelah tiap `loadMembership` yang berhasil, hasilnya disimpan per id pengguna. Bila gagal karena
  jaringan dan ada salinan untuk id pengguna yang **sama**, salinan itu dipakai (saat peramban offline langsung, tanpa
  menunggu). `NotMemberError` dan galat lain berperilaku seperti sebelumnya; salinan dibuang saat server menjawab
  bukan anggota.
- **Sesi**: bila perangkat menyimpan sesi tetapi server **tidak menjawab**, dan token akses sudah kedaluwarsa,
  supabase-js tidak memberi sesi (ia mencoba memperbarui token sekitar 25 detik lalu mengembalikan galat jaringan).
  Aplikasi lalu dibuka dengan pengguna dari sesi tersimpan (id dan email saja; tidak ada token yang dipakai ulang),
  paling lama 3 detik menunggu. Hanya bila server tidak menjawab (peramban offline, atau galat jaringan pada
  pembaruan token). Bila server **menjawab** bahwa sesi tidak sah, atau tidak ada sesi tersimpan, perilakunya tetap:
  layar masuk. Saat koneksi kembali, pembaruan token oleh supabase-js berjalan seperti biasa.
- **Keluar** (dan sesi yang dicabut server) serta **ganti pengguna** (id berbeda) mengosongkan seluruh salinan dan
  salinan keanggotaan dari perangkat. Keluar saat offline dengan token kedaluwarsa: supabase-js mengembalikan galat dan
  membiarkan sesi tersimpan, jadi aplikasi sendiri menghapus semua kunci `sb-…-auth-token…` di perangkat dan memberi
  tahu pendengar status masuk bahwa sesi kosong, supaya aplikasi tidak terbuka lagi sebagai pengguna itu.

#### 7.35.3 Tampilan
- **Pita offline** di atas halaman (di bawah bilah atas), muncul bila peramban offline atau permintaan terakhir ke
  server tidak dijawab: "Offline. Menampilkan data terakhir (disinkronkan {tanggal jam}). Pembayaran, pengeluaran,
  dan penghuni baru tetap bisa dicatat; terkirim otomatis saat online." (tahap 1 berbunyi "Perubahan belum bisa
  disimpan sampai online."). Bila belum pernah ada penyegaran penuh: "Offline. Data belum pernah disimpan di perangkat
  ini." Hilang sendiri saat permintaan berhasil lagi. Tidak pernah muncul di Mode Demo. Baris catatan belum terkirim:
  7.35.4.
- Uji: `offlineRepo.test.ts`, `offline/refresh.test.ts`, `offline/userData.test.ts`, `offline/kvStore.test.ts`,
  `auth/offlineSession.test.ts`, `OfflineBanner.test.tsx`, `useOrg.test.tsx`.

#### 7.35.4 Mencatat saat offline: antrean tulis (tahap 2, 19 Des 2026)
- **Boleh saat offline** (daftar izin per tindakan): catat pembayaran sewa (penuh, sebagian, kelebihan sebagai Pemasukan
  Lain, dari uang jaminan yang dipegang) dan uang jaminan; tagihan berikutnya / perpanjang (tanpa "Jadikan jenis/harga
  tetap"); biaya tambahan (bayar sekarang atau nanti); Check-in cepat; Sewa baru (wizard) dan check-in dari Rencana;
  penghuni baru dan ubah penghuni; pengeluaran baru dan ubah (termasuk bagi rata dan hasil pindai di perangkat); daftar
  tunggu tambah, ubah, Batal / Aktifkan lagi.
- **Tetap butuh online** (ditolak di baris pertama, sebelum ada yang dibaca atau disimpan, dengan "Tindakan ini butuh
  koneksi internet."): semua hapus (termasuk daftar tunggu dan undangan) dan Urungkan; batalkan tagihan (void), ubah
  angka tagihan, bayar dengan diskon (mengubah total tagihan), ubah atau hapus pembayaran; check-out, batal sewa,
  pindah kamar, ubah tanggal mulai, Rencana keluar, no. kendaraan dan catatan sewa sesudah check-in, add-on sewa,
  "Jadikan jenis/harga tetap"; kos, kamar, add-on katalog, harga, data historis; anggota, undangan, organisasi,
  pengaturan scan; impor data; semua unggah dan hapus foto. Aturan dasarnya **tolak bila tidak disebut di atas**:
  `requireOnline(repo)` (`lib/offline/requireOnline.ts`) dipanggil sebagai baris pertama setiap tindakan itu (aksi di
  `useLeaseActions`, `useRencanaActions`, kartu Pengaturan, `useInsert/useUpdate/useRemove` untuk tabel di luar
  daftar), jadi tindakan bertahap tidak pernah berhenti separuh jalan. Penolakan juga berlaku bila permintaan terakhir ke
  server tidak dijawab (`serverStatus`), karena tulisan pertama yang gagal diambil akan masuk antrean sedangkan langkah
  berikutnya yang ditolak tidak. **Antre = tolak secara bawaan** (19 Des 2026, temuan peninjauan): `OfflineRepo` hanya
  mengantrekan tulisan selama **tindakan offline** berjalan (`runAsOfflineAction`) **dan** tidak ada **lingkup
  online-saja** (`runOnlineOnly`, `onlineOnly(repo, fn)` di `requireOnline.ts`) yang terbuka. Semua tindakan bertahap yang
  butuh server (`checkout`, `cancelLease`, `moveRoom`, void, ubah angka tagihan, dan seterusnya, lewat `gated(...)` di
  `useLeaseActions`) berjalan di lingkup itu sesudah `requireOnline`, begitu juga cabang dalam tindakan yang diizinkan:
  "Jadikan jenis/harga tetap" pada `issueInvoice` dan bayar dengan diskon pada `recordRentPayment`. Bila koneksi putus
  sesudah tulisan pertama, tulisan berikutnya **tidak** masuk antrean: galat jaringan aslinya dilempar ke pemanggil
  (persis perilaku sebelum tahap 2), jadi tindakan itu tidak pernah berhenti separuh di antrean. Di luar tindakan
  offline: bila peramban offline atau antrean berisi, tulisan ditolak (`OfflineRefusedError`, `reason` 'offline' atau
  'outbox'); gagal ambil di tengah jalan = galat aslinya, tidak ada yang diantrekan. Tulisan `scan_usage` (jalan sendiri,
  tidak disimpan) tetap dibuang diam-diam saat offline.
- **Antrean (outbox)**: disimpan di IndexedDB (kunci `outbox:v1` di salinan), satu langkah dengan baris hasilnya.
  `insert`/`insertMany`/`update` yang diizinkan dicatat berurutan lalu diterapkan ke salinan dengan aturan Mode Demo
  (`LocalRepo`: bentrok kamar, bentuk tagihan); id baris dibuat di perangkat sebelum kirim pertama, jadi kiriman yang
  jawabannya hilang dikenali dari id-nya. Status tagihan setelah pembayaran dihitung di salinan saja (di server oleh
  pemicu database), jadi tagihan yang dibayar offline langsung tampil Lunas / Sebagian dan **tidak** ada update status
  yang ikut dikirim. Selama antrean belum kosong, semua tulisan yang diizinkan masuk antrean (urutan dijaga, juga saat
  online), tulisan lain ditolak dengan "Selesaikan dulu catatan yang belum terkirim (menu Belum terkirim).", dan setiap
  bacaan (online maupun offline) menampilkan catatan yang belum terkirim di atas data server.
- **Ubahan minimal**: untuk `update`, kolom yang nilainya sama dengan baris di salinan dibuang dari ubahan; bila tidak ada
  yang tersisa, tidak ada yang diantrekan dan baris saat ini dikembalikan. Jadi pemeriksaan bentrok saat kirim dan teks
  di layar Belum terkirim hanya menyangkut kolom yang benar-benar diubah pengguna. Catatan `update` juga menyimpan baris
  seperti sebelum ubahan (`before`) untuk dikembalikan saat dibuang.
- **Kelompok tindakan** (`offline/actionGroup.ts`, `runAsOfflineAction(label, fn)`): satu ketukan pengguna sering mengantre
  beberapa catatan (pembayaran + kelebihannya, tagihan + tanggal akhir sewa, satu check-in utuh). Semua catatan yang
  diantrekan selama `fn` berjalan membawa `actionId` yang sama dan label pendek ("Pembayaran sewa", "Uang jaminan",
  "Tagihan berikutnya", "Biaya tambahan", "Check-in cepat", "Booking kamar", "Sewa baru", "Pengeluaran", "Penghuni",
  "Daftar tunggu"), dan label itu tampil di daftar. Dibungkus: `recordRentPayment`, `recordDeposit`, `issueInvoice`
  (dan Bayar & perpanjang di `InvoiceFormModal`, satu kelompok dengan pembayaran dan depositnya), `addCharge`, `bookStay`
  (Check-in cepat dan Rencana), wizard Sewa baru, `saveExpense` / `saveScannedExpenses`, tambah/ubah penghuni
  (`useInsert`/`useUpdate`), tambah/ubah/Batal daftar tunggu. Untuk tulisan yang langsung ke server tidak berpengaruh. Tanpa tindakan (atau di lingkup online-saja) tidak ada yang diantrekan.
  Batas: peramban tidak punya konteks async, jadi "tindakan saat ini" adalah yang sedang berjalan; tindakan yang dimulai
  saat tindakan lain masih berjalan **bergabung** dengannya (itulah cara Bayar & perpanjang menjadi satu kelompok), dan
  dua ketukan tak berhubungan yang tumpang tindih dalam hitungan milidetik akan tergabung. Dialog konfirmasi Buang
  selalu mencantumkan semua yang ikut terbuang.
- **Dua tab / dua jendela**: tiap langkah penyimpanan (baca-ubah-tulis antrean, baris salinan) berjalan di bawah satu
  kunci antar tab (`navigator.locks`, nama `woombad-offline-store`; tanpa itu, antrean dalam satu tab seperti sebelumnya) dan
  membaca antrean dari penyimpanan **di dalam** kunci; nomor urut (`seq`) selalu dari antrean yang baru dibaca, jadi
  catatan satu tab tidak menimpa tab lain. Perubahan diumumkan lewat `BroadcastChannel` (`woombad-outbox`) agar hitungan
  tab lain langsung benar; polling 30 detik tetap sebagai cadangan.
- **Kirim** (`offline/sync.ts`): saat aplikasi dibuka, peramban kembali online, sesudah mencatat, tiap 30 detik selama
  ada catatan, dan tombol "Sinkronkan sekarang"; satu putaran sekaligus (kunci antar tab bila ada), satu catatan per
  kali, berurutan. Insert yang idnya sudah ada di server = sudah terkirim (dibaca balik). Nomor tagihan yang sudah dipakai
  = nomor berikutnya bulan itu dipakai otomatis (paling banyak 3 kali) dan dicatat lama → baru; nomor lama di kolom teks catatan sesudahnya (mis. "Kelebihan pembayaran
INV-…") dan di baris salinannya ikut diganti. Update membawa
  `updated_at` asal: bila baris di server sudah berubah dan isinya berbeda, ditahan ("Data ini sudah diubah dari perangkat
  lain."), bila sudah hilang ditahan. **Pembayaran sewa** (`payments` jenis `rent` dengan tagihan) diperiksa dulu ke server
  (aturan pemilik "tahan dan tanya"): tagihannya dibaca beserta pembayaran sewanya; bila tagihan tidak ada atau void,
  ditahan ("Tagihan ini sudah tidak ada atau dibatalkan di server."); bila jumlah pembayaran sewa di server (tanpa catatan
  ini sendiri) ditambah jumlah ini melebihi `total_amount` (sudah dikurangi diskon; fungsi `outstandingFor` yang sama dengan
  layar), ditahan ("Tagihan ini sudah dibayar dari perangkat lain. Sisa di server: Rp X."), tidak ada yang dikirim dan
  catatan sesudahnya menunggu. Gagal ambil saat pemeriksaan = berhenti diam-diam seperti biasa. **Pembayaran dari uang jaminan**
  (`method` 'deposit': Potong jaminan, biaya yang dibayar dari jaminan) diperiksa dengan `depositBalance` yang sama dengan
  layar, dari pembayaran dan pengeluaran sewa itu **di server** (barisnya sendiri dikecualikan, pembayaran jaminan dari
  tindakan yang sama yang dikirim sebelumnya ikut dihitung); bila jumlahnya melebihi, ditahan ("Deposit di server tidak
  cukup. Tersisa: Rp X."). **Pemeriksaan awal per tindakan** (preflight): sebelum catatan pertama yang masih antre dari
  satu tindakan dikirim, semua catatan tindakan itu yang bisa diperiksa tanpa menulis diperiksa dulu, sekali per tindakan
  per putaran: baris yang akan diubah masih ada dan tidak berubah dari perangkat lain (aturan yang sama dengan saat kirim);
  perpanjangan tanggal akhir sewa dan sewa baru tidak bentrok dengan sewa lain non-batal di kamar yang sama di server
  (`guardedNights` + `overlappingLease`, aturan penjaga database yang sama dengan `assertExtensionFree`); pembayaran sewa
  tidak melebihi tagihan, termasuk tagihan yang dimasukkan tindakan yang sama; pembayaran jaminan. Bila salah satu gagal,
  **tidak ada satu pun** catatan tindakan itu yang dikirim: catatan pertamanya ditahan dengan alasannya (untuk kamar:
  "Kamar ini sudah dipesan dari perangkat lain untuk tanggal tersebut."), sisanya menunggu; kalau masalahnya ada di catatan
  lain, `holdEntryId` menyebutnya dan layar menulis "Menyangkut: ...". Gagal ambil = berhenti diam-diam. Catatan tindakan
  yang sudah terkirim di putaran sebelumnya sudah hilang dari antrean, jadi kirim ulang tetap idempoten. Tiap catatan
  ditahan membawa **kode** alasan (`holdCode`: 'changed', 'missing', 'room', 'overpaid', 'deposit', 'gone', 'hidden',
  'other') di samping teksnya. Preflight tidak bisa menutup semua kemungkinan (perangkat lain bisa bertindak di sela
  pemeriksaan dan kiriman), maka catatan sisa sebuah tindakan juga menyimpan **bagian yang sudah terkirim** (deskripsi
  singkat tiap catatan yang sudah diterima server, `deliveredParts`). Setelah pembayaran
  (dengan tagihan) terkirim, pemicu server menggeser `updated_at` tagihan: tagihan dibaca ulang, masuk salinan (ubahan
  yang menunggu tetap di atasnya) dan `updated_at`-nya menjadi dasar catatan berikutnya atas tagihan itu, supaya tidak
  ditahan palsu. Gangguan jaringan = berhenti diam-diam dan dicoba lagi. Penolakan lain (izin,
  validasi) = catatan itu **ditahan** dengan alasan dari server dan antrean berhenti di sana (urutan dijaga); tidak ada yang
  menimpa data server diam-diam dan tidak ada yang hilang diam-diam. Setelah antrean kosong, salinan dibaca penuh dari
  server dan **semua query** dibaca ulang, sehingga layar menampilkan data server. Toast "Semua catatan offline sudah
  terkirim."; bila ada nomor tagihan yang berubah, toast kedua menyebut lama → baru (dan layar Belum terkirim
  menyimpannya sampai ditutup).
- **Tampilan**: pita (7.35.3) menambah baris "N catatan belum terkirim" (online maupun offline) dengan tautan Lihat, dan
  baris peringatan "N catatan ditahan: perlu keputusan Anda". Layar **Belum terkirim** (`/belum-terkirim`; menu samping dan
  ikon di bilah atas hanya muncul bila ada catatan; di Pengaturan selalu ada kartunya) mendaftar tiap catatan berurutan:
  kata benda tabel, jumlah (Rp), tanggal, dan nama penyewa / kamar / nomor tagihan dari salinan; status Menunggu atau
  Ditahan + alasan. Untuk catatan ditahan: **Kirim ulang** (kembali Menunggu; pemeriksaan awal dan pra-periksa jalan lagi) dan **Buang**.
  Untuk catatan yang ditahan karena "Data ini sudah diubah dari perangkat lain." (`holdCode` 'changed') tombolnya
  **Tetap kirim perubahan saya**, karena kirim ulang apa adanya tidak akan pernah berhasil (dasar `updated_at` lama tetap
  dibawa): lebih dulu muncul konfirmasi yang mendaftar, per kolom yang Anda ubah, nilai di server sekarang dan nilai Anda
  (nama kolom dari `features/outbox/describe.ts`; server dibaca lewat `OfflineRepo.serverRow`, tanpa catatan antrean di
  atasnya); bila disetujui, dasar `updated_at` semua ubahan baris itu dibuang dan hanya kolom yang Anda ubah (ubahan sudah
  minimal) ditulis menimpa baris server saat ini. Buang selalu minta konfirmasi
  yang menyebut **semua** yang ikut terbuang: catatan itu, catatan lain dari tindakan yang sama (satu ketukan), dan setiap
  catatan SESUDAHNYA yang bergantung pada salah satunya (baris yang sama, id-nya sebagai kunci asing, atau untuk tagihan
  yang dibuang: nomornya tertulis di kolom teks, mis. kelebihan bayar), berantai dengan seluruh tindakan para
  penggantungnya (tagihan yang dibuang membuang pembayarannya, kelebihannya dan tanggal akhir sewa yang digesernya). Nomor tagihan di teks
  dicocokkan sebagai nomor utuh: INV-202701-1000 tidak cocok dengan INV-202701-10000 (nomor yang diikuti angka lain
  dilewati; aturan yang sama dipakai saat nomor diganti). Bila ada catatan dalam daftar itu yang tindakannya sudah
  sebagian terkirim, dialog menambah: "Bagian yang sudah terkirim tetap ada di server: ..." beserta deskripsinya, supaya
  pengguna tahu apa yang perlu dibetulkan sendiri.
  Lalu baris yang dibuat hilang dari salinan **seketika**, baris yang diubah dikembalikan seperti sebelum ubahan (ubahan
  lain yang tetap menunggu dipasang lagi di atasnya, `updated_at` kembali milik server sehingga ubahan berikutnya tidak
  ditahan palsu), status tagihan dihitung ulang dari pembayaran yang tersisa, dan saat online baris yang diubah dibaca
  ulang dari server saat itu juga. "Sinkronkan sekarang" nonaktif saat offline dengan penjelasannya. Mode Demo: tidak ada.
- **Keluar**: bila ada catatan belum terkirim, setiap tombol Keluar (bilah samping dan atas, Pengaturan, layar gabung,
  layar galat) bertanya dulu: "Ada N catatan yang belum terkirim. Keluar akan menghapusnya dari perangkat ini." dengan
  Batal / "Keluar dan hapus". Tanpa catatan: seperti sebelumnya. Sesi yang berakhir sendiri (token ditolak server) tidak
  menghapus antrean; antrean dilanjutkan saat akun yang sama masuk lagi, akun lain mengosongkannya.
- **Foto**: tidak ikut antrean. Unggah foto KTP / struk saat offline ditolak, dan alur yang sudah menyimpan datanya
  (check-in, penghuni, pengeluaran) tetap berhasil dengan peringatan "… foto … gagal diunggah: tidak ada koneksi
  internet. Tambahkan fotonya nanti saat online".
- **Batas yang diketahui**: waktu catat di server (`created_at`, riwayat perubahan) adalah waktu kirim, bukan waktu
  ketuk (tanggal bayar tetap yang diisi). Dasar `updated_at` tagihan diperbarui dari bacaan ulang tepat sesudah pembayaran
  terkirim, jadi perubahan tagihan oleh perangkat lain yang terjadi tepat di sela itu tidak terdeteksi sebagai bentrok.
  Pemeriksaan kelebihan bayar hanya menghitung pembayaran sewa di server (di preflight ditambah tagihan dan pembayaran dari
  tindakan yang sama); pembayaran antrean lain atas tagihan yang sama dikirim berurutan dan diperiksa satu per satu.
  Preflight membaca server sebelum menulis, jadi perangkat lain yang bertindak persis di sela pemeriksaan dan kiriman
  tidak terlihat; itulah sebabnya bagian yang sudah terkirim dicatat dan disebut saat Buang. Tulisan yang berjalan saat Keluar dijawab "Data di perangkat ini
  baru saja dikosongkan". Sesi yang kedaluwarsa tidak diperiksa sebelum kirim: catatan yang ditolak karena itu ditahan
  dengan pesan izin dan bisa Kirim ulang setelah masuk lagi. Tab lain diberi tahu lewat BroadcastChannel (cadangan: baca ulang tiap 30 detik). Satu orang di dua
  perangkat: catatan perangkat lain baru terlihat setelah dikirim.
- Uji: `offline/crossTab.test.ts` (dua tab, kunci, sinyal), `offline/actionGroup.test.ts` (kelompok tindakan, aturan Buang,
  pengembalian baris, penggantian nomor), `offline/syncGuards.test.ts` (ubahan minimal, dasar tagihan, tahan kelebihan
  bayar), `offline/queueScope.test.ts` (antre = tolak secara bawaan, lingkup online-saja), `offline/preflight.test.ts`
  (pemeriksaan awal per tindakan, jaminan di server, Tetap kirim perubahan saya), `offline/outbox.test.ts`, `offline/offlineWrite.test.ts`, `offline/sync.test.ts`, `offline/syncSession.test.ts`,
  `offline/requireOnline.test.ts`, `repo/offlineRepo.test.ts`, `features/leases/offlineActions.test.tsx` (pembayaran penuh /
  sebagian / jaminan / kelebihan, jawaban hilang, dan tindakan yang ditolak tanpa mengantre apa pun),
  `features/outbox/OutboxPage.test.tsx`, `features/outbox/describe.test.ts`, `app/OfflineBanner.test.tsx`,
  `app/AppShell.signout.test.tsx`, `components/SignOutDialog.test.tsx`, `components/ErrorScreen.unsent.test.tsx`,
  `settings/AboutCard.test.tsx`, `auth/JoinOrganization.signout.test.tsx`, `hooks/useOrg.sync.test.tsx`.

### 7.36 Catat: percakapan, pesan WhatsApp, bukti bayar, dan anggota "Hanya input" (31 Des 2026)
- **Permintaan pemilik**: bibi melaporkan kejadian di WhatsApp dengan bahasa bebas (Indonesia / Melayu Pontianak:
  "check in kamar …", "15a sudah checkout, deposit sudah dikembalikan", "bayar 250rb"). Pesan itu cukup ditempel, isian
  formulirnya sudah terisi, lalu seseorang memeriksa dan menyimpan. Untuk anggota staf tertentu aksesnya dibatasi hanya
  untuk mencatat.
- **Tahap 2 (keputusan pemilik)**: halaman Catat menjadi percakapan; riwayatnya disimpan 60 hari lalu dihapus otomatis;
  setiap pembayaran yang dicatat anggota "Hanya input" wajib berfoto bukti; foto dibaca AI dan dicocokkan dengan
  jumlahnya; semuanya tetap jalan tanpa internet.

#### 7.36.1 Halaman Catat (`/catat`, `features/intake`)
- Untuk anggota "Hanya input" tampilan halaman ini lain (tombol besar di atas, percakapan di bawahnya): 7.38.
- Menu **Catat** untuk semua peran: di menu samping; di HP ikon di bilah atas (lima tab bawah tetap), dan untuk anggota
  "Hanya input" sebagai tab bawah pertama. Di HP sempit (di bawah 430 px) bilah atas hanya menampilkan logo W tanpa
  tulisan "Woombad", supaya pilihan kos tetap terbaca. Anggota "Hanya input" masuk langsung ke halaman ini.
- **Percakapan**: pesan pengguna di kanan, jawaban asisten di kiri, garis pemisah per hari, gulir otomatis. Di bawah:
  kotak pesan, **Tempel** (bila peramban mendukung), **Kirim foto**, **Kirim**, dan tombol cepat **Check-in cepat**
  (pilih kamar yang tidak terisi), **Tambah pengeluaran**, **Kamar** (daftar "Kosong" / "Terisi: nama, sampai tanggal
  check-out"). Enter membuat baris baru; Ctrl/Cmd+Enter mengirim.
- Tiap pesan dibaca bersama 12 pesan terakhir dan isian yang belum disimpan (**draf**), sehingga jawaban susulan ("tunai",
  "kamar 15a") melengkapi kejadian yang sama. Jawaban asisten berisi balasan singkat, baris yang belum jelas, dan satu
  kartu per kejadian (paling banyak 5). Draf = isian pada jawaban terbaru yang membawanya; hanya kartu di jawaban itu
  yang bisa ditekan, draf ikut kembali setelah muat ulang, dan tidak ditawarkan lagi setelah 24 jam.
- **Tidak ada catatan kos yang tersimpan tanpa tombol Simpan di formulir yang sudah terisi.** Tombol **×** pada kartu
  membuang satu isian ("Diabaikan: …").
  - **Check-in**: **Simpan check-in** membuka Check-in cepat (7.4) terisi. "Total bayar" = sewa dari pesan apa adanya,
    juga bila tidak habis dibagi jumlah malam / minggu / bulan. Harga yang tidak disebut: mengikuti tarif kamar. Biaya
    tambahan (mis. extra bed) **tidak** ikut tersimpan: kartu mengingatkan untuk mencatatnya di halaman sewa. Kamar yang
    tidak cocok, atau bernama sama di dua kos, dipilih dulu di kartu.
  - **Check-out**: **Buka sewa untuk check-out** (check-out tetap dikerjakan di halaman sewa). Saat kembali dan sewa itu
    sudah berakhir: "Tersimpan: check-out kamar …" dan kartunya hilang. Kamar yang disebut adalah kamar yang dipilih di
    kartu, dan yang hilang persis kartu yang dipakai, bukan kartu tanpa kamar yang pertama.
  - **Pengeluaran**: **Catat pengeluaran** membuka formulir terisi; kategori "Lain-lain" untuk dipilih ulang.
- Sesudah disimpan, percakapan tetap di Catat (tidak pindah ke halaman sewa) dan asisten menulis "Tersimpan: …" dengan
  nilai yang benar-benar disimpan. Bila sewa tersimpan tetapi langkah berikutnya gagal, halaman sewanya dibuka seperti
  biasa dan percakapan menyebutnya.
- **Foto**: setelah memilih foto, pilih **Bukti bayar** atau **KTP**. Asisten menjawab "Foto bukti diterima. Akan
  diperiksa setelah disimpan." Pemindai KTP di formulir tidak bisa diberi berkas dari luar, jadi foto KTP ditambahkan di formulir
  lewat Scan KTP / Paspor (asisten mengatakannya). Foto tidak disimpan di riwayat: hanya baris "[foto bukti bayar]" /
  "[foto KTP]".
- **Satu foto bukti milik satu isian check-in**, supaya foto tamu A tidak tersimpan sebagai bukti tamu B:
  - Draf hanya berisi satu check-in: foto langsung dipasang ke situ. Beberapa isian: setiap kartu check-in punya tombol
    **Pakai foto ini**.
  - Belum ada isian: foto menunggu (chip "belum dipasang", bisa dihapus) dan dipasang ke check-in berikutnya bila hanya
    ada satu check-in; bila yang datang berikutnya bukan check-in, foto dilepas.
  - Foto dilepas bila isiannya dibuang, disimpan, atau diganti isian lain (ada pemberitahuan); balasan yang hanya
    melengkapi isian yang sama tidak melepasnya.
  - Chip di bawah percakapan menyebut kamarnya. Menghapus atau mengganti foto di formulir juga menghapus chip.
  - Formulir check-in hanya menerima foto isian itu. Tombol **Check-in cepat** menerima foto yang menunggu, atau foto
    isian untuk kamar yang sama.
- Untuk anggota "Hanya input", **Simpan check-in** pada draf berisi pembayaran mati sampai foto terpasang di kartu itu
  ("Kirim foto bukti bayar dulu." / "Tekan “Pakai foto ini” dulu.").
- Tanpa sinyal: aturan di perangkat yang menjawab, dengan catatan "Tanpa sinyal: dibaca tanpa AI, periksa lebih teliti."
  (Mode Demo dan saat AI tidak tersedia: "Dibaca tanpa AI, periksa lebih teliti.")

#### 7.36.2 Bagikan dari WhatsApp (share target)
- Manifest PWA mendaftarkan `share_target` (`<base>catat`, GET, `title` / `text` / `url`): di Android, pesan WhatsApp
  bisa dibagikan ke Woombad yang terpasang dan kotaknya langsung terisi. Alamatnya lalu dibersihkan dari isi pesan.
  `title` hanya dipakai bila tidak ada `text`. Service worker tidak berubah. Di iOS tidak ada share target: salin lalu
  Tempel. Belum masuk akun: sesudah masuk, aplikasi kembali ke alamat yang sama.

#### 7.36.3 Pembacaan: fungsi `parse-intake` dan aturan di perangkat
- **Pembaca hanya mengusulkan; orang yang menyatakan uangnya diterima.** Daftar kata tidak bisa lengkap, jadi penjaga
  terakhir adalah centang di formulir yang dibuka dari percakapan:
  - **Check-in**: bila isian saat itu mencatat uang diterima (Z > 0, sewa dan/atau deposit), tepat di atas Simpan ada
    kotak **"Uang Rp Z sudah saya terima tunai (sewa Rp X, deposit Rp Y)"** (cara bayar dengan kata: tunai, transfer,
    QRIS, ...). Selalu mulai kosong, dan kosong lagi setiap kali Z, cara bayar, atau salah satu bagiannya berubah, juga
    bila dikembalikan ke angka semula. Selama kosong, Simpan tidak menyimpan apa pun dan di sampingnya tertulis "Centang
    dulu bahwa uangnya sudah diterima." Z = 0: tanpa kotak, "Belum ada uang diterima", tidak ada baris pembayaran. Kotak
    ini menggantikan "Sudah saya periksa".
  - **Pengeluaran** yang jumlahnya terisi dari pesan: kotak **"Pengeluaran Rp N sudah benar"** dengan aturan yang sama.
  - Formulir yang dibuka dari papan kamar, tombol "Check-in cepat", atau halaman Pengeluaran tidak berubah. Check-out dari
    percakapan hanya membuka halaman sewa, tanpa uang yang terisi.
- **Yang tidak dipakai disebut**: bagian pesan yang tidak menjadi kamar, tanggal, nama, harga, atau cara bayar, dan frasa
  berpenanda ragu yang disisihkan `hideOffTopic`, dikutip dalam satu peringatan: "Bagian pesan ini tidak dipakai: "…";
  pastikan uangnya sudah diterima." Rentang tanggal tanpa penanda ragu hanya disamarkan agar angkanya tidak dibaca sebagai
  uang, jadi tidak dikutip. Satu atau dua kata tepat sesudah kamar dianggap nama tamu.
- **Aturan uang** (sama untuk AI dan aturan di perangkat) **gagal aman**: uang dicatat diterima hanya bila pesannya
  **menyatakannya**. Formulir tidak pernah diisi angka yang tidak jelas disebut pesan. Daftar kata tidak akan pernah
  lengkap, karena itu bawaannya "belum diterima".
  - **Sewa lunas** hanya bila semuanya terpenuhi: ada jumlah sebagai sewa/total; ada tanda terima yang positif (lunas,
    "sudah bayar/dibayar/tf/transfer", bayar/tf/cash/tunai langsung pada jumlah itu, atau kata cara bayar dengan hanya
    satu jumlah sewa); dan **tidak ada penanda ragu** di teks kejadian itu.
  - **Penanda ragu** ada di satu daftar (`src/domain/paymentDoubts.ts`, diuji): nanti / besok / lusa / depan / tanggal
    atau hari sesudah "bayar" / pas keluar / di akhir / gajian / nyusul / dulu / tunggu; kurang / sisa / baru + angka /
    separo / setengah / sebagian / persen / "bayar 2x" / cicil / angsur / tambah lagi; belum (dan singkatannya) / tidak
    bayar / gagal / batal / tagihan / harus, wajib, bisa bayar / nunggak / bon / pending / utang; DP / panjer / uang
    muka / titip / uang masuk. Jumlah yang tidak bisa ditempatkan juga membuat ragu. Kata yang lolos ditambahkan di situ.
  - **Bukan penanda ragu**: frasa yang jelas bukan soal uang disisihkan dulu (`hideOffTopic`, berkas yang sama); frasa yang
    tidak dikenal tetap ragu. Yaitu tanggal menginap ("hari ini dan besok", "sampai besok / tgl 31 / hari jumat", "tgl 28
    sampai 31", "masuk besok", "nanti keluar tgl 31"), ktp / kunci / motor ("ktp belum difoto", "titip motor"), "kamar
    depan", "minggu depan mau lagi", "dulu pernah nginap", "akhirnya jadi masuk", "bon sudah dikasih", dan yang sudah lewat
    ("tf siang tadi"). Tetap ragu bila menempel pada kata bayar ("bayar besok", "besok tf", "bayar sampai besok") atau pada
    uang ("titip 100rb", "uang masuk besok", "bayar belum"). Bila sewanya disebut lunas / sudah bayar di klausa yang sama
    dengan jumlahnya, klausa lain tentang ktp, kunci, motor, kamar, atau tamu tidak membuat ragu; "nanti tambah lagi" hanya
    dilepas oleh "lunas".
  - **Aturan umum per klausa**: frasa hanya boleh dianggap soal menginap atau hal lain bila klausanya tidak memuat kata bayar
    atau uang lain (bayar, dibayar, lunas, dilunasi, tf, transfer, setor, kasih, serah, uang, duit, dp, bank, rekening, bca,
    bri, bni, mandiri, qris, dana, gopay, ovo) selain yang menempel pada jumlahnya. Jadi "keluar besok" = menginap, "keluar
    besok langsung bayar" = ragu. "masuk besok" sesudah tf / transfer / qris = uangnya yang masuk. Kata bayar tanpa jumlah,
    cara, atau "sudah" ("ktp ditahan sampai dibayar") = ragu; begitu juga janji, izin, maksimal, tenggang, telat, refund,
    dan pertanyaan ("lunas?").
  - **Tanda terima lain**: "uang sudah saya terima", "uangnya sudah masuk", "sudah masuk rekening", dan "bayar 400rb tgl 31"
    bila tanggal itu hari ini atau hari pertama menginap yang tidak di masa depan.
  - **Jumlah yang cocok membuktikan angkanya, bukan penerimaannya**: "400rb deposit 100rb total 500rb, cash depositnya" →
    sewa 400.000 diterima 0, deposit 100.000 diterima, dengan peringatan.
  - **Tanpa harga sewa tidak pernah lunas** (AI dan aturan di perangkat). Satu-satunya jumlah yang dinyatakan diterima ("bayar
    500rb cash") menjadi sewanya; bila ada jumlah lain, jumlah yang dibayar menjadi DP dengan peringatan bahwa tagihan
    mengikuti tarif kamar; selain itu 0 dengan peringatan. Satu jumlah untuk beberapa kamar ("1a dan 3b semua lunas total
    550rb") tidak dibagi: 0 untuk semuanya, jumlahnya disebut. Formulir tidak mencentang "Sudah dibayar lunas" bila pesan
    tidak memberi harga maupun pembayaran.
  - Sewa tidak dinyatakan lunas: bila ada bagian yang jelas ("baru 300", "dp 100rb", "bayar 500rb kurang 200rb") diisi
    sebagai DP, selain itu `paid_amount` = 0. Selalu ada baris peringatan; bila karena penanda, penandanya disebut.
    Formulir: "Sudah dibayar lunas" tidak dicentang, "DP dibayar sekarang" terisi (7.4, catatan "DP"). DP yang tidak
    lebih kecil dari Total bayar disebut di samping Simpan dan, seperti semua uang, baru tersimpan sesudah kotak
    "sudah saya terima" dicentang.
  - **Deposit** diterima hanya bila jumlahnya disebut, tidak ada penanda ragu pada bagian deposit (nyusul, kurang,
    belum, nanti, besok, "bulan depan", "tgl N", cicil), **sewanya lunas**, dan bila disebut jumlah total / transfer,
    jumlah itu sama dengan sewa + deposit (transfer sebesar sewa saja = deposit belum diterima). Selain itu "Deposit
    sudah diterima" tidak dicentang, dengan peringatan. "tanpa deposit / deposit tidak ada" = 0. "depositnya sudah lunas"
    bukan pembayaran sewa. "deposit 200rb lunas" dibaca tentang deposit saja.
  - **Jaminan KTP / kartu / "KTP ditahan"** = kartu identitas yang dipegang, bukan uang: tidak ada deposit dari situ.
  - **Sudah termasuk deposit** ("termasuk", "sudah sama", "incl"): "bayar 1150rb termasuk deposit 200rb cash" → sewa
    950.000, deposit 200.000. Bila belum dibayar atau dibayar sebagian: sewa = total − deposit, yang dibayar dihitung ke
    sewa dulu, deposit belum diterima. "sama deposit" tanpa "sudah": sewa dibiarkan, ditanya.
  - **Jumlah tanpa nama di samping deposit** ("450rb deposit 100rb total 550rb lunas", "450rb deposit 100rb tf 550rb") = sewa
    hanya bila sewa + deposit (+ biaya tambahan) persis sama dengan total atau uang yang diserahkan.
  - **"kamar 300"** di samping kamar lain yang ada di daftar = harga 300.000, bukan kamar kedua (tiga angka berakhiran 0 atau
    5 yang bukan nama kamar; tidak sesudah "dan"), hanya bila pesan memuat jumlah uang lain. Bila itu satu-satunya jumlah,
    atau sesudah sebelah / depan / samping / teman / dekat, itu kamar lain: sewa tidak diisi, dengan peringatan.
  - **Per malam / minggu / bulan** di posisi mana pun (permalam, per malam, /malam, semalam, semalamnya, "satu malam",
    "1 malam" bila menginap lebih lama, tiap/setiap malam, perhari, harian, mingguan, bulanan, "3 x 150rb"): harga ×
    lama menginap. "bayar semalam X" / "bayar X malam pertama" pada menginap lebih lama = X sudah dibayar dari X × jumlah
    malam. Satuan harga dan satuan menginap yang tidak bisa dikonversi dengan pasti (seminggu = 7 malam; bulan tidak
    dihitung dalam hari): sewa tidak diisi. "1jt 200rb" = 1.200.000. Jumlah di atas Rp 1.000.000.000 atau sewa 0 = tidak
    disebut.
  - Dua cara bayar ("tf 300 cash 200"): dijumlahkan sebagai satu pembayaran, dicatat dengan cara pertama, disebut di
    peringatan.
  - **Contoh** (3 hari): "sewa 600rb" → diterima 0. "600rb cash" → lunas. "sewa 600rb cash, bayar besok" → 0.
    "sewa 600rb baru 300" → 300.000. "bayar 300rb, besok lagi" → sewa tidak diisi (tarif kamar), diterima 300.000.
  - Balasan susulan ("belum bayar", "dp 100rb", "kurang 200rb", "deposit belum") mengubah yang diterima pada draf, bukan
    sewanya; "sudah lunas" / "bayar 600rb" / "250rb cash" / "250rb lunas" mengisi draf yang hanya belum menyebut uangnya
    diterima, dan "250rb" melengkapi draf "lunas" yang belum berharga. "belum bayar" pada draf hanya diganti oleh
    "250rb lunas"; pada bacaan AI juga oleh "lunas" / "sudah bayar" saja bila harga sewanya sudah diketahui. DP pada draf tidak
    hilang karena balasan yang tidak menyebutnya, kecuali pesan baru menyatakan sewa lunas. **"300rb lunas" pada draf ber-DP**
    (jumlahnya bukan sewa draf) tidak mengubah sewa maupun DP: "Pelunasan disebut: periksa jumlah yang diterima". **Balasan
    yang berakhir "?"** tidak mengubah apa pun dan dijawab bahwa itu terbaca sebagai pertanyaan. Draf dengan beberapa check-in
    tanpa kamar disebut: tidak satu pun dicatat dibayar.
  - Aplikasi memeriksa lagi balasan AI (`guardPayments`) dengan aturan yang sama, **per check-in terhadap bagian pesannya
    sendiri** (dipisah per paragraf, baris, koma / titik koma, lalu "dan kamar"; tiap klausa ikut kamar yang disebutnya);
    bila pesan tidak bisa dipisah, keraguan berlaku untuk semua check-in. Balasan "lunas" yang tidak dinyatakan
    pesan menjadi 0 (atau DP yang disebut), dengan peringatan. Fungsi `parse-intake` mengisi satuan harga
    (`rent_per_period_unit`) dan menghitung hanya bila konversinya pasti.
  - **Formulir dari percakapan** menampilkan tepat di atas tombol Simpan, dari isian saat itu: peringatan pembacaan, lalu
    **Uang diterima sekarang: Rp Z** (sewa X, deposit Y), jumlah tagihan, dan yang belum dibayar; bila nol: "Belum ada
    uang diterima". Tombolnya berbunyi **Simpan · terima Rp Z**.
  - **Cek harga** (7.14) kini juga bertanya **tepat di batas**: ≤ 10 % tarif kamar dan ≤ Rp 50.000 (mis. harga per malam
    150.000 tersimpan sebagai total 3 malam). Batas atas 5× tetap eksklusif.
- Server yang tidak menjawab dalam 20 detik: pesan dibaca dengan aturan di perangkat, dengan catatan.
- Kontrak di `src/domain/intake.ts`. Edge Function `parse-intake` (anggota organisasi mana pun; kunci Claude hanya di
  server; `verify_jwt = false` seperti `scan-nota`) mengirim pesan, tanggal hari ini, daftar nama kamar, riwayat singkat,
  dan draf ke Claude dan mengembalikan isian gabungan serta balasan singkat (bahasa Indonesia; pesan di luar urusan kos
  dijawab "Saya hanya membantu mencatat check-in, check-out, dan pengeluaran kos."). Pesan dan riwayat diperlakukan
  sebagai data, bukan perintah. Balasannya diperiksa lagi di aplikasi. Biayanya tercatat di `scan_usage` (7.17)
  sebagai `kind` 'chat' (sementara: di kartu Kredit Claude terbaca seperti pertanyaan Tanya AI). Isi pesan tidak dicatat.
- **Aturan di perangkat** (`parseIntakeByRules`) dipakai di Mode Demo, saat server tidak terjangkau, bila fungsinya belum
  dipasang, atau belum aktif / kredit habis (pesan server ikut ditampilkan). Sifatnya perkiraan: nilai yang tidak
  terbaca dibiarkan kosong dan disebut, dan dua kejadian dalam satu paragraf tidak dibaca. Kamar dari daftar + lama menginap +
  jumlah uang diusulkan sebagai check-in juga tanpa kata "check in", tetapi **selalu dengan uang diterima 0** (juga
  deposit) dan peringatan "Tidak ada kata check-in: pastikan ini tamu masuk". Tidak menjadi isian bila ada kata uang keluar
  (refund, dikembalikan, balikin, kembali), pekerjaan (tukang, servis, cuci, cat, perbaikan, ganti, beli, laundry), keluar
  (out, keluar, checkout), perpanjangan (perpanjang, nambah, tambah, lanjut, "2 malam lagi"), atau "?". "a15 masuk" dihitung
  sebagai kata check-in.

#### 7.36.4 Anggota "Hanya input"
- Saklar **Hanya input** per anggota **staf** di Pengaturan (`organization_members.input_only`, diubah pemilik/admin
  lewat `set_member_input_only`, bukan untuk diri sendiri; mengubah peran dari staf mematikannya). Perlu internet.
- **Dijaga di layar**: menu hanya Catat, Daftar tunggu (7.38), Pengaturan; halaman yang boleh dibuka hanya `/catat`,
  `/daftar-tunggu`, satu sewa `/sewa/<id>` dalam tampilan singkatnya (7.38.1), `/belum-terkirim`, dan `/pengaturan` (hanya
  kartu Belum terkirim dan akun). Daftar Sewa (`/sewa`), Sewa baru (`/sewa/baru`), dan halaman lain dialihkan ke Catat, apa
  pun ejaannya (garis miring di akhir, huruf besar, `%62aru`; `app/inputOnly.ts`).
- **Dijaga di database** (kebijakan restriktif, hanya mengurangi): tidak bisa membaca data historis; pengeluaran hanya
  yang ia catat sendiri ditambah semua pengembalian deposit dan pengembalian sewa (supaya check-out tidak menghitung
  deposit dua kali); tidak bisa menghapus penghuni atau add-on sewa; tidak bisa mengubah kamar atau organisasi.
  Batasan staf yang lama tetap berlaku. Halaman sewa yang lengkap (tagihan, add-on, **Hapus add-on**) tidak ditampilkan untuk mereka.
  Pembayaran yang dicatatnya wajib berfoto (7.36.6), dan ia hanya bisa menambah berkas di Storage: tidak bisa mengganti
  atau menghapus berkas di bucket mana pun. Karena itu foto KTP yang diunggahnya bernama `baru-<tenant>-<acak>.jpg`
  (bukan `<tenant>.jpg`): selalu berkas baru.
- **Belum dibatasi**: pembayaran dan tagihan masih terbaca lewat API (hanya layarnya yang disembunyikan), dan perangkat
  bisa menyimpan baris yang sudah diunduh sampai penyegaran berikutnya.

- Foto di `receipts/<org>/bukti/` hanya bisa diganti, dipindah, atau dihapus pemilik/admin (staf biasa pun tidak); berkas receipts lain tidak berubah.

#### 7.36.5 Riwayat percakapan, 60 hari
- Tabel `intake_messages` (id dari perangkat, `org_id`, `user_id`, `role` 'user'/'assistant', `content` 1–4000 karakter,
  `payload`, `created_at` dari jam server). RLS: setiap anggota membaca pesannya sendiri, pemilik/admin semua pesan
  organisasinya; hanya bisa menambah atas nama sendiri; **tidak ada ubah atau hapus** lewat API.
- **Hapus otomatis** (perintah pemilik, hanya untuk pesan chat): fungsi `purge_old_intake_messages()` menghapus pesan
  lebih tua dari 60 hari, dijalankan `pg_cron` tiap hari (`purge-intake-messages`, 02:17 WIB). Bila `pg_cron` gagal
  dipasang, hanya muncul peringatan saat skema diterapkan: periksa `cron.job`. Layar juga menyembunyikan yang sudah
  lewat 60 hari. Pesan tidak masuk log audit, cadangan, atau impor, supaya salinannya tidak hidup lebih lama.
- Catat menampilkan pesan sendiri (60 hari, 200 terbaru), juga tanpa internet dari salinan perangkat.
- **Riwayat Catat** (`/pengaturan/riwayat-catat`, pemilik/admin, lewat kartu di Pengaturan): semua pesan per hari dan
  anggota, terbaru dulu, hanya baca.
- Antrean offline: pesan diantrekan sendiri-sendiri (tanpa tindakan, supaya tidak pernah tergabung dengan pencatatan yang
  sedang berjalan), dikirim sekali (id dari perangkat). Pesan **tidak pernah ditahan** dan tidak menghentikan catatan di
  belakangnya: bila ditolak server, ia dicoba lagi dan dibuang dari antrean pada penolakan ketiga. Pesan yang gagal tidak
  ditampilkan sebagai galat. Waktu pesan offline di server adalah waktu kirim.

- `created_at` pesan selalu jam server untuk anggota yang masuk; `payload` paling besar 20.000 byte. Pesan tidak pernah ditahan di antrean: id yang sudah ada di server dihitung terkirim; penolakan lain dicoba lagi dan dibuang pada penolakan ketiga. Login yang kedaluwarsa (401, "JWT expired") bukan penolakan: pesan menunggu seperti saat tanpa sambungan.

#### 7.36.6 Bukti bayar dan pemeriksaan AI
- `payments.proof_path`, `proof_status` ('pending', 'match', 'mismatch', 'unreadable'), `proof_note`, `proof_checked_at`.
  Foto di bucket privat `receipts`, `<org_id>/bukti/<uuid>.jpg`; beberapa pembayaran (sewa dan deposit) boleh berbagi
  satu foto. Bukti: tangkapan layar transfer, atau foto uang tunai dengan kertas bertulis CASH, nomor kamar, dan
  jumlahnya. Wajib untuk anggota "Hanya input", pilihan untuk yang lain.
- **Dijaga di database**: pembayaran dari anggota "Hanya input" tanpa `proof_path` ditolak; baris baru berfoto selalu
  'pending' apa pun kiriman klien; foto tidak bisa diganti atau dilepas; hasil hanya bisa diubah pemilik/admin; alamat
  foto harus di folder organisasi sendiri. **Dijaga di layar saja**: foto wajib sebelum tombol Simpan ditekan, ukuran dan
  format foto, pilihan Bukti bayar / KTP. Database tidak bisa memeriksa bahwa berkasnya ada atau isinya memang bukti.
- Edge Function `check-proof` membaca foto dan menulis hasilnya ke semua pembayaran yang berbagi foto itu (jumlahnya
  dibandingkan dengan total pembayaran tersebut). Pembayaran **tidak pernah ditolak** karena hasilnya. Hasil tampil di
  percakapan ("Bukti cocok." atau catatannya + "Perlu dicek pemilik.") dan di dashboard pemilik/admin pada daftar
  **Bukti bayar perlu dicek** ('mismatch' dan 'unreadable' langsung, 'pending' sesudah sehari); pemilik/admin bisa **Tandai sudah dicek** di halaman sewa. Yang belum terperiksa ditanya
  ulang saat aplikasi menyegarkan data. Mode Demo tetap 'pending'.
- **Batasnya**: uang tunai tidak bisa dihitung dari foto (yang dibaca hanya angka pada kertas); bukti transfer palsu atau
  lama yang dipakai ulang tidak bisa dideteksi. 'match' berarti angkanya sama, bukan uangnya sudah diterima: tetap
  cocokkan dengan mutasi rekening dan uang di tangan.

- Pengetatan setelah uji-rusak (31 Des 2026), menggantikan kalimat di atas bila berbeda:
  - `check-proof` hanya menulis baris yang dibacanya, dan hanya bila jumlahnya belum berubah. Permintaan dari bukan pemilik/admin hanya mengisi baris 'pending'; 'mismatch'/'unreadable' diperiksa ulang hanya atas permintaan pemilik/admin. Bila tidak ada yang akan ditulis, AI tidak dipanggil.
  - Berkas foto yang tidak ada: 'unreadable', "Foto tidak ditemukan".
  - Bila **salah satu** pembayaran pada foto yang sama berubah jumlah, bertambah, atau hilang selama foto dibaca, tidak ada
    satu pun baris kelompok itu yang ditulis.
  - Catatan uang tunai yang jumlahnya didahului atau diikuti "kurang / belum / sisa / hutang / utang" tidak mengonfirmasi:
    'unreadable'.
  - Uang tunai 'match' hanya bila tulisan di kertas menyebut jumlah yang sama persis (950rb, 950 ribu, 950.000, 0,95jt, 1jt); nomor kamar tidak dihitung.
  - Jumlahnya sama tetapi caranya berbeda (foto uang tunai untuk yang dicatat transfer/QRIS, atau bukti transfer untuk yang
    dicatat tunai): 'mismatch', "Foto menunjukkan uang tunai Rp X, tetapi dicatat sebagai transfer". Potong jaminan dan
    "Lainnya" tidak dinilai. Tanggal atau cara bayar yang berubah selama foto dibaca juga membuat hasilnya tidak ditulis.
  - Mengubah jumlah pembayaran berfoto mengembalikan statusnya ke 'pending' (kecuali pada saat yang sama pemilik/admin menetapkan status lain).
  - `payments.created_at` dari anggota selain pemilik/admin selalu jam server; tanggal di masa depan dianggap sudah waktunya dicek.
  - Foto yang gagal atau tetap 'pending' tidak ditanyakan lagi sampai aplikasi dibuka ulang.

#### 7.36.7 Tanpa internet
- Anggota "Hanya input" bisa mencatat check-in berbayar offline: catatan dan foto disimpan di antrean perangkat, foto
  diunggah lebih dulu, semuanya dikirim sekali saat tersambung lagi, lalu foto diperiksa. Pengeluaran dan pesan chat ikut
  antrean; check-out tetap butuh internet (7.35.4). Membaca pesan memakai aturan di perangkat: tidak ada pertanyaan
  susulan di luar balasan bakunya, dan jawaban yang hanya menyebut tanggal atau lama tidak digabung ke draf.
- Foto yang baru dikirim di percakapan tetapi belum disimpan bersama pembayaran hanya ada di memori: hilang bila aplikasi
  ditutup.

- Uji: `domain/intake.test.ts`, `features/intake/{intakeModel,chatModel,parseIntake}.test.ts`, `features/proof/*.test.ts`,
  `lib/offline/{intakeMessages,uploadOutbox}.test.ts`, `functions/parse-intake/intake.test.ts`,
  `functions/check-proof/proof.test.ts`, `features/intake/checkInPrefill.test.tsx` (pesan → formulir → baris yang
  ditulis), `domain/priceCheck.test.ts`, `e2e/catat.spec.ts`, `app/inputOnly.test.ts`, `app/InputOnlyGuard.test.tsx`,
  `supabase/tests/35-input-only.sql`, `supabase/tests/36-catat-bukti.sql`.

### 7.37 Koreksi harga & tanggal oleh staf yang diberi izin, dan "Cek uang" (1 Jan 2027)
- **Permintaan pemilik**: bibi harus bisa **membetulkan** data yang sudah tersimpan dengan mudah: harga sewa, deposit,
  tanggal masuk, tanggal keluar, dan uang yang dicatat diterima. Pemilik memeriksa uang dengan menghitung tunai yang
  disetor staf dan mencocokkan transfer dengan mutasi rekening.

#### 7.37.1 Izin per anggota
- Saklar **Boleh koreksi harga & tanggal** per anggota **staf** di Pengaturan (`organization_members.can_correct`, diubah
  pemilik/admin lewat `set_member_can_correct`, bukan untuk diri sendiri; mengubah peran dari staf mematikannya). Perlu
  internet. Terpisah dari "Hanya input" (7.36.4): keduanya boleh menyala bersamaan.
- Pemilik/admin selalu boleh. Di aplikasi `useOrg().canCorrect`. Staf tanpa izin dibatasi persis seperti sebelumnya (6.2).
- Yang diberi izin **tetap tidak bisa**: membatalkan atau menghapus tagihan, menghapus pembayaran, membatalkan sewa,
  menandai bukti bayar sudah dicek, mengubah harga kamar, mengubah pengeluaran, membaca Riwayat perubahan. Satu
  pengecualian: **Batalkan check-in ini** untuk check-in yang salah input (7.38.5), yang membatalkan sewa aktif dan
  tagihannya yang belum dibayar lewat satu fungsi database, tanpa menghapus apa pun.

#### 7.37.2 Aturan database (`supabase/schema.sql`, uji `supabase/tests/37-koreksi.sql`)
- `organization_members.can_correct boolean not null default false`, `check (not can_correct or role = 'staff')`.
- `can_correct_terms(org)`: pemanggil pemilik/admin, atau staf dengan `can_correct`. Dipakai oleh `leases_terms_guard`
  (harga, deposit, jenis, tanggal mulai; pada sewa `ended` juga tanggal check-out dan tanggal akhir: staf tanpa izin
  ditolak; **status** sewa `ended` hanya oleh pemilik/admin, juga bagi yang berizin koreksi: dibuka lagi, pembayarannya bisa diubah
  atau sewanya dibatalkan; sewa `cancelled`: status, tanggal check-out, dan tanggal akhir hanya oleh pemilik/admin, supaya HP yang
  masih menampilkan sewanya berjalan tidak menjadikannya selesai atau aktif lagi; `created_at` hanya oleh pemilik/admin,
  karena batas 7 hari di 7.38.5 memakainya; pada sewa baru `leases_entry_time` mengisinya dengan jam server; harga, deposit,
  jenis, dan tanggal mulai sewa `cancelled` juga hanya oleh pemilik/admin), kebijakan update `invoices` dan `payments`, `redate_lease`, dan `revise_checkout`.
- `payments_correction_guard` (bukan pemilik/admin): hanya `amount`, `paid_at`, `method`, `notes` (kolom bukti bayar
  dijaga `payments_proof_guard`; jumlah baru membuat foto 'pending' lagi, tanggal atau metode baru hanya bila hasilnya
  'match': 'mismatch' dan 'unreadable' beserta alasannya tetap sampai pemilik memeriksa) → 'Hanya jumlah, tanggal,
  metode, dan catatan pembayaran yang dapat dikoreksi.' Uang tidak boleh lepas dari hitungan pemilik, jadi juga ditolak:
  tanggal bayar sesudah hari ini (WIB) atau dimundurkan ke lebih dari **180** hari sebelum pembayarannya dicatat (tahun salah
  ketik; `PAYMENT_DATE_MAX_DAYS_BEFORE_ENTRY`, `v_max_days`), metode menjadi "Lainnya", metode dari/ke potong jaminan, dan jumlah potong jaminan.
  **Sesudah penyewa keluar** (sewa pembayaran itu, langsung atau lewat tagihannya, `ended` atau `cancelled`) pembayarannya
  tidak bisa diubah sama sekali oleh yang bukan pemilik/admin → 'Penyewa ini sudah check-out atau sewanya dibatalkan. Hanya
  pemilik/admin yang dapat mengubah pembayarannya.' (keputusan pemilik; semua staf, bukan hanya "Hanya input").
  **Menambah** pembayaran tetap boleh (pelunasan, pengembalian jaminan). Di aplikasi `PAYMENT_STAY_OVER_MESSAGE`:
  `validatePaymentEdit`, lalu sewanya dibaca ulang tepat sebelum menulis (bisa saja baru di-check-out di HP lain).
- `invoices_correction_guard` (bukan pemilik/admin): hanya kolom jumlah (`base`, `addons`, `extra`, `discount`, `total`),
  `period_start`, `period_end`, `due_date`, `notes`, dan status turunan; membatalkan/menghidupkan lagi tagihan void
  ditolak. `quantity` termasuk (7.38.5): jumlah malam/minggu/bulan mengikuti tanggal yang dikoreksi.
  Total menjadi **Rp 0** ditolak, juga tagihan **baru** Rp 0 oleh anggota "Hanya input" (`invoices_insert_guard`): terbaca lunas, jadi utangnya hilang tanpa pembayaran dan tanpa pembatalan.
  Tagihan sewa yang `cancelled`: hanya status dan catatannya yang masih bisa berubah.
- **Penulisan langsung** yang tidak ditawarkan layar ditolak database untuk yang bukan pemilik/admin (Mode Demo: `LocalRepo` sama):
  - status sewa menjadi `cancelled` (`leases_terms_guard`, 'Hanya pemilik/admin yang dapat membatalkan sewa.'): utangnya hilang
    dari hitungan. Satu-satunya jalan: `cancel_mistaken_checkin` (7.38.5).
  - bentrok kamar (`leases_overlap_guard`): tanggal mulai yang dipindah (juga bersama tanggal akhir) diperiksa seperti
    `redate_lease`; tanggal check-out sewa selesai yang diundur, seperti `revise_checkout` (sewa selesai tanpa tanggal check-out
    menahan kamarnya sampai akhir sewanya, jadi malam sesudah itu yang diperiksa). **Check-out** dengan tanggal yang melewati
    sewa berikutnya di kamar itu juga ditolak; layarnya menolak lebih dulu, sebelum ada yang ditulis, dan menyebut pemesannya.
  - **check-out** oleh anggota "Hanya input" bertanggal lebih dari **7** hari ke depan (`leases_terms_guard`, `v_max_ahead`;
    `CHECKOUT_MAX_DAYS_AHEAD`): sewanya langsung selesai dan pembayarannya terkunci, jadi bulan atau tahun yang salah ketik
    tidak bisa ia betulkan. Galatnya ada di samping isian tanggalnya. Check-out oleh staf mana pun wajib bertanggal, dan
    tidak sebelum tanggal mulai sewa.
  - tagihan **baru** untuk sewa yang `cancelled` (`invoices_insert_guard`). Biaya yang dicatat offline sebelum sewanya dibatalkan
    di HP lain ditahan di Belum terkirim dengan alasannya. Sewa yang selesai tetap bisa ditagih (kerusakan).
  - pembayaran baru oleh anggota "Hanya input" (`payments_proof_insert`): cara **Lainnya**, dan potong jaminan di atas uang
    jaminan yang masih dipegang: keduanya melunasi tagihan tanpa uang yang terhitung.
  - pembayaran baru oleh staf mana pun yang menyebut sewa lain dari sewa tagihannya: potongannya akan diambil dari jaminan
    penyewa lain.
  - pembayaran deposit yang diturunkan sampai di bawah yang sudah dipotong atau dikembalikan (`payments_correction_guard`).
  - pengembalian oleh anggota "Hanya input" (`expenses_entry_time`; `LocalRepo.guardRefund`): jaminan di atas yang masih
    dipegang, sewa di atas uang sewa yang diterima dikurangi yang sudah dikembalikan, atau bertanggal lebih dari **7** hari ke depan.
  - **Dua HP sekaligus**: penjaga yang menghitung jaminan atau memeriksa status sewa mengunci baris sewanya dulu, lalu membaca.
    Dua potongan bersamaan tidak bisa melebihi jaminannya, dan pembayaran tidak bisa diubah selagi check-out-nya sedang disimpan.
  - tanggal sewa selesai (`leases_terms_guard`), dengan pesan `redate_lease` dan `revise_checkout`: tanggal mulai tetap; tanggal
    check-out tidak dikosongkan, tidak sebelum tanggal mulai, dan tidak diundur ke sesudah hari ini; tanggal akhir tidak sesudah
    tanggal check-out.
  - pembayaran **baru** bertanggal sesudah hari ini (`payments_proof_insert`): 'Tanggal bayar tidak boleh setelah hari ini.' Satu
    hari longgar untuk WIT dan jam HP yang sedikit maju, supaya antrean offline tidak tertahan. Potong jaminan tidak dibatasi:
    tidak ada uang yang berpindah, dan tanggalnya mengikuti check-out yang direncanakan. Anggota "Hanya input" juga tidak bisa
    mencatat uang bertanggal lebih dari **180** hari lalu (tahun salah ketik), di samping isiannya dan di database; staf lain
    tetap bisa.
  - `expenses.created_at` selalu jam server (`expenses_entry_time`), supaya "dicatat belakangan" (7.37.5) tidak bisa dihindari.
    Pengeluaran anggota "Hanya input" bertanggal sesudah hari ini (satu hari longgar) atau lebih dari **180** hari lalu ditolak,
    kecuali pengembalian jaminan dan sewa, yang mengikuti tanggal check-out. Di formulirnya galatnya ada di samping isian tanggal.
- Total tagihan di bawah yang sudah dibayar tetap ditolak `invoices_recalc_trigger` untuk siapa pun. Total yang dikoreksi di
  satu HP sementara pembayarannya disimpan di HP lain: `recalc_invoice_status` menunggu (baris tagihannya dikunci), jadi
  statusnya selalu dari total dan pembayaran terakhir. Bila dua HP saling menunggu (mis. membatalkan check-in tepat saat
  pembayarannya disimpan), database menghentikan salah satunya: "Ada perangkat lain yang sedang menyimpan data yang sama. Belum
  tersimpan, coba sekali lagi." (`DEADLOCK_MESSAGE`).
- `revise_checkout(p_lease_id, p_expected_checkout, p_new_checkout)` (security invoker): hanya sewa `ended`; tanggal
  tersimpan berubah di perangkat lain → SQLSTATE WB002; tidak boleh sama atau sebelum tanggal mulai; tidak boleh diundur ke
  hari sesudah hari ini (penyewanya sudah keluar; kamarnya akan tertahan tanpa penghuni; berlaku untuk semua); tanggal lebih lambat
  yang malamnya sudah dipakai sewa lain → WB003. Hanya sewa yang berubah: `checkout_date`, `end_date` (malam tertagih
  terakhir, paling lambat `checkout_date − 1`, tidak sebelum mulai), dan satu baris catatan. Mode Demo: `LocalRepo` sama.
- Setiap perubahan tercatat trigger audit (`changed_by = auth.uid()`), hanya bisa dibaca pemilik/admin.

#### 7.37.3 Layar "Koreksi harga / tanggal" (`CorrectionModal`, `correctionModel.ts`)
- **Pintu masuk**: tombol **Koreksi harga / tanggal** di detail sewa untuk yang boleh mengoreksi, pada sewa aktif dan
  selesai (bukan yang dibatalkan); juga `/sewa/<id>?action=koreksi`. Perlu internet (`useLeaseActions.correctLease`).
- **Isian** (terisi data tersimpan):
  - **Tanggal masuk**: sewa aktif boleh diubah (`redateLease`, 7.6: periode semua tagihan ikut bergeser, dan tanggal keluar
    ikut bergeser selama belum diketik); sewa selesai hanya dibaca.
    Bila pergeseran itu sendiri akan bentrok dengan sewa berikutnya, tetapi **tanggal keluar yang diketik** membuatnya muat,
    yang diketik itu yang diperiksa dan disimpan (pratinjau dan simpan sama); tanpa tanggal keluar yang diketik tetap ditolak.
  - **Tanggal keluar** (hari check-out, konvensi 7.3): sewa selesai → `revise_checkout`; sewa aktif → akhir sewa, dan akhir
    periode tagihan sewa terakhir ikut. Pada sewa selesai periode tagihan terakhir ikut hanya bila tagihannya memang sampai
    hari ia keluar; tamu yang pulang lebih awal tetap memakai malam yang sudah ditagih. Bila tanggal keluarnya dikoreksi
    melewati tagihan itu, layar memperingatkan "Tagihan hanya sampai …: N malam sesudahnya belum ditagih" dan baris uangnya
    menyebut malam itu (tidak "Tidak ada selisih uang"). Bila dikoreksi ke hari pertama tagihan terakhir atau sebelumnya,
    tagihan untuk malam sesudahnya **tidak ikut berubah**: peringatannya menyebut tiap tagihan dan jumlahnya, dan baris uangnya
    "Tagihan Rp X untuk malam sesudah tanggal keluar masih ada: tanyakan pemilik".
  - **Total sewa**: total tagihan sewa non-void **terakhir**. Disimpan lewat `updateInvoice`; `price_per_period` menjadi
    (total − add-on − listrik/denda/lainnya + diskon sekali) ÷ jumlah periode yang dibayar, dibulatkan seperti Check-in cepat.
    Jumlah periode dihitung dari tanggal tagihan, mengikuti jadwal sejak tanggal masuk (masuk 31 Jan: 28 Feb–30 Mar adalah
    satu bulan penuh). Bila tidak pas sekian periode penuh (mis. satu bulan lebih tiga hari), hanya
    tagihannya yang berubah: **harga sewa tetap**, karena total itu bukan harga satu bulan. Periode bonus (diskon = harga × n,
    dengan harga dari tagihan itu sendiri) tidak dihitung dan diskonnya mengikuti harga baru; bila sewanya dipendekkan sampai semua periode yang tersisa dibayar, bonus dan diskonnya hilang. Diskon lain tetap jumlahnya. Tagihan berjenis lain dari sewa tidak mengubah harga sewa.
    Begitu pula tagihan yang harganya sendiri "khusus untuk tagihan ini" (5.4): bila harga per periodenya sebelum dikoreksi bukan
    harga sewa, hanya tagihannya yang berubah, dan layar serta kalimat sebelum menyimpan mengatakannya ("Hanya tagihan ini yang
    berubah: harga per malam yang disepakati tetap Rp X"). Ini hanya untuk sewa dengan **lebih dari satu** tagihan. Satu-satunya
    tagihan selalu menentukan harga sewa: di sana harga yang berbeda berasal dari koreksi dua langkah (tanggal keluar dulu,
    totalnya kemudian) atau yang tersimpan sebagian.
    **Totalnya dulu, tanggal keluar kemudian** (satu-satunya tagihan, total tidak ikut berubah): 2 malam × 180.000 dikoreksi
    menjadi 540.000 (270.000 per malam), lalu menjadi 3 malam: harganya dihitung lagi dari tagihan (180.000) dan ditulis sebagai
    "Harga per malam" di Sebelum → Sesudah. Hanya bila hasilnya mendekati harga sebelum koreksi pertama (dibaca dari baris "Koreksi
    …" di catatan sewa; tanpa baris itu: persis tarif kamar). Totalnya dibandingkan dengan harga sebelum koreksi itu. Selain itu
    harga yang disepakati tetap dan totalnya ditanya: semalam lebih lama yang totalnya lupa diubah, atau pulang lebih awal.
    **Add-on per malam/minggu/bulan** mengikuti jumlah periode yang baru (`addons_amount`), dan disebut di Sebelum → Sesudah:
    3 malam × (150.000 + kasur 50.000) = 600.000 menjadi 4 malam 800.000 → kasur 200.000, harga tetap 150.000. Hanya bila
    tagihannya memang dibuat dengan add-on yang ada sekarang; bila tidak, biayanya tetap. Add-on yang berubah di perangkat
    lain sejak layarnya dibuka → ditolak.
    **Tagihan sebelumnya tidak pernah dihitung ulang** (ditulis di layar bila ada lebih dari satu).
  - **Deposit disepakati**: `deposit_amount`, tidak boleh negatif. Bila berbeda dari deposit yang tercatat diterima, layar menyebutkannya.
  - **Deposit diterima**: jumlah pembayaran deposit, bisa diubah bila hanya ada satu; tidak boleh di bawah yang sudah dipotong
    atau dikembalikan. Beberapa pembayaran deposit diperbaiki satu per satu di **Pembayaran**
    (anggota "Hanya input": tombol **Ubah pembayaran**, 7.38.1).
  - **Uang sewa diterima**: bisa diubah bila tagihan terakhir punya tepat satu pembayaran (bukan potong jaminan). Bila
    beberapa, hanya ditampilkan; perbaiki satu per satu di **Pembayaran**.
  - **Sewa yang sudah selesai**, untuk yang bukan pemilik/admin: kedua jumlah yang diterima hanya dibaca ("Penyewa sudah
    check-out: uang yang sudah diterima hanya bisa diubah pemilik."). Tanggal keluar, total, dan deposit disepakati tetap bisa
    dikoreksi, tetapi total tidak bisa turun di bawah uang yang tercatat diterima: itu perlu pemilik.
  - **Alasan** (opsional).
- **Sebelum → Sesudah**: hanya nilai yang berubah, lalu satu baris akibat uangnya untuk tagihan terakhir: "Kurang bayar
  Rp X: tagih ke penyewa" (tidak disebut bila tagihan itu sudah termasuk "untuk malam sesudah tanggal keluar": satu utang, satu perintah), "Lebih bayar Rp X: kembalikan atau catat sebagai titipan", atau "Tidak ada selisih uang". Bila
  deposit yang disepakati dan yang tercatat diterima berbeda, barisnya menjadi "Tidak ada selisih uang sewa" dan diikuti
  "Deposit: disepakati Rp X, yang tercatat diterima Rp Y."; keduanya juga ada di kalimat sebelum menyimpan dan di Tersimpan.
- **Ditolak**: total di bawah uang yang tercatat diterima (pesan menyebut kedua angka); tanggal keluar sebelum tanggal
  masuk atau sebelum awal tagihan terakhir; sewa selesai dengan tanggal keluar sesudah hari ini; kamar sudah terisi/dipesan; bentrok `redateLease`; data sudah berubah di
  perangkat lain (juga tanggal, metode, atau catatan pembayaran: koreksi jumlah tidak boleh mengembalikan yang lama). Semua diperiksa sebelum ada yang ditulis. Simpan nonaktif selama belum ada yang berubah.
- **Urutan simpan**: tanggal masuk → harga sewa dan deposit disepakati → tagihan → uang sewa diterima → deposit diterima →
  akhir sewa → tanggal keluar (sewa selesai) → catatan. Harga lebih dulu dari tagihan, supaya koreksi yang gagal di tengah
  tetap terlihat belum selesai dan bisa diulang sampai tuntas. Bila total turun di bawah yang tercatat dibayar dan pembayarannya ikut diturunkan, pembayaran disimpan lebih
  dulu. Gagal di tengah: pesan menyebut yang **sudah** dan **BELUM** tersimpan, dan tombol simpan dimatikan. Bila
  jawaban server yang hilang (sinyal putus), langkah itu tidak disebut belum: "Mungkin sudah tersimpan: …; periksa angka di
  halaman sewa".
- **Rencana keluar** yang berbeda dari tanggal keluar baru pada sewa aktif tidak ikut diubah; layarnya memperingatkan (satu
  centang) supaya tanggalnya diganti saat check-out.
- **Catatan** di `leases.notes`: "Koreksi <tanggal>: <perubahan>" + "; peringatan dilewati: …" bila dicentang + "; alasan:
  …" bila diisi. Tanpa e-mail: pelakunya ada di Riwayat perubahan.
- **Jumlah malam/minggu/bulan** (`quantity`) tagihan ikut dikirim bila tanggalnya bergeser dan masa barunya pas sekian
  periode penuh; kalau tidak pas (mis. satu bulan lebih beberapa hari), angka lama tetap. Bila koreksi sebelumnya berhenti
  sesudah tanggalnya tersimpan, `quantity` masih angka lama: koreksi berikutnya di sewa itu ikut membetulkannya (dan add-on
  serta harganya), dan menyebutnya sebagai "Jumlah malam di tagihan". Tanpa perubahan lain ia tidak disimpan sendiri.
  Tagihan **Periode khusus** selalu ber-`quantity` 1 berapa pun lamanya: itu bukan koreksi yang terhenti, jadi jumlahnya dan
  add-on-nya tidak pernah mengikuti jumlah malam.

#### 7.37.4 Pengaman: peringatan dan satu centang
Peringatan tidak pernah menolak; satu centang **"Saya sudah periksa, tetap simpan"** menutup semuanya dan hilang bila isi
peringatannya berubah. Di layar Koreksi hanya muncul bila tanggal atau jumlah uang berubah. Aturan (`domain/stayCheck.ts`,
dipakai juga oleh formulir check-in; `domain/priceCheck.ts`, 7.14):
- harga per periode di bawah **75%** atau di atas **175%** tarif kamar; kemungkinan salah ketik: **≤ 10%** atau **> 5×**
  tarif, atau **Rp 50.000** ke bawah (kamar tanpa tarif: 7.14);
- total tidak sama dengan jumlah periode × harga dikurangi diskon (selisih lebih dari Rp 1 per periode). Biaya lain di tagihan itu
  (add-on, listrik, denda) ikut ditulis, jadi angkanya sama dengan isian: "4 malam × Rp 180.000 ditambah biaya lain Rp 60.000 =
  Rp 780.000, Anda mengisi Rp 600.000.";
- deposit disepakati lebih dari harga **3** malam (harian), **1** minggu (mingguan), atau **1** bulan (bulanan), atau di bawah
  **Rp 50.000** (mingguan dan bulanan: **Rp 50.000** ke bawah); juga di formulir check-in; deposit disepakati yang dikosongkan
  menjadi Rp 0 selalu ditanya;
- lama menginap lebih dari **14** malam, **8** minggu, atau **24** bulan;
- check-in baru: tanggal masuk lebih dari **3** hari lalu atau lebih dari **30** hari ke depan;
- koreksi: tanggal masuk atau keluar bergeser lebih dari **7** hari; sewa selesai diberi tanggal keluar yang belum tiba;
  total di bawah **setengah** atau di atas **dua kali** total sebelumnya (juga tagihan yang berjenis lain dari sewanya),
  begitu juga uang sewa diterima dan deposit (kecuali
  uang yang diterima pas dengan total, atau deposit yang diterima pas dengan yang disepakati); tanggal yang digeser menjadi
  periode tidak penuh sementara totalnya tetap, atau diberi total baru yang tidak cocok: di bawah harga periode penuhnya, di bawah
  **75%** atau di atas **125%** (`PARTIAL_HIGH_MULTIPLE`) dari harga untuk lama itu (sisa harinya sebanding: ÷ 7 atau ÷ 30); malam sesudah tagihan terakhir yang belum ditagih, atau tagihan
  untuk malam sesudah tanggal keluar (7.37.3).
- **Ubah pembayaran** dan **Ubah tagihan** oleh yang bukan pemilik/admin: jumlah di bawah setengah atau di atas dua kali, dan
  tanggal bayar yang bergeser lebih dari **7** hari.
- **Ubah pembayaran** (semua anggota) membaca ulang pembayarannya sebelum menulis: sudah diubah di perangkat lain sejak lembarnya
  dibuka → ditolak dan lembarnya tertutup. Jumlah baru diperiksa terhadap tagihan, pembayaran lain, dan jaminan yang
  tersimpan saat itu. Hanya kolom yang berubah yang ditulis.
- Anggota "Hanya input" (layar pemilik, admin, dan staf lain tidak berubah), di tempat lain yang mencatat uang:
  - **Catat deposit diterima** (`depositReceivedWarning`): yang diterima menjadi lebih dari yang
    disepakati, atau di bawah setengah dari yang belum diterima; tanpa deposit disepakati: batas deposit terhadap harga sewa.
    Kalimatnya menyebut deposit yang disepakati bila jumlahnya berbeda. Berlaku juga untuk pembayaran deposit yang jumlahnya
    diubah di Ubah pembayaran (satu pertanyaan saja bila perubahannya sudah ditanya).
  - **Tagihan berikutnya** / **Bayar & perpanjang**: harga yang diubah terhadap tarif kamar, lama menginap, harga periode khusus di
    bawah setengah atau di atas dua kali saran pro-rata, deposit yang diketik (juga yang dikosongkan menjadi Rp 0), dan tanggal
    bayar yang janggal.
  - **Pengeluaran** di atas **Rp 1.000.000** (`EXPENSE_HIGH`; upah dan pengembalian ke penyewa **Rp 5.000.000**,
    `EXPENSE_HIGH_WAGES`) atau di bawah **Rp 5.000** (`EXPENSE_LOW`, "Kurang angka nol?"), juga yang berasal dari pesan di Catat: di sana peringatannya
    berada di atas centang "Pengeluaran Rp … sudah benar" yang memang sudah ada (tetap satu centang).
  - **Catat pembayaran**: sepersepuluh sisa tagihan atau kurang (`PAYMENT_LOW_SHARE`, "Kurang angka nol?");
    begitu juga **DP** di Check-in terhadap total sewanya.
  - **Biaya tambahan** mulai **Rp 500.000** (`CHARGE_HIGH`, "Kelebihan angka nol?") atau di bawah **Rp 10.000** (`CHARGE_LOW`,
    "Kurang angka nol?"); "Bayar nanti" bertanggal lebih dari 3 hari ke depan juga ditanya (bukan hari pertama sewa yang dipesan).
  - **Pengembalian Sewa** di atas uang sewa yang diterima dari sewa itu dikurangi yang sudah dikembalikan **ditolak** di samping
    jumlahnya (`rentRefundError`), diperiksa lagi pada data terbaru saat disimpan.
  - **Check-out** sesudah akhir tagihan terakhir: "Tagihan hanya sampai 20 Okt 2026: 3 malam sesudahnya belum ditagih …"; malamnya
    juga disebut di kalimat konfirmasi. Pemilik/admin dan staf lain membacanya tanpa centang.
  - **Check-out dari pesan yang menyebut depositnya belum dikembalikan** (7.38.1): selama "Kembalikan ke penyewa" berisi jumlah,
    "Di pesan tertulis uang jaminan belum dikembalikan, tetapi di sini Rp X dicatat sudah dikembalikan …" menunggu centang.

#### 7.37.5 Halaman "Cek uang" (`/laporan/cek-uang`, pemilik/admin)
- Dibuka dari Laporan dan kartu di Dashboard; satu hari (bawaan hari ini WIB, `?tanggal=`, tombol hari sebelum/sesudah),
  mengikuti filter kos (pengeluaran bersama tidak dihitung saat satu kos dipilih, dengan peringatan).
- **Total hari ini**: Tunai, Transfer, QRIS.
- **Per anggota** yang mencatat: Tunai diterima; Transfer & QRIS (cocokkan dengan mutasi rekening); Potong jaminan dan
  Lainnya (bukan tunai); Uang keluar dicatat; dan **tunai yang harus disetor** (tunai − semua uang keluar, karena
  pengeluaran tidak mencatat cara bayar). Baris yang dicatat di hari sesudah tanggalnya, uang masuk maupun
  uang keluar, diberi tanda "dicatat belakangan"; foto bukti bisa dibuka dan ditandai sudah dicek.
- **Dicatat hari ini untuk tanggal lain** (hanya bila ada): pembayaran dan pengeluaran yang **diketik** pada hari itu tetapi
  bertanggal hari lain (pengeluaran mengurangi "harus disetor" hari lain itu). Tidak ikut "Total hari ini"; tiap baris menyebut pencatat dan tanggalnya, pembayaran juga cara
  bayarnya.
- **Koreksi oleh staf**: perubahan/penghapusan sewa, add-on sewa (harga, penagihan, nama; tampil di semua filter kos, karena
  barisnya tidak menyebut kos), tagihan, pembayaran, dan pengeluaran (kolom uang, tanggal, kamar,
  penyewa, status sewa, kategori, uraian) oleh yang bukan pemilik/admin pada hari itu, termasuk pembatalan sewa, dari
  `audit_log`. Mode Demo tidak mencatat riwayat.
- Sewa **dibatalkan** yang masih punya uang tercatat diberi tanda "dibatalkan, uang Rp X masih tercatat" di ketiga daftar:
  pembayaran yang diterima (bukan potong jaminan) dikurangi pengembalian yang dicatat untuk sewa itu.
- Perhitungan murni di `domain/cashCheck.ts`.

- Uji: `features/leases/correctionModel.test.ts`, `CorrectionModal.test.tsx`, `useLeaseActions.test.tsx`,
  `domain/stayCheck.test.ts`, `domain/cashCheck.test.ts`, `supabase/tests/37-koreksi.sql`, `e2e/koreksi.spec.ts`.

### 7.38 Layar sederhana untuk anggota "Hanya input" (1 Jan 2027)
- **Permintaan pemilik**: satu staf berusia lanjut memakai HP; anggap ia salah ketik, salah tekan, dan tidak membaca
  teliti. Layarnya harus sesederhana mungkin, dengan tombol dan huruf besar.
- Semua di bawah hanya berlaku bila `useOrg().inputOnly`. Layar pemilik, admin, dan staf biasa tidak berubah.

#### 7.38.1 Layar pertama (`/catat`, `features/intake/SimpleHome.tsx`)
- Selama data belum ada, tombolnya abu-abu **dengan keterangan**: "Memuat data…"; sesudah 5 detik "Sinyal lambat …" dan
  **Coba lagi**; bila gagal dibaca, "Data belum bisa dimuat …" dan **Coba lagi**. Layar di bawahnya (daftar kamar, satu
  sewa, daftar tunggu) yang gagal dibaca memakai kalimat yang sama dengan **Coba lagi** dan **Kembali**, tanpa teks galat.
- **Check-in yang belum selesai** (`features/quick/checkinRecovery.ts`, `CheckInNoticeCard`): satu kartu besar di atas
  tombol, dari catatan di HP, bila aplikasinya ditutup: (a) isian belum disimpan → **Lanjutkan check-in kamar X** (hanya
  bila kamarnya masih kosong); (b) simpan terputus sebelum ada yang tertulis → **Ulangi check-in kamar X**; (c) sewanya
  tersimpan tetapi uang (sewa + deposit yang diterima) belum seluruhnya tercatat → menyebut jumlahnya dan **Buka sewa
  kamar X**; tanpa tagihan → "beri tahu pemilik". (b) dan (c) diingat 7 hari dan hanya hilang lewat **Tutup peringatan**
  dengan konfirmasi; catatannya dihapus sendiri bila ternyata semuanya tersimpan.
  - Sesudah itu, dari catatan yang sama: **Bayar & perpanjang**, **Tambah biaya**, **Terima uang jaminan**, **Check-out**
    dan **Ubah check-in** yang tidak disimpan dan tidak ditutup sendiri (isiannya tidak disimpan, hanya bahwa lembarnya
    terbuka, 7 hari): "… belum disimpan." (check-out: "… belum selesai disimpan.", sebagian bisa sudah tercatat) dengan
    **Lanjutkan …**; bila tagihannya sudah tersimpan tetapi uangnya belum: "… tersimpan sebagian. Jangan buat lagi." dengan
    **Buka sewa**. Hilang sendiri bila ternyata sampai: pembayaran baru di sewa itu (bayar & perpanjang, biaya, uang
    jaminan), sewanya sudah selesai (uang jaminan, check-out), sewanya dibatalkan, atau catatan koreksi di bawah mengambil
    alih (ubah check-in); juga lewat **Tutup peringatan**.
  - **Ubah check-in** yang terputus selagi menyimpan (tiap langkahnya tersimpan sendiri): "… terputus. Mungkin baru sebagian
    tersimpan. Seharusnya: Total sewa Rp X; …" dengan **Buka lagi ubah check-in kamar X**. Catatannya ditulis tepat sebelum menyimpan
    dan dihapus sesudah semuanya tersimpan atau ditolak tanpa ada yang tersimpan; yang tersimpan sebagian tetap disebut (7 hari).
    Hilang sendiri bila baris "Koreksi …"-nya (langkah terakhir) sudah ada di catatan sewa.
  - Isian pembayaran hanya disebut bila sewanya masih punya tagihan yang belum lunas.
  - **Pengeluaran** yang diketik dan belum disimpan (bukan dari percakapan): "Pengeluaran Rp X belum disimpan." dengan
    **Lanjutkan catat pengeluaran**. Hilang sesudah disimpan atau dibuang, juga bila pengeluaran yang sama ternyata sudah
    tersimpan (aplikasi ditutup selagi menyimpan), supaya tidak tercatat dua kali.
  - Paling akhir: daftar tunggu baru yang belum disimpan, dengan **Lanjutkan daftar tunggu** (membuka isiannya).
  - Kartu ini memakai kamar **semua kos**, apa pun pilihan kos di bilah atas.
- **Pilihan satu kos** (pilihan di bilah atas, tetap sesudah aplikasi dibuka lagi): pemilih kamar Check-in baru, ketiga
  daftar, dan pemilih kamar daftar tunggu (entri tanpa kos) menyebut kos yang ditampilkan dengan tombol besar **Lihat
  semua kos**; tanpa kamar kosong: "Tidak ada kamar kosong di <kos>." (`OneKos`).
- Paling banyak enam tombol besar, urutannya: **Check-in baru** (pilih kamar kosong, lalu Check-in cepat), **Check-out**,
  **Ubah check-in**, **Pembayaran & biaya** (pilih kamar, lalu tampilan singkat sewanya), **Daftar tunggu** (dengan jumlah
  yang menunggu), **Catat pengeluaran**. **Ubah check-in** hanya ada
  bila ia boleh mengoreksi (7.37.1); tanpa izin tombolnya tidak ada dan urutannya merapat.
- Wizard **Sewa baru** (`/sewa/baru`) tertutup untuk mereka (dialihkan ke Catat): panjang, menyimpan uang tanpa kalimat
  konfirmasi, dan sama fungsinya dengan **Check-in baru**. Daftar **Sewa** (`/sewa`) dan halaman sewa yang lengkap (dulu di balik
  **Lihat rincian**) juga tertutup (keputusan pemilik): tidak ada tab, tombol, atau tautan ke sana, dan alamatnya
  mengantar ke layar pertama.
- Kartu di daftar Check-out / Ubah check-in / Pembayaran & biaya belum menerima ketukan setengah detik sesudah daftarnya muncul.
  Sesudah satu diketuk tertulis "Membuka kamar X…" dan kartunya tidak menerima ketukan lagi (halaman sewa bisa butuh
  beberapa detik pada sinyal lemah).
- **Dua kos tampil**: nama kamar ditulis "1 · <nama kos>" di daftar, kartu peringatan, tampilan satu sewa, judul lembar,
  dan kalimat sebelum menyimpan (`roomWithKos`).
- Di bawah tombol: percakapan (7.36), hanya kotak pesan dengan **Tempel pesan**, **Kirim foto**, **Kirim pesan**;
  riwayatnya di bawah kotak itu. Tombol cepat percakapan tidak ditampilkan.
- **Check-out** (`/catat?layar=keluar`): kamar yang sedang terisi: kamar, penyewa, "keluar <tanggal>"; ketuk → detail sewa
  dengan lembar checkout (`?action=checkout`).
- **Ubah check-in** (`/catat?layar=ubah`): sewa aktif dan yang check-out paling lama 14 hari lalu, check-in terbaru di
  atas: kamar, penyewa, tanggal, total; ketuk → lembar koreksi (`?action=koreksi`).
- **Pembayaran & biaya** (`/catat?layar=bayar`): semua sewa yang berjalan, urut kamar; yang dipesan ditandai "Dipesan,
  masuk <tanggal>". Sesudahnya sewa yang **sudah keluar tetapi belum lunas** ("sudah keluar <tanggal>", "Belum dibayar
  Rp X"), tanpa batas waktu, supaya uang yang diserahkan saat pergi tetap bisa dicatat. Ketuk → tampilan singkat sewanya,
  tanpa lembar yang langsung terbuka. Sewa yang sudah keluar dan lunas tidak ada di daftar ini.
- Tiap daftar: **Kembali** di kiri atas, kalimat biasa bila kosong, kotak cari hanya bila barisnya lebih dari delapan.
  Menutup lembar yang dibuka dari daftar kembali ke daftar itu.
- **Satu sewa** (`SimpleLeaseView.tsx`, tombolnya ditentukan `simpleActions.ts`): kamar, penyewa, tanggal masuk/keluar, belum
  dibayar, uang jaminan, nama add-on, dan hanya tombol yang berlaku, urutannya:
  - **Terima pembayaran**: ada yang belum dibayar. **Bayar & perpanjang**: sewa berjalan yang sudah lunas.
  - **Terima uang jaminan** (`DepositModal`): sewa berjalan (juga yang dipesan) yang uang jaminan diterimanya masih kurang
    dari yang disepakati; di atasnya tertulis "Uang jaminan belum diterima: Rp X".
  - **Tambah biaya** (`ChargeModal`): sewa berjalan atau selesai (kerusakan yang baru ketahuan). Jumlah yang janggal ditanya,
    lalu kalimat, Tersimpan. Bila biayanya tersimpan tetapi pembayarannya gagal, lembarnya tinggal bertombol **Tutup**
    ("… lalu tekan “Terima pembayaran”"), supaya biayanya tidak tercatat dua kali.
  - **Check-out penyewa**: sewa berjalan yang sudah mulai. Yang belum mulai menulis "Dipesan, mulai <hari tanggal>. Penyewa
    belum masuk."
  - **Ubah check-in**: berizin koreksi; sewa berjalan atau selesai.
  - **Ubah pembayaran** (`SimplePaymentList.tsx` → `EditPaymentModal`): berizin koreksi dan **hanya selama sewanya berjalan**;
    daftar uang sewa itu (jumlah, tanggal, cara, untuk apa), ketuk satu untuk mengubahnya. Di sewa yang selesai atau
    dibatalkan tombolnya tidak ada; bila penyewanya di-check-out di HP lain selagi lembarnya terbuka, simpan ditolak dengan
    penjelasan di atas tombolnya dan yang diketik tetap ada.
  - Sewa yang dibatalkan tidak punya tombol.
- Tombol-tombolnya belum menerima ketukan setengah detik sesudah layarnya muncul.
- Check-out dari kartu percakapan membawa tanggal keluar yang terbaca (`?action=checkout&tanggal=YYYY-MM-DD`, semua
  anggota); lembarnya mulai pada tanggal itu dan semua pemeriksaan tanggal tetap berlaku. Pesan yang menyebut depositnya belum
  dikembalikan menambahkan `&deposit=belum` (7.37.4).
- Tautan lama `/sewa/<id>?action=…` hanya membuka lembar yang tombolnya ada; `pindah`, `tagih`, dan yang tidak dikenal
  menampilkan tampilan singkat saja. **Kembali** pada sewa yang dibuka lewat alamatnya menuju layar pertama (`isFirstPage`).

#### 7.38.2 Ukuran dan cara pakai (`[data-input-only]` di `index.css`, dipasang `AppShell`)
- Teks isi minimal 18 px, label minimal 16 px, angka uang dan judul 22–28 px, kontras 7:1. Tombol minimal 56 px, selebar
  layar di HP, berjarak; satu kolom. Pilihan yang bisa ditekan (jenis sewa, kamar, template pengeluaran, baris hasil pindai)
  paling sedikit 12 px satu sama lain. Salah menekan jenis sewa tidak menghapus apa pun: jumlah dan total yang diketik untuk
  satu jenis kembali bila jenis itu dipilih lagi, dan total yang diisi ulang dari tarif disebut di bawah isiannya. Bilah atas: pilihan kos (satu baris penuh), **Atur**, **Keluar akun** (dengan kata, tanpa logo). Bilah atas ikut
  bergulir (tidak menempel), dan isinya, serta tab bawah berjarak 12 px. Tombol di
  pesan singkat (silang) 56 px. Pil **Versi baru siap** tidak ditampilkan: versi baru dipakai pada pergantian halaman
  berikutnya.
- **Check-in dari pesan** (7.36): kotak "Uang diterima sekarang", peringatannya, dan centang penerimaan ada di isi lembar,
  bukan di baris tombol, supaya formulirnya tidak terjepit dengan huruf besar; menekan simpan tanpa centang menggulir ke
  centang itu.
- **Foto KTP** diunggah sesudah layar **Tersimpan** muncul, tidak menahannya.
- **Huruf HP diperbesar**: tab, baris "label … isi", dan tombol WhatsApp turun baris; halaman tidak bergeser ke samping.
- **Tombol Back HP** menutup satu langkah (lembar, pertanyaan, layar di dalam halaman), bukan meninggalkan halaman
  bersama isiannya (`app/BackStepGuard`, `components/ui/backSteps`). Mengetuk tab atau tautan saat formulir daftar tunggu
  sudah diubah juga ditanya dulu (`useLeaveGuard`).
- **Isian yang dibuang ditanya dulu**: menutup lembar atau formulir yang sudah diketik → "Buang isian?" (**Tetap
  mengisi** tombol besar), juga sesudah lembar check-out ditinggal sebentar untuk **Tambah biaya** atau **Catat deposit**. Pada pertanyaan berbahaya lain, tombol yang aman juga yang besar dan paling bawah.
- **Isian bertahan bila aplikasi ditutup HP**: Check-in baru (dari nol, per kamar), check-in dari daftar tunggu (per
  entri), **Catat pembayaran** (per sewa: tagihan, jumlah, cara, tanggal, catatan), **Catat pengeluaran** yang diketik
  sendiri, dan daftar tunggu baru disimpan di HP
  (`lib/formDraft`, tanpa foto dan tanpa centang, paling lama 24 jam), dimunculkan lagi dengan tombol **Buang isian**.
  Check-in dari daftar tunggu dan pembayaran disimpan sejak lembarnya dibuka (kamera bisa menutup aplikasi sebelum ada yang
  diketik); ditutup sendiri tanpa ada yang diubah, catatannya dibuang. Layar pertama menyebutnya dengan tombol
  **Lanjutkan …**. Isian pembayaran dibuang bila sesudah lembarnya dibuka ada pembayaran baru tercatat di sewa itu (bisa jadi
  uang yang sama);
  hilang sesudah disimpan, dibuang, atau **Keluar akun** (berisi NIK). Tanggal yang dimaksud dipertahankan: check-in
  "hari ini" yang dibuka besoknya tetap tanggal kemarin (disebut di isiannya), "Besok" yang dipilih kemarin menjadi
  "Hari ini".
- Lembar (dialog): **Kembali** di kiri atas menggantikan ×; mengetuk di luar lembar tidak menutupnya; tombol utama di
  paling bawah, **Ubah** lebih kecil di atasnya (tanpa **Batal**: sama dengan **Kembali**). Judul lembar check-out dan
  koreksi menyebut kamar dan nama. Bila keyboard membuat layar pendek (< 600 px), judul dan tombol ikut bergulir.
- **Yang menghalangi simpan** ditulis di kotak di atas tombol simpan ("Belum bisa disimpan: …" / "Belum tersimpan: …"),
  isian yang salah diberi fokus, dan nilai yang diketik tetap ada. Simpan yang gagal di **Bayar & perpanjang** juga
  ditulis di sana. Bila kotak itu menyisakan kurang dari 200 px untuk isian (huruf HP diperbesar), seluruh lembar ikut
  bergulir, seperti saat keyboard terbuka. Jumlah kosong atau nol di **Terima pembayaran** / uang jaminan menulis "Isi
  jumlah yang diterima." Permintaan menyimpan dibatasi 30 detik (unggah foto
  150 detik; semua anggota); sesudah 5 detik tertulis "Sinyal lambat, tunggu."; bila habis waktu: "Mungkin sudah
  tersimpan: periksa dulu". Pembacaan data (dan keanggotaan saat aplikasi dibuka) dibatasi 12 detik, tanpa diulang
  sendiri oleh supabase-js (`db: { retry: false }`, juga pada sambungan yang putus; react-query masih mencoba sekali
  lagi): sesudah itu dianggap tanpa sinyal, dan salinan di HP dipakai (7.35).
- **Jawaban simpan yang hilang** pada check-out dan Ubah pembayaran (perlu internet): bila yang putus adalah jawaban atas
  tulisan yang sudah dikirim, tertulis "Sinyal putus. Mungkin sudah tersimpan: periksa dulu sebelum menyimpan lagi."
  (check-out yang sebagian sudah tercatat dan terputus pada langkah terakhir: "Check-out mungkin sudah tersimpan …"), tidak
  pernah "Belum tersimpan". Percobaan berikutnya yang ditolak sebelum dikirim (tanpa sinyal) membiarkan kalimat itu.
- **Aplikasi tidak bisa memuat** (layar galat): anggota "Hanya input" melihat satu kalimat dan satu tombol **Coba lagi**;
  tanpa teks server dan tanpa **Keluar** (yang akan menghapus salinan di HP). Berlaku juga untuk aplikasi yang macet atau
  baru diperbarui, dengan tambahan tautan **Ke layar awal** (bukan untuk sinyal putus; data Mode Demo yang rusak tetap
  layar biasa).
- **Pilihan Tagihan** di Terima pembayaran menulis sisanya dulu ("sisa Rp X · 17 Okt – 20 Okt"), tanpa nomor tagihan.
- **Keluar** selalu ditanya dulu, juga tombol **Keluar** di halaman Pengaturan tanpa catatan yang menunggu. Tautan **Ganti
  kata sandi** (`/reset-sandi`, bukan salah satu halamannya) tidak ditampilkan; pemilik yang mengganti sandinya.
- **Belum terkirim**: di bilah atas tertulis **Belum terkirim (N)** pada tombol 56 px (bukan ikon), dan di spanduknya
  tombol selebar layar **Lihat yang belum terkirim** / **Lihat yang ditahan**. Tidak ada tombol **Buang** (catatan uang tidak boleh hilang; "tunjukkan HP ini ke pemilik"), dan
  **Keluar akun** ditolak selama masih ada yang belum terkirim. Catatan yang ditahan server menahan yang sesudahnya;
  pemilik bisa membukanya dengan mematikan **Hanya input** sebentar; langkah itu tertulis di kartu yang ditahan.
- Isian uang: papan angka, pemisah ribuan, dan jumlahnya **ditulis dengan huruf** di bawahnya
  (`domain/terbilang.ts`, "tujuh ratus lima puluh ribu rupiah"). Jumlah yang ditempel dengan sen ("250.000,00") dibaca tanpa
  sennya; tanda minus dibuang; angka di atas Rp 99.999.999.999 tidak diterima (tombol tertahan; juga "Harga paling tinggi"
  di daftar tunggu). Mengetuk isian uang yang sudah terisi memilih seluruh angkanya, jadi angka yang diketik menggantikan,
  bukan menambah di belakang. Membetulkan satu angka di tengah tidak memindahkan kursor ke belakang.
- Tanggal dipilih, dengan tombol **Hari ini** / **Besok** bila masuk akal.
- **Tanggal yang janggal** (`entryDateWarning`) harus dicentang dulu: check-out, pengeluaran, dan biaya yang dibayar nanti lebih dari 3
  hari ke depan; pengeluaran lebih dari 60 hari ke belakang; pembayaran, uang jaminan, dan check-out lebih dari **7** hari ke
  belakang (bulan yang salah mengeluarkan uangnya dari hitungan hari ini, atau menghanguskan malam yang sudah dibayar). Uang yang diterima **tidak boleh** bertanggal sesudah hari ini: galat di samping isiannya, bukan centang
  (pembayaran, uang jaminan, biaya tambahan yang dibayar sekarang; aturan database 7.37.2 untuk semua yang bukan
  pemilik/admin). Kalimat konfirmasi selalu menyebut tahun.
- **Ubah pembayaran** tidak punya kolom deposit (7.26) untuknya: uang yang diterima hari ini akan bertanggal pembayaran lama dan
  deposit yang disepakati ikut berubah tanpa disebut. Jalannya **Terima uang jaminan**.
- **Potongan uang jaminan** saat check-out: "Kembalikan ke penyewa" mengikuti potongan yang diketik; yang membuat
  **Selesaikan checkout** mati ditulis di kotak di atas tombolnya ("Belum bisa diselesaikan: …").
- **Terima pembayaran** menyebut untuk sewa periode mana (ringkasan tagihan dan kalimat konfirmasi).
- Tombol **Hari ini** / **Besok** berjarak 12 px dari isian tanggal di atasnya.
- **Sebelum menyimpan uang**: seluruh isian dalam satu kalimat (`domain/saveSentence.ts`) dengan **Ubah** dan **Simpan**
  (check-in, check-out, koreksi, pengeluaran, pembayaran, uang jaminan, biaya tambahan, bayar & perpanjang, ubah pembayaran). Uang yang dikembalikan ke penyewa (jaminan atau sewa) menyebut kamar dan namanya. Deposit juga ditulis dengan huruf; tagihan berikutnya menyebut harga sewa seterusnya bila ikut berubah, dan
  deposit beserta cara bayarnya atau "belum diterima"; deposit disepakati yang berubah disebut dari dan menjadinya. **Ubah
  pembayaran** yang jumlahnya berubah menyebut "Sisa tagihan sesudahnya Rp X." atau "Tagihan menjadi lunas.". **Ubah tanggal mulai** (7.6) tidak ditampilkan: sama dengan Tanggal
  masuk di Ubah check-in. **Anggap lunas** (selisih jadi diskon) juga tidak: itu keputusan pemilik/admin. Di **Bayar & perpanjang** karena itu
  tidak ada **Tambahan & diskon** (listrik atau denda dicatat lewat **Tambah biaya**), dan perpanjangan dengan diskon atau bertotal
  Rp 0 ditolak (`issueInvoice`). Cara bayar **Lainnya** tidak ditawarkan di mana pun ia mencatat uang: tidak masuk hitungan tunai
  maupun transfer, dan ia tidak bisa membetulkannya. Begitu pula kelebihan sebagai Pemasukan
  Lain: pembayaran di atas sisa tagihan ditolak di samping isiannya ("Mungkin kelebihan angka nol …"). Check-in yang dibayar
  sebagian menulis uang yang diterima dengan huruf dan menyebut yang belum dibayar. Kalimat itu
  datang **sesudah** semua penjaga yang sudah ada (centang penerimaan uang, peringatan 7.37.4, foto bukti wajib), tidak
  menggantikannya.
- **Yang tidak bisa ia lakukan dari layar mana pun** (keputusan pemilik): memindahkan penyewa ke kamar lain, mengubah
  pembayaran sewa yang sudah selesai atau dibatalkan, mengubah tanggal atau harga satu tagihan di luar Ubah check-in,
  menambah/mengubah/menghapus add-on, mengirim pengingat WA, dan menu lain di halaman sewa yang lengkap.
- **Nanti: Pindah kamar untuknya.** Fitur ini milik pemilik dan akan dibukakan belakangan, **dengan pencarian bug tersendiri**
  sebelum dipakai (kamar salah ditekan, harga kamar baru, tagihan dan jaminan yang sudah ada, dua HP sekaligus, sinyal
  putus). Bentuk sederhana lembarnya masih ada di `MoveRoomModal` (harga yang disepakati tetap; kalimatnya menyebut kamar
  asal, kamar tujuan, dan harga), tetapi tidak ada jalan ke sana.
- **Tagihan berikutnya yang mengganti jenis/harga sewa** (tanpa antrean offline): tiap lembar memakai satu id tagihan
  (`IssueInvoiceInput.invoiceId`). Bila jawabannya hilang dan Simpan ditekan lagi, tagihan yang sudah tersimpan itu yang dilanjutkan;
  isian yang sudah berbeda, atau tagihan yang belum tampak di layar, ditolak. Bila tagihannya tersimpan tetapi sewanya gagal
  diperbarui, lembarnya selalu tertutup dengan "Jangan buat tagihan lagi" (semua anggota).
- **Check-out yang terputus di tengah**: pesannya menyebut yang sudah tersimpan (mis. pengembalian uang jaminan) dan bahwa
  check-out-nya belum; menekan **Selesaikan checkout** lagi hanya mencatat sisanya (`CheckoutPartialError`), dan kalimatnya
  menyebut yang tersimpan sebelumnya. Sebelum menulis, sewa dan uang jaminan yang dipegang dibaca ulang: sewa yang sudah
  dibatalkan atau selesai di HP lain, atau jaminan yang sudah dikembalikan, ditolak (semua anggota).
- **Sesudah menyimpan**: layar **Tersimpan** yang menyebut apa yang tersimpan, dengan satu tombol **Kembali ke awal**
  (daftar tunggu memakai layar tersimpannya sendiri; sesudah jadi check-in ia juga
  menyebut total dan uang yang diterima). **Back** HP di layar itu sama dengan tombolnya. Bila masih ada catatan yang menunggu sinyal (7.35), layarnya
  menambahkan "Belum terkirim. Akan terkirim sendiri saat ada sinyal."
- **Salah tekan dua kali** (`useSettled`): juga isi lembar yang baru dibuka dan tiap layar daftar tunggu tidak menerima
  ketukan setengah detik; tombol simpan mati selagi menyimpan dan kunci di kode menolak simpan kedua; tombol yang baru
  muncul di tempat tombol yang baru ditekan (Simpan di bawah kalimat, Kembali ke awal, isi bawah lembar sesudah berganti)
  belum menerima ketukan selama setengah detik. Sesudah lembar tertutup, seluruh halaman juga tidak menerima ketukan
  setengah detik (`components/ui/tapShield`), supaya ketukan kedua tidak mengenai tab di bawahnya; begitu juga sesudah
  **Kembali ke awal**.

#### 7.38.3 Daftar tunggu (`/daftar-tunggu`, `features/rencana/SimpleWaitlistPage.tsx`)
- Anggota "Hanya input" boleh menambah, mengubah, membatalkan (tidak menghapus), dan menjadikannya check-in, dalam bentuk
  besar: nama, HP, NIK (boleh kosong), kapan masuk, berapa lama; tanggal keluar dihitung aplikasi. Perencana
  (`/rencana`) tetap tertutup. Entri yang sewanya kemudian dibatalkan tertulis "Sewa dibatalkan" dan bisa dikembalikan
  dengan **Masukkan lagi ke daftar** (status menunggu, tautan ke sewa itu dilepas; `setEntryStatus` membaca ulang sewanya).
- Check-in dari daftar tunggu yang tersimpan di HP dibuang bila data entrinya (nama, HP, NIK, kartu, tanggal, jenis,
  jumlah) sudah diubah sesudahnya: formulirnya diisi dari entri yang baru.
- **Check-in baru untuk orang di daftar tunggu**: bila nomor HP, NIK, atau namanya sama dengan entri yang masih menunggu,
  lembarnya bertanya "… ada di daftar tunggu. Ini orang yang sama?" dan belum bisa disimpan sebelum dijawab; **Ya** menandai
  entrinya dapat kamar, **Bukan** membiarkannya (nama bisa kebetulan sama).
- **Check-in dari daftar tunggu tanpa sinyal** yang ditahan karena entrinya sudah berubah: **Tetap kirim perubahan saya**
  hanya ditawarkan selagi entri di server masih menunggu (diperiksa lagi tepat sebelum dikirim). Bila sudah di-check-in atau
  dibatalkan dari HP lain, catatannya tetap di antrean untuk ditunjukkan ke pemilik.
- Kolom `waitlist.nik` (16 digit) dan `waitlist.tenant_prefill` (hasil pindai KTP) dibawa ke check-in, juga ke **Pesan**
  (7.7) milik pemilik/staf: penyewa lama dengan NIK itu dipakai (yang kosong dilengkapi), penyewa baru mendapat datanya.
- Bila NIK / nomor di isian berbeda **lebih dari dua karakter** dari kartu yang dipindai, itu orang lain: data dan foto
  kartu tidak disimpan untuknya (berlaku juga di Check-in cepat dan Sewa baru, semua anggota).
- Yang dinilai adalah **semua yang dibaca dari kartu**, juga yang tidak dicentang di layar periksa
  (`isOtherPersonCard`; juga bila nomor yang diketik, walau hanya beda satu-dua angka, adalah milik penyewa lain): tanpa dua nomor untuk dibandingkan, namanya yang dibandingkan (nama panggilan atau salah eja
  sedikit tetap orang yang sama). Bila orang lain, tidak ada data maupun foto yang dipakai dan layarnya mengatakannya;
  mengganti nilai dengan mencentangnya sendiri tetap boleh. NIK yang diketik ulang menjadi nomor yang sama sekali lain
  membuang kartunya; di **Pesan**, di check-in dari daftar tunggu, dan di **Ubah data** daftar tunggu, mengganti nama menjadi
  orang lain juga membuang NIK dan kartu entri itu, dan layarnya mengatakannya (nama lama diketik lagi mengembalikannya).

#### 7.38.4 Pindai KTP: hanya Claude
- Untuk anggota "Hanya input" (dan formulir daftar tunggunya) pemindai terkunci ke pembaca Claude: tanpa pilihan pembaca;
  tanpa internet tidak ada yang dibaca; bila gagal atau tidak terbaca ditawarkan **Coba lagi** atau **Isi dengan
  mengetik** (`DocumentScanner engineLock`).

#### 7.38.5 Ubah check-in dan "Batalkan check-in ini"
- Layar koreksi (7.37.3) memakai ukuran dan kalimat di atas. Bila tanggal bergeser, `quantity` tagihan ikut.
- **Batalkan check-in ini** (di paling bawah, terpisah dan kecil; hanya sewa aktif; untuk yang boleh mengoreksi tetapi
  bukan pemilik/admin, yang sudah punya "Batalkan sewa"): satu kalimat penjelasan, konfirmasi yang menyebut kamar dan
  nama penyewa, lalu `public.cancel_mistaken_checkin(p_lease_id, p_expected_start)`. Perlu internet.
  - Hanya untuk check-in yang baru: tanggal masuk dan hari dicatatnya paling lama **7** hari lalu (`CANCEL_CHECKIN_MAX_DAYS` dan
    `v_max_days` di database; angkanya keputusan pemilik). Lebih lama dari itu tombolnya diganti kalimat "minta pemilik/admin":
    membatalkan sewa lama akan menghanguskan utangnya.
  - Sewa menjadi `cancelled`, akhirnya paling lambat kemarin (tidak sebelum tanggal masuk), dengan catatan "Check-in
    dibatalkan karena salah input (tanggal)". Entri daftar tunggu yang sudah ditandai dapat kamar oleh sewa itu kembali
    menunggu (langkah dari aplikasi; bila gagal, layarnya bilang "tunjukkan ke pemilik"). Bila jawaban pembatalan hilang,
    aplikasi membaca ulang sewanya: sudah batal → dianggap berhasil (entri daftar tunggu ikut dikembalikan); tidak bisa
    dibaca → "Mungkin sudah dibatalkan … periksa; kalau tombolnya masih ada, tekan sekali lagi … periksa juga Daftar
    tunggu", tidak pernah "belum". Tagihan tanpa pembayaran menjadi void. **Tidak ada yang dihapus**: pembayaran
    tetap tercatat. Sisa tagihan yang sudah dibayar sebagian **tidak ditagih lagi**: sewa yang dibatalkan tidak punya utang di
    halaman sewa, Dashboard, Laporan, dan Tanya AI, dan tidak bisa menerima pembayaran atau uang jaminan, di-check-out, atau diperpanjang lagi. Pembayaran apa pun (sewa, uang jaminan, lainnya) yang dicatat offline untuk sewa
    yang sementara itu dibatalkan ditahan di Belum terkirim.
  - Sesudahnya: "Sewa dibatalkan. Uang Rp X yang sudah tercatat tetap ada; pemilik akan memeriksanya." atau "Sewa
    dibatalkan. Tidak ada uang yang tercatat." (X = uang diterima, tanpa potong jaminan, dikurangi yang sudah dikembalikan.)
    Bila ada uang yang tercatat, pertanyaannya dan layar sesudahnya menambahkan "Kalau check-in ini dimasukkan lagi, beri tahu
    pemilik: uangnya akan tercatat dua kali." Uangnya tetap tercatat dan dihitung. Pemilik melihatnya di Cek uang (7.37.5).
  - Tanggal masuk sudah diubah perangkat lain → SQLSTATE WB002. Mode Demo: `LocalRepo.cancelMistakenCheckin` sama.
- Uji: `features/intake/simpleSave.test.tsx`, `simpleStays.test.ts`, `domain/terbilang.test.ts`, `saveSentence.test.ts`,
  `lib/repo/localRepo.cancelCheckin.test.ts`, `supabase/tests/38-bibi.sql`, `e2e/bibi-awal.spec.ts`,
  `e2e/daftar-tunggu-bibi.spec.ts`, `components/ui/Modal.simple.test.tsx`, `app/BackStepGuard.test.tsx`,
  `lib/supabaseTimeout.test.ts`, `features/rencana/BookingSheet.test.tsx`, `SimpleWaitlist.test.tsx`,
  `features/intake/SimpleStayList.test.tsx`, `features/leases/simpleMoney.test.tsx`, `lib/repo/localRepo.staff.test.ts`,
  `features/quick/checkinRecovery.test.tsx`, `features/quick/otherCard.test.tsx`, `features/intake/SimpleHome.test.tsx`,
  `features/quick/scanUpload.test.tsx`, `features/leases/SimpleLeaseView.test.tsx`, `lib/offline/syncGuards.test.ts`,
  `e2e/bibi-temuan.spec.ts`, `features/leases/simplePage.test.tsx`, `features/leases/simpleActions.test.ts`,
  `app/inputOnly.test.ts`, `app/InputOnlyGuard.test.tsx`, `e2e/bibi-keputusan-a.spec.ts`,
  `features/intake/simpleLists.test.tsx`, `features/intake/checkoutLink.test.tsx`, `components/ErrorScreen.online.test.tsx`,
  `features/intake/loadFailed.test.tsx`, `features/outbox/OutboxPage.test.tsx`, `e2e/bibi-layar-besar.spec.ts`.


### 7.39 Riwayat staf (1 Jan 2027)
- **Permintaan pemilik**: "setiap kali bibi melakukan sesuatu di aplikasinya, saya punya catatan berurutan di sisi saya".
- Halaman `/laporan/riwayat-staf` (`features/reports/StaffActivityPage.tsx`, logika `staffActivity.ts`), **hanya pemilik dan
  admin**. Staf melihat "Tidak memiliki akses" tanpa ada yang dimuat; anggota "Hanya input" dialihkan ke Catat (7.38).
  Dibuka dari Laporan, Cek uang, dan kartu di Dashboard. Gaya halaman pemilik, bukan layar besar.
- **Sumber**: hanya `audit_log` (6.3). Tidak ada perubahan database. Kalimat sebelum → sesudah dan kalimat hapus dari
  `settings/audit/auditSummary.ts`. Catatan **baru** (pembayaran, pengeluaran, tagihan, biaya, add-on, daftar tunggu)
  ditulis sendiri oleh `staffActivity.ts`, dengan daftar kata cara bayarnya sendiri (`METHOD_WORD`): label atau cara
  bayar baru harus ditambah di sana juga.
- **Kos**: halaman ini tidak mengikuti pilihan kos di aplikasi (berbeda dengan Cek uang); semua kos tampil.
- **Siapa**: anggota yang sekarang bukan pemilik/admin, ditambah yang sudah dikeluarkan dan bukan pemilik/admin saat
  dikeluarkan. Perubahan tanpa pengguna (operator, `check-proof`) tidak tampil. Filter **Semua staf** atau satu orang.
- **Hari**: **Hari ini**, **Kemarin**, **7 hari** (awal), **30 hari**, menurut hari WIB. Terbaru di atas, per hari.
  100 baris data, **Muat lebih banyak** +100, paling banyak 1000. Semua pilihan tersimpan di alamat; kedua centang hanya
  menyaring yang sudah dimuat. Aplikasi yang dibuka lagi sesudah tengah malam menghitung hari dari hari yang baru.
- **Hanya perbuatan orang itu**: sebelum → sesudah hanya untuk isian yang diubah baris data orang itu sendiri; perubahan
  orang lain di antara dua simpannya tidak ikut tertulis atas namanya.
- **Beberapa baris sejenis dalam satu tindakan**: tiap perubahan menyebut miliknya (**Pembayaran Sewa** /
  **Pembayaran Deposit**, nomor tagihan, nama add-on; yang namanya sama diberi nomor (1), (2)). Perubahan add-on selalu
  menyebut nama add-onnya. Check-in yang deposit diterimanya berbeda dari yang disepakati menyebut keduanya. Pindah
  kamar yang sekaligus memakai harga kamar baru tetap berjudul **Pindah kamar**.
- **Satu baris per tindakan**: jam (WIB), siapa, apa, kamar dan penyewa, jumlah dan cara bayar, tanggal uang bila berbeda
  dari hari dicatatnya. Koreksi ditulis sebelum → sesudah. **Dibatalkan**, **Tagihan dibatalkan**, dan **Dihapus** diberi
  tanda. Yang tidak dikenali tetap tampil dengan kalimat umum; tidak ada baris data yang dibuang. Halaman ini tidak
  menjumlahkan uang (itu tugas Cek uang).
- **Penggabungan** (audit_log tidak punya nomor tindakan, jadi ini perkiraan): orang yang sama, jarak antarbaris paling
  lama **20 detik** (`ACTION_GAP_MS`), dan sewa yang sama (atau penyewa yang sama selama sewanya belum ada). Tetap jadi
  tindakan terpisah: pembayaran kedua dengan jenis sama untuk tagihan yang sama; isian yang diubah dua kali (jumlah,
  total, harga, deposit, cara bayar, tanggal bayar, rencana keluar, tanggal keluar, kamar, plat); pembayaran di samping
  Rencana keluar, Nomor kendaraan, atau Pindah kamar (masing-masing disimpan sendiri); Rencana keluar yang disimpan
  sendiri dan catatan sewa yang ditulis ulang (bukan ditambah) selalu satu baris; akhir sewa yang sudah diubah sebelum
  tagihan sewa baru, check-out, atau pembatalan (atau diubah lagi sesudah perpanjang); apa pun yang
  mengubah, membatalkan, atau menghapus baris yang baru dibuat (selain status tagihan dan unggahan foto); check-in,
  check-out, pembatalan, atau tagihan kedua. Akibatnya:
  - dua tindakan berbeda pada satu sewa dalam 20 detik yang tidak terkena aturan di atas (mis. terima pembayaran lalu
    check-out, atau antrean offline yang terkirim sekaligus) bisa tampil sebagai satu baris; semua uangnya tetap disebut;
  - satu simpan yang sangat lambat (lebih dari 20 detik antarlangkah) bisa tampil sebagai dua baris;
  - pengeluaran tanpa sewa selalu satu baris per catatan, juga yang disimpan sekaligus.
  Aksi paling awal di halaman yang mungkin terpotong batas muatan ditahan sampai **Muat lebih banyak** (juga di batas
  1000 baris). Di batas itu halaman menunjuk ke **Pengaturan → Riwayat perubahan** untuk yang lebih lama.
- **Tidak disebut satu per satu**: hasil cek bukti bayar yang direset database saat pembayaran dikoreksi
  (`proof_status`, `proof_note`, `proof_checked_at`); data penyewa kosong yang dilengkapi saat check-in (NIK, alamat,
  dsb.; juga jenis identitas bila belum ada nomor dokumen sama sekali) ditulis sebagai **Data penyewa dilengkapi**. Kamar yang diganti ke/dari Perbaikan berjudul **Status kamar**.
- **Hanya uang**: pembayaran, pengeluaran, tagihan, biaya, deposit, check-in (harga), dan perubahan harga atau total.
  **Hanya perubahan & pembatalan**: data tersimpan yang diganti, dibatalkan, di-void, atau dihapus. Mengisi yang tadinya
  kosong (plat, rencana keluar, HP) dan akibat wajar suatu tindakan (status tagihan sesudah dibayar, akhir sewa sesudah
  perpanjang atau check-out) bukan perubahan.
- Ketuk baris → `/sewa/<id>` bila sewanya masih ada; selain itu bukan tautan.
- **Kamar dan kos adalah yang berlaku saat tindakan itu**: dari baris sewa tindakan itu sendiri; tindakan tanpa baris
  sewa (mis. terima pembayaran) memakai pindah kamar yang tercatat sesudahnya (oleh siapa pun, sejak hari pertama yang
  ditampilkan; paling banyak 1000 perubahan sewa terbaru), kalau tidak ada memakai kamar sekarang. Nama kamar, kos, dan penyewa adalah nama yang sekarang (yang
  sudah dihapus: dari riwayat).
- **Jam adalah saat catatan tiba di server.** Yang dicatat tanpa internet (7.35) memakai jam terkirimnya; ditulis juga di
  halaman.
- **Tidak ada jejaknya, jadi tidak tampil**: pesan chat Catat (`intake_messages`), unggah atau hapus foto tanpa perubahan
  baris data, pemakaian scan/AI, membuka atau membagikan sesuatu (WA, nota), masuk/keluar akun, dan catatan offline yang
  belum terkirim, ditahan, atau ditolak server.
- **Perlu internet** (`audit_log` tidak disimpan di HP): tanpa internet tampil galat dengan **Coba lagi**. **Mode Demo
  tidak mencatat riwayat**, jadi halamannya kosong dan menyebutnya.
- Uji: `features/reports/staffActivity.test.ts`, `StaffActivityPage.test.tsx`, `e2e/riwayat-staf.spec.ts`.

### 7.40 Pilihan staf langsung di layar Undang (2 Jan 2027)

Sebelumnya "Hanya input" dan "Boleh koreksi harga & tanggal" hanya bisa dinyalakan di baris anggota, setelah ia
bergabung: di antaranya ia melihat aplikasi staf biasa. Sekarang pemilik/admin memilihnya saat membuat kode.

- **Layar Undang anggota**: setelah peran **Staf** dipilih muncul kotak "Untuk staf ini" dengan dua pilihan (label dan
  penjelasan yang sama dengan di daftar anggota), keduanya mati sampai dicentang. Untuk peran Admin kotak itu tidak ada
  dan tidak ada pilihan yang dikirim, juga bila sempat dicentang untuk Staf lalu peran diganti.
- **Layar kode** dan daftar **Undangan menunggu** menyebut apa yang dibawa kode: "Staf · Hanya input · Boleh koreksi
  harga & tanggal".
- **Basis data**: kolom `invitations.input_only` dan `invitations.can_correct` (awal false; CHECK
  `invitations_staff_access_check`: hanya untuk peran staf). `create_invitation_with_access` menolak pilihan untuk kode
  Admin ("Hanya staf yang bisa dibatasi ...") dan pilihan yang kosong; hanya pemilik/admin yang boleh memanggilnya.
  `join_with_code` menyalin keduanya ke baris anggota baru. Orang yang sudah menjadi anggota dan memasukkan kode itu
  tidak berubah, dan kodenya tetap menunggu orang yang dituju. Tabel `invitations` tetap tanpa izin INSERT/UPDATE untuk
  pengguna: pilihan pada kode yang menunggu tidak bisa diubah, hanya dibatalkan.
- Setelah bergabung, kedua pilihan tetap bisa diubah di daftar anggota seperti biasa (7.36.4, 7.37).
- **Mode Demo**: pilihan tersimpan di baris undangan, tetapi undangan baru berfungsi di Mode Online.
- Uji: `supabase/tests/39-undangan.sql`, `MembersCard.test.tsx`.

### 7.41 Staf untuk satu kos (2 Jan 2027)

Pemilik/admin bisa mengikat seorang **staf** ke satu kos: ia hanya melihat dan mencatat untuk kos itu. Kosong (`null`) =
semua kos, seperti sebelumnya, dan itu keadaan awal setiap anggota. Pemilik dan admin selalu melihat semua kos.

- **Kolom**: `organization_members.property_id` dan `invitations.property_id` (CHECK `..._property_check`: hanya untuk peran
  staf). FK `(org_id, property_id)` ke `properties` memakai **ON DELETE RESTRICT**, bukan SET NULL: kosong berarti semua kos,
  jadi menghapus kos tidak boleh diam-diam membuka kos lain. Kos yang masih dipegang seorang staf atau sebuah kode yang
  menunggu tidak bisa dihapus (23503). Kode yang sudah terpakai, atau kedaluwarsa lebih dari satu jam, tidak menahan:
  trigger `properties_release_dead_codes` mengosongkan kosnya saat kos dihapus (nilai lama tetap ada di riwayat).
- **Mengatur**: `set_member_property(p_org_id, p_user_id, p_property_id)`, pemilik/admin saja, target harus staf, tidak untuk
  diri sendiri, kos harus milik organisasi itu ("Kos tidak ditemukan."); `null` melepas batas. Peran pemanggil diperiksa
  setelah kunci organisasi didapat. `set_member_role` mengosongkan kos bila perannya bukan staf lagi.
- **Kode undangan**: `create_invitation_for_kos(..., p_property_id)` membawa kos; `join_with_code` menyalinnya ke anggota baru.
  Kode admin dengan kos ditolak ("Hanya staf yang bisa dibatasi ke satu kos."). `create_invitation_with_access` dan
  `create_invitation` tetap ada untuk versi aplikasi lama dan membuat kode untuk semua kos.
- **Membaca**: `properties` dan `rooms` dibatasi oleh database ke kosnya saja.
- **Menulis**: kebijakan RESTRICTIVE `<tabel>_one_kos_<perintah>` pada rooms, leases, lease_addons, invoices, payments,
  expenses, waitlist dan tenants. Untuk update, baris lama **dan** baris baru harus milik kosnya: baris tidak bisa
  dipindah keluar, baris kos lain tidak bisa ditarik masuk. `property_id` pada sewa, tagihan dan pembayaran hanyalah
  salinan, jadi `row_in_my_kos` juga memeriksa kos dari kamar, sewa dan tagihan yang dirujuk (pengeluaran dan daftar tunggu: sewanya).
  - Pengeluaran "Bersama" dan calon penyewa "Kos mana saja" (`property_id` kosong) menyangkut semua kos: staf ini tidak
    bisa menambah atau mengubahnya.
  - Penyewa dipakai bersama: ia boleh menambah dan mengubah penyewa kosnya dan penyewa tanpa kos.
- **Fungsi**: `redate_lease`, `revise_checkout` dan `cancel_mistaken_checkin` menjawab "Sewa tidak ditemukan." untuk sewa kos
  lain, `recalc_invoice_status` "Tidak memiliki akses."; tidak ada yang berubah. RLS menyembunyikan baris dari sebuah update
  tanpa galat, jadi `redate_lease` dan `revise_checkout` juga memeriksa hasil tulisannya: batas yang dipasang saat panggilan
  menunggu kunci tidak berakhir dengan "tersimpan" palsu. Bila tagihan sewa itu tercatat di kos lain (data impor), koreksi
  tanggal dan pembatalan check-in ditolak utuh ("Sebagian tagihan sewa ini tidak bisa Anda ubah ..."); pemilik/admin bisa.
- **Aplikasi**: halaman Penyewa staf ini berisi penyewa kosnya, penyewa tanpa kos, dan penyewa kos lain yang punya sewa di
  kosnya (tidak ada pilihan "Semua kos" untuk mencari lebih jauh). Saat check-in, pesan kamar, atau sewa baru atas nama
  penyewa kos lain, layar berkata bahwa NIK, data, dan foto KTP dari isian itu tidak disimpan. Menghapus kos yang masih
  dipegang staf atau kode menyebut sebabnya dan ke mana harus pergi (Pengaturan, bagian Anggota).
- Pembantu: `member_property(org)` (kos pemanggil, `null` = tanpa batas) dan `can_use_property(org, kos)`.
- **Belum dibatasi di versi ini** (sengaja, versi kecil yang aman):
  1. Sewa, tagihan, pembayaran, pengeluaran, penyewa, daftar tunggu dan data historis kos lain **masih terbaca lewat API**;
     aplikasi yang menyaring tampilannya. Penjaga database (jaminan yang dipegang, sewa yang sudah selesai atau
     dibatalkan) dan nomor tagihan (unik per organisasi, dihitung di HP) perlu melihat semua baris: menyembunyikannya
     membuat penjaga itu lolos keliru dan nomor bertabrakan. Jadi ini pembatas kerja, bukan kerahasiaan angka.
     "Hanya input" tetap berlaku di atasnya (7.36.4).
  2. **Penyewa dan foto tidak terikat ke satu kos**: menghapus penyewa tanpa sewa mengikuti aturan lama (staf biasa boleh, juga
     penyewa kos lain; "Hanya input" tidak), sewa di kosnya boleh memakai penyewa kos lain yang datang lagi, dan path
     foto KTP, struk dan bukti hanya memuat organisasi.
  3. **Pemeriksaan foto bukti** (Edge Function `check-proof`, 7.36): HP setiap anggota, juga staf ini, meminta pemeriksaan ulang
     foto yang masih "pending" dari semua kos. Yang ditulis hanya putusan sistem (`proof_status`, `proof_note`,
     `proof_checked_at`), bukan pilihan anggota itu.
  4. **Satu perintah yang sudah menunggu kunci baris** saat batas dipasang masih dinilai dengan keadaan waktu ia mulai, sama
     seperti saat anggota dihapus (`remove_member`); perintah berikutnya sudah dibatasi.
- Uji: `supabase/tests/40-satu-kos.sql` (dua kos, tiap tabel dari kedua sisi, baris yang berbohong soal kosnya, RPC, kode,
  hapus kos, dua sesi bersamaan, skema dijalankan ulang); `src/features/satuKos.pages.test.tsx` (nomor tagihan, kos yang dicatat,
  penyewa kos lain, halaman Penyewa, pengeluaran), `src/hooks/useOrg.satuKos.test.tsx`, `e2e/satu-kos.spec.ts`.
