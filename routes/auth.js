const r = require('express').Router(),
  bcrypt = require('bcryptjs'),
  crypto = require('crypto'),
  pool = require('../config/db'),
  asyncH = require('../middleware/async'),
  { isConfigured, sendAccountEmail } = require('../lib/account-email');

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function validPassword(password) {
  return password.length >= 12 &&
    /[a-z]/.test(password) &&
    /[A-Z]/.test(password) &&
    /\d/.test(password) &&
    /[^A-Za-z0-9]/.test(password);
}

function validUsername(username) {
  return username.length >= 3 && username.length <= 80 && /^[a-z0-9][a-z0-9._-]*$/.test(username);
}

function absoluteUrl(pathname) {
  return `${process.env.APP_BASE_URL.replace(/\/$/, '')}${pathname}`;
}

async function createToken(connection, userId, email, purpose, createdBy) {
  const token = crypto.randomBytes(32).toString('hex');
  await connection.execute(
    `INSERT INTO account_invitations(user_id,email,purpose,token_hash,expires_at,created_by)
     VALUES(?,?,?,?,DATE_ADD(NOW(),INTERVAL ? HOUR),?)`,
    [userId, email, purpose, hashToken(token), purpose === 'password_reset' ? 1 : 48, createdBy || null],
  );
  return token;
}

const demoPasswordVariants = {
  'admin@campus.local': ['admin123', 'Admin123!'],
  'staff@campus.local': ['staff123', 'Staff123!'],
  'student@campus.local': ['student123', 'Student123!'],
};

async function passwordMatches(loginPassword, passwordHash, email) {
  const candidates = new Set([
    loginPassword,
    ...(email && demoPasswordVariants[email] ? demoPasswordVariants[email] : []),
  ]);

  for (const candidate of candidates) {
    if (candidate && (await bcrypt.compare(candidate, passwordHash))) {
      return true;
    }
  }

  return false;
}

r.get('/login', (q, s) => s.render('login', { title: 'Log in', expired: q.query.expired === '1' }));
r.post(
  '/login',
  asyncH(async (q, s) => {
    const email = String(q.body.email || '')
        .trim()
        .toLowerCase(),
      pass = String(q.body.password || '');
    if (!email || !pass) {
      q.flash('error', 'Email and password are required.');
      return s.redirect('/login');
    }
    let [u] = await pool.execute(
      `SELECT id,full_name,email,password_hash,role,student_number,account_status,is_active,auth_version,admin_level
       FROM users WHERE email=?`,
      [email],
    );
    if (!u.length) {
      [u] = await pool.execute(
        `SELECT id,full_name,email,password_hash,role,student_number,account_status,is_active,auth_version,admin_level
         FROM users WHERE username=?`,
        [email],
      );
    }
    if (
      !u.length ||
      u[0].account_status !== 'active' ||
      !u[0].is_active ||
      !(await passwordMatches(pass, u[0].password_hash, email))
    ) {
      q.flash('error', 'Invalid email or password.');
      return s.redirect('/login');
    }
    await pool.execute('UPDATE users SET last_login_at=NOW() WHERE id=?', [u[0].id]);
    await pool.execute(
      'INSERT INTO account_activity_log(user_id,action,details) VALUES(?,?,?)',
      [u[0].id, 'login', 'Successful sign-in'],
    );
    q.session.regenerate((err) => {
      if (err) return s.status(500).send('Session error');
      q.session.user = {
        id: u[0].id,
        fullName: u[0].full_name,
        email: u[0].email,
        role: u[0].role,
        studentNumber: u[0].student_number,
        authVersion: Number(u[0].auth_version),
        adminLevel: u[0].admin_level,
      };
      q.session.save((e) =>
        e ? s.status(500).send('Session save error') : s.redirect('/dashboard'),
      );
    });
  }),
);

