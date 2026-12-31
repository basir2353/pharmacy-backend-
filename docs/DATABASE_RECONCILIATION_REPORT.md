# HERA Backend Database Reconciliation Report

**Date:** 2026-12-28
**Repository:** `E:\Dev\HERA-COMPANY\backend` (branch `main`, HEAD `6642eec`)
**Database target inspected (read-only):** local PostgreSQL at `127.0.0.1:5436` (`.env` untouched; zero writes executed)

---

## 1. Executive Summary

| Area | Status | Outcome |
|---|---|---|
| Existing Git modifications (`Reminder` in `prisma/schema.prisma`) | **Preserved** | Unstaged removal of `memberId`/`memberName` and doc comment on `familyMemberId` matches live DB and `src/` |
| `prisma/migrations/20261228120000_admin_schema_reconciliation/migration.sql` | **Fixed & Ready (not applied)** | Rewritten as LF-only, transactional, lock/statement-timeout guarded, preflight-checked, idempotent, strictly additive DDL |
| Controlled-medicine classification | **Resolved safely** | `Product.controlled` changed to nullable `Boolean?` in both `prisma/schema.prisma` and `migration.sql` (`NULL` = unclassified pending pharmacist review; zero unknown medicines silently marked `false`) |
| PromoCode targeting & history | **Verified & Preserved** | Only 1 row exists (`HERA1`, `discount = 8.9`, `active = true`). `storeIds` default `'[]'::jsonb` means **all stores** in `src/services/promos.ts`. Live DB has **0** discounted orders and **0** promo hits in `OrderActivity`, `OrderCharge`, `AuditLog` |
| 9 missing applied migrations (2026-12-27) | **Documented (NOT invented)** | Absent from repo, git history, reflog, stashes, and worktrees. Exact live checksums, tables, enums, columns, indexes, FKs, and seeded rows recorded below. **Preserved untouched.** |
| `20261215180000_rider_payout_ledger` (pending) | **BLOCKED — Do NOT apply** | Abandoned legacy schema (`RiderPayRule`, `RiderLedgerEntry`) with hardcoded `100.00%` `INSERT` rule that conflicts with `Setting.riderPayoutConfig = {}` and `OpsConfig.riderSharePercent = 80` |
| `20261223150000_medicine_equivalent` (pending) | **Safe additive DDL (audited)** | Matches `prisma/schema.prisma` and `src/routes/compare.ts`. No FKs/CHECKs/IF NOT EXISTS; overlaps conceptually with 2026-12-27 `MedicineEquivalence*` tables |
| Family healthcare indexes (`CustomerAllergy`, `CustomerMedication`) | **Protected** | Did **NOT** re-add legacy non-family unique indexes from `prisma migrate diff`; live partial unique indexes from `20261221002000_family_healthcare_profiles` stay intact |
| Static SQL checks & `prisma validate` & `tsc --noEmit` | **Passed** | All checks clean (details in Section 9). `prisma generate` hit host DLL `EPERM` lock (`query_engine-windows.dll.node`) |
| Database writes / migrations executed | **None** | Strictly read-only inspection only. Deployment requires explicit approval |

---

## 2. Files Changed

| File | Change |
|---|---|
| `prisma/schema.prisma` | Preserved pre-existing unstaged `Reminder` edit (`familyMemberId` doc comment; removed dead `memberId`/`memberName`). Changed `Product.controlled` from `Boolean @default(false)` to nullable `Boolean?` with doc comment (`Null = unclassified`). |
| `prisma/migrations/20261228120000_admin_schema_reconciliation/migration.sql` | Replaced draft SQL with LF-only, transactional (`BEGIN`/`COMMIT`), `SET LOCAL lock_timeout = '5s'`, `SET LOCAL statement_timeout = '60s'`, preflight-checked, idempotent, strictly additive SQL. Changed `Product.controlled` to nullable `BOOLEAN` (no `DEFAULT false`). |
| `docs/DATABASE_RECONCILIATION_REPORT.md` | This consolidated final report. |

