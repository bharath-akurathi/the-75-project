# The 75 Project (v2)

The 75 Project is a mobile-first, offline-first attendance tracker built for JNTUH students to stay above the 75% attendance requirement.

## What's in v2

- **Smart JSON Timetable Import:** Copy the built-in prompt, extract your weekly class schedule from an image with an LLM, and paste the JSON directly into the app for instant setup.
- **One-Tap Today Tracking:** Opens scrolled to today with a quick-jump `"Today"` button when browsing past dates, `LAB` badges for practical sessions, and single-tap Present / Absent / Cancelled controls.
- **Interactive Insights & Animated SVG Ring:** Smooth animated circular attendance gauge with a 75% threshold tick marker, **The Bunk Meter** (safe skips vs. recovery classes needed), an interactive `Aggregate | Per-Subject` header toggle, and tap-through navigation to any subject's history.
- **Per-Subject Class Log & Dated Edits:** Inspect live subject stats, open the Edit Subject modal (from either the Edit icon or card `Held`/`Attended` `+/-` controls) to rename a subject or add/remove classes with an explicit date and status choice, and expand any subject to inspect or undo dated entries in its chronological Class Log (with All / Attended / Absent filters).
- **CSV Data Export:** Export and share structured `.csv` files directly from the app (every export reflects both `## CLASS ATTENDANCE LOG` entries and a dated `## MANUAL ADJUSTMENTS` table):
  - **Single Subject CSV:** Subject summary plus its complete daily class log and dated edits.
  - **All Subjects CSV:** Summary statistics, aggregate totals, and complete daily class history across every subject.
  - **Entire Data CSV:** Full backup including preferences, period timings, weekly timetable, exam periods, daily exceptions, manual adjustments, subject summaries, and complete class logs.
- **Unlimited Exam Phases:** Pause attendance tracking automatically during Midterms, Finals, or custom exam date ranges.
- **Adaptive Dark UI:** Clean dark theme with subtle haptic feedback, collapsible Weekly Schedule management in Settings, and safe-area support across notched and edge-to-edge Android/iOS screens.

## Running the App Locally

Compatible with **Expo Go (SDK 57)**:

```bash
npm install
npm start
```

Scan the QR code with the Expo Go app on your phone (or press `a` / `i` / `w` in the terminal for Android, iOS, or Web).

## Tests & Type Checking

Unit test suites cover attendance calculations, SQLite adjustment queries, CSV builders, file/share export service, date helpers, and timetable JSON validation:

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
