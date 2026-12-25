function isIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  if (Number(value.slice(0, 4)) < 1000) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isIsoMonth(value) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value || '')) && Number(value.slice(0, 4)) >= 1000;
}

function minutesSinceMidnight(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(String(value || ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function localDate(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function makeTimeSlots(schedule, appointmentDate, appointments, now = new Date()) {
  const open = minutesSinceMidnight(schedule.opening_time);
  const close = minutesSinceMidnight(schedule.closing_time);
  const duration = Number(schedule.appointment_duration);
  const capacity = Number(schedule.maximum_capacity);
  if (
    open === null ||
    close === null ||
    !Number.isInteger(duration) ||
    duration < 1 ||
    !Number.isInteger(capacity) ||
    capacity < 1
  ) return [];

  const today = localDate(now);
  const startOfDay = new Date(`${appointmentDate}T00:00:00`);
  const firstAllowed = now.getTime() + Number(schedule.minimum_notice_minutes || 0) * 60000;
  const maxDate = new Date(`${today}T00:00:00`);
  maxDate.setDate(maxDate.getDate() + Number(schedule.maximum_advance_days || 0));
  if (
    !isIsoDate(appointmentDate) ||
    appointmentDate < today ||
    startOfDay > maxDate
  ) return [];

  const occupied = new Map();
  for (const row of appointments) {
    const time = String(row.start_time).slice(0, 5);
    occupied.set(time, Number(row.total));
  }

  const slots = [];
  for (let minute = open; minute + duration <= close; minute += duration) {
    const hour = String(Math.floor(minute / 60)).padStart(2, '0');
    const mins = String(minute % 60).padStart(2, '0');
    const time = `${hour}:${mins}`;
    const slotDate = new Date(`${appointmentDate}T${time}:00`);
    if (appointmentDate === today && slotDate.getTime() < firstAllowed) continue;
    const booked = occupied.get(time) || 0;
    if (booked < capacity) slots.push({ time, remaining: capacity - booked });
  }
  return slots;
}

module.exports = { isIsoDate, isIsoMonth, minutesSinceMidnight, makeTimeSlots };
