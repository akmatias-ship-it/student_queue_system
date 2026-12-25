require('dotenv').config({ path: require('path').resolve(__dirname, '../../.env.test') });

const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');

async function resetTestDatabase() {
	if (process.env.DB_NAME !== 'student_queuing_system_test') {
		throw new Error('Refusing to reset: DB_NAME must be student_queuing_system_test');
	}

	const connection = await mysql.createConnection({
		host: process.env.DB_HOST || 'localhost',
		port: Number(process.env.DB_PORT || 3306),
		user: process.env.DB_USER || 'root',
		password: process.env.DB_PASSWORD || '',
		database: process.env.DB_NAME,
	});

	try {
		await connection.query('SET FOREIGN_KEY_CHECKS = 0');
		await connection.query('DROP TABLE IF EXISTS queue_tickets');
		await connection.query('DROP TABLE IF EXISTS account_import_rows');
		await connection.query('DROP TABLE IF EXISTS account_import_batches');
		await connection.query('DROP TABLE IF EXISTS account_activity_log');
		await connection.query('DROP TABLE IF EXISTS account_invitations');
		await connection.query('DROP TABLE IF EXISTS appointment_notifications');
		await connection.query('DROP TABLE IF EXISTS appointment_history');
		await connection.query('DROP TABLE IF EXISTS appointments');
		await connection.query('DROP TABLE IF EXISTS appointment_exceptions');
		await connection.query('DROP TABLE IF EXISTS appointment_schedules');
		await connection.query('DROP TABLE IF EXISTS services');
		await connection.query('DROP TABLE IF EXISTS users');
		await connection.query('SET FOREIGN_KEY_CHECKS = 1');

		await connection.query(`
			CREATE TABLE users (
				id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
				full_name VARCHAR(120) NOT NULL,
				email VARCHAR(190) NOT NULL UNIQUE,
				username VARCHAR(80) NULL UNIQUE,
				password_hash VARCHAR(255) NOT NULL,
				role ENUM ('admin','staff','student') NOT NULL,
				student_number VARCHAR(40) NULL UNIQUE,
				employee_id VARCHAR(40) NULL UNIQUE,
				department VARCHAR(120) NULL,
				position VARCHAR(120) NULL,
				is_active TINYINT(1) NOT NULL DEFAULT 1,
				account_status ENUM('pending','invitation_pending','active','suspended','deactivated') NOT NULL DEFAULT 'active',
				admin_level ENUM('super_admin','account_admin','reports_admin') NULL,
				email_verified_at DATETIME NULL,
				last_login_at DATETIME NULL,
				auth_version INT UNSIGNED NOT NULL DEFAULT 0,
				created_by INT UNSIGNED NULL,
				created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
			)
		`);
		await connection.query(`
			ALTER TABLE users ADD CONSTRAINT fk_test_users_created_by
			FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
		`);
		await connection.query(`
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
			)
		`);
		await connection.query(`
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
			)
		`);
		await connection.query(`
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
			)
		`);
		await connection.query(`
			CREATE TABLE account_import_rows (
				id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
				batch_id BIGINT UNSIGNED NOT NULL,
				row_number SMALLINT UNSIGNED NOT NULL,
				full_name VARCHAR(120) NOT NULL,
				email VARCHAR(190) NOT NULL,
				username VARCHAR(80) NULL,
				student_number VARCHAR(40) NULL,
				employee_id VARCHAR(40) NULL,
				department VARCHAR(120) NULL,
				position VARCHAR(120) NULL,
				validation_errors VARCHAR(1000) NULL,
				imported_user_id INT UNSIGNED NULL,
				FOREIGN KEY (batch_id) REFERENCES account_import_batches(id) ON DELETE CASCADE,
				FOREIGN KEY (imported_user_id) REFERENCES users(id) ON DELETE SET NULL,
				UNIQUE KEY uq_account_import_row (batch_id,row_number)
			)
		`);
		await connection.query(`
			CREATE TABLE services (
				id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
				name VARCHAR(100) NOT NULL UNIQUE,
				description VARCHAR(255),
				is_active TINYINT(1) NOT NULL DEFAULT 1,
				created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
			)
		`);
		await connection.query(`
			CREATE TABLE appointment_schedules (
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
				FOREIGN KEY (service_id) REFERENCES services(id),
				FOREIGN KEY (staff_id) REFERENCES users(id),
				UNIQUE KEY uq_appointment_schedule_service_day (service_id,day_of_week)
			)
		`);
		await connection.query(`
			CREATE TABLE appointment_exceptions (
				id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
				service_id INT UNSIGNED NOT NULL,
				exception_date DATE NOT NULL,
				is_available TINYINT(1) NOT NULL DEFAULT 0,
				reason VARCHAR(255) NULL,
				created_by INT UNSIGNED NULL,
				FOREIGN KEY (service_id) REFERENCES services(id),
				FOREIGN KEY (created_by) REFERENCES users(id),
				UNIQUE KEY uq_appointment_exception_service_date (service_id,exception_date)
			)
		`);
		await connection.query(`
			CREATE TABLE appointments (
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
				FOREIGN KEY (student_id) REFERENCES users(id),
				FOREIGN KEY (service_id) REFERENCES services(id),
				INDEX idx_appointment_service_date_slot (service_id,appointment_date,start_time,status),
				INDEX idx_appointment_student_date (student_id,appointment_date,status)
			)
		`);
		await connection.query(`
			CREATE TABLE appointment_history (
				id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
				appointment_id BIGINT UNSIGNED NOT NULL,
				previous_status VARCHAR(20) NULL,
				new_status VARCHAR(20) NOT NULL,
				changed_by INT UNSIGNED NULL,
				change_reason VARCHAR(500) NULL,
				created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
				FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON DELETE CASCADE,
				FOREIGN KEY (changed_by) REFERENCES users(id),
				INDEX idx_appointment_history (appointment_id,created_at)
			)
		`);
		await connection.query(`
			CREATE TABLE appointment_notifications (
				id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
				appointment_id BIGINT UNSIGNED NOT NULL,
				student_id INT UNSIGNED NOT NULL,
				message VARCHAR(500) NOT NULL,
				read_at DATETIME NULL,
				created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
				FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON DELETE CASCADE,
				FOREIGN KEY (student_id) REFERENCES users(id),
				INDEX idx_appointment_notification_student (student_id,created_at)
			)
		`);
		await connection.query(`
			CREATE TABLE queue_tickets (
				id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
				ticket_number VARCHAR(20) NOT NULL,
				student_id INT UNSIGNED NOT NULL,
				service_id INT UNSIGNED NOT NULL,
				status ENUM ('waiting','called','serving','completed','cancelled','no_show') NOT NULL DEFAULT 'waiting',
				created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
				called_at DATETIME NULL,
				called_by INT UNSIGNED NULL,
				appointment_id BIGINT UNSIGNED NULL UNIQUE,
				FOREIGN KEY (student_id) REFERENCES users(id),
				FOREIGN KEY (service_id) REFERENCES services(id),
				FOREIGN KEY (called_by) REFERENCES users(id),
				FOREIGN KEY (appointment_id) REFERENCES appointments(id),
				INDEX idx_service_created (service_id, created_at, status),
				INDEX idx_student_created (student_id, created_at)
			)
		`);

		const passwordHash = await bcrypt.hash('testpass123', 4);
		const [studentOne] = await connection.execute(
			'INSERT INTO users(full_name,email,username,password_hash,role,student_number) VALUES(?,?,?,?,?,?)',
			['Student Test One', 'student1@test.local', 'student1', passwordHash, 'student', 'TEST-0001'],
		);
		const [studentTwo] = await connection.execute(
			'INSERT INTO users(full_name,email,username,password_hash,role,student_number) VALUES(?,?,?,?,?,?)',
			['Student Test Two', 'student2@test.local', 'student2', passwordHash, 'student', 'TEST-0002'],
		);
		await connection.execute(
			'INSERT INTO users(full_name,email,username,password_hash,role,student_number) VALUES(?,?,?,?,?,?)',
			['Queue Test Staff', 'staff@test.local', 'teststaff', passwordHash, 'staff', null],
		);
		await connection.execute(
			'INSERT INTO users(full_name,email,username,password_hash,role,student_number) VALUES(?,?,?,?,?,?)',
			['Admin Test', 'admin@test.local', 'testadmin', passwordHash, 'admin', null],
		);
		await connection.execute(
			"UPDATE users SET admin_level='super_admin' WHERE email='admin@test.local'",
		);
		await connection.execute('UPDATE users SET email_verified_at=NOW()');

		const [registrar] = await connection.execute(
			'INSERT INTO services(name,description,is_active) VALUES(?,?,1)',
			['Registrar', 'Enrollment and academic records'],
		);
		const [cashier] = await connection.execute(
			'INSERT INTO services(name,description,is_active) VALUES(?,?,1)',
			['Cashier', 'Tuition and campus payments'],
		);
		await connection.execute(
			'INSERT INTO services(name,description,is_active) VALUES(?,?,1)',
			['Student Affairs', 'Student support and concerns'],
		);
		await connection.execute(
			'INSERT INTO queue_tickets(ticket_number,student_id,service_id,status) VALUES(?,?,?,?)',
			['Q001', studentOne.insertId, registrar.insertId, 'waiting'],
		);
		await connection.execute(
			'INSERT INTO queue_tickets(ticket_number,student_id,service_id,status) VALUES(?,?,?,?)',
			['Q002', studentTwo.insertId, cashier.insertId, 'waiting'],
		);
	} finally {
		await connection.end();
	}
}

if (require.main === module) {
	resetTestDatabase()
		.then(() => {
			console.log('Test database reset complete.');
		})
		.catch((error) => {
			console.error(error.message);
			process.exit(1);
		});
}

module.exports = resetTestDatabase;
