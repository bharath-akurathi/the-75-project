<div align="center">
  <img src="logos/logo.png" width="120" alt="The 75 Project Logo" />
</div>

# The 75 Project (v3)

An offline-first, regulation-aware, cloud-syncable attendance tracker for JNTUH students. Built on a unified SQLite calculation & outbox engine that preserves your historical schedule, evidence attachments, class-group collaboration, and CSV backups.

---

## What's in v3

- **Unified Offline-First SQLite + Cloud Sync:** Single `the75.db` store across UI screens and background `pending_sync` outbox (`Supabase`), plus seamless non-destructive V1/V2 -> V3 local migration (`PRAGMA user_version = 5`).
- **Per-Subject Class Log, Dated Adjustments & CSV Exports:** View daily attendance logs per subject, add/remove classes with explicit dates and optional notes, and export Single-Subject, All-Subjects, or complete Entire-Data CSV snapshots via `expo-sharing` / app document storage.
- **Versioned Schedules, Multi-Period Labs & Exam Ranges:** Supports **From Today Onward** vs **Whole Semester** timetable edits, per-session multi-period labs (`end_period_number` / `period_span`), overlap conflict detection, conflict-preserving migrations (`needs_resolution`), and multi-day exam/holiday phases.
- **Exact 75% Tracking & Rich Insights:** Integer-exact eligibility (`4 * attended >= 3 * held`) with 2-decimal precision (`74.51%`, `75.00%`, `No classes held`), interactive animated SVG `AttendanceRing`, Aggregate / Per-Subject toggle, 5-week `CalendarHeatmap`, Bunk Meter, and tap-through subject navigation.
- **v3 Collaboration & Tracking Extras:** Guest & Supabase Auth modes, Evidence Log attachments, Class Groups (`/class-groups`), Retroactive catch-up modal, 3-second Undo Toast, Extra Class FAB (`daily_overrides`), Push/Local notifications, and Dark / Light / System appearance modes.

---

## Local Setup

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Environment variables:** Create `.env` in the root directory:
   ```env
   EXPO_PUBLIC_SUPABASE_URL=your_supabase_url
   EXPO_PUBLIC_SUPABASE_ANON_KEY=your_supabase_anon_key
   EXPO_PUBLIC_API_URL=http://localhost:8000
   ```

3. **Run tests & type check:**
   ```bash
   npm test
   npx tsc --noEmit
   ```

4. **Start Expo (SDK 57):**
   ```bash
   npx expo start
   ```

## Backend Setup (`/backend`)

```bash
cd backend
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

## Production APK Build

Configured in `eas.json` with `EXPO_ROUTER_DISABLE_NATIVE_TABS_MD=1`:

```bash
eas build --platform android --profile production
```

## License

MIT License
