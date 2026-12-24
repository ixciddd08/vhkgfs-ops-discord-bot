-- vHKGFS Training Tracker MySQL Schema
-- Note: The bot also runs this automatically on startup (CREATE TABLE IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS training_sessions (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  session_code VARCHAR(20) DEFAULT NULL,
  guild_id VARCHAR(32) NOT NULL,

  trainee_id VARCHAR(32) NOT NULL,
  trainee_tag VARCHAR(100) NOT NULL,
  mentor_id VARCHAR(32) NOT NULL,
  mentor_tag VARCHAR(100) NOT NULL,

  scheduled_at DATETIME NOT NULL COMMENT 'Always stored in UTC',
  topic VARCHAR(200) NOT NULL,
  aircraft VARCHAR(80) DEFAULT NULL,
  notes TEXT DEFAULT NULL,

  status ENUM('Scheduled', 'Passed', 'Needs Practice', 'No-Show', 'Cancelled') NOT NULL DEFAULT 'Scheduled',
  remarks TEXT DEFAULT NULL COMMENT 'Trainee-visible debrief remarks',
  staff_notes TEXT DEFAULT NULL COMMENT 'Internal mentor/admin-only notes',
  cancel_reason VARCHAR(255) DEFAULT NULL,

  forum_thread_id VARCHAR(32) DEFAULT NULL,
  forum_thread_url VARCHAR(255) DEFAULT NULL,
  log_channel_id VARCHAR(32) DEFAULT NULL,
  log_message_id VARCHAR(32) DEFAULT NULL,

  reminded_30m TINYINT(1) NOT NULL DEFAULT 0,
  reminded_5m TINYINT(1) NOT NULL DEFAULT 0,
  nudge_sent TINYINT(1) NOT NULL DEFAULT 0,

  created_by_id VARCHAR(32) NOT NULL,
  created_by_tag VARCHAR(100) NOT NULL,
  updated_by_id VARCHAR(32) DEFAULT NULL,
  updated_by_tag VARCHAR(100) DEFAULT NULL,
  completed_at DATETIME DEFAULT NULL COMMENT 'UTC timestamp when completed or cancelled',

  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  PRIMARY KEY (id),
  UNIQUE KEY uq_session_code (session_code),
  KEY idx_status_scheduled (status, scheduled_at),
  KEY idx_trainee (trainee_id),
  KEY idx_mentor (mentor_id),
  KEY idx_guild (guild_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
