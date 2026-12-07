// Calendar: lectures, tutorials and classes in a week grid, beside the worksheets.
//
// Events are kept on their course, so they sync with it (sync.js only syncs tasks and courses):
//   course.events: [{ id, type: 'lecture' | 'tutorial' | 'class', date, start, end, place?,
//                     sheets?: [task ids], cancelled?, block?: true, slot?, edited? }]
//   `block` marks an event made from the two-week block, `slot` the place in it that it came from
//   ("date start type") and `edited` one changed since, which copying the block again leaves alone.
//   course.block: the term's two-week block, [{ id, type, day, start, end, place? }], where day
//   counts from the Sunday of 1st week (0) to the Saturday of 2nd week (13)
//   course.blockSkips: slots deleted by hand, which copying the block again doesn't bring back
// Every 2 lectures of a course cover one of its sheets, in order (see coverage).
(() => {
  const TYPES = { lecture: 'Lecture', tutorial: 'Tutorial', class: 'Class' };
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const HOUR_PX = 48;
  const LECTURES_PER_SHEET = 2;
  const BLOCK_REPEATS = 4; // 1st–8th week
  const VIEW_STORAGE = 'view';
  const isTime = v => typeof v === 'string' && /^\d{2}:\d{2}$/.test(v);
  const isDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const minutes = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const weekday = iso => new Date(iso + 'T00:00Z').getUTCDay();
  const mondayOf = iso => addDays(iso, -((weekday(iso) + 6) % 7));
  const nowStamp = () => `${today()} ${new Date().toTimeString().slice(0, 5)}`;
  const el = (tag, className, text) => {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const shortDate = iso => new Date(iso + 'T00:00Z').toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });

  // Every event, with its course
  const calendarOn = () => settings.calendar !== 'hide';
  const allEvents = () => courses.flatMap(course => (course.events || []).map(event => ({ course, event })));
  const findEvent = id => allEvents().find(x => x.event.id === id);

  // The term and week a date is in (from Settings' term dates), e.g. { term: 'hilary', week: 3 }
  function termWeekOf(iso) {
    for (const [term, start] of Object.entries(settings.termStarts)) {
      const week = Math.floor(daysBetween(start, iso) / 7) + 1;
      if (week >= -1 && week <= 9) return { term, week };
    }
    return null;
  }
  const weekName = w => (w === 0 ? '0th' : w === -1 ? '−1st' : ordinal(w));

  // Coverage: a course's sheets in order, and how many of its lectures have happened
  function courseOrder(course) {
    const number = t => (Number.isFinite(parseFloat(t.sheet)) ? parseFloat(t.sheet) : Infinity);
    return tasks.filter(t => t.courseId === course.id)
      .sort((a, b) => number(a) - number(b) || a.due.localeCompare(b.due) || a.id - b.id);
  }
  const lecturesOf = course => (course.events || [])
    .filter(e => e.type === 'lecture' && !e.cancelled)
    .sort((a, b) => `${a.date} ${a.start}`.localeCompare(`${b.date} ${b.start}`));
  // { covered, have, need, by } for a sheet, or null if its course has no lectures in the calendar
  function coverage(task) {
    const course = courseOf(task);
    const lectures = course ? lecturesOf(course) : [];
    if (!lectures.length) return null;
    const position = courseOrder(course).findIndex(t => t.id === task.id) + 1;
    const need = position * LECTURES_PER_SHEET;
    const now = nowStamp();
    const done = lectures.filter(e => `${e.date} ${e.end}` <= now).length;
    return {
      covered: done >= need,
      have: Math.min(LECTURES_PER_SHEET, Math.max(0, done - (need - LECTURES_PER_SHEET))),
      need: LECTURES_PER_SHEET,
      by: lectures[need - 1] || null, // The lecture that finishes its content
    };
  }

  // The tags on a sheet: whether its lectures have happened, and its tutorial or class
  function chips(task) {
    const out = [];
    if (!calendarOn()) return out;
    const info = coverage(task);
    if (info) {
      const chip = el('span', 'cal-chip covered-chip' + (info.covered ? ' done' : ''),
        info.covered ? '📖 Covered' : `📖 Lectures ${info.have}/${info.need}`);
      chip.title = info.covered
        ? 'The lectures for this sheet have happened'
        : info.by
          ? `Its content is covered after the lecture on ${formatDate(info.by.date)}, ${formatTime(info.by.start)}`
          : 'Not all of the lectures for this sheet are in the calendar yet';
      out.push(chip);
    }
    const now = nowStamp();
    const linked = allEvents().filter(x => (x.event.sheets || []).includes(task.id) && !x.event.cancelled)
      .sort((a, b) => `${a.event.date} ${a.event.start}`.localeCompare(`${b.event.date} ${b.event.start}`));
    const next = linked.find(x => `${x.event.date} ${x.event.end}` >= now) || linked[linked.length - 1];
    if (next) {
      const chip = el('button', 'cal-chip tutorial-chip',
        `👥 ${TYPES[next.event.type]} ${formatDate(next.event.date)}, ${formatTime(next.event.start)}`);
      chip.type = 'button';
      chip.title = `Open the calendar at this ${TYPES[next.event.type].toLowerCase()}`;
      chip.addEventListener('click', () => {
        weekStart = mondayOf(next.event.date);
        phoneDay = (weekday(next.event.date) + 6) % 7;
        setView('calendar');
      });
      out.push(chip);
    }
    return out;
  }

  // Worksheets / Calendar, the tabs at the top
  const tabs = [...document.querySelectorAll('.view-tab')];
  const calendarView = document.getElementById('calendar-view');
  const worksheetsView = document.getElementById('worksheets-view');
  let view = 'worksheets';
  try {
    if (localStorage.getItem(VIEW_STORAGE) === 'calendar') view = 'calendar';
  } catch {}
  let weekStart = mondayOf(today());
  let phoneDay = (weekday(today()) + 6) % 7; // On a phone, the day shown: 0 Monday … 6 Sunday
  function setView(next) {
    view = next;
    try {
      localStorage.setItem(VIEW_STORAGE, view);
    } catch {}
    for (const tab of tabs) tab.setAttribute('aria-selected', String(tab.dataset.view === view));
    worksheetsView.hidden = view !== 'worksheets';
    calendarView.hidden = view !== 'calendar';
    document.body.classList.toggle('calendar-open', view === 'calendar');
    if (view === 'calendar') renderCalendar();
  }
  for (const tab of tabs) tab.addEventListener('click', () => setView(tab.dataset.view));

  // The week grid
  const phone = matchMedia('(max-width: 640px)');
  phone.addEventListener('change', () => view === 'calendar' && renderCalendar());
  let nowTimer;
  function renderCalendar() {
    // Hidden in Settings: no tab, and back to the worksheets
    const on = calendarOn();
    tabs.find(t => t.dataset.view === 'calendar').hidden = !on;
    if (!on && view === 'calendar') setView('worksheets');
    if (view !== 'calendar') return;
    clearTimeout(nowTimer);
    nowTimer = setTimeout(renderCalendar, 60e3); // The line for now moves, and lectures become past
    const scroll = calendarView.querySelector('.cal-scroll')?.scrollTop;
    calendarView.innerHTML = '';
    const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
    const shown = phone.matches ? [days[phoneDay]] : days;
    const events = allEvents().filter(x => days.includes(x.event.date));

    // Toolbar: ‹ the week › Today … Two-week block, + Add
    const bar = el('div', 'cal-toolbar');
    const prev = el('button', 'cal-nav', '‹');
    prev.type = 'button';
    prev.setAttribute('aria-label', 'Previous week');
    const next = el('button', 'cal-nav', '›');
    next.type = 'button';
    next.setAttribute('aria-label', 'Next week');
    prev.addEventListener('click', () => moveWeek(-1));
    next.addEventListener('click', () => moveWeek(1));
    const title = el('div', 'cal-title');
    // e.g. "12–18 Oct 2026", or "30 Nov – 6 Dec 2026"
    const sameMonth = days[0].slice(0, 7) === days[6].slice(0, 7);
    title.append(el('strong', '', `${sameMonth ? Number(days[0].slice(8)) : shortDate(days[0])}–${shortDate(days[6])} ${days[6].slice(0, 4)}`));
    const tw = termWeekOf(addDays(weekStart, -1)) || termWeekOf(weekStart);
    title.append(el('span', 'muted', tw ? `${TERM_NAMES[tw.term]} · ${weekName(tw.week)} week` : 'Outside term'));
    const todayBtn = el('button', 'cal-today', 'Today');
    todayBtn.type = 'button';
    todayBtn.addEventListener('click', () => {
      weekStart = mondayOf(today());
      phoneDay = (weekday(today()) + 6) % 7;
      renderCalendar();
    });
    const blockTerm = tw?.term || settings.term;
    const block = el('button', 'cal-block', `${TERM_NAMES[blockTerm]} block`);
    block.type = 'button';
    block.title = `Set up two weeks of lectures, tutorials and classes, and copy them across 1st–8th week of ${TERM_NAMES[blockTerm]} term`;
    block.addEventListener('click', () => openBlock(blockTerm));
    const add = el('button', 'cal-add', '+ Add');
    add.type = 'button';
    add.addEventListener('click', () => openEvent(null, { date: shown.includes(today()) ? today() : shown[0], start: '10:00' }));
    // How many sheets are due this week
    const due = tasks.filter(t => days.includes(t.due));
    const submitted = due.filter(t => t.status === 'submitted').length;
    const count = el('div', 'cal-due-count' + (due.length && submitted === due.length ? ' all-in' : ''));
    const when = days.includes(today()) ? 'this week' : tw ? `in ${weekName(tw.week)} week` : 'that week';
    count.append(el('strong', '', String(due.length)),
      el('span', '', ` sheet${due.length === 1 ? '' : 's'} due ${when}` + (submitted ? `, ${submitted} submitted` : '')));
    count.title = due.map(t => `${taskTitle(t)}: ${formatDate(t.due)}${t.time ? ', ' + formatTime(t.time) : ''}` +
      (t.status === 'submitted' ? ' (submitted)' : '')).join('\n') || 'No sheets due';
    bar.append(prev, title, next, todayBtn, count, block, add);
    calendarView.append(bar);

    // On a phone: a tab for each day of the week
    if (phone.matches) {
      const strip = el('div', 'cal-daytabs');
      days.forEach((iso, i) => {
        const b = el('button', 'cal-daytab' + (iso === today() ? ' today' : ''));
        b.type = 'button';
        b.setAttribute('aria-pressed', String(i === phoneDay));
        b.append(el('span', '', DAY_NAMES[weekday(iso)].slice(0, 1)), el('strong', '', String(Number(iso.slice(8)))));
        if (events.some(x => x.event.date === iso)) b.classList.add('has-events');
        b.addEventListener('click', () => {
          phoneDay = i;
          renderCalendar();
        });
        strip.append(b);
      });
      calendarView.append(strip);
    }

    // Hours shown: 8:00 to 19:00 at least, more if something is earlier or later
    let from = 8;
    let to = 19;
    for (const { event } of events) {
      from = Math.min(from, Math.floor(minutes(event.start) / 60));
      to = Math.max(to, Math.ceil(minutes(event.end) / 60));
    }
    const grid = el('div', 'cal-grid');
    grid.style.setProperty('--days', shown.length);
    const head = el('div', 'cal-head');
    head.append(el('div', 'cal-corner'));
    for (const iso of shown) {
      const h = el('div', 'cal-dayhead' + (iso === today() ? ' today' : ''));
      h.append(el('span', '', DAY_NAMES[weekday(iso)].slice(0, 3)), el('strong', '', String(Number(iso.slice(8)))));
      head.append(h);
    }
    // Sheets due each day, in a row under the days. Clicking one shows it in the worksheets.
    const deadlines = tasks.filter(t => shown.includes(t.due));
    let dueRow = null;
    if (deadlines.length) {
      dueRow = el('div', 'cal-due-row');
      dueRow.append(el('div', 'cal-due-label', 'Due'));
      for (const iso of shown) {
        const cell = el('div', 'cal-due-cell');
        for (const task of deadlines.filter(t => t.due === iso).sort((a, b) => (a.time || '23:59').localeCompare(b.time || '23:59'))) {
          const done = task.status === 'submitted';
          const b = el('button', 'cal-deadline' + (done ? ' submitted' : task.status ? ' ready' : ''));
          b.type = 'button';
          b.textContent = `${done ? '✓' : '⏰'} ${task.time ? task.time + ' ' : ''}${taskTitle(task)}`;
          b.title = `${taskTitle(task)}: due ${formatDate(task.due)}${task.time ? ', ' + formatTime(task.time) : ''}` +
            (done ? ' (submitted)' : '');
          b.addEventListener('click', () => showSheet(task));
          cell.append(b);
        }
        dueRow.append(cell);
      }
    }
    const scrollBox = el('div', 'cal-scroll');
    const body = el('div', 'cal-body');
    body.style.height = `${(to - from) * HOUR_PX}px`;
    const times = el('div', 'cal-times');
    for (let h = from; h < to; h++) times.append(el('div', 'cal-hour', `${h}:00`));
    body.append(times);
    for (const iso of shown) {
      const col = el('div', 'cal-day' + (iso === today() ? ' today' : ''));
      col.title = 'Click to add a lecture, tutorial or class';
      col.addEventListener('click', e => {
        if (e.target !== col) return;
        const hour = Math.min(23, from + Math.floor(e.offsetY / HOUR_PX));
        openEvent(null, { date: iso, start: `${String(hour).padStart(2, '0')}:00` });
      });
      // Side by side when they overlap: each goes in the first lane free at its start
      const mine = events.filter(x => x.event.date === iso)
        .sort((a, b) => a.event.start.localeCompare(b.event.start) || a.event.end.localeCompare(b.event.end));
      const lanes = [];
      const placed = mine.map(x => {
        let lane = lanes.findIndex(end => end <= x.event.start);
        if (lane < 0) lane = lanes.push('') - 1;
        lanes[lane] = x.event.end;
        return { ...x, lane };
      });
      for (const { course, event, lane } of placed) {
        const top = ((minutes(event.start) - from * 60) / 60) * HOUR_PX;
        const height = Math.max(22, ((minutes(event.end) - minutes(event.start)) / 60) * HOUR_PX - 2);
        const box = el('button', `cal-event type-${event.type}` + (event.cancelled ? ' cancelled' : ''));
        box.type = 'button';
        Object.assign(box.style, {
          top: `${top}px`,
          height: `${height}px`,
          left: `calc(${(100 * lane) / lanes.length}% + 2px)`,
          width: `calc(${100 / lanes.length}% - 4px)`,
        });
        const sheets = (event.sheets || []).map(id => tasks.find(t => t.id === id)).filter(Boolean);
        box.append(
          el('span', 'cal-event-time', `${event.start}–${event.end}`),
          el('strong', '', course.name),
          el('span', '', [TYPES[event.type], event.place].filter(Boolean).join(' · ')),
        );
        if (sheets.length) box.append(el('span', 'cal-event-sheets', `Sheet${sheets.length === 1 ? '' : 's'} ${sheets.map(t => t.sheet).join(', ')}`));
        box.title = `${TYPES[event.type]}: ${course.name}${event.cancelled ? ' (cancelled)' : ''}, ${event.start}–${event.end}` +
          (event.place ? `, ${event.place}` : '');
        box.addEventListener('click', () => openEvent(event.id));
        col.append(box);
      }
      // A line at the time now
      if (iso === today()) {
        const now = new Date();
        const at = now.getHours() * 60 + now.getMinutes();
        if (at >= from * 60 && at <= to * 60) {
          const line = el('div', 'cal-now');
          line.style.top = `${((at - from * 60) / 60) * HOUR_PX}px`;
          col.append(line);
        }
      }
      body.append(col);
    }
    for (let h = 0; h < to - from; h++) {
      const line = el('div', 'cal-line');
      line.style.top = `${h * HOUR_PX}px`;
      body.append(line);
    }
    scrollBox.append(body);
    grid.append(head, ...(dueRow ? [dueRow] : []), scrollBox);
    calendarView.append(grid);
    if (!events.length) {
      calendarView.append(el('p', 'cal-empty muted', 'Nothing this week. Click a time to add a lecture, tutorial or class, or set up the two-week block to fill the term.'));
    }
    // Starts at 9:00 the first time, then stays where it was scrolled to
    scrollBox.scrollTop = scroll ?? Math.max(0, (9 - from) * HOUR_PX - 8);

    // Swiping on a phone moves a day
    let touchX = null;
    scrollBox.addEventListener('touchstart', e => (touchX = e.touches[0].clientX), { passive: true });
    scrollBox.addEventListener('touchend', e => {
      if (touchX === null || !phone.matches) return;
      const dx = e.changedTouches[0].clientX - touchX;
      touchX = null;
      if (Math.abs(dx) < 60) return;
      phoneDay += dx < 0 ? 1 : -1;
      if (phoneDay > 6) {
        phoneDay = 0;
        weekStart = addDays(weekStart, 7);
      } else if (phoneDay < 0) {
        phoneDay = 6;
        weekStart = addDays(weekStart, -7);
      }
      renderCalendar();
    }, { passive: true });
  }
  // Shows a sheet in the worksheets, in its term, highlighted for a moment
  function showSheet(task) {
    const term = taskTerm(task);
    if (term !== settings.term) setTerm(term);
    setView('worksheets');
    const li = document.querySelector(`.task[data-id="${task.id}"]`);
    if (!li) {
      showMessage('That sheet is hidden by the course filter. Pick All courses to see it.');
      return;
    }
    li.scrollIntoView({ block: 'center', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
    li.classList.add('flash');
    setTimeout(() => li.classList.remove('flash'), 1600);
  }
  function moveWeek(n) {
    weekStart = addDays(weekStart, 7 * n);
    renderCalendar();
  }

  // Adding or changing one event
  const eventModal = document.getElementById('event-modal');
  const eventForm = eventModal.querySelector('form');
  const eventCourse = document.getElementById('event-course');
  const eventDate = document.getElementById('event-date');
  const eventStart = document.getElementById('event-start');
  const eventEnd = document.getElementById('event-end');
  const eventPlace = document.getElementById('event-place');
  const eventSheets = document.getElementById('event-sheets');
  const eventCancelled = document.getElementById('event-cancelled');
  const eventProblem = document.getElementById('event-problem');
  const typeButtons = [...eventModal.querySelectorAll('.type-choices button')];
  let editing = null; // The event's id, or null for a new one
  let eventType = 'lecture';
  let lastCourseId = '';

  function courseLabel(course) {
    return courseTerm(course) === settings.term ? course.name : `${course.name} (${TERM_NAMES[courseTerm(course)]})`;
  }
  function fillCourses(selectedId) {
    eventCourse.innerHTML = '';
    // This term's courses first
    const sorted = [...courses].sort((a, b) =>
      (courseTerm(a) !== settings.term) - (courseTerm(b) !== settings.term) || a.name.localeCompare(b.name));
    for (const c of sorted) eventCourse.append(new Option(courseLabel(c), c.id));
    eventCourse.value = courses.some(c => c.id === selectedId) ? selectedId : (termCourses()[0]?.id || sorted[0]?.id || '');
  }
  function setType(type) {
    eventType = type;
    for (const b of typeButtons) b.setAttribute('aria-pressed', String(b.dataset.type === type));
    showSheets();
  }
  // Tutorials and classes: tick the sheets they're for
  function showSheets(ticked) {
    const keep = ticked || [...eventSheets.querySelectorAll('input:checked')].map(i => Number(i.value));
    eventSheets.innerHTML = '';
    const field = eventSheets.closest('.event-sheets-field');
    const course = courses.find(c => c.id === eventCourse.value);
    field.hidden = eventType === 'lecture' || !course;
    if (field.hidden) return;
    const list = courseOrder(course);
    if (!list.length) {
      eventSheets.append(el('p', 'muted', 'This course has no sheets yet.'));
      return;
    }
    for (const task of list) {
      const label = el('label');
      const box = el('input');
      box.type = 'checkbox';
      box.value = task.id;
      box.checked = keep.includes(task.id);
      label.append(box, el('span', '', `Sheet ${task.sheet}`), el('span', 'muted', `due ${formatDate(task.due)}`));
      eventSheets.append(label);
    }
  }
  for (const b of typeButtons) b.addEventListener('click', () => setType(b.dataset.type));
  eventCourse.addEventListener('change', () => showSheets([]));
  // A new event lasts an hour, and moving the start moves the end with it
  let lastStart = '';
  eventStart.addEventListener('change', () => {
    if (!isTime(eventStart.value)) return;
    const length = isTime(lastStart) && isTime(eventEnd.value) ? minutes(eventEnd.value) - minutes(lastStart) : 60;
    const end = Math.min(23 * 60 + 59, minutes(eventStart.value) + Math.max(15, length));
    eventEnd.value = `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
    lastStart = eventStart.value;
  });

  function openEvent(id, fresh) {
    if (!courses.length) {
      showMessage('Add your courses first (Courses, in the menu): each lecture, tutorial and class belongs to one.', true);
      return;
    }
    const found = id ? findEvent(id) : null;
    editing = found ? id : null;
    const event = found?.event || {
      type: eventType,
      date: fresh.date,
      start: fresh.start,
      end: `${String(Math.min(23, Number(fresh.start.slice(0, 2)) + 1)).padStart(2, '0')}:${fresh.start.slice(3)}`,
    };
    document.getElementById('event-title').textContent = found ? `${TYPES[event.type]}` : 'Add to the calendar';
    fillCourses(found?.course.id || lastCourseId);
    eventDate.value = event.date;
    eventStart.value = lastStart = event.start;
    eventEnd.value = event.end;
    eventPlace.value = event.place || '';
    eventCancelled.checked = !!event.cancelled;
    eventCancelled.closest('label').hidden = !found;
    document.getElementById('event-delete').hidden = !found;
    document.getElementById('event-block-note').hidden = !found?.event.block;
    eventProblem.hidden = true;
    setType(event.type);
    showSheets(event.sheets || []);
    eventModal.hidden = false;
    (found ? eventForm.querySelector('[type="submit"]') : eventCourse).focus();
  }
  const closeEvent = () => {
    eventModal.hidden = true;
    editing = null;
  };
  eventForm.addEventListener('submit', e => {
    e.preventDefault();
    const course = courses.find(c => c.id === eventCourse.value);
    const problem = !course ? 'Pick a course.'
      : !isDate(eventDate.value) ? 'Pick a date.'
        : !isTime(eventStart.value) || !isTime(eventEnd.value) ? 'Pick a start and end time.'
          : eventEnd.value <= eventStart.value ? 'It needs to end after it starts.' : null;
    if (problem) {
      eventProblem.textContent = problem;
      eventProblem.hidden = false;
      return;
    }
    const sheets = eventType === 'lecture' ? [] : [...eventSheets.querySelectorAll('input:checked')].map(i => Number(i.value));
    const found = editing ? findEvent(editing) : null;
    const event = {
      ...(found?.event || { id: 'e' + nextId() }),
      type: eventType,
      date: eventDate.value,
      start: eventStart.value,
      end: eventEnd.value,
    };
    const place = eventPlace.value.trim();
    if (place) event.place = place;
    else delete event.place;
    if (sheets.length) event.sheets = sheets;
    else delete event.sheets;
    if (found && eventCancelled.checked) event.cancelled = true;
    else delete event.cancelled;
    if (event.block) event.edited = true; // Kept as it is when the block is copied again
    if (found) found.course.events = found.course.events.filter(x => x.id !== event.id);
    (course.events ||= []).push(event);
    lastCourseId = course.id;
    save();
    render();
    closeEvent();
  });
  document.getElementById('event-delete').addEventListener('click', () => {
    const found = editing && findEvent(editing);
    if (!found) return;
    const { course, event } = found;
    course.events = course.events.filter(x => x.id !== event.id);
    // Copying the block again doesn't bring it back
    if (event.slot) (course.blockSkips ||= []).push(event.slot);
    save();
    render();
    closeEvent();
    showMessage(`Deleted the ${TYPES[event.type].toLowerCase()}.`, false, {
      label: 'Undo',
      fn: () => {
        const now = courses.find(c => c.id === course.id);
        if (!now) return;
        (now.events ||= []).push(event);
        if (event.slot) now.blockSkips = (now.blockSkips || []).filter(s => s !== event.slot);
        save();
        render();
      },
    });
  });
  document.getElementById('event-close').addEventListener('click', closeEvent);
  eventModal.addEventListener('click', e => e.target === eventModal && closeEvent());
  document.addEventListener('keydown', e => e.key === 'Escape' && !eventModal.hidden && closeEvent());

  // The two-week block for a term: set up once, copied across 1st–8th week
  const blockModal = document.getElementById('block-modal');
  const blockWeeks = document.getElementById('block-weeks');
  const blockProblem = document.getElementById('block-problem');
  let blockTerm = 'michaelmas';
  let blockCourseId = ''; // The course last picked, for the next line added
  const blockCourses = () => courses.filter(c => courseTerm(c) === blockTerm).sort((a, b) => a.name.localeCompare(b.name));
  function openBlock(term) {
    blockTerm = term;
    document.getElementById('block-title').textContent = `Two-week block · ${TERM_NAMES[term]}`;
    blockProblem.hidden = true;
    renderBlock();
    blockModal.hidden = false;
  }
  function renderBlock() {
    blockWeeks.innerHTML = '';
    const list = blockCourses();
    const start = settings.termStarts[blockTerm];
    document.getElementById('block-copy').disabled = !list.length;
    if (!list.length) {
      blockWeeks.append(el('p', 'muted', `Add your ${TERM_NAMES[blockTerm]} term courses first (Courses, in the menu).`));
      return;
    }
    const entries = list.flatMap(course => (course.block || []).map(entry => ({ course, entry })))
      .sort((a, b) => a.entry.day - b.entry.day || a.entry.start.localeCompare(b.entry.start));
    for (const week of [0, 1]) {
      const section = el('section', 'block-week');
      section.append(el('h3', '', `${week ? '2nd' : '1st'} week` + (start ? `, from ${formatDate(addDays(start, week * 7))}` : '')));
      for (const { course, entry } of entries.filter(x => Math.floor(x.entry.day / 7) === week)) {
        section.append(blockRow(course, entry));
      }
      const add = el('button', 'pdf-attach', '+ Add');
      add.type = 'button';
      add.addEventListener('click', () => {
        const course = list.find(c => c.id === blockCourseId) || list[0];
        (course.block ||= []).push({ id: 'b' + nextId(), type: 'lecture', day: week * 7 + 1, start: '10:00', end: '11:00' });
        save();
        renderBlock();
        blockWeeks.querySelectorAll('.block-week')[week].querySelector('.block-row:last-of-type select')?.focus();
      });
      section.append(add);
      blockWeeks.append(section);
    }
  }
  // One line of the block: day, course, type, times and place. Changes are kept straight away.
  function blockRow(course, entry) {
    const row = el('div', 'block-row');
    const select = (label, options, value, onChange) => {
      const s = el('select');
      s.setAttribute('aria-label', label);
      for (const [v, text] of options) s.append(new Option(text, v));
      s.value = value;
      s.addEventListener('change', () => onChange(s.value));
      return s;
    };
    const keep = () => save();
    const week = Math.floor(entry.day / 7);
    row.append(
      select('Day', DAY_NAMES.map((name, i) => [String(week * 7 + i), name.slice(0, 3)]), String(entry.day), v => {
        entry.day = Number(v);
        keep();
        renderBlock();
      }),
      select('Course', blockCourses().map(c => [c.id, c.name]), course.id, v => {
        const to = courses.find(c => c.id === v);
        blockCourseId = v;
        course.block = course.block.filter(x => x.id !== entry.id);
        (to.block ||= []).push(entry);
        keep();
        renderBlock();
      }),
      select('Type', Object.entries(TYPES), entry.type, v => {
        entry.type = v;
        keep();
      }),
    );
    for (const [field, label] of [['start', 'Start'], ['end', 'End']]) {
      const input = el('input');
      input.type = 'time';
      input.value = entry[field];
      input.setAttribute('aria-label', label);
      input.addEventListener('change', () => {
        if (!isTime(input.value)) {
          input.value = entry[field];
          return;
        }
        entry[field] = input.value;
        if (entry.end <= entry.start) {
          const end = Math.min(23 * 60 + 59, minutes(entry.start) + 60);
          entry.end = `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
        }
        keep();
        renderBlock();
      });
      row.append(input);
    }
    const place = el('input');
    place.type = 'text';
    place.placeholder = 'Place';
    place.value = entry.place || '';
    place.setAttribute('aria-label', 'Place');
    place.addEventListener('change', () => {
      if (place.value.trim()) entry.place = place.value.trim();
      else delete entry.place;
      keep();
    });
    const remove = el('button', 'block-remove', '×');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Remove');
    remove.addEventListener('click', () => {
      course.block = course.block.filter(x => x.id !== entry.id);
      if (!course.block.length) delete course.block;
      keep();
      renderBlock();
    });
    row.append(place, remove);
    return row;
  }
  // Fills 1st–8th week from the block. Events made from it before and not changed since are
  // replaced; ones changed or deleted by hand stay as they are.
  document.getElementById('block-copy').addEventListener('click', () => {
    const start = settings.termStarts[blockTerm];
    if (!start) {
      blockProblem.textContent = `Add the date ${TERM_NAMES[blockTerm]} term starts (Settings → Term dates) first, so the weeks can be found.`;
      blockProblem.hidden = false;
      return;
    }
    const list = blockCourses();
    const before = list.map(c => [c.id, c.events]);
    let made = 0;
    for (const course of list) {
      const kept = (course.events || []).filter(e => !e.block || e.edited);
      const skips = new Set(course.blockSkips || []);
      const taken = new Set(kept.map(e => e.slot).filter(Boolean));
      for (const entry of course.block || []) {
        for (let k = 0; k < BLOCK_REPEATS; k++) {
          const date = addDays(start, entry.day + 14 * k);
          const slot = `${date} ${entry.start} ${entry.type}`;
          if (skips.has(slot) || taken.has(slot)) continue;
          kept.push({
            id: 'e' + nextId(), type: entry.type, date, start: entry.start, end: entry.end,
            ...(entry.place && { place: entry.place }), block: true, slot,
          });
          made++;
        }
      }
      if (kept.length) course.events = kept;
      else delete course.events;
    }
    save();
    weekStart = mondayOf(addDays(start, 1));
    render();
    blockModal.hidden = true;
    showMessage(`Added ${plural(made, 'event')} across 1st–8th week of ${TERM_NAMES[blockTerm]} term.`, false, {
      label: 'Undo',
      fn: () => {
        for (const [id, events] of before) {
          const course = courses.find(c => c.id === id);
          if (!course) continue;
          if (events) course.events = events;
          else delete course.events;
        }
        save();
        render();
      },
    }, 15);
  });
  document.getElementById('block-close').addEventListener('click', () => (blockModal.hidden = true));
  blockModal.addEventListener('click', e => e.target === blockModal && (blockModal.hidden = true));
  document.addEventListener('keydown', e => e.key === 'Escape' && !blockModal.hidden && (blockModal.hidden = true));

  // For importing: a course's calendar from a file, checked
  function cleanCourse(c) {
    const out = {};
    const events = (Array.isArray(c.events) ? c.events : []).filter(e => e && typeof e.id === 'string' &&
      Object.hasOwn(TYPES, e.type) && isDate(e.date) && isTime(e.start) && isTime(e.end) && e.end > e.start)
      .map(e => ({
        id: e.id, type: e.type, date: e.date, start: e.start, end: e.end,
        ...(typeof e.place === 'string' && e.place && { place: e.place.slice(0, 200) }),
        ...(Array.isArray(e.sheets) && e.sheets.length && { sheets: e.sheets.filter(Number.isFinite) }),
        ...(e.cancelled === true && { cancelled: true }),
        ...(e.block === true && { block: true }),
        ...(typeof e.slot === 'string' && { slot: e.slot }),
        ...(e.edited === true && { edited: true }),
      }));
    if (events.length) out.events = events;
    const block = (Array.isArray(c.block) ? c.block : []).filter(b => b && typeof b.id === 'string' &&
      Object.hasOwn(TYPES, b.type) && Number.isInteger(b.day) && b.day >= 0 && b.day <= 13 && isTime(b.start) && isTime(b.end))
      .map(b => ({ id: b.id, type: b.type, day: b.day, start: b.start, end: b.end, ...(typeof b.place === 'string' && b.place && { place: b.place.slice(0, 200) }) }));
    if (block.length) out.block = block;
    const skips = (Array.isArray(c.blockSkips) ? c.blockSkips : []).filter(s => typeof s === 'string');
    if (skips.length) out.blockSkips = skips;
    return out;
  }

  window.Calendar = { chips, render: renderCalendar, cleanCourse };
  setView(view);
  render();
})();
