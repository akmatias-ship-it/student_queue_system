const r = require('express').Router();
const pool = require('../config/db');
const {
  requireRole,
  requireAdminLevel,
  requireStaffOrSuperAdmin,
} = require('../middleware/auth');
const ah = require('../middleware/async');
const { makeTicketNumber } = require('../utils/queue');
const { isIsoDate, isIsoMonth, makeTimeSlots } = require('../lib/appointments');

const scheduleSelect = `SELECT * FROM appointment_schedules
  WHERE service_id=? AND day_of_week=? AND is_active=1`;

function localDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function dateString(value) {
  return value instanceof Date ? localDate(value) : String(value).slice(0, 10);
}

function dateOffset(date, offset) {
  const [year, month, day] = date.split('-').map(Number);
  const value = new Date(Date.UTC(year, month - 1, day + offset));
  return value.toISOString().slice(0, 10);
}

function daysInMonth(month) {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number, 0)).getUTCDate();
}

function weekday(date) {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function validId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

async function getAvailability(connection, serviceId, date, now = new Date()) {
  const [schedules] = await connection.execute(scheduleSelect, [serviceId, weekday(date)]);
  if (!schedules.length) return [];
  const schedule = schedules[0];
  const [exceptions] = await connection.execute(
    'SELECT is_available FROM appointment_exceptions WHERE service_id=? AND exception_date=?',
    [serviceId, date],
  );
  if (exceptions.length && !exceptions[0].is_available) return [];
  const [booked] = await connection.execute(
    `SELECT start_time,COUNT(*) total FROM appointments
     WHERE service_id=? AND appointment_date=? AND status IN ('pending','confirmed')
     GROUP BY start_time`,
    [serviceId, date],
  );
  return makeTimeSlots(schedule, date, booked, now);
}

async function getMonthAvailability(serviceId, month, now = new Date()) {
  const [schedules] = await pool.execute(
    'SELECT * FROM appointment_schedules WHERE service_id=? AND is_active=1',
    [serviceId],
  );
  const [exceptions] = await pool.execute(
    'SELECT exception_date,is_available FROM appointment_exceptions WHERE service_id=? AND exception_date>=? AND exception_date<?',
    [serviceId, `${month}-01`, dateOffset(`${month}-01`, daysInMonth(month))],
  );
  const [appointments] = await pool.execute(
    `SELECT appointment_date,start_time,COUNT(*) total FROM appointments
     WHERE service_id=? AND appointment_date>=? AND appointment_date<? AND status IN ('pending','confirmed')
     GROUP BY appointment_date,start_time`,
    [serviceId, `${month}-01`, dateOffset(`${month}-01`, daysInMonth(month))],
  );
  const byDay = new Map(schedules.map((schedule) => [Number(schedule.day_of_week), schedule]));
  const exceptionByDate = new Map(exceptions.map((exception) => [dateString(exception.exception_date), exception]));
  const appointmentsByDate = new Map();
  for (const appointment of appointments) {
    const key = dateString(appointment.appointment_date);
    if (!appointmentsByDate.has(key)) appointmentsByDate.set(key, []);
    appointmentsByDate.get(key).push(appointment);
  }
  const result = {};
  for (let day = 1; day <= daysInMonth(month); day += 1) {
    const date = `${month}-${String(day).padStart(2, '0')}`;
    const schedule = byDay.get(weekday(date));
    const exception = exceptionByDate.get(date);
    const slots = schedule && (!exception || exception.is_available)
      ? makeTimeSlots(schedule, date, appointmentsByDate.get(date) || [], now)
      : [];
    const bookedCount = (appointmentsByDate.get(date) || []).reduce((total, row) => total + Number(row.total), 0);
    result[date] = { available: slots.length > 0, slots: slots.length, booked: bookedCount };
  }
  return result;
}

function recordChange(connection, appointment, newStatus, userId, reason, message) {
  return Promise.all([
    connection.execute(
      'INSERT INTO appointment_history(appointment_id,previous_status,new_status,changed_by,change_reason) VALUES(?,?,?,?,?)',
      [appointment.id, appointment.status, newStatus, userId || null, reason || null],
    ),
    connection.execute(
      'INSERT INTO appointment_notifications(appointment_id,student_id,message) VALUES(?,?,?)',
      [appointment.id, appointment.student_id, message],
    ),
  ]);
}

async function staffCanAccess(connection, user, serviceId, date) {
  if (user.role === 'admin' || user.role === 'student') return true;
  const [rows] = await connection.execute(
    `${scheduleSelect} AND (staff_id IS NULL OR staff_id=?) LIMIT 1`,
    [serviceId, weekday(date), user.id],
  );
  return rows.length > 0;
}

async function staffCanManageService(connection, user, serviceId) {
  if (user.role === 'admin') return true;
  const [rows] = await connection.execute(
    `SELECT id FROM appointment_schedules
     WHERE service_id=? AND (staff_id IS NULL OR staff_id=?) LIMIT 1`,
    [serviceId, user.id],
  );
  return rows.length > 0;
}

async function saveDateException(req, res) {
  const serviceId = validId(req.body.service_id);
  const date = String(req.body.exception_date || '');
  const reason = String(req.body.reason || '').trim();
  const isAvailable = String(req.body.is_available);
  if (!serviceId || !isIsoDate(date) || date < localDate() || reason.length > 255 || !['0', '1'].includes(isAvailable)) {
    req.flash('error', 'Choose a valid date and availability, with an optional reason up to 255 characters.');
    return res.redirect(req.session.user.role === 'admin' ? '/appointments/admin' : '/appointments/staff/availability');
  }
  const [service] = await pool.execute('SELECT id FROM services WHERE id=?', [serviceId]);
  if (!service.length) {
    req.flash('error', 'Choose an existing service.');
    return res.redirect(req.session.user.role === 'admin' ? '/appointments/admin' : '/appointments/staff/availability');
  }
  if (!(await staffCanManageService(pool, req.session.user, serviceId))) {
    return res.status(403).render('error', {
      title: 'Access denied',
      status: 403,
      message: 'You do not have permission to manage this office’s availability.',
    });
  }
  if (req.session.user.role === 'staff') {
    const [dateSchedules] = await pool.execute(
      `${scheduleSelect} LIMIT 1`,
      [serviceId, weekday(date)],
    );
    if (
      dateSchedules.length &&
      dateSchedules[0].staff_id !== null &&
      Number(dateSchedules[0].staff_id) !== Number(req.session.user.id)
    ) {
      return res.status(403).render('error', {
        title: 'Access denied',
        status: 403,
        message: 'You do not have permission to change availability for this office on that weekday.',
      });
    }
  }
  if (isAvailable === '1') {
    const [weeklyHours] = await pool.execute(
      `${scheduleSelect} AND (?='admin' OR staff_id IS NULL OR staff_id=?) LIMIT 1`,
      [serviceId, weekday(date), req.session.user.role, req.session.user.id],
    );
    if (!weeklyHours.length) {
      req.flash('error', 'Enable weekly hours for this weekday before opening this date.');
      return res.redirect(req.session.user.role === 'admin' ? '/appointments/admin' : '/appointments/staff/availability');
    }
  }
  await pool.execute(
    `INSERT INTO appointment_exceptions(service_id,exception_date,is_available,reason,created_by)
     VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE is_available=VALUES(is_available),reason=VALUES(reason),created_by=VALUES(created_by)`,
    [serviceId, date, Number(isAvailable), reason || null, req.session.user.id],
  );
  req.flash('success', `Date marked ${isAvailable === '1' ? 'available' : 'unavailable'}.`);
  return res.redirect(req.session.user.role === 'admin' ? '/appointments/admin' : '/appointments/staff/availability');
}

r.get(
  '/',
  requireRole('student'),
  ah(async (req, res) => {
    const [services] = await pool.execute(
      'SELECT id,name,description FROM services WHERE is_active=1 ORDER BY name',
    );
    const requestedServiceId = validId(req.query.service_id);
    const serviceId = services.some((service) => service.id === requestedServiceId)
      ? requestedServiceId
      : (services[0] && services[0].id) || 0;
    const month = isIsoMonth(req.query.month) ? req.query.month : localDate().slice(0, 7);
    const requestedDate = String(req.query.date || '');
    const selectedDate = isIsoDate(requestedDate) && requestedDate.slice(0, 7) === month
      ? requestedDate
      : month === localDate().slice(0, 7)
        ? localDate()
        : `${month}-01`;
    const calendar = serviceId ? await getMonthAvailability(serviceId, month) : {};
    let weeklyHours = [{ total: 0 }];
    if (serviceId) {
      [weeklyHours] = await pool.execute(
        'SELECT COUNT(*) total FROM appointment_schedules WHERE service_id=? AND is_active=1',
        [serviceId],
      );
    }
    const [appointments] = await pool.execute(
      `SELECT a.*,s.name AS service_name,qt.ticket_number FROM appointments a
       JOIN services s ON s.id=a.service_id LEFT JOIN queue_tickets qt ON qt.id=a.queue_ticket_id
       WHERE a.student_id=?
       ORDER BY a.appointment_date DESC,a.start_time DESC LIMIT 100`,
      [req.session.user.id],
    );
    appointments.forEach((appointment) => {
      appointment.appointment_date = dateString(appointment.appointment_date);
    });
    const [notifications] = await pool.execute(
      `SELECT n.*,a.appointment_date,a.start_time,s.name AS service_name
       FROM appointment_notifications n JOIN appointments a ON a.id=n.appointment_id
       JOIN services s ON s.id=a.service_id WHERE n.student_id=?
       ORDER BY n.created_at DESC LIMIT 20`,
      [req.session.user.id],
    );
    notifications.forEach((notification) => {
      notification.appointment_date = dateString(notification.appointment_date);
    });
    const [approaching] = await pool.execute(
      `SELECT a.id,a.appointment_date,a.start_time,s.name AS service_name
       FROM appointments a JOIN services s ON s.id=a.service_id
       WHERE a.student_id=? AND a.status='confirmed'
         AND TIMESTAMP(a.appointment_date,a.start_time) BETWEEN NOW() AND DATE_ADD(NOW(),INTERVAL 24 HOUR)
       ORDER BY a.appointment_date,a.start_time`,
      [req.session.user.id],
    );
    notifications.unshift(...approaching.map((appointment) => ({
      ...appointment,
      appointment_date: dateString(appointment.appointment_date),
      message: `Reminder: your appointment is within the next 24 hours.`,
      created_at: new Date(),
    })));
    res.render('appointments', {
      title: 'Appointments',
      services,
      serviceId,
      month,
      selectedDate,
      today: localDate(),
      calendar,
      hasWeeklyHours: Number(weeklyHours[0].total) > 0,
      appointments,
      notifications,
    });
  }),
);

r.get(
  '/staff/availability',
  requireStaffOrSuperAdmin,
  ah(async (req, res) => {
    const staffFilter = req.session.user.role === 'admin' ? '' : ' AND (sc.staff_id IS NULL OR sc.staff_id=?)';
    const serviceParams = req.session.user.role === 'admin' ? [] : [req.session.user.id];
    const [services] = await pool.execute(
      `SELECT DISTINCT s.id,s.name FROM services s JOIN appointment_schedules sc ON sc.service_id=s.id
       WHERE s.is_active=1${staffFilter} ORDER BY s.name`,
      serviceParams,
    );
    const [schedules] = await pool.execute(
      `SELECT sc.*,s.name AS service_name FROM appointment_schedules sc
       JOIN services s ON s.id=sc.service_id WHERE s.is_active=1${staffFilter}
       ORDER BY s.name,sc.day_of_week`,
      serviceParams,
    );
    const serviceIds = services.map((service) => service.id);
    let exceptions = [];
    if (serviceIds.length) {
      const placeholders = serviceIds.map(() => '?').join(',');
      [exceptions] = await pool.execute(
        `SELECT e.*,s.name AS service_name FROM appointment_exceptions e
         JOIN services s ON s.id=e.service_id WHERE e.service_id IN (${placeholders})
           AND e.exception_date>=CURDATE() ORDER BY e.exception_date LIMIT 100`,
        serviceIds,
      );
      exceptions.forEach((exception) => {
        exception.exception_date = dateString(exception.exception_date);
      });
    }
    res.render('appointment-availability', {
      title: 'Manage appointment availability',
      services,
      schedules,
      exceptions,
      today: localDate(),
    });
  }),
);

r.post(
  '/staff/schedules/:id/toggle',
  requireRole('staff'),
  ah(async (req, res) => {
    const id = validId(req.params.id);
    if (!id) {
      req.flash('error', 'Choose a valid weekly schedule.');
      return res.redirect('/appointments/staff/availability');
    }
    const [schedules] = await pool.execute('SELECT * FROM appointment_schedules WHERE id=?', [id]);
    if (!schedules.length) {
      req.flash('error', 'Weekly schedule not found.');
      return res.redirect('/appointments/staff/availability');
    }
    const schedule = schedules[0];
    if (
      (schedule.staff_id !== null && Number(schedule.staff_id) !== Number(req.session.user.id)) ||
      !(await staffCanManageService(pool, req.session.user, schedule.service_id))
    ) {
      return res.status(403).render('error', {
        title: 'Access denied',
        status: 403,
        message: 'You do not have permission to change this office’s weekly availability.',
      });
    }
    await pool.execute('UPDATE appointment_schedules SET is_active=IF(is_active=1,0,1) WHERE id=?', [id]);
    req.flash('success', 'Weekly availability updated.');
    res.redirect('/appointments/staff/availability');
  }),
);

r.post(
  '/staff/exceptions',
  requireRole('staff'),
  ah(saveDateException),
);

r.get(
  '/availability',
  requireRole('student'),
  ah(async (req, res) => {
    const serviceId = validId(req.query.service_id);
    const date = String(req.query.date || '');
    if (!serviceId || !isIsoDate(date)) return res.status(400).json({ error: 'Choose a valid service and date.' });
    const [service] = await pool.execute('SELECT id FROM services WHERE id=? AND is_active=1', [serviceId]);
    if (!service.length) return res.status(404).json({ error: 'This service is unavailable.' });
    const slots = await getAvailability(pool, serviceId, date);
    res.json({ date, slots });
  }),
);

r.post(
  '/',
  requireRole('student'),
  ah(async (req, res) => {
    const serviceId = validId(req.body.service_id);
    const date = String(req.body.appointment_date || '');
    const time = String(req.body.start_time || '');
    const purpose = String(req.body.purpose || '').trim();
    if (!serviceId || !isIsoDate(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !purpose || purpose.length > 500) {
      req.flash('error', 'Choose a valid date and time and provide a purpose (up to 500 characters).');
      return res.redirect('/appointments');
    }

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [service] = await connection.execute(
        'SELECT id FROM services WHERE id=? AND is_active=1 FOR UPDATE',
        [serviceId],
      );
      if (!service.length) throw new Error('This service is unavailable.');
      const [schedules] = await connection.execute(
        `${scheduleSelect} FOR UPDATE`,
        [serviceId, weekday(date)],
      );
      if (!schedules.length) throw new Error('Appointments are not available for this service on that day.');
      const schedule = schedules[0];
      const [exceptions] = await connection.execute(
        'SELECT is_available FROM appointment_exceptions WHERE service_id=? AND exception_date=? FOR UPDATE',
        [serviceId, date],
      );
      if (exceptions.length && !exceptions[0].is_available) throw new Error('Appointments are unavailable on that date.');
      const [booked] = await connection.execute(
        `SELECT start_time,COUNT(*) total FROM appointments
         WHERE service_id=? AND appointment_date=? AND status IN ('pending','confirmed')
         GROUP BY start_time`,
        [serviceId, date],
      );
      const slots = makeTimeSlots(schedule, date, booked);
      const slot = slots.find((available) => available.time === time);
      if (!slot) throw new Error('That appointment time is no longer available. Choose another time.');
      const [duplicate] = await connection.execute(
        `SELECT id FROM appointments WHERE student_id=? AND service_id=? AND appointment_date=?
         AND start_time=? AND status IN ('pending','confirmed') LIMIT 1`,
        [req.session.user.id, serviceId, date, time],
      );
      if (duplicate.length) throw new Error('You already have an appointment for that time.');
      const endMinutes = Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) + Number(schedule.appointment_duration);
      const endTime = `${String(Math.floor(endMinutes / 60)).padStart(2, '0')}:${String(endMinutes % 60).padStart(2, '0')}:00`;
      const status = schedule.approval_required ? 'pending' : 'confirmed';
      const [inserted] = await connection.execute(
        `INSERT INTO appointments(student_id,service_id,appointment_date,start_time,end_time,purpose,status)
         VALUES(?,?,?,?,?,?,?)`,
        [req.session.user.id, serviceId, date, `${time}:00`, endTime, purpose, status],
      );
      const appointment = { id: inserted.insertId, student_id: req.session.user.id, status };
      await recordChange(
        connection,
        { ...appointment, status: null },
        status,
        req.session.user.id,
        'Appointment submitted',
        status === 'confirmed' ? 'Your appointment is confirmed.' : 'Your appointment request was submitted for review.',
      );
      await connection.commit();
      req.flash('success', status === 'confirmed' ? 'Appointment confirmed.' : 'Appointment request submitted.');
    } catch (error) {
      await connection.rollback();
      if (error.code === 'ER_DUP_ENTRY') req.flash('error', 'You already have an appointment for that time.');
      else if (error.message && !error.code) req.flash('error', error.message);
      else throw error;
    } finally {
      connection.release();
    }
    res.redirect(`/appointments?service_id=${serviceId}&month=${date.slice(0, 7)}&date=${date}`);
  }),
);

