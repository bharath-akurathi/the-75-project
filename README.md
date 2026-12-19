# The 75 Project (v2)

The 75 Project is a mobile-first, offline-first attendance tracker built with Expo and SQLite to help JNTUH students track daily classes accurately and stay above the 75% attendance requirement.

## Features in v2

- **Guided Onboarding & Exact Attendance Engine:**
  - Setup flow (`welcome` → `mode` → `semester` → `periods` → `timetable` → `done`) supporting **Aggregate** (overall 75%) or **Per-Subject** (individual 75%) calculation modes, explicit semester start/end boundaries `[semester_start, min(today, semester_end)]`, and open-ended mode when semester end is unset.
  - Exact integer eligibility evaluation (`4 * attended >= 3 * held`) with 2-decimal precision (`74.51%`, explicit below-target indicators, safe bunks, classes needed, and `"No classes held"` when `0/0`) kept consistent across all screens and exports.
- **Today Dashboard & Date Carousel:**
  - Dark obsidian-and-graphite UI with an animated 75% dial (`AttendanceRing`), date navigation scrolled to today, chronological period cards (`PeriodCard`) ordered by clock times, multi-period lab support, one-tap status cycling (`Attended` → `Absent` → `Cancelled` — where cancelled contributes `0/0`), exam-day pause banners, and stale-fetch cancellation during rapid date switching.
- **Time-Interval Weekly Schedule & Period Timings Editor:**
  - **Settings → Period Timings & Shift All (`manage-timings`):** Edit default and weekday-specific (`Monday`–`Saturday`) period templates with native pickers, insert periods before existing slots, copy templates across weekdays, optionally propagate template edits to matching classes, or bulk-shift selected weekdays by signed minutes (`+30`, `-15`) bounded cleanly to each revision's `[effective_from, effective_to]` intersection with strict date-range validation.
  - **Settings → Weekly Schedule (`manage-schedule`):** Unified schedule editor to add, edit, move across weekdays, duplicate, inspect historical revisions, resolve overlaps/missing timings, and retire/delete classes across 4 effective scopes (**From Today**, **From Specific Date**, **Whole Semester**, and **Custom Date Range**) clamped to existing revision bounds so disjoint future classes are never falsely flagged or removed.
  - Validates unconfigured period numbers (rejecting manual additions like empty/unmapped periods when templates exist) and prevents conflicting duplicate schedule UI paths.
- **Conflict Resolution & Attendance Mark Reconciliation:**
  - Checks half-open time-interval overlaps (`start_minute < other_end && end_minute > other_start`) across shared weekday occurrences and executes resolutions atomically (`resolveScheduleConflictAtomic` inside a SQLite transaction: shorten incoming, shorten existing, shift existing with cascade checks, or replace existing).
  - Prompts an interactive **Reconcile Recorded Attendance** flow (**Preserve Recorded Dates**, **Start After Last Mark**, **Discard Affected Marks**, or **Cancel**) across manual edits, moves, conflict replacements, and whole-semester multi-revision deletions (`retireSlotInScope`), excluding preserved dates from replacement slices so original attendance ownership remains intact.
- **AI Timetable Import with Transactional Preview & Drift Protection:**
  - Accepts both **v2 time-based JSON** (`{ version: 2, days: [...], schedule: [...] }`) and **legacy v1 period JSON** (`{ slots: [...] }`), enforcing weekday coverage consistency and preserving custom `attendance_units`.
  - Supports **Merge** and **Replace All** from a selected effective date (with future revision protection) and interactive review for subject abbreviations (`SubjectAliases`), independent matching of same-name **Theory** vs **Lab** classes, ambiguous meeting selection, free-day confirmation, and attendance mark reconciliation.
  - Runs live-DB revalidation and all writes in a single atomic transaction (`revalidateAndApplyTimetableImport` / `PlanStaleError`), fingerprinting full revision metadata and affected attendance record states (status, date, `class_id`, `subject_id`, `units`) so stale previews are never applied silently.