**Deliberately NOT modified:**
- `prisma/migrations/20261215180000_rider_payout_ledger/migration.sql` (committed migration; left untouched to preserve checksums in other environments)
- `prisma/migrations/20261223150000_medicine_equivalent/migration.sql` (committed migration; left untouched to preserve checksums in other environments)
- `.env`, `_prisma_migrations`, and all database rows/objects
- All pre-existing files in `src/`

---

## 3. Forensic Inventory: 9 Missing Applied Migrations

All 9 migrations were applied to the local database on **2026-12-27** from a branch/clone not present in `main` or `origin/main`. Full git inspection (`git log --all`, `git reflog`, `git stash list`, `git worktree list`, `git fsck --unreachable`) confirmed **zero** SQL copies exist in this repository. No SQL was invented and `_prisma_migrations` was not touched.

| Migration Name | SHA-256 Checksum (`_prisma_migrations`) | Applied At (UTC) |
|---|---|---|
| `20261224120000_chat_clinical_foundations` | `9f7bee153578ec33e7c136173320d7f7eb9ef2ac1440b61d2961833e38ee4abd` | `2026-12-27T13:38:02.070Z` |
| `20261224130000_loyalty_foundation` | `b2bfd0fda94d3830709d792e884c8ec574a770419da8776a92f3e52473f825a4` | `2026-12-27T13:38:02.320Z` |
| `20261225120000_consultation_scheduling` | `6ccfa2e9f5df0cbf321ed0322af28712ec6a834ac889a6dd537b39a6d4df63fc` | `2026-12-27T13:38:02.493Z` |
| `20261225130000_loyalty_referral_codes` | `1260160f453413d706370415cf83ef73a113ea21fb4273edd9629cecab07989c` | `2026-12-27T13:38:02.521Z` |
| `20261225140000_loyalty_refund_accounting` | `debf5cdddb7c77e1ed32367fb35129ad97e532ca8e2f23a215bfa27a1b9dabb5` | `2026-12-27T13:38:02.640Z` |
| `20261225150000_consultation_policy_configuration` | `f33b2262982f007c791d09f73122b9b1d78cc5240edc24fe807ac76675583a7e` | `2026-12-27T13:38:02.664Z` |
| `20261227120000_consultation_pending_cutoffs` | `702f9654f0a66140dcdbaebb1f3847ef179e7367d1b8694a1f23c68cc9459d50` | `2026-12-27T13:38:02.685Z` |
| `20261227190000_approved_policy_activation` | `08010334bb236e0d46f912550b73053be7978d540164e72f0f8c6c6bf51b0934` | `2026-12-27T14:06:32.385Z` |
| `20261227193000_consultation_video_agora` | `2864d5eaee3ac89697de05c4fa0835d6d23a6b4ed6cb2ebb5fbf799270055ae0` | `2026-12-27T14:35:41.158Z` |

**Live database objects belonging to those 9 migrations (all MUST be preserved):**
- **22 tables** (39 foreign keys):
  - *Consultations (8):* `ConsultationAppointment` (0), `ConsultationAppointmentEvent` (0), `ConsultationRecord` (0), **`ConsultationSchedulePolicy` (1 row — `hera-launch-consultation-2026-12-27`)**, `ConsultationSlot` (0), `ConsultationVideoCall` (0), `ConsultationVideoParticipant` (0), **`ConsultationVideoUsageMonth` (1 row — `2026-12`)**
  - *Loyalty (7):* `LoyaltyAccount` (0), `LoyaltyLedgerEntry` (0), `LoyaltyMembership` (0), `LoyaltyMembershipEvent` (0), **`LoyaltyPolicy` (1 row — `hera-launch-loyalty-2026-12-27`)**, `LoyaltyReferral` (0), **`LoyaltyTier` (3 rows — Silver / Gold / Platinum)**
  - *Medicine Equivalence (4):* `MedicineEquivalenceEvent` (0), **`MedicineEquivalencePolicy` (1 row — `hera-launch-clinical-2026-12-27`)**, `MedicineEquivalenceReview` (0), `MedicineFormulationRecord` (0)
  - *Other (3):* `PharmacistVerification` (0), `PrescriptionClarification` (0), `SalesReturnLine` (0)
