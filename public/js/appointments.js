(() => {
  const form = document.getElementById('appointment-booking-form');
  if (!form) return;

  const serviceId = form.dataset.serviceId;
  const slotsContainer = document.getElementById('appointment-slots');
  const dateField = document.getElementById('appointment-date');
  const datePicker = document.getElementById('appointment-date-picker');
  const selectedHeading = document.getElementById('selected-date-heading');
  const dayButtons = Array.from(document.querySelectorAll('.calendar-day'));

  function selectedDate() {
    return datePicker ? datePicker.value : dateField.value;
  }

  function chooseCalendarDate(date) {
    if (datePicker) datePicker.value = date;
    if (dateField) dateField.value = date;
    if (selectedHeading) selectedHeading.textContent = `Available times for ${date}`;
    dayButtons.forEach((button) => {
      button.classList.toggle('selected', button.dataset.date === date);
      button.setAttribute('aria-pressed', button.dataset.date === date ? 'true' : 'false');
    });
  }

  async function loadSlots() {
    const date = selectedDate();
    if (!date) {
      slotsContainer.innerHTML = '<p>Select a date to view open times.</p>';
      return;
    }
    slotsContainer.innerHTML = '<p class="text-muted">Loading available times…</p>';
    try {
      const response = await fetch(`/appointments/availability?service_id=${encodeURIComponent(serviceId)}&date=${encodeURIComponent(date)}`, {
        headers: { Accept: 'application/json' },
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not load appointment times.');
      if (!result.slots.length) {
        slotsContainer.innerHTML = '<p>No available times for this date. Choose another date.</p>';
        return;
      }
      slotsContainer.replaceChildren();
      result.slots.forEach((slot) => {
        const label = document.createElement('label');
        label.className = 'slot-option';
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = datePicker ? 'slot-choice' : 'start_time';
        input.value = slot.time;
        input.required = true;
        if (datePicker) input.addEventListener('change', () => {
          document.getElementById('reschedule-time').value = input.value;
        });
        const text = document.createElement('span');
        text.textContent = `${slot.time} · ${slot.remaining} remaining`;
        label.append(input, text);
        slotsContainer.append(label);
      });
    } catch (error) {
      slotsContainer.replaceChildren();
      const message = document.createElement('p');
      message.className = 'alert error';
      message.textContent = error.message;
      slotsContainer.append(message);
    }
  }

  dayButtons.forEach((button) => button.addEventListener('click', () => {
    chooseCalendarDate(button.dataset.date);
    loadSlots();
  }));
  if (datePicker) datePicker.addEventListener('change', loadSlots);

  document.querySelectorAll('.calendar-view').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('.calendar-view').forEach((option) => option.classList.toggle('active', option === button));
      const view = button.dataset.view;
      const selected = selectedDate();
      const selectedDay = new Date(`${selected}T00:00:00Z`);
      dayButtons.forEach((dayButton) => {
        const day = new Date(`${dayButton.dataset.date}T00:00:00Z`);
        let visible = true;
        if (view === 'week') {
          const weekStart = new Date(selectedDay);
          weekStart.setUTCDate(weekStart.getUTCDate() - ((weekStart.getUTCDay() + 6) % 7));
          visible = day >= weekStart && day < new Date(weekStart.getTime() + 7 * 86400000);
        } else if (view === 'day') visible = dayButton.dataset.date === selected;
        dayButton.hidden = !visible;
      });
    });
  });

  if (datePicker && datePicker.value) loadSlots();
  else if (dateField) loadSlots();
})();