r.get(
  '/:id/reschedule',
  requireRole('student', 'staff', 'admin'),
  ah(async (req, res) => {
    const id = validId(req.params.id);
    const studentRequest = req.session.user.role === 'student';
    const [rows] = await pool.execute(
      `SELECT a.*,s.name AS service_name FROM appointments a JOIN services s ON s.id=a.service_id
       WHERE a.id=? ${studentRequest ? 'AND a.student_id=?' : ''} AND a.status IN ('pending','confirmed')`,
      studentRequest ? [id, req.session.user.id] : [id],
    );
    if (!rows.length) return res.status(404).render('error', { title: 'Appointment not found', status: 404, message: 'This appointment is unavailable.' });
    rows[0].appointment_date = dateString(rows[0].appointment_date);
    const appointmentDate = rows[0].appointment_date;
    if (!(await staffCanAccess(pool, req.session.user, rows[0].service_id, appointmentDate))) {
      return res.status(403).render('error', { title: 'Access denied', status: 403, message: 'You do not have permission to manage this appointment.' });
    }
    res.render('appointment-reschedule', { title: 'Reschedule appointment', appointment: rows[0], today: localDate() });
  }),
);

r.post(
  '/:id/reschedule',
  requireRole('student', 'staff', 'admin'),
  ah(async (req, res) => {
    const id = validId(req.params.id);
    const date = String(req.body.appointment_date || '');
    const time = String(req.body.start_time || '');
    if (!id || !isIsoDate(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      req.flash('error', 'Choose a valid date and time.');
      return res.redirect('/appointments');
    }
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute(
        `SELECT * FROM appointments WHERE id=? ${req.session.user.role === 'student' ? 'AND student_id=?' : ''} AND status IN ('pending','confirmed') FOR UPDATE`,
        req.session.user.role === 'student' ? [id, req.session.user.id] : [id],
      );
      if (!rows.length) throw new Error('This appointment cannot be rescheduled.');
      const appointment = rows[0];
      if (appointment.queue_ticket_id) throw new Error('Appointments that have checked in cannot be rescheduled.');
      const sourceDate = dateString(appointment.appointment_date);
      if (!(await staffCanAccess(connection, req.session.user, appointment.service_id, sourceDate))) {
        throw new Error('You do not have permission to reschedule this appointment.');
      }
      const [sourceSchedules] = await connection.execute(
        `${scheduleSelect} FOR UPDATE`,
        [appointment.service_id, weekday(sourceDate)],
      );
      if (!sourceSchedules.length || !sourceSchedules[0].allow_rescheduling) {
        throw new Error('Rescheduling is not allowed for this appointment.');
      }
      const [schedules] = await connection.execute(
        `${scheduleSelect} FOR UPDATE`,
        [appointment.service_id, weekday(date)],
      );
      if (!schedules.length || !schedules[0].allow_rescheduling) throw new Error('Rescheduling is not allowed for this time.');
      if (!(await staffCanAccess(connection, req.session.user, appointment.service_id, date))) {
        throw new Error('You do not have permission to reschedule into that office schedule.');
      }
      const schedule = schedules[0];
      const [exceptions] = await connection.execute(
        'SELECT is_available FROM appointment_exceptions WHERE service_id=? AND exception_date=? FOR UPDATE',
        [appointment.service_id, date],
      );
      if (exceptions.length && !exceptions[0].is_available) throw new Error('Appointments are unavailable on that date.');
      const [booked] = await connection.execute(
        `SELECT start_time,COUNT(*) total FROM appointments
         WHERE service_id=? AND appointment_date=? AND status IN ('pending','confirmed') AND id<>?
         GROUP BY start_time`,
        [appointment.service_id, date, id],
      );
      if (!makeTimeSlots(schedule, date, booked).some((slot) => slot.time === time)) {
        throw new Error('That appointment time is no longer available.');
      }
      const endMinutes = Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) + Number(schedule.appointment_duration);
      const endTime = `${String(Math.floor(endMinutes / 60)).padStart(2, '0')}:${String(endMinutes % 60).padStart(2, '0')}:00`;
      await connection.execute(
        'UPDATE appointments SET appointment_date=?,start_time=?,end_time=? WHERE id=?',
        [date, `${time}:00`, endTime, id],
      );
      await connection.execute(
        'INSERT INTO appointment_history(appointment_id,previous_status,new_status,changed_by,change_reason) VALUES(?,?,?,?,?)',
        [id, appointment.status, appointment.status, req.session.user.id, `Rescheduled from ${dateString(appointment.appointment_date)} ${String(appointment.start_time).slice(0, 5)}`],
      );
      await connection.execute(
        'INSERT INTO appointment_notifications(appointment_id,student_id,message) VALUES(?,?,?)',
        [id, appointment.student_id, `Your appointment was rescheduled to ${date} at ${time}.`],
      );
      await connection.commit();
      req.flash('success', 'Appointment rescheduled.');
    } catch (error) {
      await connection.rollback();
      if (error.code === 'ER_DUP_ENTRY') req.flash('error', 'You already have an appointment at that time.');
      else if (error.message && !error.code) req.flash('error', error.message);
      else throw error;
    } finally {
      connection.release();
    }
    res.redirect(req.session.user.role === 'student' ? '/appointments' : '/appointments/staff');
  }),
);

