# vHKGFS Operations Discord Bot (ATIS + Training Tracker)

A single self-hosted Node.js (`discord.js` v14) bot combining both of your vHKGFS custom Discord bots into one clean app for **cPanel / VMShost**:

1. **VHHH ATIS Module (`/atis`)** — Preserved from `atis-discord-bot`: fetches Hong Kong (VHHH) D-ATIS & A-ATIS from CAD ATISweb, includes a live **Refresh ATIS** button, and auto-updates every 5 minutes when info changes.
2. **Training Tracker Module (`/session`)** — Full training record & reminder system with **MySQL** primary storage, **Google Sheets** real-time sync, in-place **`#training-log`** embed editing, **30-min & 5-min DM reminders**, and **2-hour mentor auto-nudges**.

> Your original standalone folders (`atis-discord-bot/` and `training-discord-bot/`) are kept completely intact.

---

## Commands Included

### VHHH ATIS
- `/atis` — Posts live Hong Kong (VHHH) Departure & Arrival ATIS with a `Refresh ATIS` button and automatic background refresh.

### Training Tracker (`/session`)
- `/session add` *(Mentor/Admin)* — Schedule a session in UTC (auto-links the Discord Forum thread if run inside one, posts thread confirmation, DMs both trainee & mentor, posts in `#training-log`, and syncs to MySQL + Google Sheets).
- `/session edit` *(Mentor/Admin)* — Modify UTC time, topic, aircraft, mentor, trainee, or notes; resets reminders if rescheduled; DMs both parties; edits `#training-log` embed in place.
- `/session complete` *(Mentor/Admin)* — Mark `Passed`, `Needs Practice`, or `No-Show` with debrief `remarks` and optional internal `staff_notes`; updates `#training-log` in place; DMs debrief to trainee (excluding `staff_notes`).
- `/session cancel` *(Mentor/Admin)* — Soft-deletes as `Cancelled` (keeps full record), stops pending reminders, DMs both parties, updates `#training-log` in place.
- `/session list` *(Mentor/Admin)* — Upcoming scheduled sessions.
- `/session all` *(Mentor/Admin)* — Paginated full training record browser (filter by status, trainee, mentor).
- `/session view` — Full session record (Mentors/Admins also see `staff_notes`; trainees can view their own sessions).
- `/session history` *(Mentor/Admin)* — Full training history for a trainee.
- `/session mine` *(Everyone)* — View your own upcoming and past sessions.
- `/session stats` *(Mentor/Admin)* — Overview metrics (totals, upcoming, overdue unclosed sessions, pass rate, mentor stats).
- `/session export` *(Admin)* — Download a `.csv` snapshot of all (or filtered) training records in Discord.
- `/session sync-sheets` *(Admin)* — Re-sync all MySQL training rows cleanly into Google Sheets.

---

## Quick Setup Checklist (When You're Back at Your Computer)

1. **Discord Bot Token:** Reuse your existing ATIS bot token (so you replace the old ATIS app with this combined app—just stop the old `atis-discord-bot` first so only one instance connects!), or create a new `vHKGFS Ops` bot. Keep `vHKGFS Manager` running separately on SCNX.
2. **Environment Variables:** Copy `.env.example` to `.env` (or enter in cPanel → Setup Node.js App):
   - Required right away: `DISCORD_TOKEN`, `CLIENT_ID`, `GUILD_ID`
   - For Training Tracker: `MENTOR_ROLE_IDS`, `ADMIN_ROLE_IDS`, `TRAINING_LOG_CHANNEL_ID`, `MYSQL_HOST`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE`
   - For Google Sheets Sync: `GOOGLE_SHEETS_SPREADSHEET_ID`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY` (and share your Google Sheet as **Editor** with the service account email)
3. **Install & Start:**
   ```bash
   npm install
   npm test
   npm start
   ```
4. **Health Check:** Built-in HTTP server on `PORT` (default `3000`) returns JSON status for `discordReady`, `atisEnabled`, `trainingMySqlReady`, and `googleSheetsEnabled`.