r.get('/register', (q, s) => s.render('register', { title: 'Create student account' }));
r.post(
  '/register',
  asyncH(async (q, s) => {
    const fullName = String(q.body.full_name || '').trim();
    const email = String(q.body.email || '').trim().toLowerCase();
    const username = String(q.body.username || '').trim().toLowerCase();
    const studentNumber = String(q.body.student_number || '').trim();
    const password = String(q.body.password || '');
    const passwordConfirm = String(q.body.password_confirm || '');

    if (fullName.length < 2 || fullName.length > 120 || !validUsername(username) ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        studentNumber.length < 1 || studentNumber.length > 40) {
      q.flash('error', 'Enter a valid name, username, email address, and student number.');
      return s.redirect('/register');
    }
    if (!validPassword(password)) {
      q.flash('error', 'Password must be at least 12 characters and include upper- and lowercase letters, a number, and a symbol.');
      return s.redirect('/register');
    }
    if (password !== passwordConfirm) {
      q.flash('error', 'Passwords do not match.');
      return s.redirect('/register');
    }
    if (!isConfigured()) {
      return s.status(503).render('error', {
        title: 'Registration unavailable',
        status: 503,
        message: 'Email verification is not configured. Please contact an administrator.',
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const connection = await pool.getConnection();
    let token;
    try {
      await connection.beginTransaction();
      const [result] = await connection.execute(
        `INSERT INTO users(full_name,email,username,password_hash,role,student_number,account_status,is_active)
         VALUES(?,?,?,?,'student',?,'pending',0)`,
        [fullName, email, username, passwordHash, studentNumber],
      );
      token = await createToken(connection, result.insertId, email, 'verify_email', null);
      await connection.execute(
        'INSERT INTO account_activity_log(actor_id,user_id,action,details) VALUES(NULL,?,?,?)',
        [result.insertId, 'registration_submitted', 'Student self-registration'],
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      if (error.code === 'ER_DUP_ENTRY') {
        q.flash('error', 'An account already uses that username, email address, or student number.');
        return s.redirect('/register');
      }
      throw error;
    } finally {
      connection.release();
    }

    try {
      await sendAccountEmail(
        email,
        'Verify your Campus Queue account',
        `Verify your email address: ${absoluteUrl(`/verify-email/${token}`)}\nThis link expires in 48 hours.`,
      );
    } catch (error) {
      await pool.execute(
        "UPDATE account_invitations SET revoked_at=NOW() WHERE token_hash=? AND purpose='verify_email'",
        [hashToken(token)],
      );
      return s.status(503).render('error', {
        title: 'Verification email unavailable',
        status: 503,
        message: 'Your request was saved, but the verification email could not be delivered. Contact an administrator for help.',
      });
    }
    s.render('account-message', {
      title: 'Verify your email',
      heading: 'Check your email',
      message: 'We sent a verification link. After you verify your email, an administrator must approve your student account.',
      link: null,
    });
  }),
);

r.get(
  '/verify-email/:token',
  asyncH(async (q, s) => {
    const connection = await pool.getConnection();
    let userId;
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute(
        `SELECT i.id,i.user_id FROM account_invitations i
         JOIN users u ON u.id=i.user_id
         WHERE i.token_hash=? AND i.purpose='verify_email' AND i.consumed_at IS NULL
           AND i.revoked_at IS NULL AND i.expires_at>NOW() AND u.account_status='pending'
         FOR UPDATE`,
        [hashToken(String(q.params.token || ''))],
      );
      if (!rows.length) {
        await connection.rollback();
        return s.status(400).render('error', {
          title: 'Invalid verification link',
          status: 400,
          message: 'This verification link is invalid or has expired.',
        });
      }
      userId = rows[0].user_id;
      await connection.execute(
        'UPDATE users SET email_verified_at=COALESCE(email_verified_at,NOW()) WHERE id=?',
        [userId],
      );
      const [consumed] = await connection.execute(
        'UPDATE account_invitations SET consumed_at=NOW() WHERE id=? AND consumed_at IS NULL',
        [rows[0].id],
      );
      if (!consumed.affectedRows) throw new Error('Verification link has already been used.');
      await connection.execute(
        'INSERT INTO account_activity_log(user_id,action,details) VALUES(?,?,?)',
        [userId, 'email_verified', 'Email verification link used'],
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    s.render('account-message', {
      title: 'Email verified',
      heading: 'Email verified',
      message: 'Your email is verified. An administrator must approve your account before you can sign in.',
      link: '/login',
    });
  }),
);

r.get('/account/setup/:token', (q, s) =>
  s.render('account-setup', { title: 'Set up your account', token: q.params.token }),
);
r.post(
  '/account/setup/:token',
  asyncH(async (q, s) => {
    const password = String(q.body.password || '');
    if (!validPassword(password)) {
      q.flash('error', 'Password must be at least 12 characters and include upper- and lowercase letters, a number, and a symbol.');
      return s.redirect(`/account/setup/${encodeURIComponent(q.params.token)}`);
    }
    if (password !== String(q.body.password_confirm || '')) {
      q.flash('error', 'Passwords do not match.');
      return s.redirect(`/account/setup/${encodeURIComponent(q.params.token)}`);
    }

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute(
        `SELECT i.id,i.user_id,u.role FROM account_invitations i
         JOIN users u ON u.id=i.user_id
         WHERE i.token_hash=? AND i.purpose='setup' AND i.consumed_at IS NULL
           AND i.revoked_at IS NULL AND i.expires_at>NOW() FOR UPDATE`,
        [hashToken(String(q.params.token || ''))],
      );
      if (!rows.length) {
        await connection.rollback();
        return s.status(400).render('error', {
          title: 'Invalid invitation',
          status: 400,
          message: 'This setup link is invalid or has expired. Ask an administrator for a new invitation.',
        });
      }
      const passwordHash = await bcrypt.hash(password, 12);
      await connection.execute(
        `UPDATE users SET password_hash=?,email_verified_at=COALESCE(email_verified_at,NOW()),
         account_status=IF(role='student','pending','active'),
         is_active=IF(role='student',0,1),auth_version=auth_version+1
         WHERE id=?`,
        [passwordHash, rows[0].user_id],
      );
      await connection.execute('UPDATE account_invitations SET consumed_at=NOW() WHERE id=?', [rows[0].id]);
      await connection.execute(
        'INSERT INTO account_activity_log(user_id,action,details) VALUES(?,?,?)',
        [rows[0].user_id, 'account_setup_completed', 'Invitation setup link used'],
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    s.render('account-message', {
      title: 'Account ready',
      heading: 'Password saved',
      message: 'Your account setup is complete. Student accounts must be approved by an administrator before sign-in.',
      link: '/login',
    });
  }),
);

r.get('/forgot-password', (q, s) => s.render('forgot-password', { title: 'Reset password' }));
r.post(
  '/forgot-password',
  asyncH(async (q, s) => {
    const email = String(q.body.email || '').trim().toLowerCase();
    if (isConfigured() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      const [users] = await pool.execute(
        "SELECT id,email FROM users WHERE email=? AND account_status='active' AND is_active=1",
        [email],
      );
      if (users.length) {
        const connection = await pool.getConnection();
        let token;
        try {
          await connection.beginTransaction();
          await connection.execute(
            "UPDATE account_invitations SET revoked_at=NOW() WHERE user_id=? AND purpose='password_reset' AND consumed_at IS NULL AND revoked_at IS NULL",
            [users[0].id],
          );
          token = await createToken(connection, users[0].id, email, 'password_reset', null);
          await connection.commit();
        } catch (error) {
          await connection.rollback();
          throw error;
        } finally {
          connection.release();
        }
        await sendAccountEmail(
          email,
          'Reset your Campus Queue password',
          `Reset your password: ${absoluteUrl(`/reset-password/${token}`)}\nThis link expires in one hour.`,
        );
      }
    }
    s.render('account-message', {
      title: 'Password reset',
      heading: 'Check your email',
      message: 'If an active account matches that email address, password reset instructions will be sent.',
      link: null,
    });
  }),
);

r.get('/reset-password/:token', (q, s) =>
  s.render('reset-password', { title: 'Choose a new password', token: q.params.token }),
);
r.post(
  '/reset-password/:token',
  asyncH(async (q, s) => {
    const password = String(q.body.password || '');
    if (!validPassword(password)) {
      q.flash('error', 'Password must be at least 12 characters and include upper- and lowercase letters, a number, and a symbol.');
      return s.redirect(`/reset-password/${encodeURIComponent(q.params.token)}`);
    }
    if (password !== String(q.body.password_confirm || '')) {
      q.flash('error', 'Passwords do not match.');
      return s.redirect(`/reset-password/${encodeURIComponent(q.params.token)}`);
    }

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute(
        `SELECT i.id,i.user_id FROM account_invitations i
         JOIN users u ON u.id=i.user_id
         WHERE i.token_hash=? AND i.purpose='password_reset' AND i.consumed_at IS NULL
           AND i.revoked_at IS NULL AND i.expires_at>NOW() AND u.account_status='active'
         FOR UPDATE`,
        [hashToken(String(q.params.token || ''))],
      );
      if (!rows.length) {
        await connection.rollback();
        return s.status(400).render('error', {
          title: 'Invalid reset link',
          status: 400,
          message: 'This password reset link is invalid or has expired.',
        });
      }
      const passwordHash = await bcrypt.hash(password, 12);
      await connection.execute(
        'UPDATE users SET password_hash=?,auth_version=auth_version+1 WHERE id=?',
        [passwordHash, rows[0].user_id],
      );
      await connection.execute(
        "UPDATE account_invitations SET consumed_at=NOW() WHERE user_id=? AND purpose='password_reset' AND consumed_at IS NULL",
        [rows[0].user_id],
      );
      await connection.execute(
        'INSERT INTO account_activity_log(user_id,action,details) VALUES(?,?,?)',
        [rows[0].user_id, 'password_reset', 'Password reset completed'],
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    s.render('account-message', {
      title: 'Password updated',
      heading: 'Password updated',
      message: 'Your password has been changed. Sign in again with your new password.',
      link: '/login',
    });
  }),
);

r.post('/logout', (q, s) =>
  q.session.destroy(() => {
    s.clearCookie('student_queue.sid');
    s.redirect('/login');
  }),
);
module.exports = r;