r.post(
  '/admin/schedules/:id/toggle',
  requireAdminLevel('super_admin'),
  ah(async (req, res) => {
    const id = validId(req.params.id);
    if (!id) {
      req.flash('error', 'Choose a valid schedule.');
      return res.redirect('/appointments/admin');
    }
    const [result] = await pool.execute(
      'UPDATE appointment_schedules SET is_active=IF(is_active=1,0,1) WHERE id=?',
      [id],
    );
    req.flash(result.affectedRows ? 'success' : 'error', result.affectedRows ? 'Schedule availability updated.' : 'Schedule not found.');
    res.redirect('/appointments/admin');
  }),
);

r.post(
  '/:id/cancel',
  requireRole('student'),
  ah(async (req, res) => {
    const id = validId(req.params.id);
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute(
        `SELECT a.*,s.allow_cancellation FROM appointments a
         JOIN appointment_schedules s ON s.service_id=a.service_id
           AND s.day_of_week=DAYOFWEEK(a.appointment_date)-1
         WHERE a.id=? AND a.student_id=? AND a.status IN ('pending','confirmed') FOR UPDATE`,
        [id, req.session.user.id],
      );
      if (!rows.length || !rows[0].allow_cancellation) throw new Error('This appointment cannot be cancelled.');
      const appointment = rows[0];
      if (appointment.queue_ticket_id) throw new Error('Appointments that have checked in cannot be cancelled online.');
      if (`${dateString(appointment.appointment_date)} ${String(appointment.start_time).slice(0, 8)}` <= `${localDate()} ${new Date().toTimeString().slice(0, 8)}`) {
        throw new Error('Past appointments cannot be cancelled.');
      }
      await connection.execute("UPDATE appointments SET status='cancelled' WHERE id=?", [id]);
      await recordChange(connection, appointment, 'cancelled', req.session.user.id, 'Cancelled by student', 'Your appointment was cancelled.');
      await connection.commit();
      req.flash('success', 'Appointment cancelled.');
    } catch (error) {
      await connection.rollback();
      if (error.message && !error.code) req.flash('error', error.message);
      else throw error;
    } finally {
      connection.release();
    }
    res.redirect('/appointments');
  }),
);

