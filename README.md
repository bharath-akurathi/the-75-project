# The 75 Project (v2)

The 75 Project is a mobile-first, offline-first attendance tracker built for JNTUH students to stay above the 75% attendance requirement.

## What's in v2

- **Smart JSON Timetable Import:** Copy the built-in prompt, extract your weekly class schedule from an image with an LLM, and paste the JSON directly into the app. Imports validate strict whole-number periods, support per-session multi-period labs (`period_number` + optional `end_period_number`), reject overlapping period ranges, stay idempotent on repeat imports, and prompt before overwriting conflicting slots.
- **One-Tap Today Tracking & Versioned Schedules:** Opens scrolled to today inside `[semester_start, min(today, semester_end)]` with a quick-jump `"Today"` button, `LAB` badges with spanned period timings, auto-present defaults up to today/semester end, stale-date write protection, and Settings schedule additions/edits supporting both **From Today Onward** and **Whole Semester** scopes.
- **Interactive Insights & Exact 75% Tracking:** Smooth animated circular SVG attendance gauge with a 75% threshold tick marker, **The Bunk Meter**, an `Aggregate | Per-Subject` header toggle, tap-through navigation to any subject's history, and exact integer eligibility (`4 * attended >= 3 * held`) with 2-decimal precision (`74.51%`, `75.00%`, `No classes held`).
- **Per-Subject Class Log & Dated Edits:** Open the Edit Subject modal (from either the Edit icon or card `Held`/`Attended` `+/-` controls) to rename a subject or add/remove classes with an explicit date, status choice, and optional note. Dated edits respect the active semester window (while remaining allowed on exam/weekend dates), stay separate from legacy offsets, and appear cleanly in the Class Log without inflating class counts with correction events.
- **CSV Data Export:** Exports `.csv` files durably to app document storage and opens the system share sheet (or reports the saved path when sharing is unavailable):
  - **Single Subject CSV:** Subject summary plus its complete daily class log and eligible dated edits.
  - **All Subjects CSV:** Subject summaries, aggregate totals, and complete daily class history across every subject.
  - **Entire Data CSV:** Full backup including preferences, period timings, versioned weekly timetable (`Effective From`/`Effective To`), exam periods, daily exceptions, raw manual adjustments, subject summaries, and eligible class logs.
- **Unlimited Exam Phases:** Pause scheduled attendance automatically during Midterms, Finals, or custom exam date ranges without deleting underlying daily exceptions (removing an exam cleanly restores prior exceptions).
- **Adaptive Dark UI:** Clean dark theme with subtle haptic feedback, collapsible Weekly Schedule management & conflict resolution in Settings, verified conflict-preserving SQLite migrations (`user_version = 5`), and safe-area support across notched and edge-to-edge Android/iOS screens.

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
