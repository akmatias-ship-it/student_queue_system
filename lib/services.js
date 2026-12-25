const coreServiceNames = new Set(['cashier', 'registrar', 'student affairs']);

function isCoreService(name) {
  return coreServiceNames.has(String(name || '').trim().toLowerCase());
}

module.exports = { isCoreService };