r.get(
  '/staff',
  requireStaffOrSuperAdmin,
  ah(async (req, res) => {
    const date = isIsoDate(req.query.date) ? req.query.date : localDate();
    const view = ['week', 'month'].includes(req.query.view) ? req.query.view : 'day';
    const startDate = view === 'month'
      ? `${date.slice(0, 7)}-01`
      : view === 'week'
        ? dateOffset(date, -((weekday(date) + 6) % 7))
        : date;
    const endDate = view === 'month'
      ? `${date.slice(0, 7)}-${String(daysInMonth(date.slice(0, 7))).padStart(2, '0')}`
      : view === 'week'
        ? dateOffset(startDate, 6)
        : date;
    const serviceId = validId(req.query.service_id);
    const params = [
      startDate,
      endDate,
      req.session.user.id,
      req.session.user.role === 'admin' ? 0 : req.session.user.id,
    ];
    let serviceFilter = '';
    if (serviceId) {
      serviceFilter = ' AND a.service_id=?';
      params.push(serviceId);
    }
    const [appointments] = await pool.execute(
      `SELECT a.*,u.full_name,u.student_number,s.name AS service_name
       FROM appointments a JOIN users u ON u.id=a.student_id JOIN services s ON s.id=a.service_id
       WHERE a.appointment_date BETWEEN ? AND ? AND EXISTS (
         SELECT 1 FROM appointment_schedules sc
         WHERE sc.service_id=a.service_id AND sc.day_of_week=DAYOFWEEK(a.appointment_date)-1
           AND sc.is_active=1 AND (sc.staff_id IS NULL OR sc.staff_id=? OR ?=0)
       )${serviceFilter}
       ORDER BY a.start_time,a.id`,
      params,
    );
    const [services] = await pool.execute(
      `SELECT DISTINCT s.id,s.name FROM services s JOIN appointment_schedules sc ON sc.service_id=s.id
       WHERE sc.is_active=1 AND (sc.staff_id IS NULL OR sc.staff_id=? OR ?=0) ORDER BY s.name`,
      [req.session.user.id, req.session.user.role === 'admin' ? 0 : -1],
    );
    appointments.forEach((appointment) => {
      appointment.appointment_date = dateString(appointment.appointment_date);
    });
    res.render('appointment-staff', { title: 'Appointment desk', appointments, services, serviceId, date, view, today: localDate() });
  }),
);

