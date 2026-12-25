const {
  isIsoDate,
  isIsoMonth,
  makeTimeSlots,
  minutesSinceMidnight,
} = require('../lib/appointments');

describe('appointment availability helpers', () => {
  it('accepts only real ISO dates and months', () => {
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoMonth('2026-12')).toBe(true);
    expect(isIsoMonth('2026-13')).toBe(false);
  });

  it('creates only future slots that have remaining capacity', () => {
    const now = new Date(2026, 0, 5, 8, 0, 0);
    const schedule = {
      opening_time: '09:00:00',
      closing_time: '11:00:00',
      appointment_duration: 30,
      maximum_capacity: 2,
      minimum_notice_minutes: 0,
      maximum_advance_days: 30,
    };
    const booked = [{ start_time: '09:00:00', total: 2 }, { start_time: '09:30:00', total: 1 }];
    expect(makeTimeSlots(schedule, '2026-01-05', booked, now)).toEqual([
      { time: '09:30', remaining: 1 },
      { time: '10:00', remaining: 2 },
      { time: '10:30', remaining: 2 },
    ]);
  });

  it('enforces notice, past-date, and advance-booking limits', () => {
    const now = new Date(2026, 0, 5, 8, 20, 0);
    const schedule = {
      opening_time: '09:00',
      closing_time: '10:00',
      appointment_duration: 30,
      maximum_capacity: 1,
      minimum_notice_minutes: 60,
      maximum_advance_days: 3,
    };
    expect(makeTimeSlots(schedule, '2026-01-05', [], now)).toEqual([
      { time: '09:30', remaining: 1 },
    ]);
    expect(makeTimeSlots(schedule, '2026-01-04', [], now)).toEqual([]);
    expect(makeTimeSlots(schedule, '2026-01-09', [], now)).toEqual([]);
  });

  it('rejects malformed or nonpositive schedule values', () => {
    expect(minutesSinceMidnight('24:00')).toBeNull();
    expect(makeTimeSlots({
      opening_time: '09:00',
      closing_time: '10:00',
      appointment_duration: 0,
      maximum_capacity: 1,
    }, '2026-01-06', [], new Date(2026, 0, 5))).toEqual([]);
  });
});