- **Manage Subjects, Dated Adjustments, Insights & Exam Phases:**
  - **Manage Subjects (`manage-subjects`) & Insights (`insights`):** Inspect chronological per-subject class logs, search subjects/logs, and add or undo dated manual attendance adjustments (`held` attended/absent or `attended`-only deltas) with date selection and legacy offset separation.
  - **Exam Phases (`manage-exams`):** Configure unlimited exam date windows that automatically exclude exam days (including retroactive exams) from totals without destroying underlying exceptions if an exam range is removed.
- **Complete RFC 4180 CSV Exports:**
  - Exports files reliably to durable app document storage and opens the native share sheet (`expo-file-system` + `expo-sharing`) for **Single Subject CSV**, **All Subjects Summary & Log CSV**, and **Entire Data CSV**.
  - Full exports include `## PREFERENCES`, `## SUBJECTS SUMMARY`, `## PERIOD TIMINGS`, `## PERIOD TIMING TEMPLATES` (default and weekday-specific overrides), `## SUBJECT ALIASES`, `## TIMETABLE SLOTS`, `## SCHEDULE REVISIONS`, `## EXAM PERIODS`, `## DAILY EXCEPTIONS`, `## DAILY EXCEPTION DETAILS` (`Class ID`, clock times, minute bounds, `Units`), `## MANUAL ADJUSTMENTS`, and `## CLASS ATTENDANCE LOG`.
- **Non-Destructive Versioned SQLite Schema (`user_version = 7`):**
  - Upgrades legacy V1–V5 and V6 databases transactionally with schema verification before bumping `user_version = 7`, backfilling stable `class_id` identities, hydrating configurable period timings per revision (`class_id`, weekday, and effective date bounds), and flagging unconfigured or invalid-interval slots (`needs_resolution = 1`) while preserving all attendance records.

## Running the App Locally

Compatible with **Expo Go (SDK 57)**:

```bash
npm install
npm start
```

Scan the QR code with the Expo Go app on your phone (or press `a` / `i` / `w` in the terminal for Android, iOS, or Web).

## Tests & Type Checking

The Jest suite (11 suites / 104 tests) covers end-to-end SQLite migrations & integrations (`sqliteIntegration.test.ts` and `timetableUpgrade.test.ts` using Node `node:sqlite`), attendance calculations, transactional queries & conflict/reconciliation rules, CSV builders/service, JSON validation, date helpers, and UI rendering:

```bash
npm test -- --runInBand --watchman=false
npx tsc --noEmit
npx expo export --platform all --max-workers 2
```

## App Size & Bundle Optimizations

- Direct `@expo/vector-icons/Ionicons` subpath imports so unused vector icon font sets are excluded from the app bundle.
- `EXPO_ROUTER_DISABLE_NATIVE_TABS_MD=1` enabled in `metro.config.js` and `eas.json` to strip unused Android `NativeTabs` Material Symbols fonts (`expo-symbols`).
- Pruned unused template assets and removed unused native/UI packages (`expo-image`, `expo-device`, `expo-web-browser`, `expo-status-bar`, `@expo/ui`, `expo-glass-effect`, `expo-symbols`).

## Production Build

This project is configured for Expo Application Services (EAS) cloud builds (`eas.json`).

To generate an Android APK:

```bash
eas build --platform android --profile production
```

To generate an iOS IPA (requires an Apple Developer account):

```bash
eas build --platform ios --profile production
```

## Tech Stack

- **Expo SDK 57** & **React Native**
- **Expo Router** (typed routes + React Compiler)
- **Expo SQLite** (local on-device database, schema v7)
- **React Native SVG** & **React Native Reanimated** (animated attendance ring)
- **Expo File System** & **Expo Sharing** (durable CSV generation and sharing)
- **TypeScript** & **Jest** (`jest-expo`)

## License

This project is open-source and available under the MIT License.