r.post(
  '/:id/status',
  requireStaffOrSuperAdmin,
  ah(async (req, res) => {
    const id = validId(req.params.id);
    const status = String(req.body.status || '');
    const allowed = ['confirmed', 'rejected', 'completed', 'no_show'];
    if (!id || !allowed.includes(status)) {
      req.flash('error', 'Invalid appointment status.');
      return res.redirect('/appointments/staff');
    }
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute('SELECT * FROM appointments WHERE id=? FOR UPDATE', [id]);
      if (!rows.length || !(await staffCanAccess(connection, req.session.user, rows[0].service_id, dateString(rows[0].appointment_date)))) {
        await connection.rollback();
        return res.status(403).render('error', { title: 'Access denied', status: 403, message: 'You do not have permission to manage this appointment.' });
      }
      const appointment = rows[0];
      const validTransition =
        (appointment.status === 'pending' && ['confirmed', 'rejected'].includes(status)) ||
        (appointment.status === 'confirmed' && ['completed', 'no_show'].includes(status));
      if (!validTransition) throw new Error('This appointment status cannot be changed that way.');
      if (['completed', 'no_show'].includes(status)) {
        const appointmentAt = `${dateString(appointment.appointment_date)} ${String(appointment.start_time).slice(0, 8)}`;
        const now = `${localDate()} ${new Date().toTimeString().slice(0, 8)}`;
        if (appointmentAt > now) throw new Error('A future appointment cannot be completed or marked no-show.');
      }
      await connection.execute('UPDATE appointments SET status=? WHERE id=?', [status, id]);
      if (appointment.queue_ticket_id && ['completed', 'no_show'].includes(status)) {
        await connection.execute(
          "UPDATE queue_tickets SET status=? WHERE id=? AND status IN ('waiting','called','serving')",
          [status, appointment.queue_ticket_id],
        );
      }
      const messages = {
        confirmed: 'Your appointment was confirmed.',
        rejected: 'Your appointment request was rejected.',
        completed: 'Your appointment was marked completed.',
        no_show: 'Your appointment was marked as no-show.',
      };
      await recordChange(connection, appointment, status, req.session.user.id, null, messages[status]);
      await connection.commit();
      req.flash('success', 'Appointment status updated.');
    } catch (error) {
      await connection.rollback();
      if (error.message && !error.code) req.flash('error', error.message);
      else throw error;
    } finally {
      connection.release();
    }
    res.redirect('/appointments/staff');
  }),
);

