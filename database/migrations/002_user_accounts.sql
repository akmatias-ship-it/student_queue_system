ALTER TABLE users
  ADD COLUMN username VARCHAR(80) NULL UNIQUE AFTER email,
  ADD COLUMN employee_id VARCHAR(40) NULL UNIQUE AFTER student_number,
  ADD COLUMN department VARCHAR(120) NULL AFTER employee_id,
  ADD COLUMN position VARCHAR(120) NULL AFTER department,
  ADD COLUMN account_status ENUM('pending','invitation_pending','active','suspended','deactivated') NOT NULL DEFAULT 'active' AFTER is_active,
  ADD COLUMN admin_level ENUM('super_admin','account_admin','reports_admin') NULL AFTER account_status,
  ADD COLUMN email_verified_at DATETIME NULL AFTER admin_level,
  ADD COLUMN last_login_at DATETIME NULL AFTER email_verified_at,
  ADD COLUMN auth_version INT UNSIGNED NOT NULL DEFAULT 0 AFTER last_login_at,
  ADD COLUMN created_by INT UNSIGNED NULL AFTER auth_version,
  ADD CONSTRAINT fk_users_created_by FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL;

UPDATE users
SET account_status = IF(is_active = 1, 'active', 'deactivated'),
    admin_level = IF(role = 'admin', 'super_admin', NULL),
    email_verified_at = IF(is_active = 1, COALESCE(email_verified_at, created_at), email_verified_at);

CREATE TABLE account_invitations (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  email VARCHAR(190) NOT NULL,
  purpose ENUM('setup','verify_email','password_reset') NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at DATETIME NOT NULL,
  consumed_at DATETIME NULL,
  revoked_at DATETIME NULL,
  created_by INT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_account_invitation_user (user_id,purpose,created_at),
  INDEX idx_account_invitation_expiry (expires_at)
);

CREATE TABLE account_activity_log (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  actor_id INT UNSIGNED NULL,
  user_id INT UNSIGNED NULL,
  action VARCHAR(60) NOT NULL,
  details VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_account_activity_user (user_id,created_at)
);

CREATE TABLE account_import_batches (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  created_by INT UNSIGNED NOT NULL,
  role ENUM('student','staff') NOT NULL,
  status ENUM('preview','completed','cancelled') NOT NULL DEFAULT 'preview',
  row_count SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME NULL,
  FOREIGN KEY (created_by) REFERENCES users(id),
  INDEX idx_account_import_creator (created_by,created_at)
);

CREATE TABLE account_import_rows (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  batch_id BIGINT UNSIGNED NOT NULL,
  row_number SMALLINT UNSIGNED NOT NULL,
  full_name VARCHAR(120) NOT NULL,
  email VARCHAR(190) NOT NULL,
  student_number VARCHAR(40) NULL,
  employee_id VARCHAR(40) NULL,
  department VARCHAR(120) NULL,
  position VARCHAR(120) NULL,
  validation_errors VARCHAR(1000) NULL,
  imported_user_id INT UNSIGNED NULL,
  FOREIGN KEY (batch_id) REFERENCES account_import_batches(id) ON DELETE CASCADE,
  FOREIGN KEY (imported_user_id) REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE KEY uq_account_import_row (batch_id,row_number)
);
