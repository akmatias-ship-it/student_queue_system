const r = require('express').Router(),
  pool = require('../config/db'),
  { requireAdminLevel } = require('../middleware/auth'),
  { validateServiceName } = require('../lib/validation'),
  { isCoreService } = require('../lib/services'),
  ah = require('../middleware/async');

r.use('/users', require('./admin-users'));

r.get(
  '/services',
  requireAdminLevel('super_admin'),
  ah(async (q, s) => {
    const [services] = await pool.execute('SELECT * FROM services ORDER BY name');
    services.forEach((service) => {
      service.isCore = isCoreService(service.name);
    });
    s.render('services', { title: 'Manage Services', services });
  }),
);
r.post(
  '/services',
  requireAdminLevel('super_admin'),
  ah(async (q, s) => {
    const nameResult = validateServiceName(q.body.name),
      description = String(q.body.description || '').trim();
    if (!nameResult.valid) {
      q.flash('error', nameResult.errors[0]);
      return s.redirect('/admin/services');
    }
    if (description.length > 255) {
      q.flash('error', 'Description must be 255 characters or fewer.');
      return s.redirect('/admin/services');
    }
    try {
      await pool.execute('INSERT INTO services(name,description) VALUES(?,?)', [
        nameResult.cleaned,
        description || null,
      ]);
      q.flash('success', 'Service added.');
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') q.flash('error', 'Service already exists.');
      else throw e;
    }
    s.redirect('/admin/services');
  }),
);
r.post(
  '/services/:id/toggle',
  requireAdminLevel('super_admin'),
  ah(async (q, s) => {
    await pool.execute('UPDATE services SET is_active=IF(is_active=1,0,1) WHERE id=?', [
      Number(q.params.id),
    ]);
    q.flash('success', 'Service availability updated.');
    s.redirect('/admin/services');
  }),
);
r.post(
  '/services/:id/delete',
  requireAdminLevel('super_admin'),
  ah(async (q, s) => {
    const id = Number(q.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      q.flash('error', 'Choose a valid service.');
      return s.redirect('/admin/services');
    }

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [services] = await connection.execute(
        'SELECT id,name FROM services WHERE id=? FOR UPDATE',
        [id],
      );
      if (!services.length) {
        await connection.rollback();
        q.flash('error', 'Service not found.');
        return s.redirect('/admin/services');
      }
      if (isCoreService(services[0].name)) {
        await connection.rollback();
        q.flash('error', 'Core services cannot be deleted.');
        return s.redirect('/admin/services');
      }

      const [tickets] = await connection.execute(
        'SELECT COUNT(*) total FROM queue_tickets WHERE service_id=?',
        [id],
      );
      const [appointments] = await connection.execute(
        'SELECT COUNT(*) total FROM appointments WHERE service_id=?',
        [id],
      );
      if (Number(tickets[0].total) || Number(appointments[0].total)) {
        await connection.rollback();
        q.flash('error', 'This service has queue or appointment history and cannot be deleted. Deactivate it instead.');
        return s.redirect('/admin/services');
      }

      await connection.execute('DELETE FROM appointment_exceptions WHERE service_id=?', [id]);
      await connection.execute('DELETE FROM appointment_schedules WHERE service_id=?', [id]);
      await connection.execute('DELETE FROM services WHERE id=?', [id]);
      await connection.commit();
      q.flash('success', 'Service deleted.');
    } catch (error) {
      await connection.rollback();
      if (error.code === 'ER_ROW_IS_REFERENCED_2' || error.code === 'ER_ROW_IS_REFERENCED') {
        q.flash('error', 'This service is still in use and cannot be deleted. Deactivate it instead.');
      } else {
        throw error;
      }
    } finally {
      connection.release();
    }
    s.redirect('/admin/services');
  }),
);
module.exports = r;