r.post(
  '/:id/check-in',
  requireStaffOrSuperAdmin,
  ah(async (req, res) => {
    const id = validId(req.params.id);
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute('SELECT * FROM appointments WHERE id=? FOR UPDATE', [id]);
      if (!rows.length) throw new Error('Appointment not found.');
      const appointment = rows[0];
      const date = dateString(appointment.appointment_date);
      if (
        appointment.status !== 'confirmed' ||
        date !== localDate() ||
        !(await staffCanAccess(connection, req.session.user, appointment.service_id, date))
      ) throw new Error('Only today’s confirmed appointments for your office can be checked in.');
      const [existing] = await connection.execute(
        'SELECT id,ticket_number FROM queue_tickets WHERE appointment_id=?',
        [id],
      );
      if (existing.length) {
        await connection.commit();
        req.flash('success', `This appointment is already checked in as ${existing[0].ticket_number}.`);
        return res.redirect('/appointments/staff');
      }
      const [count] = await connection.execute(
        'SELECT COUNT(*) total FROM queue_tickets WHERE service_id=? AND DATE(created_at)=CURDATE()',
        [appointment.service_id],
      );
      const ticketNumber = makeTicketNumber(Number(count[0].total) + 1);
      const [ticket] = await connection.execute(
        `INSERT INTO queue_tickets(ticket_number,student_id,service_id,status,appointment_id)
         VALUES(?,?,?,'waiting',?)`,
        [ticketNumber, appointment.student_id, appointment.service_id, id],
      );
      await connection.execute('UPDATE appointments SET queue_ticket_id=? WHERE id=?', [ticket.insertId, id]);
      await connection.execute(
        'INSERT INTO appointment_history(appointment_id,previous_status,new_status,changed_by,change_reason) VALUES(?,?,?,?,?)',
        [id, appointment.status, appointment.status, req.session.user.id, `Checked in with queue ticket ${ticketNumber}`],
      );
      await connection.execute(
        'INSERT INTO appointment_notifications(appointment_id,student_id,message) VALUES(?,?,?)',
        [id, appointment.student_id, `You checked in. Your queue ticket is ${ticketNumber}.`],
      );
      await connection.commit();
      req.flash('success', `Appointment checked in as ticket ${ticketNumber}.`);
    } catch (error) {
      await connection.rollback();
      if (error.code === 'ER_DUP_ENTRY') req.flash('error', 'This appointment already has a queue ticket.');
      else if (error.message && !error.code) req.flash('error', error.message);
      else throw error;
    } finally {
      connection.release();
    }
    res.redirect('/appointments/staff');
  }),
);

