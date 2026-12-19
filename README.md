# The 75 Project (v2)

The 75 Project is a mobile-first, offline-first attendance tracker built for JNTUH students to stay above the 75% attendance requirement.

## What's in v2

- **Time-Interval Weekly Schedule & Period Timings Editor:** Edit period templates after onboarding (**Settings → Period Timings & Shift All**) with native time pickers, insert periods before existing ones, copy across weekdays, or bulk-shift classes by signed minutes (`+30`, `-15`). **Settings → Weekly Schedule** supports adding, editing, moving, duplicating, and retiring classes with 4 effective scopes (**From Today**, **From Specific Date**, **Whole Semester**, and temporary **Custom Date Range**).
- **Half-Open Interval Conflict Detection & Resolution:** Checks `[start_minute, end_minute)` overlaps across shared weekday occurrences (`newStart < existingEnd && newEnd > existingStart`) and offers non-destructive options (shorten incoming, shorten existing, shift existing with cascading-conflict detection, or replace).
- **AI Timetable Import (Merge & Full Replacement):** Supports both **v2 time-based JSON** (`{ version: 2, days: [...], schedule: [...] }`) and **legacy v1 period JSON** (`{ slots: [...] }`). Choose **Merge** (default) or **Replace All** from a chosen effective date, with interactive review for abbreviations (`AA` → `Advanced Algorithms` saved as alias), theory/lab type mismatches (never auto-converted), weekday coverage, affected attendance marks, and idempotent repeats.
- **Stable Meeting Identity & Non-Destructive SQLite Migration (`user_version = 6`):** Each recurring class holds a stable `class_id` while revisions carry clock times (`start_minute`, `end_minute`) and unit weight (`attendance_units`, preserving 1 unit per legacy lab). Upgrading from V5 maps `DailyExceptions` to `class_id`, preserves attendance totals, and rolls back safely on error.
- **One-Tap Today Tracking, Insights & CSV Export:** Opens scrolled to today inside `[semester_start, min(today, semester_end)]`, calculates integer-exact `4 * attended >= 3 * held` eligibility, supports per-subject logs & dated adjustments, unlimited Exam Phases, and exports CSV backups including `## SCHEDULE REVISIONS` (`Class ID`, `Slot ID`, clock times, `Units`, `Effective From`, `Effective To`).

## Running the App Locally

Compatible with **Expo Go (SDK 57)**:

```bash
npm install
npm start
```

Scan the QR code with the Expo Go app on your phone (or press `a` / `i` / `w` in the terminal for Android, iOS, or Web).

## Tests & Type Checking

Test suites cover unified SQLite calculations & migrations (`sqliteIntegration.test.ts` via Node `node:sqlite`), query transactions, CSV builders, file/share export service, date/period validations, and timetable JSON validation:

```bash
npm test
npx tsc --noEmit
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
- **Expo SQLite** (local on-device database)
- **React Native SVG** & **React Native Reanimated** (animated attendance ring)
- **Expo File System** & **Expo Sharing** (CSV generation and sharing)
- **TypeScript** & **Jest** (`jest-expo`)

## License

This project is open-source and available under the MIT License.