- **8 enums:** `ConsultationAppointmentStatus`, `ConsultationSlotStatus`, `ConsultationVideoCallStatus`, `LoyaltyBucket`, `LoyaltyEntryKind`, `LoyaltyReferralStatus`, `LoyaltyUnit`, `MedicineEquivalenceStatus`
- **9 extra columns:**
  - `OrderItem`: `allocatedOrderDiscount`, `eligibleMerchandise`
  - `SalesReturn`: `allocatedOrderDiscount`, `eligibleMerchandiseAmount`, `idempotencyKey`, `otherFeesRefundAmount`, `requestHash`, `shippingRefundAmount`
  - `User`: `consultationBookingPausedUntil`
- **2 extra indexes:** `Message_threadId_createdAt_id_idx`, `SalesReturn_idempotencyKey_key`

**Required recovery action for migration history:** Obtain the original 9 migration directories from the author/branch that applied them on 2026-12-27 (their checksums above can verify exact byte-for-byte authenticity). **Do not** synthesize fake SQL files for them.

Also noted in `_prisma_migrations`: 2 previously failed-then-rolled-back attempts that were subsequently succeeded cleanly:
- `20261202210000_cod_otp_pod` (rolled back 2026-12-08, later finished cleanly)
- `20261209003500_user_blocked` (rolled back 2026-12-08, later finished cleanly)

And 2 duplicate timestamp prefixes exist in repo history (already applied in DB, do not rename):
- `20261222120000`: `family_profile_details` and `rider_payout_reference_unique`
- `20261223100000`: `delivery_parcel_custody` and `medication_details`

---

## 4. Audit: `20261215180000_rider_payout_ledger` (Pending)

- **Origin:** Commit `67db46a` (`2026-12-16`). Timestamp `20261215180000` is out-of-order relative to already-applied migrations (`20261216140000`–`20261223120000`).
- **What it creates:** 3 enums (`RiderPayMode`, `RiderLedgerKind`, `RiderLedgerStatus`), 2 tables (`RiderPayRule`, `RiderLedgerEntry`), 6 indexes, 2 FKs to `Rider(id)`.
- **Dangerous data INSERT:**
  ```sql
  INSERT INTO "RiderPayRule" ("id", "storeId", "riderId", "mode", "value", "active", "note", "createdAt", "updatedAt")
  VALUES ('rider-pay-rule-global-default', NULL, NULL, 'percent_delivery_fee', 100.00, true, 'Default: rider earns 100% of delivery fee', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
  ```
- **Why it MUST NOT be applied:**
  1. Neither `RiderPayRule`, `RiderLedgerEntry`, nor those 3 enums exist in `prisma/schema.prisma` or the live DB.
  2. Commit `6642eec` refactored `src/services/riderPayout.ts` **off** `RiderPayRule`/`RiderLedgerEntry` onto `Setting.riderPayoutConfig` + `RiderEarningLedger` (which already exists in the DB).
  3. Three-way rider payout configuration conflict exists:
     - `20261215180000_rider_payout_ledger`: hardcoded **100%** of delivery fee
     - `OpsConfig.riderSharePercent` default (used by `src/services/earnings.ts` → `RiderEarning`): **80%**
     - Live DB `Setting.riderPayoutConfig` (used by `src/services/riderEarnings.ts` → `RiderEarningLedger`): **`{}` (unconfigured)**
  4. Live DB has `19` riders, `23` orders with a rider, `13` delivered orders, `0` rows in `RiderEarningLedger`, `0` rows in `RiderPayout`.
  5. Running `prisma migrate deploy` directly would execute this obsolete migration **first**, creating orphaned legacy tables and inserting an unauthorized 100% pay rule.
- **Note on dual active rider models:** `src/routes/operations.ts`, `src/routes/payouts.ts`, and `src/services/earnings.ts` still actively use `RiderEarning` (included in `20261228120000_admin_schema_reconciliation`), whereas `src/services/riderEarnings.ts`, `src/services/riderPayout.ts`, `src/services/riderOps.ts`, and `src/routes/admin.ts` use `RiderEarningLedger` + `RiderPayout`. Consolidating these is a separate application-architecture task.

---

## 5. Independent Audit: `20261223150000_medicine_equivalent` (Pending)

