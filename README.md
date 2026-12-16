<div align="center">
  <img src="logos/logo.png" width="120" alt="The 75 Project Logo" />
</div>

# The 75 Project (v3.0.0)

An offline-first, regulation-aware, cloud-syncable attendance tracker built for JNTUH students on **Expo SDK 57** (`React Native 0.86`, `React 19`, `TypeScript`, `expo-sqlite`). Works immediately offline in **Guest Mode** with zero backend configuration, and optionally pairs with **Supabase** + a **FastAPI** backend for cloud sync, class groups, and AI timetable photo extraction.

---

## Key Features

- **Unified Offline-First SQLite + Cloud Sync:** Single `the75.db` database (`PRAGMA user_version = 6`, 12 UUID-backed tables) across all screens, background `pending_sync` outbox when Supabase is configured, and lossless non-destructive V1/V2 → V3 local migration.
- **Exact 75% Attendance Engine:** Integer-exact eligibility (`4 * attended >= 3 * held`) with 2-decimal precision (`74.51%`, `75.00%`, `No classes held`), supporting both **Aggregate** and **Per-Subject** modes, bounded strictly to `[semester_start, min(today, semester_end)]`.
- **Versioned Schedules, Multi-Period Labs & Exam Ranges:** Supports **From Today Onward** vs **Whole Semester** timetable edits, per-session multi-period labs (`end_period_number` / `period_span`), overlap validation on imports & manual additions, conflict preservation (`needs_resolution`), and multi-day exam/holiday ranges (`academic_calendar`).
- **Class Log, Dated Adjustments & CSV Exports:** View per-subject daily attendance logs, record dated manual held/attended additions or removals with optional notes and undo support (`manual_adjustments`), and export **Single-Subject**, **All-Subjects**, or complete **Entire-Data** RFC 4180 CSV snapshots via `expo-sharing` or `FileSystem.documentDirectory`.
- **Dashboard, Insights & v3 Extras:** Race-safe Today dashboard with 3-second Undo Toast, Retroactive Catch-Up modal, Extra Class recording (`daily_overrides`), interactive SVG `AttendanceRing`, 5-week `CalendarHeatmap`, Bunk Meter, Evidence Log attachments (`/evidence`), Class Groups (`/class-groups`), local notifications, and Dark / Light / System themes.

---

## Repository Branches

| Branch | Purpose |
|---|---|
| `main` | Current **v3.0.0** production branch (v2 correctness fixes ported + full v3 stack) |
| `v3` | v3 integration/staging branch merged into `main` |
| `v2` | Archived offline-only **v2.0.0** branch |
| `v1` | Archived original **v1** branch |

---

## Project Structure

```text
the-75-project/
├── app.json                  # Expo SDK 57 config, plugins, permissions & EAS metadata
├── eas.json                  # EAS build profiles (preview/production APK, development)
├── metro.config.js           # Metro config + EXPO_ROUTER_DISABLE_NATIVE_TABS_MD
├── src/
│   ├── app/                  # Expo Router screens ((auth), (onboarding), (tabs), modals)
│   ├── components/           # UI components (AttendanceRing, CalendarHeatmap, modals, etc.)
│   ├── lib/
│   │   ├── auth/             # AuthContext (Guest + Supabase Auth) and offline guard
│   │   ├── database/         # Schema, migrations, queries, calculations, sync outbox, SQLite tests
│   │   ├── notifications/    # Local notification service & scheduling
│   │   ├── overrides/        # Crowd claims & day swap helpers
│   │   ├── regulation/       # JNTUH regulation profile rules & tests
│   │   └── theme/            # Design tokens & Dark/Light/System ThemeContext
│   ├── theme/                # Base color, typography & spacing constants
│   └── utils/                # Date helpers, JSON timetable validator, CSV export & share service
├── supabase/migrations/      # Postgres schema, RLS policies, regulation seeds & evidence SQL
├── backend/                  # FastAPI microservice (AI timetable extraction + class-group APIs)
└── documents/                # Setup, Testing & Deployment, Contributing & SRS docs
```

---

## Quick Start (Mobile App)

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Environment variables (optional for Guest Mode):**
   Guest/offline tracking works immediately with no `.env` file. To enable Supabase Auth, cloud sync, class groups, or the FastAPI extraction proxy, copy `.env.example` to `.env` and fill in the client variables:
   ```env
   EXPO_PUBLIC_SUPABASE_URL=your_supabase_url
   EXPO_PUBLIC_SUPABASE_ANON_KEY=your_supabase_anon_key
   EXPO_PUBLIC_API_URL=http://localhost:8000
   ```

3. **Start Expo (SDK 57):**
   ```bash
   npx expo start
   ```

---

## Verification & Checks

Run all automated checks from the repository root:

```bash
npm test -- --runInBand --watchman=false   # Jest unit & real node:sqlite integration suite (10 suites, 81 tests)
npx tsc --noEmit                           # TypeScript strict check
npx eslint --quiet src/                    # ESLint check (0 errors)
npx expo export --platform all --max-workers 2  # Production bundle check (Android, iOS, Web)
```

---

## Backend & Supabase Setup (Optional)

1. **Supabase SQL Migrations:** Apply the files in `supabase/migrations/` in numeric order (`001_initial_schema.sql` → `004_evidence.sql`).
2. **FastAPI Service (`/backend`):** Provides `GET /health`, `POST /parse-image`, `POST /class-group`, `GET /timetable/code/{share_code}`, `POST /class-group/join`, and `POST /crowd-report` (also deployable via `backend/Dockerfile` or `render.yaml`):
   ```bash
   cd backend
   python3 -m venv venv
   source venv/bin/activate
   pip install -r requirements.txt
   uvicorn main:app --reload --port 8000
   ```
   Backend environment variables (see `.env.example` — never place `SUPABASE_SERVICE_KEY`, `NIM_API_KEY`, or `OPENROUTER_API_KEY` in client bundles):
   - `EXPO_PUBLIC_SUPABASE_URL`
   - `EXPO_PUBLIC_SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_KEY`
   - `NIM_API_KEY` (and optional `OPENROUTER_API_KEY`, `JWKS_CACHE_LIFESPAN_SECONDS=600`)

---

## Building the Android APK

Both `preview` and `production` profiles in `eas.json` are configured with `"android": { "buildType": "apk" }` and `EXPO_ROUTER_DISABLE_NATIVE_TABS_MD=1`:

```bash
# Installable release APK via EAS
npx eas-cli build --platform android --profile preview
# Or using the production profile
npx eas-cli build --platform android --profile production
```

For Google Sign-In or native dev debugging outside Expo Go, build a development client (`--profile development`).

---

## Additional Documentation

- [Setup Guide](documents/SETUP.md)
- [Testing & Deployment](documents/TESTING_AND_DEPLOYMENT.md)
- [Contributing Guidelines](documents/CONTRIBUTING.md)
- [License](LICENSE) — MIT License