r.get(
  '/admin',
  requireAdminLevel('super_admin'),
  ah(async (req, res) => {
    const [services] = await pool.execute('SELECT id,name FROM services ORDER BY name');
    const [staff] = await pool.execute("SELECT id,full_name FROM users WHERE role='staff' AND is_active=1 ORDER BY full_name");
    const [schedules] = await pool.execute(
      `SELECT sc.*,s.name AS service_name,u.full_name AS staff_name
       FROM appointment_schedules sc JOIN services s ON s.id=sc.service_id
       LEFT JOIN users u ON u.id=sc.staff_id ORDER BY s.name,sc.day_of_week`,
    );
    const [exceptions] = await pool.execute(
      `SELECT e.*,s.name AS service_name FROM appointment_exceptions e
       JOIN services s ON s.id=e.service_id WHERE e.exception_date>=CURDATE()
       ORDER BY e.exception_date LIMIT 100`,
    );
    res.render('appointment-admin', { title: 'Appointment schedules', services, staff, schedules, exceptions, today: localDate() });
  }),
);

r.post(
  '/admin/schedules',
  requireAdminLevel('super_admin'),
  ah(async (req, res) => {
    const serviceId = validId(req.body.service_id);
    const day = Number(req.body.day_of_week);
    const opening = String(req.body.opening_time || '');
    const closing = String(req.body.closing_time || '');
    const duration = Number(req.body.appointment_duration);
    const capacity = Number(req.body.maximum_capacity);
    const staffId = req.body.staff_id ? validId(req.body.staff_id) : null;
    const notice = Number(req.body.minimum_notice_minutes);
    const advance = Number(req.body.maximum_advance_days);
    if (
      !serviceId || !Number.isInteger(day) || day < 0 || day > 6 ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(opening) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(closing) || opening >= closing ||
      !Number.isInteger(duration) || duration < 5 || duration > 240 ||
      !Number.isInteger(capacity) || capacity < 1 || capacity > 200 ||
      !Number.isInteger(notice) || notice < 0 || notice > 10080 ||
      !Number.isInteger(advance) || advance < 1 || advance > 365 ||
      (req.body.staff_id && !staffId)
    ) {
      req.flash('error', 'Check the schedule values and try again.');
      return res.redirect('/appointments/admin');
    }
    const [service] = await pool.execute('SELECT id FROM services WHERE id=?', [serviceId]);
    if (!service.length) {
      req.flash('error', 'Choose an existing service.');
      return res.redirect('/appointments/admin');
    }
    if (staffId) {
      const [validStaff] = await pool.execute("SELECT id FROM users WHERE id=? AND role='staff' AND is_active=1", [staffId]);
      if (!validStaff.length) {
        req.flash('error', 'Choose an active staff account.');
        return res.redirect('/appointments/admin');
      }
    }
    await pool.execute(
      `INSERT INTO appointment_schedules
       (service_id,staff_id,day_of_week,opening_time,closing_time,appointment_duration,maximum_capacity,approval_required,minimum_notice_minutes,maximum_advance_days,allow_cancellation,allow_rescheduling,is_active)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1)
       ON DUPLICATE KEY UPDATE staff_id=VALUES(staff_id),opening_time=VALUES(opening_time),closing_time=VALUES(closing_time),
       appointment_duration=VALUES(appointment_duration),maximum_capacity=VALUES(maximum_capacity),approval_required=VALUES(approval_required),
       minimum_notice_minutes=VALUES(minimum_notice_minutes),maximum_advance_days=VALUES(maximum_advance_days),
       allow_cancellation=VALUES(allow_cancellation),allow_rescheduling=VALUES(allow_rescheduling),is_active=1`,
      [
        serviceId, staffId, day, `${opening}:00`, `${closing}:00`, duration, capacity,
        req.body.approval_required ? 1 : 0, notice, advance,
        req.body.allow_cancellation ? 1 : 0, req.body.allow_rescheduling ? 1 : 0,
      ],
    );
    req.flash('success', 'Appointment schedule saved.');
    res.redirect('/appointments/admin');
  }),
);