- **Origin:** Commit `5466424` (`usama`). Out-of-order relative to the applied `20261224*`–`20261227*` migrations.
- **Schema match:** Exact match to `prisma/schema.prisma` lines 2755–2763 (`MedicineEquivalent`: `id`, `medicineAId`, `medicineBId`, `pharmacistName`, `createdAt`, PK `id`, unique index `(medicineAId, medicineBId)`).
- **Active code usage:** `src/routes/compare.ts` (lines 33, 48, 60, 76).
- **Data safety:** Purely additive `CREATE TABLE` + `CREATE UNIQUE INDEX`. Zero writes or edits to existing tables.
- **Deficiencies noted (non-blocking for additive apply):**
  1. No `IF NOT EXISTS` guards and no explicit `BEGIN`/`COMMIT` (Prisma wraps PostgreSQL migrations without `ALTER TYPE` automatically).
  2. No foreign keys referencing `Medicine(id)` (matches `schema.prisma`, so integrity relies on `compare.ts`).
  3. No DB CHECK preventing `medicineAId = medicineBId` or enforcing sorted pair order (`medicineAId < medicineBId`; app sorts in `compare.ts`).
  4. **Conceptual overlap** with the 2026-12-27 governed clinical schema already in the DB (`MedicineEquivalencePolicy` with 1 active row, `MedicineEquivalenceReview`, `MedicineEquivalenceEvent`, `MedicineFormulationRecord`). Table names do not collide, so both coexist cleanly, but product/clinical owners must decide which system is authoritative.

---

## 6. Controlled-Medicine Classification Resolution

- **Previous flaw:** Draft migration had `ALTER TABLE "Product" ADD COLUMN "controlled" BOOLEAN NOT NULL DEFAULT false;`, which silently classified all 270 existing products as verified non-controlled (`false`).
- **Fix applied:**
  - `prisma/schema.prisma`: `controlled Boolean?` (nullable; `NULL` = unclassified pending pharmacist review).
  - `migration.sql`: `ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "controlled" BOOLEAN;` (no `DEFAULT false`, no `NOT NULL`).
  - Only `src/routes/admin.ts:3615` queries `controlled` (`where: { id: { in: ids }, controlled: true }`), which remains type-safe and behavior-compatible with `Boolean?` while preserving honesty for unclassified rows.
- **Read-only catalog audit (270 rows / 260 distinct products across 5 stores):**
  - **0** classic narcotics/psychotropics/opioids/benzodiazepines present in the current catalog.
  - High-oversight Rx classes requiring pharmacist review before setting `controlled = false`:
    - `Steroid` (15): Dexamethasone, Hydrocortisone, Prednisolone
    - `Antibiotic` (30): Amoxicillin, Azithromycin, Cefixime, Ciprofloxacin, Doxycycline, Metronidazole
    - `Antidiabetic` (20): Glimepiride, Insulin Human, Metformin, Sitagliptin
    - `Hormonal` (10): Levothyroxine, Thyroxine
    - `Cardiovascular` (30): Amlodipine, Aspirin, Atorvastatin, Clopidogrel, Losartan, Simvastatin
    - `Ophthalmic` (10): Timolol (5), Artificial Tears (5)
    - `Respiratory` (15): Budesonide, Montelukast, Salbutamol
    - **Data anomaly:** `Loradine 10mg` (`HER-LOR-030`, Loratadine — typically OTC antihistamine) is marked `rxRequired = true` at 3 stores (`Ali Pharmacy`, `City Pharmacy`, `Health Care Pharmacy`), while all 30 antibiotics and 15 steroids are marked `rxRequired = false`.
  - **Medicine table:** 2 rows (`Normega 1000` linked to 5 products; 1 OCR-noise row `": k ' . : 2 Vid (ios Fk SL Sifighiegy EE Fo"`).

---

## 7. PromoCode Targeting & Historical Redemptions

- **Live `PromoCode` table:** 1 row:
  - `id`: `cmwxddtuz002wtpp8zp4zliaj`
  - `code`: `HERA1`, `label`: `Welcome discount`, `discount`: `8.9`, `active`: `true`
