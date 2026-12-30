# Changelog

All notable changes to **vHKGFS Operations Discord Bot** are documented in this file.

This project follows [Semantic Versioning](https://semver.org/): `vMAJOR.MINOR.PATCH`.

---

## [1.8.0] — 2026-12-30
### Added
- **Automated Decision Email Trigger:** Approving or rejecting an application via `/apply decide` or the quick **`Approve` / `Reject`** alert buttons now calls `apply.vhkgfs.org/api/app.php` (`action: send_decision_email`) using `APPLY_EMAIL_SECRET` and reports email delivery status in Discord.
- Added `APPLY_EMAIL_API_URL` (defaults to `https://apply.vhkgfs.org/api/app.php`) and `APPLY_EMAIL_SECRET` config options.

---

## [1.7.0] — 2026-12-27
### Added
- **Staff Action Audit Log (`AUDIT_LOG_CHANNEL_ID`):** Silently logs every Admin/Mentor change into a private `#bot-audit-log` channel with server nicknames and color-coded action embeds:
  - `/session add`, `edit`, `complete`, `cancel`, `export`, `sync-sheets`, and quick-complete nudge buttons
  - `/roster add`, `status`, `remove`
  - `/apply decide`, `recruitment`, `sync-sheets`, and quick Approve/Reject buttons
  - `/announce send`, `edit`
  - `/bot restart`
- Audit Log Channel status line inside **`/bot status`**.

---

## [1.6.1] — 2026-12-27
### Added
- **Applications Google Sheets Sync (`APPLY_SHEETS_SPREADSHEET_ID`):** Automatically mirrors new applications and every Approve / Reject / Pending decision into a clean **`Application Log`** tab (leaving legacy tabs untouched), reusing your existing Google Service Account credentials.
- **`/apply sync-sheets` *(Admin)*** — One-click full sync of all applications from MySQL to Google Sheets.

---

## [1.6.0] — 2026-12-27
### Added
- **Applications Suite (`/apply`)** connecting to a dedicated `apply.vhkgfs.org` MySQL database (`APPLY_MYSQL_DATABASE`, with optional separate `APPLY_MYSQL_HOST`, `APPLY_MYSQL_PORT`, `APPLY_MYSQL_USER`, `APPLY_MYSQL_PASSWORD`, `APPLY_MYSQL_SSL`):
  - `/apply status <ref_id> <verify>` *(Everyone — private)* — Check application status verified by CID or Email.
  - `/apply list [status]` *(Admin)* — List applications & auto-check quiz scores.
  - `/apply view <ref_id>` *(Admin)* — View full answers & quiz rule breakdown.
  - `/apply decide <ref_id> <status>` *(Admin)* — Approve, reject, or reset live on `apply.vhkgfs.org` with optional DM.
  - `/apply recruitment <open|close>` *(Admin)* — Open or close recruitment live.
- **Automatic New-Application Alerts (`APPLY_LOG_CHANNEL_ID`):** Replaces the Discord webhook with interactive alerts featuring **`View Details`**, **`Approve`**, and **`Reject`** buttons (tracks notified IDs in `apply_settings` so restarts never duplicate alerts).
- Application connection status in **`/bot status`** and **`/apply`** entries in **`/help`**.

---

## [1.5.0] — 2026-12-27
### Added
- **`/announce edit` *(Admin)*** — Edit any announcement posted by this bot (paste its Message Link or ID) with a pre-filled modal, live edit preview, and in-place update preserving existing pings.
- **1-Click Reminder Buttons:** Added **`Confirm Ready`** and **`Running Late (+10m)`** buttons on 30-min / 5-min training reminders to notify the other participant instantly.
- **1-Click Mentor Nudge Buttons:** Added **`Passed`**, **`Needs Practice`**, and **`No-Show`** buttons on the 2-hour post-session mentor auto-nudge DM (opens a quick optional debrief remarks modal and closes the session across MySQL, `#training-log`, Google Sheets, and trainee DM).

### Changed
- Split **`/announce`** into **`/announce send`** and **`/announce edit`** subcommands and updated **`/help`** to match.

---

## [1.4.2] — 2026-12-27
### Changed
- Training records (`/session`), roster footers (`/roster`), announcements (`/announce`), and `/bot restart` logs now use each member's **Server Nickname** only (e.g. `GFS99 | Pilot Name`), falling back to Discord display name and then username if no nickname is set.

---

## [1.4.1] — 2026-12-25
### Changed
- Replaced placeholder `/session` topic presets in `config/presets.json` with the 11 official vHKGFS syllabus modules (Module 1 VFR, Module 2 IFR, and Module 3 Mission Training — excluding `Module 1 Quiz`; custom text remains enabled).

---

## [1.4.0] — 2026-12-24
### Added
- **Training Forum Auto-Template (`TRAINING_FORUM_CHANNEL_ID`)**: Automatically replies inside new `#training-requests` forum posts with a welcome checklist (`Fleet: Rotary / Fixed Wing`, `Availability (UTC)`, and `Notes` — mentor ping disabled by default via `TRAINING_FORUM_PING_MENTORS=false`).
- Training Forum Auto-Template status line inside **`/bot status`**.

---

## [1.3.0] — 2026-12-24
### Added
- **Admin-only `/announce` command** with Discord Modal composer, 5 branded embed styles (`General Notice`, `Training Notice`, `Event / Exercise`, `Recruitment`, `Urgent Alert`), optional pings (`@everyone`, `@here`, or specific role), optional banner image, optional link button, and ephemeral preview with `Send Announcement` / `Cancel` confirmation.
- **Role-aware `/help` command** with category filtering and Admin-only `post_publicly` option.
- **Versioning & Release Tracking:** Added `CHANGELOG.md`, live version display in `/bot status`, and `version` field in the HTTP health-check endpoint.

### Changed
- Restricted **`/atis`** slash command to **Admins** (everyone can still click the `Refresh ATIS` button).
- Added a **30-second anti-spam cooldown** on the `Refresh ATIS` button to avoid overloading CAD ATISweb.

---

## [1.2.0] — 2026-12-24
### Added
- **Crew Operations Roster (`/roster`)** synced live with the `Crew List` Google Sheet:
  - `/roster add` *(Admin)* — Adds a crew member with duplicate CID/callsign checks and auto-updates `Last Updated:`.
  - `/roster status` *(Admin)* — Toggles a member between `Active` and `Inactive` with autocomplete.
  - `/roster remove` *(Admin)* — Removes a crew member and updates `Last Updated:`.
  - `/roster list` *(Mentor/Admin)* — Displays the full roster sorted by callsign with active/inactive counts.
- Crew Roster sync status line inside **`/bot status`**.

---

## [1.1.0] — 2026-12-24
### Added
- **`/bot status`** *(Mentor/Admin)* — Displays live uptime, Node.js version, MySQL, Google Sheets, ATIS, and channel status.
- **`/bot restart`** *(Admin)* — Gracefully shuts down the process so the host container restarts cleanly.
- **`REMINDER_CHANNEL_ID`** support so 30-min and 5-min reminders post in a Discord channel (pinging trainee & mentor) in addition to DMs.

### Fixed
- Resolved `discord.js` deprecation warnings (`clientReady` event and `MessageFlags.Ephemeral`).

---

## [1.0.0] — 2026-12-24
### Added
- Combined **VHHH ATIS (`/atis`)** and **Training Tracker (`/session`)** into one self-hosted Node.js bot.
- Full `/session` suite: `add`, `edit`, `complete`, `cancel`, `list`, `all`, `view`, `history`, `mine`, `stats`, `export`, and `sync-sheets`.
- Primary **MySQL** storage with automatic schema creation, localhost/IPv4/socket fallback, and detailed connection diagnostics.
- Lightweight **Google Sheets API v4** service-account sync.
- Restart-safe **30-min / 5-min reminders** and **2-hour post-start mentor auto-nudge** scheduler.
- Built-in HTTP health-check server for cPanel / VMShost hosting.
