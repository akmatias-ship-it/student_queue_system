const app = require('../app');
const pool = require('../config/db');
const resetTestDatabase = require('./setup/reset-test-db');
const { login } = require('./helpers/session');

beforeAll(async () => {
	await resetTestDatabase();
});

beforeEach(async () => {
	await resetTestDatabase();
});

afterAll(async () => {
	await pool.end();
});

describe('protected route and queue behavior', () => {
	it('keeps the existing walk-in dashboard and adds a student appointments page', async () => {
		const { agent } = await login(app, 'student1@test.local', 'testpass123');
		await agent.get('/dashboard').expect(200).expect(/Join queue/);
		await agent.get('/appointments').expect(200).expect(/No weekly hours are configured/);
	});

	it('lets assigned staff open and close weekly and date-specific calendar availability', async () => {
		const [service] = await pool.execute("SELECT id FROM services WHERE name='Cashier'");
		const [staff] = await pool.execute("SELECT id FROM users WHERE email='staff@test.local'");
		const date = new Date();
		date.setDate(date.getDate() + 4);
		const appointmentDate = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
		const [schedule] = await pool.execute(
			`INSERT INTO appointment_schedules
			 (service_id,staff_id,day_of_week,opening_time,closing_time,appointment_duration,maximum_capacity)
			 VALUES(?,?,?,?,?,?,?)`,
			[service[0].id, staff[0].id, date.getDay(), '09:00:00', '10:00:00', 30, 1],
		);
		const staffSession = await login(app, 'staff@test.local', 'testpass123');
		const staffPage = await staffSession.agent.get('/appointments/staff/availability').expect(200);
		const staffCsrf = staffPage.text.match(/name="_csrf" value="([^"]+)"/)[1];
		const studentSession = await login(app, 'student1@test.local', 'testpass123');
		const availabilityUrl = `/appointments/availability?service_id=${service[0].id}&date=${appointmentDate}`;

		expect((await studentSession.agent.get(availabilityUrl).expect(200)).body.slots).toHaveLength(2);
		await staffSession.agent.post('/appointments/staff/exceptions').type('form').send({
			_csrf: staffCsrf, service_id: service[0].id, exception_date: appointmentDate, is_available: '0', reason: 'Office closed',
		}).expect(302);
		expect((await studentSession.agent.get(availabilityUrl).expect(200)).body.slots).toHaveLength(0);
		await staffSession.agent.post('/appointments/staff/exceptions').type('form').send({
			_csrf: staffCsrf, service_id: service[0].id, exception_date: appointmentDate, is_available: '1', reason: 'Office open',
		}).expect(302);
		expect((await studentSession.agent.get(availabilityUrl).expect(200)).body.slots).toHaveLength(2);
		await staffSession.agent.post(`/appointments/staff/schedules/${schedule.insertId}/toggle`).type('form').send({
			_csrf: staffCsrf,
		}).expect(302);
		expect((await studentSession.agent.get(availabilityUrl).expect(200)).body.slots).toHaveLength(0);
	});

	it('does not expose delete actions for the three core services and rejects deletion server-side', async () => {
		const { agent } = await login(app, 'admin@test.local', 'testpass123');
		const page = await agent.get('/admin/services').expect(200);
		const csrfToken = page.text.match(/name="_csrf" value="([^"]+)"/)[1];
		expect(page.text.match(/Core service · cannot be deleted/g)).toHaveLength(3);

		for (const name of ['Cashier', 'Registrar', 'Student Affairs']) {
			const [services] = await pool.execute('SELECT id FROM services WHERE name=?', [name]);
			expect(page.text).not.toContain(`/admin/services/${services[0].id}/delete`);
			await agent.post(`/admin/services/${services[0].id}/delete`).type('form').send({ _csrf: csrfToken }).expect(302);
		}
		const [remaining] = await pool.execute('SELECT COUNT(*) total FROM services');
		expect(Number(remaining[0].total)).toBe(3);
	});

	it('deletes an unused custom service but preserves services with ticket history', async () => {
		const { agent } = await login(app, 'admin@test.local', 'testpass123');
		const page = await agent.get('/admin/services').expect(200);
		const csrfToken = page.text.match(/name="_csrf" value="([^"]+)"/)[1];
		const [unused] = await pool.execute('INSERT INTO services(name,description) VALUES(?,?)', ['Temporary Desk', 'No history']);
		await agent.post(`/admin/services/${unused.insertId}/delete`).type('form').send({ _csrf: csrfToken }).expect(302);
		const [removed] = await pool.execute('SELECT id FROM services WHERE id=?', [unused.insertId]);
		expect(removed).toHaveLength(0);

		const [used] = await pool.execute('INSERT INTO services(name,description) VALUES(?,?)', ['Records Desk', 'Has history']);
		const [student] = await pool.execute("SELECT id FROM users WHERE email='student1@test.local'");
		await pool.execute(
			"INSERT INTO queue_tickets(ticket_number,student_id,service_id,status) VALUES('Q999',?,?, 'completed')",
			[student[0].id, used.insertId],
		);
		await agent.post(`/admin/services/${used.insertId}/delete`).type('form').send({ _csrf: csrfToken }).expect(302);
		const [preserved] = await pool.execute('SELECT id FROM services WHERE id=?', [used.insertId]);
		expect(preserved).toHaveLength(1);
	});

	it('serializes competing bookings so a single-capacity slot cannot overbook', async () => {
		const [services] = await pool.execute("SELECT id FROM services WHERE name='Cashier'");
		const appointmentDate = new Date();
		appointmentDate.setDate(appointmentDate.getDate() + 3);
		const date = `${appointmentDate.getFullYear()}-${String(appointmentDate.getMonth() + 1).padStart(2, '0')}-${String(appointmentDate.getDate()).padStart(2, '0')}`;
		await pool.execute(
			`INSERT INTO appointment_schedules
			 (service_id,day_of_week,opening_time,closing_time,appointment_duration,maximum_capacity,maximum_advance_days)
			 VALUES(?,?,?,?,?,?,?)`,
			[services[0].id, appointmentDate.getDay(), '09:00:00', '10:00:00', 30, 1, 30],
		);
		const [studentOne, studentTwo] = await Promise.all([
			login(app, 'student1@test.local', 'testpass123'),
			login(app, 'student2@test.local', 'testpass123'),
		]);
		const [pageOne, pageTwo] = await Promise.all([
			studentOne.agent.get('/appointments').expect(200),
			studentTwo.agent.get('/appointments').expect(200),
		]);
		const csrfOne = pageOne.text.match(/name="_csrf" value="([^"]+)"/)[1];
		const csrfTwo = pageTwo.text.match(/name="_csrf" value="([^"]+)"/)[1];
		const results = await Promise.all([
			studentOne.agent.post('/appointments').type('form').send({
				_csrf: csrfOne, service_id: services[0].id, appointment_date: date, start_time: '09:00', purpose: 'Registration documents',
			}),
			studentTwo.agent.post('/appointments').type('form').send({
				_csrf: csrfTwo, service_id: services[0].id, appointment_date: date, start_time: '09:00', purpose: 'Tuition question',
			}),
		]);
		expect(results.every((result) => result.status === 302)).toBe(true);
		const [bookings] = await pool.execute(
			"SELECT id FROM appointments WHERE service_id=? AND appointment_date=? AND start_time='09:00:00' AND status IN ('pending','confirmed')",
			[services[0].id, date],
		);
		expect(bookings).toHaveLength(1);
	});

	it('prevents a student from opening another student’s reschedule form', async () => {
		const [service] = await pool.execute("SELECT id FROM services WHERE name='Registrar'");
		const [owner] = await pool.execute("SELECT id FROM users WHERE email='student1@test.local'");
		const [appointment] = await pool.execute(
			`INSERT INTO appointments(student_id,service_id,appointment_date,start_time,end_time,purpose,status)
			 VALUES(?,?,DATE_ADD(CURDATE(),INTERVAL 3 DAY),'09:00','09:30','Student appointment','confirmed')`,
			[owner[0].id, service[0].id],
		);
		const { agent } = await login(app, 'student2@test.local', 'testpass123');
		await agent.get(`/appointments/${appointment.insertId}/reschedule`).expect(404);
	});

	it('checks a confirmed appointment into the walk-in queue once and syncs completion', async () => {
		const [service] = await pool.execute("SELECT id FROM services WHERE name='Cashier'");
		const [staff] = await pool.execute("SELECT id FROM users WHERE email='staff@test.local'");
		const now = new Date();
		const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
		await pool.execute(
			`INSERT INTO appointment_schedules
			 (service_id,staff_id,day_of_week,opening_time,closing_time,appointment_duration,maximum_capacity)
			 VALUES(?,?,?,?,?,?,?)`,
			[service[0].id, staff[0].id, now.getDay(), '00:00:00', '23:59:00', 30, 1],
		);
		const [student] = await pool.execute("SELECT id FROM users WHERE email='student1@test.local'");
		const [appointment] = await pool.execute(
			`INSERT INTO appointments(student_id,service_id,appointment_date,start_time,end_time,purpose,status)
			 VALUES(?,?,CURDATE(),'09:00','09:30','Document review','confirmed')`,
			[student[0].id, service[0].id],
		);
		const { agent } = await login(app, 'staff@test.local', 'testpass123');
		const page = await agent.get(`/appointments/staff?date=${date}`).expect(200);
		const csrfToken = page.text.match(/name="_csrf" value="([^"]+)"/)[1];
		await agent.post(`/appointments/${appointment.insertId}/check-in`).type('form').send({ _csrf: csrfToken }).expect(302);
		await agent.post(`/appointments/${appointment.insertId}/check-in`).type('form').send({ _csrf: csrfToken }).expect(302);
		const [tickets] = await pool.execute('SELECT * FROM queue_tickets WHERE appointment_id=?', [appointment.insertId]);
		expect(tickets).toHaveLength(1);
		const [linkedAppointment] = await pool.execute('SELECT queue_ticket_id,status FROM appointments WHERE id=?', [appointment.insertId]);
		expect(linkedAppointment[0].queue_ticket_id).toBe(tickets[0].id);
		expect(linkedAppointment[0].status).toBe('confirmed');
		await agent.post(`/queue/${tickets[0].id}/status`).type('form').send({
			_csrf: csrfToken,
			status: 'completed',
		}).expect(302);
		const [completed] = await pool.execute('SELECT status FROM appointments WHERE id=?', [appointment.insertId]);
		expect(completed[0].status).toBe('completed');
	});

	it('denies staff access to appointments assigned to another staff member', async () => {
		const [service] = await pool.execute("SELECT id FROM services WHERE name='Registrar'");
		const [student] = await pool.execute("SELECT id FROM users WHERE email='student1@test.local'");
		const [admin] = await pool.execute("SELECT id FROM users WHERE email='admin@test.local'");
		const date = new Date();
		date.setDate(date.getDate() + 3);
		const dateString = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
		await pool.execute(
			`INSERT INTO appointment_schedules
			 (service_id,staff_id,day_of_week,opening_time,closing_time,appointment_duration,maximum_capacity)
			 VALUES(?,?,?,?,?,?,?)`,
			[service[0].id, admin[0].id, date.getDay(), '09:00:00', '10:00:00', 30, 1],
		);
		const [appointment] = await pool.execute(
			`INSERT INTO appointments(student_id,service_id,appointment_date,start_time,end_time,purpose,status)
			 VALUES(?,?,?,'09:00','09:30','Private appointment','confirmed')`,
			[student[0].id, service[0].id, dateString],
		);
		const { agent } = await login(app, 'staff@test.local', 'testpass123');
		await agent.get(`/appointments/${appointment.insertId}`).expect(403);
	});

	it('allows a student to open their own My Tickets page', async () => {
		const { agent } = await login(app, 'student1@test.local', 'testpass123');
		await agent.get('/queue/mine').expect(200).expect(/My queue tickets/);
	});

	it('allows a valid POST to create a queue ticket', async () => {
		const { agent } = await login(app, 'student1@test.local', 'testpass123');
		const dashboard = await agent.get('/dashboard').expect(200);
		const csrfToken = dashboard.text.match(/name="_csrf" value="([^"]+)"/)[1];
		const [services] = await pool.execute(
			"SELECT id FROM services WHERE name='Cashier'",
		);
		await agent
			.post('/queue/join')
			.type('form')
			.send({ _csrf: csrfToken, service_id: String(services[0].id) })
			.expect(302);
		const [tickets] = await pool.execute(
			'SELECT * FROM queue_tickets q JOIN users u ON u.id=q.student_id WHERE u.email=? AND q.service_id=?',
			['student1@test.local', services[0].id],
		);
		expect(tickets).toHaveLength(1);
	});

	it('rejects an invalid service selection', async () => {
		const { agent } = await login(app, 'student1@test.local', 'testpass123');
		const dashboard = await agent.get('/dashboard').expect(200);
		const csrfToken = dashboard.text.match(/name="_csrf" value="([^"]+)"/)[1];
		await agent
			.post('/queue/join')
			.type('form')
			.send({ _csrf: csrfToken, service_id: '999999' })
			.expect(302);
		const [tickets] = await pool.execute(
			'SELECT * FROM queue_tickets q JOIN users u ON u.id=q.student_id WHERE u.email=?',
			['student1@test.local'],
		);
		expect(tickets).toHaveLength(1);
	});

	it('redirects an anonymous visitor from protected pages', async () => {
		const request = require('supertest');
		await request(app).get('/dashboard').expect(302).expect('Location', '/login');
	});

	it('prevents Student 2 from cancelling Student 1 ticket', async () => {
		const { agent } = await login(app, 'student2@test.local', 'testpass123');
		const minePage = await agent.get('/queue/mine').expect(200);
		const csrfToken = minePage.text.match(/name="_csrf" value="([^"]+)"/)[1];
		const [rows] = await pool.execute(
			'SELECT q.id FROM queue_tickets q JOIN users u ON u.id=q.student_id WHERE u.email=?',
			['student1@test.local'],
		);
		await agent
			.post(`/queue/${rows[0].id}/cancel`)
			.type('form')
			.send({ _csrf: csrfToken })
			.expect(302);
		const [tickets] = await pool.execute(
			'SELECT status FROM queue_tickets WHERE id=?',
			[rows[0].id],
		);
		expect(tickets[0].status).toBe('waiting');
	});

	it('returns 403 when a student opens the staff queue', async () => {
		const { agent } = await login(app, 'student1@test.local', 'testpass123');
		await agent.get('/queue/staff').expect(403);
	});

	it('rejects a POST with a missing CSRF token', async () => {
		const { agent } = await login(app, 'student1@test.local', 'testpass123');
		await agent.post('/queue/join').type('form').send({ service_id: '1' }).expect(403);
	});

	it('requires student email verification and administrator approval before sign-in', async () => {
		const { agent: admin } = await login(app, 'admin@test.local', 'testpass123');
		const newPage = await admin.get('/admin/users/new').expect(200);
		const csrfToken = newPage.text.match(/name="_csrf" value="([^"]+)"/)[1];
		const created = await admin.post('/admin/users').type('form').send({
			_csrf: csrfToken,
			full_name: 'New Student',
			email: 'new.student@test.local',
			username: 'newstudent',
			role: 'student',
			student_number: 'NEW-0001',
		}).expect(200);
		const token = created.text.match(/\/account\/setup\/([a-f0-9]{64})/)[1];
		const [pending] = await pool.execute(
			'SELECT id,account_status,email_verified_at FROM users WHERE email=?',
			['new.student@test.local'],
		);
		expect(pending[0].account_status).toBe('pending');
		expect(pending[0].email_verified_at).toBeNull();

		const setup = await admin.get(`/account/setup/${token}`).expect(200);
		const setupCsrf = setup.text.match(/name="_csrf" value="([^"]+)"/)[1];
		await admin.post(`/account/setup/${token}`).type('form').send({
			_csrf: setupCsrf,
			password: 'Welcome!Student42',
			password_confirm: 'Welcome!Student42',
		}).expect(200).expect(/must be approved/);
		const [verified] = await pool.execute(
			'SELECT account_status,email_verified_at FROM users WHERE email=?',
			['new.student@test.local'],
		);
		expect(verified[0].account_status).toBe('pending');
		expect(verified[0].email_verified_at).not.toBeNull();
		await admin.post(`/account/setup/${token}`).type('form').send({
			_csrf: setupCsrf,
			password: 'Welcome!Student42',
			password_confirm: 'Welcome!Student42',
		}).expect(400);

		const student = require('supertest').agent(app);
		const loginPage = await student.get('/login').expect(200);
		await student.post('/login').type('form').send({
			_csrf: loginPage.text.match(/name="_csrf" value="([^"]+)"/)[1],
			email: 'new.student@test.local',
			password: 'Welcome!Student42',
		}).expect(302).expect('Location', '/login');

		const details = await admin.get(`/admin/users/${pending[0].id}`).expect(200);
		const approvalCsrf = details.text.match(/name="_csrf" value="([^"]+)"/)[1];
		await admin.post(`/admin/users/${pending[0].id}/status`).type('form').send({
			_csrf: approvalCsrf,
			status: 'active',
		}).expect(302);
		await login(app, 'new.student@test.local', 'Welcome!Student42');
		await login(app, 'newstudent', 'Welcome!Student42');
	});

	it('restricts account administration to authorized administrators', async () => {
		const { agent } = await login(app, 'staff@test.local', 'testpass123');
		await agent.get('/admin/users').expect(403);
		const { agent: student } = await login(app, 'student1@test.local', 'testpass123');
		await student.get('/admin/users/new').expect(403);
	});

	it('enforces administrator access levels beyond the shared admin role', async () => {
		const bcrypt = require('bcryptjs');
		const passwordHash = await bcrypt.hash('testpass123', 4);
		await pool.execute(
			`INSERT INTO users(full_name,email,password_hash,role,account_status,is_active,admin_level,email_verified_at)
			 VALUES('Reports Admin','reports@test.local',?,'admin','active',1,'reports_admin',NOW())`,
			[passwordHash],
		);
		await pool.execute(
			`INSERT INTO users(full_name,email,password_hash,role,account_status,is_active,admin_level,email_verified_at)
			 VALUES('Account Admin','accounts@test.local',?,'admin','active',1,'account_admin',NOW())`,
			[passwordHash],
		);
		const { agent: reportsAdmin } = await login(app, 'reports@test.local', 'testpass123');
		await reportsAdmin.get('/appointments/reports').expect(200);
		await reportsAdmin.get('/admin/users').expect(403);
		await reportsAdmin.get('/admin/services').expect(403);
		await reportsAdmin.get('/queue/staff').expect(403);
		const { agent: accountAdmin } = await login(app, 'accounts@test.local', 'testpass123');
		await accountAdmin.get('/admin/users').expect(200);
		await accountAdmin.get('/admin/services').expect(403);
		await accountAdmin.get('/appointments/reports').expect(403);
	});

	it('invalidates existing sessions when a password is reset', async () => {
		const crypto = require('crypto');
		const { agent } = await login(app, 'student1@test.local', 'testpass123');
		const [users] = await pool.execute("SELECT id FROM users WHERE email='student1@test.local'");
		const token = crypto.randomBytes(32).toString('hex');
		const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
		await pool.execute(
			`INSERT INTO account_invitations(user_id,email,purpose,token_hash,expires_at)
			 VALUES(?,?,'password_reset',?,DATE_ADD(NOW(),INTERVAL 1 HOUR))`,
			[users[0].id, 'student1@test.local', tokenHash],
		);
		const resetPage = await agent.get(`/reset-password/${token}`).expect(200);
		const csrfToken = resetPage.text.match(/name="_csrf" value="([^"]+)"/)[1];
		await agent.post(`/reset-password/${token}`).type('form').send({
			_csrf: csrfToken,
			password: 'New!StudentPassword42',
			password_confirm: 'New!StudentPassword42',
		}).expect(200).expect(/Password updated/);
		await agent.get('/dashboard').expect(302).expect('Location', /\/login\?expired=1/);
		const freshLoginPage = await agent.get('/login').expect(200);
		const freshCsrf = freshLoginPage.text.match(/name="_csrf" value="([^"]+)"/)[1];
		const reuse = await agent.post(`/reset-password/${token}`).type('form').send({
			_csrf: freshCsrf,
			password: 'Another!StudentPassword42',
			password_confirm: 'Another!StudentPassword42',
		}).expect(400);
		expect(reuse.text).toContain('invalid or has expired');
		await login(app, 'student1@test.local', 'New!StudentPassword42');
	});

	it('previews CSV duplicates and imports only valid rows transactionally', async () => {
		const { agent } = await login(app, 'admin@test.local', 'testpass123');
		const page = await agent.get('/admin/users/import').expect(200);
		const csrfToken = page.text.match(/name="_csrf" value="([^"]+)"/)[1];
		const csv = [
			'full_name,email,username,student_number,employee_id,department,position',
			'Import Student,imported@test.local,importstudent,IMP-001,,,',
			'Duplicate Student,imported@test.local,importstudent,IMP-001,,,',
		].join('\r\n');
		const preview = await agent.post('/admin/users/import/preview')
			.field('_csrf', csrfToken)
			.field('role', 'student')
			.attach('csv', Buffer.from(csv), 'accounts.csv')
			.expect(200);
		expect(preview.text).toContain('Email is duplicated in this file.');
		expect(preview.text).toContain('Ready to import');
		const batchId = preview.text.match(/\/admin\/users\/import\/(\d+)\/confirm/)[1];
		const confirmCsrf = preview.text.match(/name="_csrf" value="([^"]+)"/)[1];
		const result = await agent.post(`/admin/users/import/${batchId}/confirm`)
			.type('form').send({ _csrf: confirmCsrf }).expect(200);
		expect(result.text).toContain('imported@test.local');
		const [accounts] = await pool.execute(
			'SELECT account_status,email_verified_at FROM users WHERE email=?',
			['imported@test.local'],
		);
		expect(accounts).toHaveLength(1);
		expect(accounts[0].account_status).toBe('pending');
		expect(accounts[0].email_verified_at).toBeNull();
		const [importedRows] = await pool.execute(
			'SELECT COUNT(*) total FROM account_import_rows WHERE batch_id=? AND imported_user_id IS NOT NULL',
			[batchId],
		);
		expect(Number(importedRows[0].total)).toBe(1);
	});

	it('keeps self-registration unavailable until verification email is configured', async () => {
		const names = ['SMTP_HOST', 'SMTP_FROM', 'APP_BASE_URL'];
		const previous = names.map((name) => process.env[name]);
		names.forEach((name) => delete process.env[name]);
		try {
			const request = require('supertest');
			const agent = request.agent(app);
			const registerPage = await agent.get('/register').expect(200);
			await agent.get('/forgot-password').expect(200);
			await agent.post('/register').type('form').send({
				_csrf: registerPage.text.match(/name="_csrf" value="([^"]+)"/)[1],
				full_name: 'Unverified Student',
				email: 'unverified@test.local',
				username: 'unverifiedstudent',
				student_number: 'UNVERIFIED-1',
				password: 'Secure!StudentPass1',
				password_confirm: 'Secure!StudentPass1',
			}).expect(503).expect(/Email verification is not configured/);
			const [users] = await pool.execute("SELECT id FROM users WHERE email='unverified@test.local'");
			expect(users).toHaveLength(0);
		} finally {
			names.forEach((name, index) => {
				if (previous[index] === undefined) delete process.env[name];
				else process.env[name] = previous[index];
			});
		}
	});
});