- **Historical usage check (read-only):**
  - `Order` rows with `discount > 0`: **0** (total `Order` count: 28; `sum(discount) = 0.00`)
  - `OrderActivity` rows mentioning `promo`/`HERA`: **0**
  - `OrderCharge` rows mentioning `promo`/`HERA`/`discount`: **0**
  - `AuditLog` rows mentioning `promo`/`HERA1`: **0**
- **Store targeting:** `storeIds` defaults to `'[]'::jsonb`. In `src/services/promos.ts` (`if (stores.length && !stores.includes(input.storeId))`), an empty array means **valid at all stores**, preserving `HERA1`'s existing global scope.
- **Residual application risks (out of DDL scope):**
  1. `src/routes/admin.ts` deletes `PromoCode` directly; with `ON DELETE CASCADE` on `PromoRedemption.promoId`, deleting a promo with future redemptions will wipe redemption history.
  2. `src/services/promos.ts` (`assertPromoUsable`, `promoUsage`, `serializePromo`) is not yet wired into `src/services/orders.ts`, `src/routes/catalog.ts`, or `src/routes/admin.ts`, so `startsAt`, `endsAt`, `maxUses`, `perCustomerLimit`, and `storeIds` are schema-ready but not yet enforced at checkout.

---

## 8. Reconciliation Matrix (`20261228120000_admin_schema_reconciliation`)

Cross-checked programmatically against live `npx prisma migrate diff --from-schema-datasource` output: **0 missing, 0 extra**.

- **1 Enum:** `ComplaintStatus` (`open`, `in_review`, `responded`, `resolved`, `closed`)
- **26 Columns:**
  - `PromoCode` (5): `startsAt`, `endsAt`, `maxUses`, `perCustomerLimit`, `storeIds`
  - `Store` (14): `ownerName`, `ownerCnic`, `ownerPhone`, `ownerEmail`, `licenseNumber`, `licenseAuthority`, `licenseExpiry`, `ntn`, `strn`, `shopRegistrationNo`, `pharmacistRegNo`, `verificationStatus` (default `'pending'`), `verificationNote`, `verifiedAt`
  - `Product` (1): `controlled` (**nullable `BOOLEAN`**)
  - `Prescription` (6): `quoteItems`, `quoteTotal`, `quoteStatus` (default `'none'`), `quoteNote`, `quoteSentAt`, `quoteRespondedAt`
- **10 Tables:** `PromoRedemption`, `StoreDocument`, `Complaint`, `ComplaintNote`, `OpsConfig`, `RiderEarning`, `Voucher`, `VoucherRedemption`, `LoyaltyEntry`, `Referral`
- **16 Indexes:** Exact match to `prisma/schema.prisma` (all `IF NOT EXISTS`)
- **5 Foreign Keys:** `PromoRedemption_promoId_fkey`, `PromoRedemption_orderId_fkey`, `StoreDocument_storeId_fkey`, `ComplaintNote_complaintId_fkey`, `VoucherRedemption_voucherId_fkey`
- **Excluded intentionally (must NOT be added):**
  - `CustomerAllergy_customerId_medicineId_enteredName_key` (would break multi-member family allergies; live DB keeps `CustomerAllergy_legacy_unique` and `CustomerAllergy_family_unique`)
  - `CustomerMedication_familyMemberId_idx` (low-priority non-unique index; not part of the 16 reviewed indexes)
  - All `DROP` statements produced by `prisma migrate diff` for the 9 missing 2026-12-27 migrations

---

## 9. Verification Results

