require('dotenv').config();

const bcrypt = require('bcryptjs'),
	pool = require('../config/db');

(async () => {
	for (const [name, email, pw, role, num] of [
		['Campus Administrator', 'admin@campus.local', 'admin123', 'admin', null],
		['Queue Staff', 'staff@campus.local', 'staff123', 'staff', null],
		['Demo Student', 'student@campus.local', 'student123', 'student', '2026-0001'],
		['Student Test Two', 'student2@test.local', 'student2pass', 'student', 'TEST-0002'],
	]) {
		const hash = await bcrypt.hash(pw, 12);
		await pool.execute(
			`INSERT INTO users(full_name,email,username,password_hash,role,student_number,account_status,is_active,admin_level,email_verified_at)
			 VALUES(?,?,?,?,?,?,'active',1,?,NOW())
			 ON DUPLICATE KEY UPDATE full_name=VALUES(full_name),password_hash=VALUES(password_hash),
			 role=VALUES(role),student_number=VALUES(student_number),username=VALUES(username),
			 is_active=1,account_status='active',
			 admin_level=IF(VALUES(role)='admin','super_admin',NULL),
			 auth_version=auth_version+1,
			 email_verified_at=COALESCE(email_verified_at,NOW())`,
			[name, email, email.split('@')[0], hash, role, num, role === 'admin' ? 'super_admin' : null],
		);
	}

	for (const [n, d] of [
		['Registrar', 'Enrollment and academic records'],
		['Cashier', 'Tuition and campus payments'],
		['Student Affairs', 'Student support and concerns'],
	]) {
		await pool.execute(
			'INSERT INTO services(name,description) VALUES(?,?) ON DUPLICATE KEY UPDATE description=VALUES(description),is_active=1',
			[n, d],
		);
	}

	console.log(
		'Seed complete. Demo accounts: admin@campus.local / admin123, staff@campus.local / staff123, student@campus.local / student123, student2@test.local / student2pass',
	);
	await pool.end();
})().catch(async (e) => {
	console.error(e);
	await pool.end();
	process.exit(1);
});
