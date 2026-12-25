const pool = require('../config/db');

function deny(req, res, message) {
  req.session.destroy(() => {
    res.clearCookie('student_queue.sid');
    res.redirect(`/login?expired=1&reason=${encodeURIComponent(message)}`);
  });
}

function verifySessionUser(req, res, next) {
  const sessionUser = req.session.user;
  if (!sessionUser) {
    req.flash('error', 'Please log in.');
    return res.redirect('/login');
  }

  pool
    .execute(
      'SELECT full_name,email,role,student_number,account_status,is_active,auth_version,admin_level FROM users WHERE id=?',
      [sessionUser.id],
    )
    .then(([users]) => {
      if (!users.length || users[0].account_status !== 'active' || !users[0].is_active) {
        return deny(req, res, 'Your account is not active. Contact an administrator.');
      }

      const user = users[0];
      if (
        Number(user.auth_version) !== Number(sessionUser.authVersion) ||
        user.role !== sessionUser.role
      ) {
        return deny(req, res, 'Your account changed. Please sign in again.');
      }

      Object.assign(sessionUser, {
        fullName: user.full_name,
        email: user.email,
        studentNumber: user.student_number,
        adminLevel: user.admin_level,
      });
      next();
    })
    .catch(next);
}

function requireAuth(req, res, next) {
  verifySessionUser(req, res, next);
}

function requireRole(...roles) {
  return (req, res, next) => {
    verifySessionUser(req, res, () => {
      if (!roles.includes(req.session.user.role)) {
        return res.status(403).render('error', {
          title: 'Access denied',
          status: 403,
          message: 'You do not have permission to access this page.',
        });
      }
      next();
    });
  };
}

function accessDenied(res) {
  return res.status(403).render('error', {
    title: 'Access denied',
    status: 403,
    message: 'You do not have permission to access this page.',
  });
}

function requireAdminLevel(...levels) {
  return (req, res, next) => {
    verifySessionUser(req, res, () => {
      if (req.session.user.role !== 'admin' || !levels.includes(req.session.user.adminLevel)) {
        return accessDenied(res);
      }
      next();
    });
  };
}

function requireStaffOrSuperAdmin(req, res, next) {
  verifySessionUser(req, res, () => {
    const user = req.session.user;
    if (user.role !== 'staff' && !(user.role === 'admin' && user.adminLevel === 'super_admin')) {
      return accessDenied(res);
    }
    next();
  });
}

module.exports = { requireAuth, requireRole, requireAdminLevel, requireStaffOrSuperAdmin };