| Check | Result | Notes |
|---|---|---|
| `npx prisma validate` | **PASS** | Schema valid |
| `npx prisma generate` | **BLOCKED (host lock)** | `EPERM` renaming `query_engine-windows.dll.node` — a running Windows process holds the DLL loaded. Temp `.tmp*` files cleaned up |
| `npm run typecheck` (`tsc --noEmit`) | **PASS** | Exit code 0 (checked against previously generated client; re-run after `prisma generate` once host server stops) |
| Static SQL safety check (`20261228120000`) | **PASS** | 271 lines, 0 CRLF, `BEGIN`/`COMMIT`, `lock_timeout`/`statement_timeout`, 1 enum, 26 alters, 10 tables, 16 indexes, 5 FKs, balanced parens & 7 `$$` blocks, 0 destructive hits, `controlled` NOT `DEFAULT false` |
| Cross-check vs `prisma migrate diff` | **PASS** | Tables 10/10, Indexes 16/16, FKs 5/5 (0 missing, 0 extra) |
| Static audit of all 46 repo migrations | **PASS** | Balanced parens across all 46. Flagged `20261215180000_rider_payout_ledger` (`INSERT`), 2 duplicate timestamps (`20261222120000`, `20261223100000`), and older already-applied DML migrations |
| Pure unit tests (10 files, 45 tests) | **44/45 PASS** | 44/44 DB-free unit tests passed. `snapshot.test.ts:38` requires live DB (`127.0.0.1:5436` blocked in sandbox). `scanOcr.recognize.test.ts` cancelled (hung inside `tesseract.js` worker in sandbox) |
| `aiAssistant.test.ts` (read-only DB) | **7/9 PASS** | Both failures confirm root cause: `The column Product.controlled does not exist in the current database.` |

---

## 10. Safe Ordered Deployment & Recovery Strategy (Requires Explicit Approval)

> **Do NOT run `prisma migrate deploy` directly** until `20261215180000_rider_payout_ledger` is excluded/resolved — otherwise Prisma will execute the obsolete migration and insert the 100% `RiderPayRule` row.

### Step 1 — Pre-change full backup (on `E:` drive)
```powershell
pg_dump --format=custom --no-owner --no-privileges --file="E:\Dev\HERA-COMPANY\backend\backups\hera-pre-reconcile-20261228.dump" "$env:DATABASE_URL"
```

### Step 2 — Stop running Node/backend server, regenerate Prisma client, and typecheck
```powershell
npx prisma generate
npm run typecheck
```

### Step 3 — Apply only the two approved additive SQL files in order (via `psql` with `ON_ERROR_STOP=1`)
```powershell
# 1) MedicineEquivalent table (only if keeping compare.ts legacy table)
psql "$env:DATABASE_URL" -v ON_ERROR_STOP=1 -f "prisma\migrations\20261223150000_medicine_equivalent\migration.sql"

# 2) Admin schema reconciliation (1 enum, 26 cols incl. nullable Product.controlled, 10 tables, 16 indexes, 5 FKs)
psql "$env:DATABASE_URL" -v ON_ERROR_STOP=1 -f "prisma\migrations\20261228120000_admin_schema_reconciliation\migration.sql"
```

### Step 4 — Verify post-apply state (read-only)
```powershell
npx tsx --test src/services/aiAssistant.test.ts
npx tsx --test src/services/snapshot.test.ts
```
Verify row counts match pre-apply (`Order = 28`, `Product = 270`, `PromoCode = 1`, `Rider = 19`, `ConsultationSchedulePolicy = 1`, `LoyaltyPolicy = 1`, `LoyaltyTier = 3`, `MedicineEquivalencePolicy = 1`, `Product.controlled IS NULL = 270`).

### Step 5 — Migration history alignment (explicit team decision required)
- **Obtain** the 9 missing `20261224*`–`20261227*` migration folders from their originating branch and verify SHA-256 checksums against Section 3.
- **Record** the two newly applied migrations only after Step 4 passes:
  - `npx prisma migrate resolve --applied 20261223150000_medicine_equivalent`
  - `npx prisma migrate resolve --applied 20261228120000_admin_schema_reconciliation`
- **Decide** how to retire `20261215180000_rider_payout_ledger` (e.g., archive/remove from `prisma/migrations/` via PR once all environments confirm it is superseded — **do not** mark `--applied` if its tables were never created).

### Step 6 — Pharmacist controlled-medicine classification
Review all 270 products (starting with Steroids, Antibiotics, Antidiabetics, Hormonal, and the `Loradine 10mg` `rxRequired=true` anomaly) and explicitly set `controlled = true` or `controlled = false` via pharmacist-approved action.