r.post(
  '/admin/exceptions',
  requireAdminLevel('super_admin'),
  ah(saveDateException),
);

r.get(
  '/reports',
  requireAdminLevel('super_admin', 'reports_admin'),
  ah(async (req, res) => {
    const start = isIsoDate(req.query.start) ? req.query.start : localDate().slice(0, 7) + '-01';
    const end = isIsoDate(req.query.end) ? req.query.end : localDate();
    if (start > end) {
      req.flash('error', 'The report start date must be on or before its end date.');
      return res.redirect('/appointments/reports');
    }
    const serviceId = validId(req.query.service_id);
    const params = [start, end];
    let filter = '';
    if (serviceId) {
      filter = ' AND a.service_id=?';
      params.push(serviceId);
    }
    const [totals] = await pool.execute(
      `SELECT status,COUNT(*) total FROM appointments a
       WHERE a.appointment_date BETWEEN ? AND ?${filter} GROUP BY status`,
      params,
    );
    const stats = { total: 0, pending: 0, confirmed: 0, completed: 0, cancelled: 0, rejected: 0, no_show: 0 };
    for (const row of totals) {
      stats[row.status] = Number(row.total);
      stats.total += Number(row.total);
    }
    const [byService] = await pool.execute(
      `SELECT s.name,COUNT(*) total,
       SUM(a.status='completed') completed,SUM(a.status='no_show') no_show,
       SUM(a.status='cancelled') cancelled
       FROM appointments a JOIN services s ON s.id=a.service_id
       WHERE a.appointment_date BETWEEN ? AND ?${filter}
       GROUP BY a.service_id,s.name ORDER BY s.name`,
      params,
    );
    const [dailyVolume] = await pool.execute(
      `SELECT a.appointment_date,COUNT(*) total FROM appointments a
       WHERE a.appointment_date BETWEEN ? AND ?${filter}
       GROUP BY a.appointment_date ORDER BY a.appointment_date`,
      params,
    );
    dailyVolume.forEach((row) => {
      row.appointment_date = dateString(row.appointment_date);
    });
    const [monthlyVolume] = await pool.execute(
      `SELECT DATE_FORMAT(a.appointment_date,'%Y-%m') AS month,COUNT(*) total FROM appointments a
       WHERE a.appointment_date BETWEEN ? AND ?${filter}
       GROUP BY DATE_FORMAT(a.appointment_date,'%Y-%m') ORDER BY month`,
      params,
    );
    const walkInFilter = serviceId ? ' AND q.service_id=?' : '';
    const walkInParams = serviceId ? [start, end, serviceId] : [start, end];
    const [walkIns] = await pool.execute(
      `SELECT COUNT(*) total FROM queue_tickets q LEFT JOIN appointments a ON a.id=q.appointment_id
       WHERE DATE(q.created_at) BETWEEN ? AND ? AND a.id IS NULL${walkInFilter}`,
      walkInParams,
    );
    const [services] = await pool.execute('SELECT id,name FROM services ORDER BY name');
    res.render('appointment-reports', {
      title: 'Appointment reports',
      stats,
      byService,
      dailyVolume,
      monthlyVolume,
      walkIns: Number(walkIns[0].total),
      start,
      end,
      serviceId,
      services,
      attendanceRate: stats.completed + stats.no_show
        ? Math.round((stats.completed / (stats.completed + stats.no_show)) * 100)
        : 0,
    });
  }),
);

r.get(
  '/:id',
  requireRole('student', 'staff', 'admin'),
  ah(async (req, res) => {
    const id = validId(req.params.id);
    const studentRequest = req.session.user.role === 'student';
    const [rows] = await pool.execute(
      `SELECT a.*,s.name AS service_name,u.full_name,u.student_number,qt.ticket_number
       FROM appointments a JOIN services s ON s.id=a.service_id JOIN users u ON u.id=a.student_id
       LEFT JOIN queue_tickets qt ON qt.id=a.queue_ticket_id
       WHERE a.id=? ${studentRequest ? 'AND a.student_id=?' : ''}`,
      studentRequest ? [id, req.session.user.id] : [id],
    );
    if (!rows.length) return res.status(404).render('error', { title: 'Appointment not found', status: 404, message: 'This appointment is unavailable.' });
    const appointment = rows[0];
    appointment.appointment_date = dateString(appointment.appointment_date);
    if (!(await staffCanAccess(pool, req.session.user, appointment.service_id, appointment.appointment_date))) {
      return res.status(403).render('error', { title: 'Access denied', status: 403, message: 'You do not have permission to view this appointment.' });
    }
    const [history] = await pool.execute(
      `SELECT h.*,u.full_name AS changed_by_name FROM appointment_history h
       LEFT JOIN users u ON u.id=h.changed_by WHERE h.appointment_id=? ORDER BY h.created_at DESC`,
      [id],
    );
    res.render('appointment-detail', { title: 'Appointment details', appointment, history });
  }),
);

module.exports = r;
