const r = require('express').Router(),
  pool = require('../config/db'),
  { requireRole, requireStaffOrSuperAdmin } = require('../middleware/auth'),
  ah = require('../middleware/async'),
  { makeTicketNumber } = require('../utils/queue');
r.get(
  '/mine',
  requireRole('student'),
  ah(async (q, s) => {
    const [tickets] = await pool.execute(
      'SELECT q.*,s.name service_name FROM queue_tickets q JOIN services s ON s.id=q.service_id WHERE q.student_id=? ORDER BY q.created_at DESC LIMIT 50',
      [q.session.user.id],
    );
    s.render('mine', { title: 'My Tickets', tickets });
  }),
);
r.post(
  '/join',
  requireRole('student'),
  ah(async (q, s) => {
    const sid = Number(q.body.service_id);
    if (!Number.isInteger(sid) || sid < 1) {
      q.flash('error', 'Choose a valid service.');
      return s.redirect('/dashboard');
    }
    const [sv] = await pool.execute('SELECT id FROM services WHERE id=? AND is_active=1', [sid]);
    if (!sv.length) {
      q.flash('error', 'Service is not available.');
      return s.redirect('/dashboard');
    }
    const [ex] = await pool.execute(
      "SELECT id FROM queue_tickets WHERE student_id=? AND service_id=? AND DATE(created_at)=CURDATE() AND status IN ('waiting','called','serving') LIMIT 1",
      [q.session.user.id, sid],
    );
    if (ex.length) {
      q.flash('error', 'You already have an active ticket for this service today.');
      return s.redirect('/queue/mine');
    }
    const [cnt] = await pool.execute(
      'SELECT COUNT(*) total FROM queue_tickets WHERE service_id=? AND DATE(created_at)=CURDATE()',
      [sid],
    );
    const no = makeTicketNumber(Number(cnt[0].total) + 1);
    try {
      await pool.execute(
        'INSERT INTO queue_tickets(ticket_number,student_id,service_id,status) VALUES(?,?,?,?)',
        [no, q.session.user.id, sid, 'waiting'],
      );
    } catch (error) {
      if (error.code === 'ER_NO_REFERENCED_ROW_2') {
        q.flash('error', 'Service is no longer available.');
        return s.redirect('/dashboard');
      }
      throw error;
    }
    q.flash('success', `Ticket ${no} created.`);
    s.redirect('/queue/mine');
  }),
);
r.get(
  '/staff',
  requireStaffOrSuperAdmin,
  ah(async (q, s) => {
    const [services] = await pool.execute('SELECT * FROM services WHERE is_active=1 ORDER BY name');
    const sid = Number(q.query.service_id || (services[0] && services[0].id) || 0);
    let tickets = [];
    if (sid)
      [tickets] = await pool.execute(
        `SELECT q.*,u.full_name,u.student_number,s.name service_name FROM queue_tickets q
         JOIN users u ON u.id=q.student_id JOIN services s ON s.id=q.service_id
         WHERE q.service_id=? AND DATE(q.created_at)=CURDATE()
         AND (?='admin' OR q.appointment_id IS NULL OR EXISTS (
           SELECT 1 FROM appointments a JOIN appointment_schedules sc
             ON sc.service_id=a.service_id AND sc.day_of_week=DAYOFWEEK(a.appointment_date)-1
           WHERE a.id=q.appointment_id AND sc.is_active=1
             AND (sc.staff_id IS NULL OR sc.staff_id=?)
         ))
         ORDER BY FIELD(q.status,'serving','called','waiting','completed','cancelled','no_show'),q.created_at`,
        [sid, q.session.user.role, q.session.user.id],
      );
    s.render('staff', { title: 'Queue Desk', services, serviceId: sid, tickets });
  }),
);
r.post(
  '/call-next',
  requireStaffOrSuperAdmin,
  ah(async (q, s) => {
    const sid = Number(q.body.service_id);
    if (!Number.isInteger(sid) || sid < 1) {
    	q.flash('error', 'Choose a valid service.');
    	return s.redirect('/queue/staff');
    }
    const [next] = await pool.execute(
      `SELECT q.id FROM queue_tickets q WHERE q.service_id=? AND DATE(q.created_at)=CURDATE() AND q.status='waiting'
       AND (?='admin' OR q.appointment_id IS NULL OR EXISTS (
         SELECT 1 FROM appointments a JOIN appointment_schedules sc
           ON sc.service_id=a.service_id AND sc.day_of_week=DAYOFWEEK(a.appointment_date)-1
         WHERE a.id=q.appointment_id AND sc.is_active=1
           AND (sc.staff_id IS NULL OR sc.staff_id=?)
       )) ORDER BY q.created_at ASC LIMIT 1`,
      [sid, q.session.user.role, q.session.user.id],
    );
    if (!next.length) {
      q.flash('error', 'No waiting students.');
      return s.redirect('/queue/staff?service_id=' + sid);
    }
    await pool.execute(
      "UPDATE queue_tickets SET status='called',called_at=NOW(),called_by=? WHERE id=?",
      [q.session.user.id, next[0].id],
    );
    q.flash('success', 'Next ticket called.');
    s.redirect('/queue/staff?service_id=' + sid);
  }),
);
r.post(
  '/:id/status',
  requireStaffOrSuperAdmin,
  ah(async (q, s) => {
    const id = Number(q.params.id),
      status = q.body.status;
    if (
      !Number.isInteger(id) ||
      !['serving', 'completed', 'no_show', 'cancelled'].includes(status)
    ) {
      q.flash('error', 'Invalid ticket status.');
      return s.redirect('/queue/staff');
    }
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [tickets] = await connection.execute(
        'SELECT appointment_id,service_id FROM queue_tickets WHERE id=? FOR UPDATE',
        [id],
      );
      if (tickets.length && tickets[0].appointment_id && q.session.user.role === 'staff') {
        const [access] = await connection.execute(
          `SELECT sc.id FROM appointments a JOIN appointment_schedules sc
             ON sc.service_id=a.service_id AND sc.day_of_week=DAYOFWEEK(a.appointment_date)-1
           WHERE a.id=? AND sc.is_active=1 AND (sc.staff_id IS NULL OR sc.staff_id=?) LIMIT 1`,
          [tickets[0].appointment_id, q.session.user.id],
        );
        if (!access.length) {
          await connection.rollback();
          return s.status(403).render('error', {
            title: 'Access denied',
            status: 403,
            message: 'You do not have permission to manage this appointment ticket.',
          });
        }
      }
      const [updated] = await connection.execute(
        "UPDATE queue_tickets SET status=? WHERE id=? AND status IN ('waiting','called','serving')",
        [status, id],
      );
      const appointmentStatus = {
        completed: 'completed',
        no_show: 'no_show',
        cancelled: 'cancelled',
      }[status];
      if (updated.affectedRows && tickets.length && tickets[0].appointment_id && appointmentStatus) {
        const [appointments] = await connection.execute(
          "SELECT id,student_id,status FROM appointments WHERE id=? FOR UPDATE",
          [tickets[0].appointment_id],
        );
        if (appointments.length && ['pending', 'confirmed'].includes(appointments[0].status)) {
          await connection.execute('UPDATE appointments SET status=? WHERE id=?', [
            appointmentStatus,
            appointments[0].id,
          ]);
          await connection.execute(
            'INSERT INTO appointment_history(appointment_id,previous_status,new_status,changed_by,change_reason) VALUES(?,?,?,?,?)',
            [appointments[0].id, appointments[0].status, appointmentStatus, q.session.user.id, 'Updated through the queue desk'],
          );
          await connection.execute(
            'INSERT INTO appointment_notifications(appointment_id,student_id,message) VALUES(?,?,?)',
            [appointments[0].id, appointments[0].student_id, `Your appointment was marked ${appointmentStatus.replace('_', ' ')}.`],
          );
        }
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    q.flash('success', 'Ticket status updated.');
    s.redirect('/queue/staff');
  }),
);
r.post(
  '/:id/cancel',
  requireRole('student'),
  ah(async (q, s) => {
    const [out] = await pool.execute(
      "UPDATE queue_tickets SET status='cancelled' WHERE id=? AND student_id=? AND status='waiting'",
      [Number(q.params.id), q.session.user.id],
    );
    q.flash(
      out.affectedRows ? 'success' : 'error',
      out.affectedRows ? 'Ticket cancelled.' : 'Only your waiting tickets can be cancelled.',
    );
    s.redirect('/queue/mine');
  }),
);
module.exports = r;