### Rollback Reference (Manual — Only if Step 3 must be reverted before new writes)
```sql
BEGIN;
-- Only execute if tables are verified empty (COUNT(*) = 0) and backup exists.
DROP TABLE IF EXISTS "VoucherRedemption", "Voucher", "ComplaintNote", "Complaint",
  "StoreDocument", "PromoRedemption", "OpsConfig", "RiderEarning", "LoyaltyEntry", "Referral";
DROP TYPE IF EXISTS "ComplaintStatus";
ALTER TABLE "Prescription"
  DROP COLUMN IF EXISTS "quoteRespondedAt", DROP COLUMN IF EXISTS "quoteSentAt",
  DROP COLUMN IF EXISTS "quoteNote", DROP COLUMN IF EXISTS "quoteStatus",
  DROP COLUMN IF EXISTS "quoteTotal", DROP COLUMN IF EXISTS "quoteItems";
ALTER TABLE "Product" DROP COLUMN IF EXISTS "controlled";
ALTER TABLE "Store"
  DROP COLUMN IF EXISTS "verifiedAt", DROP COLUMN IF EXISTS "verificationNote",
  DROP COLUMN IF EXISTS "verificationStatus", DROP COLUMN IF EXISTS "pharmacistRegNo",
  DROP COLUMN IF EXISTS "shopRegistrationNo", DROP COLUMN IF EXISTS "strn",
  DROP COLUMN IF EXISTS "ntn", DROP COLUMN IF EXISTS "licenseExpiry",
  DROP COLUMN IF EXISTS "licenseAuthority", DROP COLUMN IF EXISTS "licenseNumber",
  DROP COLUMN IF EXISTS "ownerEmail", DROP COLUMN IF EXISTS "ownerPhone",
  DROP COLUMN IF EXISTS "ownerCnic", DROP COLUMN IF EXISTS "ownerName";
ALTER TABLE "PromoCode"
  DROP COLUMN IF EXISTS "storeIds", DROP COLUMN IF EXISTS "perCustomerLimit",
  DROP COLUMN IF EXISTS "maxUses", DROP COLUMN IF EXISTS "endsAt",
  DROP COLUMN IF EXISTS "startsAt";
-- Optional if reverting 20261223150000_medicine_equivalent:
-- DROP TABLE IF EXISTS "MedicineEquivalent";
COMMIT;
```
(Prefer restoring the `pg_dump` backup from Step 1 over manual DDL drops.)

---

## 11. Unresolved Risks Requiring Owner Decisions

1. **9 missing applied migrations (`20261224*`–`20261227*`):** Need original directories from the author/branch so fresh environments and `prisma migrate status` stay consistent.
2. **Dual Loyalty systems:** Live DB has `LoyaltyAccount` / `LoyaltyLedgerEntry` / `LoyaltyPolicy` / `LoyaltyTier` / `LoyaltyReferral` (seeded on 2026-12-27), while `main` adds `LoyaltyEntry` / `Referral` / `OpsConfig` (`src/routes/loyalty.ts`).
3. **Dual Rider Earnings systems + 3-way pay config conflict:** `RiderEarning` (`80%` default on `OpsConfig`) vs `RiderEarningLedger` (`Setting.riderPayoutConfig = {}`) vs abandoned `RiderPayRule` (`100%` seed).
4. **Dual Medicine Equivalence systems:** `MedicineEquivalent` (`src/routes/compare.ts`) vs governed 2026-12-27 `MedicineEquivalence*` tables (with active policy row).
5. **Catalog data quality:** `Loradine 10mg` flagged `rxRequired = true` at 3 stores while antibiotics/steroids are `rxRequired = false`; 1 OCR-noise row in `Medicine`.
6. **PromoCode enforcement & cascade risk:** `src/services/promos.ts` is not yet wired into checkout/admin routes; `PromoRedemption.promoId` has `ON DELETE CASCADE`.
7. **Prisma Client regeneration:** Blocked in this session by host lock on `query_engine-windows.dll.node`; re-run `npx prisma generate && npm run typecheck` once the running server is stopped.
8. **`CustomerAllergy` / `CustomerMedication` schema drift:** `prisma/schema.prisma` still lists old `@@unique([customerId, medicineId, enteredName])` even though `20261221002000_family_healthcare_profiles` replaced it with partial unique indexes. Keep the live partial indexes intact.
