USE student_queuing_system;

CREATE TABLE IF NOT EXISTS appointment_schedules (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  service_id INT UNSIGNED NOT NULL,
  staff_id INT UNSIGNED NULL,
  day_of_week TINYINT UNSIGNED NOT NULL,
  opening_time TIME NOT NULL,
  closing_time TIME NOT NULL,
  appointment_duration SMALLINT UNSIGNED NOT NULL DEFAULT 30,
  maximum_capacity SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  approval_required TINYINT(1) NOT NULL DEFAULT 0,
  minimum_notice_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  maximum_advance_days SMALLINT UNSIGNED NOT NULL DEFAULT 90,
  allow_cancellation TINYINT(1) NOT NULL DEFAULT 1,
  allow_rescheduling TINYINT(1) NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_appointment_schedule_service FOREIGN KEY (service_id) REFERENCES services(id),
  CONSTRAINT fk_appointment_schedule_staff FOREIGN KEY (staff_id) REFERENCES users(id),
  CONSTRAINT uq_appointment_schedule_service_day UNIQUE (service_id, day_of_week),
  INDEX idx_appointment_schedule_staff (staff_id, service_id)
);

CREATE TABLE IF NOT EXISTS appointment_exceptions (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  service_id INT UNSIGNED NOT NULL,
  exception_date DATE NOT NULL,
  is_available TINYINT(1) NOT NULL DEFAULT 0,
  reason VARCHAR(255) NULL,
  created_by INT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_appointment_exception_service FOREIGN KEY (service_id) REFERENCES services(id),
  CONSTRAINT fk_appointment_exception_user FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT uq_appointment_exception_service_date UNIQUE (service_id, exception_date),
  INDEX idx_appointment_exception_date (exception_date, service_id)
);

CREATE TABLE IF NOT EXISTS appointments (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  student_id INT UNSIGNED NOT NULL,
  service_id INT UNSIGNED NOT NULL,
  appointment_date DATE NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  purpose VARCHAR(500) NOT NULL,
  status ENUM('pending','confirmed','rejected','cancelled','completed','no_show') NOT NULL DEFAULT 'pending',
  queue_ticket_id BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_appointment_student FOREIGN KEY (student_id) REFERENCES users(id),
  CONSTRAINT fk_appointment_service FOREIGN KEY (service_id) REFERENCES services(id),
  INDEX idx_appointment_service_date_slot (service_id, appointment_date, start_time, status),
  INDEX idx_appointment_student_date (student_id, appointment_date, status)
);

CREATE TABLE IF NOT EXISTS appointment_history (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  appointment_id BIGINT UNSIGNED NOT NULL,
  previous_status VARCHAR(20) NULL,
  new_status VARCHAR(20) NOT NULL,
  changed_by INT UNSIGNED NULL,
  change_reason VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_appointment_history_appointment FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON DELETE CASCADE,
  CONSTRAINT fk_appointment_history_user FOREIGN KEY (changed_by) REFERENCES users(id),
  INDEX idx_appointment_history (appointment_id, created_at)
);

CREATE TABLE IF NOT EXISTS appointment_notifications (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  appointment_id BIGINT UNSIGNED NOT NULL,
  student_id INT UNSIGNED NOT NULL,
  message VARCHAR(500) NOT NULL,
  read_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_appointment_notification_appointment FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON DELETE CASCADE,
  CONSTRAINT fk_appointment_notification_student FOREIGN KEY (student_id) REFERENCES users(id),
  INDEX idx_appointment_notification_student (student_id, created_at)
);

ALTER TABLE queue_tickets
  ADD COLUMN appointment_id BIGINT UNSIGNED NULL,
  ADD CONSTRAINT uq_queue_ticket_appointment UNIQUE (appointment_id),
  ADD CONSTRAINT fk_queue_ticket_appointment FOREIGN KEY (appointment_id) REFERENCES appointments(id);
