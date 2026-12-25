const r = require('express').Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const pool = require('../config/db');
const asyncH = require('../middleware/async');
const { requireAdminLevel } = require('../middleware/auth');
const { parseCsv } = require('../lib/csv');
const { isConfigured, sendAccountEmail } = require('../lib/account-email');

const accountAdmin = requireAdminLevel('super_admin', 'account_admin');

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function passwordHashPlaceholder() {
  return bcrypt.hash(crypto.randomBytes(48).toString('hex'), 12);
}

function absoluteUrl(pathname) {
  const origin = process.env.APP_BASE_URL
    ? process.env.APP_BASE_URL.replace(/\/$/, '')
    : `http://localhost:${Number(process.env.PORT || 3000)}`;
  return `${origin}${pathname}`;
}

function validEmail(value) {
  return value.length <= 190 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function validUsername(value) {
  return value.length >= 3 && value.length <= 80 && /^[a-z0-9][a-z0-9._-]*$/.test(value);
}

function validName(value) {
  return value.length >= 2 && value.length <= 120;
}

function validOptional(value, maxLength) {
  return !value || value.length <= maxLength;
}

function recordActivity(connection, actorId, userId, action, details) {
  return connection.execute(
    'INSERT INTO account_activity_log(actor_id,user_id,action,details) VALUES(?,?,?,?)',
    [actorId || null, userId || null, action, details || null],
  );
}

async function createInvitation(connection, userId, email, purpose, actorId) {
  const token = crypto.randomBytes(32).toString('hex');
  await connection.execute(
    `INSERT INTO account_invitations(user_id,email,purpose,token_hash,expires_at,created_by)
     VALUES(?,?,?,?,DATE_ADD(NOW(),INTERVAL 48 HOUR),?)`,
    [userId, email, purpose, hashToken(token), actorId],
  );
  return token;
}

async function presentInvitations(res, invitations, title) {
  let emailFailure = false;
  if (isConfigured()) {
    for (const invitation of invitations) {
      try {
        await sendAccountEmail(
          invitation.email,
          'Set up your Campus Queue account',
          `Set your password: ${absoluteUrl(invitation.path)}\nThis link expires in 48 hours.`,
        );
      } catch (error) {
        emailFailure = true;
      }
    }
  }
  const links = isConfigured() && !emailFailure
    ? []
    : invitations.map((invitation) => ({
        email: invitation.email,
        url: absoluteUrl(invitation.path),
      }));
  res.render('admin-invitation-result', {
    title,
    links,
    emailFailure,
  });
}

r.get(
  '/',
  accountAdmin,
  asyncH(async (req, res) => {
    const search = String(req.query.search || '').trim().slice(0, 100);
    const role = ['admin', 'staff', 'student'].includes(req.query.role) ? req.query.role : '';
    const status = ['pending', 'invitation_pending', 'active', 'suspended', 'deactivated'].includes(req.query.status)
      ? req.query.status
      : '';
    const requestedPage = Number.parseInt(req.query.page, 10);
    const page = Number.isSafeInteger(requestedPage) && requestedPage > 0
      ? Math.min(requestedPage, 100000)
      : 1;
    const pageSize = 20;
    const where = [];
    const params = [];
    if (search) {
      where.push('(full_name LIKE ? OR email LIKE ? OR username LIKE ? OR student_number LIKE ? OR employee_id LIKE ?)');
      params.push(...Array(5).fill(`%${search}%`));
    }
    if (role) {
      where.push('role=?');
      params.push(role);
    }
    if (status) {
      where.push('account_status=?');
      params.push(status);
    }
    const condition = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [[countRows], [users], [stats]] = await Promise.all([
      pool.execute(`SELECT COUNT(*) total FROM users ${condition}`, params),
      pool.execute(
        `SELECT id,full_name,email,username,role,student_number,employee_id,department,position,
                account_status,admin_level,email_verified_at,last_login_at,created_at
         FROM users ${condition} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
        [...params, pageSize, (page - 1) * pageSize],
      ),
      pool.execute(
        `SELECT COUNT(*) total,
          SUM(account_status='pending') pending,
          SUM(account_status='active') active,
          SUM(account_status='suspended') suspended
         FROM users`,
      ),
    ]);
    res.render('admin-users', {
      title: 'User accounts',
      users,
      search,
      role,
      status,
      page,
      pageSize,
      total: Number(countRows[0].total),
      stats: stats[0],
      totalPages: Math.max(1, Math.ceil(Number(countRows[0].total) / pageSize)),
    });
  }),
);

r.get('/new', accountAdmin, (req, res) =>
  res.render('admin-user-form', { title: 'Create account', user: null }),
);

r.post(
  '/',
  accountAdmin,
  asyncH(async (req, res) => {
    const fullName = String(req.body.full_name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const username = String(req.body.username || '').trim().toLowerCase();
    const role = String(req.body.role || '');
    const studentNumber = String(req.body.student_number || '').trim() || null;
    const employeeId = String(req.body.employee_id || '').trim() || null;
    const department = String(req.body.department || '').trim() || null;
    const position = String(req.body.position || '').trim() || null;
    const adminLevel = String(req.body.admin_level || 'account_admin');
    const adminLevels = ['super_admin', 'account_admin', 'reports_admin'];

    if (!validName(fullName) || !validEmail(email) || !validUsername(username) ||
        !['student', 'staff', 'admin'].includes(role) ||
        !validOptional(studentNumber, 40) || !validOptional(employeeId, 40) ||
        !validOptional(department, 120) || !validOptional(position, 120) ||
        (role === 'student' && !studentNumber) ||
        (role === 'staff' && !employeeId) ||
        (role === 'admin' && (!adminLevels.includes(adminLevel) || req.session.user.adminLevel !== 'super_admin'))) {
      req.flash('error', 'Check the account details. Students need a student number; staff need an employee ID. Only a super administrator can create administrator accounts.');
      return res.redirect('/admin/users/new');
    }

    const connection = await pool.getConnection();
    const invitation = crypto.randomBytes(32).toString('hex');
    let userId;
    try {
      await connection.beginTransaction();
      const [created] = await connection.execute(
        `INSERT INTO users(full_name,email,username,password_hash,role,student_number,employee_id,department,position,
                           account_status,is_active,admin_level,created_by)
         VALUES(?,?,?,?,?,?,?,?,?,?,0,?,?)`,
        [
          fullName,
          email,
          username,
          await passwordHashPlaceholder(),
          role,
          role === 'student' ? studentNumber : null,
          role === 'staff' ? employeeId : null,
          department,
          position,
          role === 'student' ? 'pending' : 'invitation_pending',
          role === 'admin' ? adminLevel : null,
          req.session.user.id,
        ],
      );
      userId = created.insertId;
      await connection.execute(
        `INSERT INTO account_invitations(user_id,email,purpose,token_hash,expires_at,created_by)
         VALUES(?,?,'setup',?,DATE_ADD(NOW(),INTERVAL 48 HOUR),?)`,
        [userId, email, hashToken(invitation), req.session.user.id],
      );
      await recordActivity(connection, req.session.user.id, userId, 'account_created', `Created ${role} account`);
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      if (error.code === 'ER_DUP_ENTRY') {
        req.flash('error', 'Username, email, student number, or employee ID is already in use.');
        return res.redirect('/admin/users/new');
      }
      throw error;
    } finally {
      connection.release();
    }

    const invitePath = `/account/setup/${invitation}`;
    await presentInvitations(res, [{ email, path: invitePath }], 'Account invitation');
  }),
);

r.get(
  '/import',
  accountAdmin,
  (req, res) => res.render('admin-user-import', { title: 'Import accounts', batch: null, rows: [] }),
);

r.get('/import/template', accountAdmin, (req, res) => {
  res.type('text/csv').attachment('account-import-template.csv').send(
    'full_name,email,username,student_number,employee_id,department,position\r\n',
  );
});

r.post(
  '/import/preview',
  accountAdmin,
  asyncH(async (req, res) => {
    if (!req.file || !['student', 'staff'].includes(req.body.role)) {
      req.flash('error', 'Choose a student or staff role and select a CSV file.');
      return res.redirect('/admin/users/import');
    }
    let parsed;
    try {
      parsed = parseCsv(req.file.buffer.toString('utf8'), 100);
    } catch (error) {
      req.flash('error', error.message);
      return res.redirect('/admin/users/import');
    }
    const requiredHeaders = ['full_name', 'email', 'username', 'student_number', 'employee_id', 'department', 'position'];
    if (requiredHeaders.some((header) => !parsed.headers.includes(header))) {
      req.flash('error', `CSV must include these columns: ${requiredHeaders.join(', ')}.`);
      return res.redirect('/admin/users/import');
    }
    if (!parsed.rows.length) {
      req.flash('error', 'CSV has no account rows.');
      return res.redirect('/admin/users/import');
    }

    const seenEmails = new Set();
    const seenUsernames = new Set();
    const seenIds = new Set();
    const preparedRows = [];
    for (let index = 0; index < parsed.rows.length; index += 1) {
      const source = parsed.rows[index];
      const row = {
        fullName: String(source.full_name || '').trim(),
        email: String(source.email || '').trim().toLowerCase(),
        username: String(source.username || '').trim().toLowerCase(),
        studentNumber: String(source.student_number || '').trim() || null,
        employeeId: String(source.employee_id || '').trim() || null,
        department: String(source.department || '').trim() || null,
        position: String(source.position || '').trim() || null,
        errors: [],
        rowNumber: index + 2,
      };
      if (!validName(row.fullName)) row.errors.push('Name must be 2–120 characters.');
      if (!validEmail(row.email)) row.errors.push('Email is invalid.');
      if (!validUsername(row.username)) row.errors.push('Username must be 3–80 characters and use letters, numbers, periods, underscores, or hyphens.');
      if (!validOptional(row.studentNumber, 40) || !validOptional(row.employeeId, 40)) row.errors.push('ID exceeds 40 characters.');
      if (!validOptional(row.department, 120) || !validOptional(row.position, 120)) row.errors.push('Department or position exceeds 120 characters.');
      if (req.body.role === 'student' && !row.studentNumber) row.errors.push('Student number is required.');
      if (req.body.role === 'staff' && !row.employeeId) row.errors.push('Employee ID is required.');
      if (seenEmails.has(row.email)) row.errors.push('Email is duplicated in this file.');
      seenEmails.add(row.email);
      if (seenUsernames.has(row.username)) row.errors.push('Username is duplicated in this file.');
      seenUsernames.add(row.username);
      const roleId = req.body.role === 'student' ? row.studentNumber : row.employeeId;
      if (roleId && seenIds.has(roleId.toLowerCase())) row.errors.push('ID is duplicated in this file.');
      if (roleId) seenIds.add(roleId.toLowerCase());
      preparedRows.push(row);
    }

    const emails = preparedRows.map((row) => row.email);
    const ids = preparedRows
      .map((row) => req.body.role === 'student' ? row.studentNumber : row.employeeId)
      .filter(Boolean);
    if (emails.length) {
      const [existingEmails] = await pool.query(
        `SELECT email FROM users WHERE email IN (${emails.map(() => '?').join(',')})`,
        emails,
      );
      const existingEmailSet = new Set(existingEmails.map((row) => row.email.toLowerCase()));
      preparedRows.forEach((row) => {
        if (existingEmailSet.has(row.email)) row.errors.push('Email already exists.');
      });
    }
    const usernames = preparedRows.map((row) => row.username);
    if (usernames.length) {
      const [existingUsernames] = await pool.query(
        `SELECT username FROM users WHERE username IN (${usernames.map(() => '?').join(',')})`,
        usernames,
      );
      const existingUsernameSet = new Set(existingUsernames.map((row) => row.username.toLowerCase()));
      preparedRows.forEach((row) => {
        if (existingUsernameSet.has(row.username)) row.errors.push('Username already exists.');
      });
    }
    if (ids.length) {
      const column = req.body.role === 'student' ? 'student_number' : 'employee_id';
      const [existingIds] = await pool.query(
        `SELECT ${column} account_id FROM users WHERE ${column} IN (${ids.map(() => '?').join(',')})`,
        ids,
      );
      const existingIdSet = new Set(existingIds.map((row) => String(row.account_id).toLowerCase()));
      preparedRows.forEach((row) => {
        const id = req.body.role === 'student' ? row.studentNumber : row.employeeId;
        if (id && existingIdSet.has(id.toLowerCase())) row.errors.push('ID already exists.');
      });
    }

    const connection = await pool.getConnection();
    let batchId;
    try {
      await connection.beginTransaction();
      const [batch] = await connection.execute(
        'INSERT INTO account_import_batches(created_by,role,row_count) VALUES(?,?,?)',
        [req.session.user.id, req.body.role, preparedRows.length],
      );
      batchId = batch.insertId;
      for (const row of preparedRows) {
        await connection.execute(
          `INSERT INTO account_import_rows(batch_id,row_number,full_name,email,username,student_number,employee_id,
             department,position,validation_errors)
           VALUES(?,?,?,?,?,?,?,?,?,?)`,
          [
            batchId,
            row.rowNumber,
            row.fullName || 'Invalid name',
            row.email || `invalid-row-${row.rowNumber}@invalid.local`,
            row.username || null,
            row.studentNumber,
            row.employeeId,
            row.department,
            row.position,
            row.errors.length ? row.errors.join('; ') : null,
          ],
        );
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    const [rows] = await pool.execute(
      'SELECT * FROM account_import_rows WHERE batch_id=? ORDER BY row_number',
      [batchId],
    );
    res.render('admin-user-import', {
      title: 'Review account import',
      batch: { id: batchId, role: req.body.role },
      rows,
    });
  }),
);

r.post(
  '/import/:batchId/confirm',
  accountAdmin,
  asyncH(async (req, res) => {
    const batchId = Number(req.params.batchId);
    if (!Number.isSafeInteger(batchId) || batchId < 1) {
      req.flash('error', 'Invalid import batch.');
      return res.redirect('/admin/users/import');
    }
    const connection = await pool.getConnection();
    const invitations = [];
    try {
      await connection.beginTransaction();
      const [batches] = await connection.execute(
        "SELECT id,role FROM account_import_batches WHERE id=? AND created_by=? AND status='preview' FOR UPDATE",
        [batchId, req.session.user.id],
      );
      if (!batches.length) {
        await connection.rollback();
        req.flash('error', 'This import preview is no longer available.');
        return res.redirect('/admin/users/import');
      }
      const role = batches[0].role;
      const [rows] = await connection.execute(
        'SELECT * FROM account_import_rows WHERE batch_id=? AND validation_errors IS NULL ORDER BY row_number FOR UPDATE',
        [batchId],
      );
      for (const row of rows) {
        const [created] = await connection.execute(
          `INSERT INTO users(full_name,email,username,password_hash,role,student_number,employee_id,department,position,
                             account_status,is_active,created_by)
           VALUES(?,?,?,?,?,?,?,?,?,?,0,?)`,
          [
            row.full_name,
            row.email,
            row.username,
            await passwordHashPlaceholder(),
            role,
            role === 'student' ? row.student_number : null,
            role === 'staff' ? row.employee_id : null,
            row.department,
            row.position,
            role === 'student' ? 'pending' : 'invitation_pending',
            req.session.user.id,
          ],
        );
        const token = await createInvitation(connection, created.insertId, row.email, 'setup', req.session.user.id);
        await connection.execute(
          'UPDATE account_import_rows SET imported_user_id=? WHERE id=?',
          [created.insertId, row.id],
        );
        await recordActivity(connection, req.session.user.id, created.insertId, 'account_imported', `CSV import batch ${batchId}`);
        invitations.push({
          email: row.email,
          path: `/account/setup/${token}`,
        });
      }
      await connection.execute(
        "UPDATE account_import_batches SET status='completed',completed_at=NOW() WHERE id=?",
        [batchId],
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      if (error.code === 'ER_DUP_ENTRY') {
        req.flash('error', 'An account in this preview was created elsewhere. Rebuild the preview and resolve duplicate IDs or emails.');
        return res.redirect('/admin/users/import');
      }
      throw error;
    } finally {
      connection.release();
    }
    await presentInvitations(res, invitations, 'Imported account invitations');
  }),
);

r.get(
  '/:id',
  accountAdmin,
  asyncH(async (req, res) => {
    const id = Number(req.params.id);
    const [users] = await pool.execute('SELECT * FROM users WHERE id=?', [id]);
    if (!users.length) return res.status(404).render('error', {
      title: 'Account not found',
      status: 404,
      message: 'The requested account does not exist.',
    });
    if (req.session.user.adminLevel !== 'super_admin' && users[0].role === 'admin') {
      return res.status(403).render('error', {
        title: 'Access denied',
        status: 403,
        message: 'Only a super administrator may view administrator account details.',
      });
    }
    const [activity] = await pool.execute(
      `SELECT l.*,actor.full_name actor_name FROM account_activity_log l
       LEFT JOIN users actor ON actor.id=l.actor_id WHERE l.user_id=?
       ORDER BY l.created_at DESC LIMIT 50`,
      [id],
    );
    res.render('admin-user-detail', {
      title: 'Account details',
      account: users[0],
      activity,
      canManageAdmins: req.session.user.adminLevel === 'super_admin',
    });
  }),
);

r.post(
  '/:id/status',
  accountAdmin,
  asyncH(async (req, res) => {
    const id = Number(req.params.id);
    const status = String(req.body.status || '');
    if (!Number.isSafeInteger(id) || id < 1 || !['active', 'suspended', 'deactivated'].includes(status)) {
      req.flash('error', 'Choose a valid account status.');
      return res.redirect('/admin/users');
    }
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [users] = await connection.execute('SELECT id,role,account_status,email_verified_at FROM users WHERE id=? FOR UPDATE', [id]);
      if (!users.length) {
        await connection.rollback();
        req.flash('error', 'Account not found.');
        return res.redirect('/admin/users');
      }
      const user = users[0];
      if (id === req.session.user.id && status !== 'active') {
        await connection.rollback();
        req.flash('error', 'You cannot deactivate or suspend your own account.');
        return res.redirect(`/admin/users/${id}`);
      }
      if (user.role === 'admin' && req.session.user.adminLevel !== 'super_admin') {
        await connection.rollback();
        req.flash('error', 'Only a super administrator may change an administrator account.');
        return res.redirect(`/admin/users/${id}`);
      }
      if (status === 'active' && !user.email_verified_at) {
        await connection.rollback();
        req.flash('error', 'Verify this account email before activating it.');
        return res.redirect(`/admin/users/${id}`);
      }
      if (user.role === 'admin' && status !== 'active') {
        const [admins] = await connection.execute(
          `SELECT COUNT(*) total FROM users
           WHERE role='admin' AND admin_level='super_admin' AND account_status='active' AND is_active=1`,
        );
        const [target] = await connection.execute('SELECT admin_level FROM users WHERE id=?', [id]);
        if (target[0].admin_level === 'super_admin' && Number(admins[0].total) <= 1) {
          await connection.rollback();
          req.flash('error', 'The last active super administrator cannot be suspended or deactivated.');
          return res.redirect(`/admin/users/${id}`);
        }
      }
      await connection.execute(
        'UPDATE users SET account_status=?,is_active=?,auth_version=auth_version+1 WHERE id=?',
        [status, status === 'active' ? 1 : 0, id],
      );
      await recordActivity(connection, req.session.user.id, id, 'status_changed', `Set account status to ${status}`);
      await connection.commit();
      req.flash('success', `Account status changed to ${status.replace('_', ' ')}.`);
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    res.redirect(`/admin/users/${id}`);
  }),
);

r.post(
  '/:id/resend-invitation',
  accountAdmin,
  asyncH(async (req, res) => {
    const id = Number(req.params.id);
    const connection = await pool.getConnection();
    let invitation;
    try {
      await connection.beginTransaction();
      const [users] = await connection.execute(
        "SELECT id,email,role,account_status FROM users WHERE id=? FOR UPDATE",
        [id],
      );
      if (!users.length || !['pending', 'invitation_pending'].includes(users[0].account_status)) {
        await connection.rollback();
        req.flash('error', 'Only pending accounts can receive setup links.');
        return res.redirect('/admin/users');
      }
      await connection.execute(
        "UPDATE account_invitations SET revoked_at=NOW() WHERE user_id=? AND purpose='setup' AND consumed_at IS NULL AND revoked_at IS NULL",
        [id],
      );
      const token = await createInvitation(connection, id, users[0].email, 'setup', req.session.user.id);
      await recordActivity(connection, req.session.user.id, id, 'invitation_resent', 'Created a new account setup link');
      invitation = { email: users[0].email, path: `/account/setup/${token}` };
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    await presentInvitations(res, [invitation], 'Account invitation');
  }),
);

r.get(
  '/:id/edit',
  accountAdmin,
  asyncH(async (req, res) => {
    const id = Number(req.params.id);
    const [users] = await pool.execute('SELECT * FROM users WHERE id=?', [id]);
    if (!users.length) return res.status(404).render('error', {
      title: 'Account not found',
      status: 404,
      message: 'The requested account does not exist.',
    });
    if (users[0].role === 'admin' && req.session.user.adminLevel !== 'super_admin') {
      return res.status(403).render('error', {
        title: 'Access denied',
        status: 403,
        message: 'Only a super administrator may edit administrator accounts.',
      });
    }
    res.render('admin-user-form', { title: 'Edit account', user: users[0] });
  }),
);

r.post(
  '/:id/edit',
  accountAdmin,
  asyncH(async (req, res) => {
    const id = Number(req.params.id);
    const fullName = String(req.body.full_name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const username = String(req.body.username || '').trim().toLowerCase();
    const studentNumber = String(req.body.student_number || '').trim() || null;
    const employeeId = String(req.body.employee_id || '').trim() || null;
    const department = String(req.body.department || '').trim() || null;
    const position = String(req.body.position || '').trim() || null;
    const [existing] = await pool.execute(
      'SELECT role,admin_level,email,username FROM users WHERE id=?',
      [id],
    );
    if (!existing.length) {
      req.flash('error', 'Account not found.');
      return res.redirect('/admin/users');
    }
    if (existing[0].role === 'admin' && req.session.user.adminLevel !== 'super_admin') {
      return res.status(403).render('error', {
        title: 'Access denied',
        status: 403,
        message: 'Only a super administrator may edit administrator accounts.',
      });
    }
    if (!validName(fullName) || !validEmail(email) || !validUsername(username) ||
        !validOptional(studentNumber, 40) || !validOptional(employeeId, 40) ||
        !validOptional(department, 120) || !validOptional(position, 120) ||
        (existing[0].role === 'student' && !studentNumber) ||
        (existing[0].role === 'staff' && !employeeId)) {
      req.flash('error', 'Check that the name, email, and required ID fields are valid.');
      return res.redirect(`/admin/users/${id}/edit`);
    }
    if (id === req.session.user.id && email !== existing[0].email.toLowerCase()) {
      req.flash('error', 'Use another super administrator to change your own email address.');
      return res.redirect(`/admin/users/${id}/edit`);
    }
    const emailChanged = email !== existing[0].email.toLowerCase();
    const connection = await pool.getConnection();
    let invitation;
    try {
      await connection.beginTransaction();
      if (emailChanged) {
        await connection.execute(
          `UPDATE users SET full_name=?,email=?,username=?,student_number=?,employee_id=?,department=?,position=?,
           email_verified_at=NULL,account_status=IF(role='student','pending','invitation_pending'),
           is_active=0,auth_version=auth_version+1 WHERE id=?`,
          [fullName, email, username, studentNumber, employeeId, department, position, id],
        );
        await connection.execute(
          'UPDATE account_invitations SET revoked_at=NOW() WHERE user_id=? AND consumed_at IS NULL AND revoked_at IS NULL',
          [id],
        );
        const token = await createInvitation(connection, id, email, 'setup', req.session.user.id);
        invitation = { email, path: `/account/setup/${token}` };
      } else {
        await connection.execute(
          `UPDATE users SET full_name=?,username=?,student_number=?,employee_id=?,department=?,position=?,
           auth_version=auth_version+? WHERE id=?`,
          [
            fullName,
            username,
            studentNumber,
            employeeId,
            department,
            position,
            username !== (existing[0].username || '') ? 1 : 0,
            id,
          ],
        );
      }
      await recordActivity(
        connection,
        req.session.user.id,
        id,
        'account_updated',
        emailChanged ? 'Updated account details and changed email; setup required' : 'Updated account profile details',
      );
      await connection.commit();
      req.flash('success', 'Account details updated.');
    } catch (error) {
      await connection.rollback();
      if (error.code === 'ER_DUP_ENTRY') {
        req.flash('error', 'Email, student number, or employee ID is already in use.');
        return res.redirect(`/admin/users/${id}/edit`);
      }
      throw error;
    } finally {
      connection.release();
    }
    if (invitation) return presentInvitations(res, [invitation], 'Verify the updated account email');
    res.redirect(`/admin/users/${id}`);
  }),
);

module.exports = r;
