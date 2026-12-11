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
  const HOUR_PX = 72; // Room for an hour-long event's time, course, type and sheets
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
  // Tutorials with the same tutor whose times overlap are one tutorial, shared by their courses.
  // Each course keeps its own event (so it syncs with the course, and has that course's sheet),
  // and they're shown and changed together.
  const tutorKey = course => (course.email || '').trim().toLowerCase() || (course.tutor || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const byCourse = (a, b) => a.course.name.localeCompare(b.course.name);
  // [{ course, event }] in groups: one event each, or the courses' events of a shared tutorial.
  // dayOf gives the day an event is on (its date, or a block entry's day).
  function groupEvents(list, dayOf = x => x.event.date) {
    const out = [];
    const buckets = new Map();
    for (const x of list) {
      const tutor = x.event.type === 'tutorial' && tutorKey(x.course);
      if (!tutor) {
        out.push([x]);
        continue;
      }
      const key = `${dayOf(x)} ${tutor}${x.event.cancelled ? ' cancelled' : ''}`;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(x);
    }
    for (const bucket of buckets.values()) {
      bucket.sort((a, b) => a.event.start.localeCompare(b.event.start));
      let group = null;
      let end = '';
      for (const x of bucket) {
        if (group && x.event.start < end) {
          group.push(x);
          if (x.event.end > end) end = x.event.end;
        } else {
          group = [x];
          end = x.event.end;
          out.push(group);
        }
      }
    }
    return out.map(g => g.sort(byCourse));
  }
  // A group's times: from the earliest start to the latest end
  const groupStart = g => g.reduce((t, x) => (x.event.start < t ? x.event.start : t), g[0].event.start);
  const groupEnd = g => g.reduce((t, x) => (x.event.end > t ? x.event.end : t), g[0].event.end);
  // The events shown and changed along with this one
  const groupOf = id => groupEvents(allEvents()).find(g => g.some(x => x.event.id === id)) || [];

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

  // Drag and drop, for the week calendar (in Edit) and the two-week block. Pointer events, so it
  // works with a mouse (drag straight away) and on a touch screen (press and hold, then drag).
  // Times snap to 15 minutes.
  const SNAP = 15;
  const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  let drag = null;
  let lastDragEnd = 0; // A click straight after a drag isn't a click
  let swallowed = false;

  // info: { kind: 'new' | 'move' | 'resize', type, label, duration?, grab? (minutes from the top
  // to the pointer), itemId?, courseId?, start? and col? (resizing), source? (the box dragged) }
  function startDrag(e, info) {
    if (drag || e.button > 0) return;
    const touch = e.pointerType === 'touch';
    if (!touch) e.preventDefault(); // No text selection
    drag = { ...info, pointer: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, touch, started: false };
    if (touch) drag.timer = setTimeout(beginDrag, 300);
    window.addEventListener('pointermove', dragMove, { passive: false });
    window.addEventListener('pointerup', dragUp);
    window.addEventListener('pointercancel', dragCancel);
  }
  function beginDrag() {
    if (!drag || drag.started) return;
    drag.started = true;
    try {
      navigator.vibrate?.(12);
    } catch {}
    document.body.classList.add('cal-dragging');
    drag.source?.classList.add('dragging');
    drag.ghost = el('div', `cal-ghost type-${drag.type}`, drag.label);
    document.body.append(drag.ghost);
    dragUpdate();
    const tick = () => {
      if (!drag?.started) return;
      dragScroll();
      drag.frame = requestAnimationFrame(tick);
    };
    drag.frame = requestAnimationFrame(tick);
  }
  function dragMove(e) {
    if (!drag || e.pointerId !== drag.pointer) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (!drag.started) {
      const far = Math.hypot(drag.x - drag.x0, drag.y - drag.y0) > (drag.touch ? 10 : 4);
      if (far && drag.touch) endDrag(false); // Moved before holding: a scroll or swipe
      else if (far) beginDrag();
      return;
    }
    e.preventDefault();
    dragUpdate();
  }
  // Where it would land: the day under the pointer and the time there, shown in that day
  function dragUpdate() {
    const under = document.elementFromPoint(drag.x, drag.y);
    const day = drag.kind === 'resize'
      ? document.querySelector(`.cal-day[data-col="${drag.col}"]`)
      : under?.closest('.cal-day');
    const cfg = day?.closest('.cal-body')?.gridCfg;
    drag.drop = null;
    if (day && cfg?.edit) {
      drag.cfg = cfg;
      drag.scroller = day.closest('.cal-scroll');
      const at = cfg.from * 60 + ((drag.y - day.getBoundingClientRect().top) / HOUR_PX) * 60;
      let start, end;
      if (drag.kind === 'resize') {
        start = drag.start;
        end = clamp(Math.round(at / SNAP) * SNAP, start + SNAP, cfg.to * 60);
      } else {
        start = clamp(Math.round((at - drag.grab) / SNAP) * SNAP, cfg.from * 60, cfg.to * 60 - drag.duration);
        end = start + drag.duration;
      }
      drag.drop = { cfg, col: day.dataset.col, start, end };
      const box = (drag.preview ||= el('div', `cal-drop type-${drag.type}`));
      if (box.parentNode !== day) day.append(box);
      box.style.top = `${((start - cfg.from * 60) / 60) * HOUR_PX}px`;
      box.style.height = `${((end - start) / 60) * HOUR_PX - 2}px`;
      box.textContent = `${hhmm(start)}–${hhmm(end)}`;
    } else {
      drag.preview?.remove();
    }
    drag.ghost.hidden = !!drag.drop;
    drag.ghost.style.left = `${drag.x + 12}px`;
    drag.ghost.style.top = `${drag.y + 12}px`;
  }
  // Near the top or bottom of the hours, they scroll; on a phone, held at the side of the
  // screen, the next or previous day comes in
  function dragScroll() {
    const box = drag.scroller?.isConnected ? drag.scroller.getBoundingClientRect() : null;
    if (box && drag.x >= box.left && drag.x <= box.right) {
      // Below the days and due row, which stay at the top of the scrolling part
      const top = box.top + (drag.scroller.querySelector('.cal-top')?.offsetHeight || 0);
      const step = drag.y < top + 36 ? -8 : drag.y > box.bottom - 36 ? 8 : 0;
      if (step) {
        drag.scroller.scrollTop += step;
        dragUpdate();
      }
    }
    const edge = drag.kind === 'resize' || !drag.cfg?.onEdge ? 0
      : drag.x < 28 ? -1 : drag.x > innerWidth - 28 ? 1 : 0;
    if (!edge) {
      clearTimeout(drag.edgeTimer);
      drag.edgeTimer = null;
    } else if (!drag.edgeTimer) {
      drag.edgeTimer = setTimeout(() => {
        if (!drag) return;
        drag.edgeTimer = null;
        drag.cfg.onEdge(edge);
        dragUpdate();
      }, 650);
    }
  }
  const dragUp = e => e.pointerId === drag?.pointer && endDrag(true);
  const dragCancel = e => e.pointerId === drag?.pointer && endDrag(false);
  function endDrag(drop) {
    const d = drag;
    drag = null;
    clearTimeout(d.timer);
    clearTimeout(d.edgeTimer);
    cancelAnimationFrame(d.frame);
    window.removeEventListener('pointermove', dragMove);
    window.removeEventListener('pointerup', dragUp);
    window.removeEventListener('pointercancel', dragCancel);
    d.ghost?.remove();
    d.preview?.remove();
    d.source?.classList.remove('dragging');
    document.body.classList.remove('cal-dragging');
    if (!d.started) return;
    lastDragEnd = Date.now();
    swallowed = false;
    if (drop && d.drop) {
      d.drop.cfg.onDrop({
        kind: d.kind, id: d.itemId, courseId: d.courseId, type: d.type,
        col: d.drop.col, start: hhmm(d.drop.start), end: hhmm(d.drop.end),
      });
    }
  }
  // While dragging on a touch screen the page doesn't scroll, and holding doesn't open a menu
  document.addEventListener('touchmove', e => drag?.started && e.cancelable && e.preventDefault(), { passive: false });
  document.addEventListener('contextmenu', e => drag && e.preventDefault());
  // Only the click the drag itself ends with, straight after it
  document.addEventListener('click', e => {
    if (Date.now() - lastDragEnd < 300 && !swallowed) {
      swallowed = true;
      e.stopPropagation();
      e.preventDefault();
    }
  }, true);

  // The hours of some days, with items placed in them (side by side where they overlap).
  // cfg: { from, to (hours), cols: [{ key, today?, now? (minutes) }], edit,
  //   items: [{ id, col, start, end, type, cancelled?, selected?, lines: [[tag, class, text]], title, label }],
  //   onEmpty?(col, hour), onOpen(id), onDrop({ kind, id?, courseId?, type, col, start, end }), onEdge?(dir) }
  function timeGrid(cfg) {
    const body = el('div', 'cal-body');
    body.gridCfg = cfg;
    body.style.height = `${(cfg.to - cfg.from) * HOUR_PX}px`;
    const times = el('div', 'cal-times');
    for (let h = cfg.from; h < cfg.to; h++) times.append(el('div', 'cal-hour', `${h}:00`));
    body.append(times);
    for (const col of cfg.cols) {
      const day = el('div', 'cal-day' + (col.today ? ' today' : '') + (cfg.onEmpty ? '' : ' no-add'));
      day.dataset.col = col.key;
      if (cfg.onEmpty) {
        day.title = 'Click to add a lecture, tutorial or class';
        day.addEventListener('click', e => {
          if (e.target !== day) return;
          cfg.onEmpty(col.key, Math.min(23, cfg.from + Math.floor(e.offsetY / HOUR_PX)));
        });
      }
      // Side by side only where they overlap: each run of overlapping items shares the width,
      // and the rest are full width
      const mine = cfg.items.filter(x => x.col === col.key)
        .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
      const placed = [];
      let run = null;
      for (const x of mine) {
        if (!run || x.start >= run.end) {
          run = { lanes: [], end: x.end };
        }
        let lane = run.lanes.findIndex(end => end <= x.start);
        if (lane < 0) lane = run.lanes.push('') - 1;
        run.lanes[lane] = x.end;
        if (x.end > run.end) run.end = x.end;
        placed.push({ item: x, lane, run });
      }
      for (const { item, lane, run: { lanes } } of placed) {
        const box = el('button', `cal-event type-${item.type}` + (item.cancelled ? ' cancelled' : '') +
          (item.selected ? ' selected' : '') + (cfg.edit ? ' editable' : ''));
        box.type = 'button';
        box.dataset.id = item.id;
        Object.assign(box.style, {
          top: `${((minutes(item.start) - cfg.from * 60) / 60) * HOUR_PX}px`,
          height: `${Math.max(22, ((minutes(item.end) - minutes(item.start)) / 60) * HOUR_PX - 2)}px`,
          left: `calc(${(100 * lane) / lanes.length}% + 2px)`,
          width: `calc(${100 / lanes.length}% - 4px)`,
        });
        for (const [tag, className, text] of item.lines) box.append(el(tag, className, text));
        box.title = item.title + (cfg.edit ? '. Drag to move it, or drag its bottom edge to change how long it is.' : '');
        box.addEventListener('click', () => cfg.onOpen(item.id));
        if (cfg.edit) {
          box.addEventListener('pointerdown', e => startDrag(e, {
            kind: 'move', itemId: item.id, type: item.type, label: item.label, source: box,
            duration: minutes(item.end) - minutes(item.start),
            grab: ((e.clientY - box.getBoundingClientRect().top) / HOUR_PX) * 60,
          }));
          const handle = el('span', 'cal-resize');
          handle.setAttribute('aria-hidden', 'true');
          handle.addEventListener('pointerdown', e => {
            e.stopPropagation();
            startDrag(e, { kind: 'resize', itemId: item.id, type: item.type, label: item.label, source: box, start: minutes(item.start), col: col.key });
          });
          box.append(handle);
        }
        day.append(box);
      }
      // A line at the time now
      if (col.now != null && col.now >= cfg.from * 60 && col.now <= cfg.to * 60) {
        const line = el('div', 'cal-now');
        line.style.top = `${((col.now - cfg.from * 60) / 60) * HOUR_PX}px`;
        day.append(line);
      }
      body.append(day);
    }
    for (let h = 0; h < cfg.to - cfg.from; h++) {
      const line = el('div', 'cal-line');
      line.style.top = `${h * HOUR_PX}px`;
      body.append(line);
    }
    return body;
  }

  // The courses, each with a lecture, tutorial and class to drag onto the days. Clicking one
  // instead calls onPick(courseId, type).
  function palette(list, onPick) {
    const box = el('div', 'cal-palette');
    box.append(el('p', 'cal-palette-help', 'Drag onto a day'));
    for (const course of list) {
      const group = el('div', 'cal-palette-course');
      group.append(el('strong', '', course.name));
      const row = el('div', 'cal-palette-types');
      for (const [type, name] of Object.entries(TYPES)) {
        const b = el('button', `cal-palette-item type-${type}`, name);
        b.type = 'button';
        b.title = `Drag onto a day to add a ${name.toLowerCase()} for ${course.name}`;
        b.addEventListener('pointerdown', e => startDrag(e, { kind: 'new', courseId: course.id, type, label: `${name} · ${course.name}`, duration: 60, grab: 0 }));
        b.addEventListener('click', () => onPick(course.id, type));
        row.append(b);
      }
      group.append(row);
      box.append(group);
    }
    return box;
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
  let editMode = false; // Edit: drag and drop in the calendar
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
  // Clicking a tab slides the page across (Calendar comes in from the right, Worksheets from the left)
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      const next = tab.dataset.view;
      if (next === view || !document.startViewTransition || reduceMotion.matches) {
        setView(next);
        return;
      }
      document.documentElement.dataset.switch = next === 'calendar' ? 'next' : 'back';
      document.startViewTransition(() => setView(next)).finished
        .finally(() => delete document.documentElement.dataset.switch);
    });
  }

  // The week grid
  const phone = matchMedia('(max-width: 640px)');
  phone.addEventListener('change', () => {
    if (view === 'calendar') renderCalendar();
    if (!blockModal.hidden) renderBlock();
  });
  let nowTimer;
  function renderCalendar() {
    // Hidden in Settings: no tab, and back to the worksheets
    const on = calendarOn();
    tabs.find(t => t.dataset.view === 'calendar').hidden = !on;
    if (!on && view === 'calendar') setView('worksheets');
    if (view !== 'calendar') return;
    clearTimeout(nowTimer);
    // The line for now moves, and lectures become past (not redrawn in the middle of a drag)
    nowTimer = setTimeout(function tick() {
      if (drag) nowTimer = setTimeout(tick, 5e3);
      else renderCalendar();
    }, 60e3);
    const scroll = calendarView.querySelector('.cal-scroll')?.scrollTop;
    calendarView.innerHTML = '';
    const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
    const shown = phone.matches ? [days[phoneDay]] : days;
    // The header's course filter (script.js) applies here too
    const inFilter = courseId => !filterCourse || courseId === filterCourse;
    const events = allEvents().filter(x => days.includes(x.event.date) && inFilter(x.course.id));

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
    const add = el('button', 'cal-add', '+ Add');
    add.type = 'button';
    add.addEventListener('click', () => openEvent(null, { date: shown.includes(today()) ? today() : shown[0], start: '10:00' }));
    // How many sheets are due this week
    const due = tasks.filter(t => days.includes(t.due) && inFilter(t.courseId));
    const submitted = due.filter(t => t.status === 'submitted').length;
    const count = el('div', 'cal-due-count' + (due.length && submitted === due.length ? ' all-in' : ''));
    const when = days.includes(today()) ? 'this week' : tw ? `in ${weekName(tw.week)} week` : 'that week';
    count.append(el('strong', '', String(due.length)),
      el('span', '', ` sheet${due.length === 1 ? '' : 's'} due ${when}` + (submitted ? `, ${submitted} submitted` : '')));
    count.title = due.map(t => `${taskTitle(t)}: ${formatDate(t.due)}${t.time ? ', ' + formatTime(t.time) : ''}` +
      (t.status === 'submitted' ? ' (submitted)' : '')).join('\n') || 'No sheets due';
    // Edit and the two-week block are in the ⋯ menu; while editing, Done shows beside it
    const done = el('button', 'cal-edit', 'Done');
    done.type = 'button';
    done.setAttribute('aria-pressed', 'true');
    done.title = 'Stop editing';
    done.addEventListener('click', () => {
      editMode = false;
      renderCalendar();
    });
    const more = el('button', 'cal-more', '⋯');
    more.type = 'button';
    more.setAttribute('aria-label', 'More');
    more.setAttribute('aria-haspopup', 'menu');
    more.title = 'Edit, and the two-week block';
    more.addEventListener('click', () => openMenuBelow(more, [
      {
        label: editMode ? 'Stop editing' : 'Edit by dragging',
        run: () => {
          editMode = !editMode;
          renderCalendar();
        },
      },
      { label: `${TERM_NAMES[blockTerm]} two-week block…`, run: () => openBlock(blockTerm) },
    ]));
    bar.append(prev, title, next, todayBtn, count, ...(editMode ? [done] : []), more, add);
    calendarView.append(bar);
    // The courses of the week's term (or all of them, if it has none)
    let paletteBox = null;
    if (editMode) {
      const inTerm = courses.filter(c => courseTerm(c) === blockTerm);
      const list = (inTerm.length ? inTerm : [...courses]).sort((a, b) => a.name.localeCompare(b.name));
      paletteBox = palette(list, (courseId, type) =>
        openEvent(null, { date: shown.includes(today()) ? today() : shown[0], start: '10:00', courseId, type }));
      if (!list.length) paletteBox.append(el('p', 'muted', 'Add your courses first (Courses, in the menu).'));
      if (phone.matches) calendarView.append(paletteBox);
    }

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
    if (editMode) {
      from = Math.min(from, 7);
      to = Math.max(to, 21);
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
    const deadlines = tasks.filter(t => shown.includes(t.due) && inFilter(t.courseId));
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
    const clock = new Date();
    scrollBox.append(timeGrid({
      from, to, edit: editMode,
      cols: shown.map(iso => ({ key: iso, today: iso === today(), now: iso === today() ? clock.getHours() * 60 + clock.getMinutes() : null })),
      items: groupEvents(events.filter(x => shown.includes(x.event.date))).map(group => {
        const { event } = group[0];
        const start = groupStart(group);
        const end = groupEnd(group);
        const names = group.map(x => x.course.name).join(' + ');
        const place = group.find(x => x.event.place)?.event.place;
        const sheets = group.flatMap(x => (x.event.sheets || []).map(id => tasks.find(t => t.id === id)).filter(Boolean)
          .map(task => (group.length > 1 ? `${task.sheet} (${x.course.name})` : task.sheet)));
        return {
          id: event.id, col: event.date, start, end, type: event.type, cancelled: event.cancelled,
          lines: [
            ['span', 'cal-event-time', `${start}–${end}`],
            ['strong', '', names],
            ['span', '', [TYPES[event.type], place].filter(Boolean).join(' · ')],
            ...(sheets.length ? [['span', 'cal-event-sheets', `Sheet${sheets.length === 1 ? '' : 's'} ${sheets.join(', ')}`]] : []),
          ],
          title: `${TYPES[event.type]}${group.length > 1 ? ' together' : ''}: ${names}${event.cancelled ? ' (cancelled)' : ''}, ${start}–${end}` +
            (place ? `, ${place}` : ''),
          label: `${TYPES[event.type]} · ${names}`,
        };
      }),
      onEmpty: (iso, hour) => openEvent(null, { date: iso, start: hhmm(hour * 60) }),
      onOpen: id => openEvent(id),
      onDrop: dropEvent,
      onEdge: phone.matches ? shiftPhoneDay : null,
    }));
    // The days and due row scroll with the hours (so the scrollbar is beside them all and they
    // line up), staying at the top
    const top = el('div', 'cal-top');
    top.append(head, ...(dueRow ? [dueRow] : []));
    scrollBox.prepend(top);
    grid.append(scrollBox);
    // In Edit, the courses to drag from: beside the calendar, or above the days on a phone
    if (paletteBox && !phone.matches) {
      const layout = el('div', 'cal-edit-layout');
      layout.append(paletteBox, grid);
      calendarView.append(layout);
    } else {
      calendarView.append(grid);
    }
    if (!events.length) {
      calendarView.append(el('p', 'cal-empty muted', editMode
        ? 'Nothing this week. Drag a lecture, tutorial or class onto a day, or set up the two-week block to fill the term.'
        : 'Nothing this week. Click a time to add a lecture, tutorial or class, or set up the two-week block to fill the term.'));
    }
    // Starts at 9:00 the first time, then stays where it was scrolled to
    scrollBox.scrollTop = scroll ?? Math.max(0, (9 - from) * HOUR_PX - 8);

    // Swiping on a phone moves a day
    let touchX = null;
    scrollBox.addEventListener('touchstart', e => (touchX = e.touches[0].clientX), { passive: true });
    scrollBox.addEventListener('touchend', e => {
      if (touchX === null || !phone.matches || drag || Date.now() - lastDragEnd < 400) return;
      const dx = e.changedTouches[0].clientX - touchX;
      touchX = null;
      if (Math.abs(dx) < 60) return;
      shiftPhoneDay(dx < 0 ? 1 : -1);
    }, { passive: true });
  }
  // On a phone: the next or previous day, into the next or previous week
  function shiftPhoneDay(dir) {
    phoneDay += dir;
    if (phoneDay > 6) {
      phoneDay = 0;
      weekStart = addDays(weekStart, 7);
    } else if (phoneDay < 0) {
      phoneDay = 6;
      weekStart = addDays(weekStart, -7);
    }
    renderCalendar();
  }
  // After a drop: a tutorial now overlapping one with the same tutor joins it, all at the times dropped at
  function lineUp(id, date, start, end) {
    for (const x of groupOf(id)) {
      if (x.event.date === date && x.event.start === start && x.event.end === end) continue;
      Object.assign(x.event, { date, start, end });
      if (x.event.block) x.event.edited = true;
    }
  }
  // Something dropped on the calendar in Edit: a new event, or one moved or made longer or shorter
  function dropEvent(d) {
    if (d.kind === 'new') {
      const course = courses.find(c => c.id === d.courseId);
      if (!course) return;
      const event = { id: 'e' + nextId(), type: d.type, date: d.col, start: d.start, end: d.end };
      (course.events ||= []).push(event);
      lastCourseId = course.id;
      lineUp(event.id, d.col, d.start, d.end);
      save();
      render();
      showMessage(`Added a ${TYPES[d.type].toLowerCase()} for ${course.name}, ${formatDate(d.col)} ${d.start}–${d.end}. ` +
        `Click it to add a place${d.type === 'lecture' ? '' : ' or sheets'}.`, false, {
        label: 'Undo',
        fn: () => {
          const now = courses.find(c => c.id === course.id);
          if (!now) return;
          now.events = (now.events || []).filter(x => x.id !== event.id);
          if (!now.events.length) delete now.events;
          save();
          render();
        },
      });
      return;
    }
    const group = groupOf(d.id);
    if (!group.length) return;
    const { event } = group[0];
    const date = d.kind === 'move' ? d.col : event.date;
    if (group.every(x => x.event.date === date && x.event.start === d.start && x.event.end === d.end)) return;
    const before = group.map(x => [x.event.id, { date: x.event.date, start: x.event.start, end: x.event.end, edited: x.event.edited }]);
    for (const x of group) {
      Object.assign(x.event, { date, start: d.start, end: d.end });
      if (x.event.block) x.event.edited = true; // Kept as it is when the block is copied again
    }
    lineUp(group[0].event.id, date, d.start, d.end);
    save();
    render();
    showMessage(d.kind === 'move'
      ? `Moved the ${TYPES[event.type].toLowerCase()} to ${formatDate(date)}, ${d.start}–${d.end}.`
      : `The ${TYPES[event.type].toLowerCase()} is now ${d.start}–${d.end}.`, false, {
      label: 'Undo',
      fn: () => {
        for (const [id, was] of before) {
          const now = findEvent(id)?.event;
          if (!now) continue;
          Object.assign(now, was);
          if (!was.edited) delete now.edited;
        }
        save();
        render();
      },
    });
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
  let sharing = null; // For a shared tutorial: its events' ids, changed together
  let eventType = 'lecture';
  let lastCourseId = '';

  function courseLabel(course) {
    return courseTerm(course) === settings.term ? course.name : `${course.name} (${TERM_NAMES[courseTerm(course)]})`;
  }
  function fillCourses(selectedId) {
    eventCourse.innerHTML = '';
    eventCourse.disabled = false;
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
    // Always there, so the dialog stays the same size when the type changes
    field.hidden = false;
    if (eventType === 'lecture') {
      eventSheets.append(el('p', 'muted', `Lectures aren't linked to sheets: every ${LECTURES_PER_SHEET} lectures of a course cover its next sheet.`));
      return;
    }
    if (!course) {
      eventSheets.append(el('p', 'muted', 'Pick a course to see its sheets.'));
      return;
    }
    // Shared: one sheet for each course
    if (sharing) {
      for (const { course: c, event } of sharing.map(findEvent).filter(Boolean)) {
        const label = el('label', 'event-sheet-pick');
        const pick = el('select');
        pick.dataset.course = c.id;
        pick.append(new Option('No sheet', ''));
        for (const task of courseOrder(c)) pick.append(new Option(`Sheet ${task.sheet}, due ${formatDate(task.due)}`, task.id));
        pick.value = String(event.sheets?.[0] ?? '');
        label.append(el('span', '', c.name), pick);
        eventSheets.append(label);
      }
      return;
    }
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
    const group = found ? groupOf(id) : [];
    sharing = group.length > 1 ? group.map(x => x.event.id) : null;
    const event = found?.event || {
      type: fresh.type || eventType,
      date: fresh.date,
      start: fresh.start,
      end: `${String(Math.min(23, Number(fresh.start.slice(0, 2)) + 1)).padStart(2, '0')}:${fresh.start.slice(3)}`,
    };
    document.getElementById('event-title').textContent = !found ? 'Add to the calendar'
      : sharing ? `${TYPES[event.type]} together` : TYPES[event.type];
    fillCourses(found?.course.id || fresh?.courseId || lastCourseId);
    if (sharing) {
      // The courses sharing it, not to change here
      eventCourse.innerHTML = '';
      eventCourse.append(new Option(group.map(x => x.course.name).join(' + '), found.course.id));
      eventCourse.disabled = true;
    }
    eventDate.value = event.date;
    eventStart.value = lastStart = group.length > 1 ? groupStart(group) : event.start;
    eventEnd.value = group.length > 1 ? groupEnd(group) : event.end;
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
    sharing = null;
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
    const place = eventPlace.value.trim();
    if (sharing) {
      for (const { course: c, event } of sharing.map(findEvent).filter(Boolean)) {
        Object.assign(event, { type: eventType, date: eventDate.value, start: eventStart.value, end: eventEnd.value });
        if (place) event.place = place;
        else delete event.place;
        const pick = eventType === 'lecture' ? '' : eventSheets.querySelector(`select[data-course="${c.id}"]`)?.value;
        if (pick) event.sheets = [Number(pick)];
        else delete event.sheets;
        if (eventCancelled.checked) event.cancelled = true;
        else delete event.cancelled;
        if (event.block) event.edited = true;
      }
      save();
      render();
      closeEvent();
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
  // Deletes an event (all of a shared tutorial), with Undo
  function deleteEvent(id) {
    const members = groupOf(id);
    if (!members.length) return;
    for (const { course, event } of members) {
      course.events = course.events.filter(x => x.id !== event.id);
      // Copying the block again doesn't bring it back
      if (event.slot) (course.blockSkips ||= []).push(event.slot);
    }
    save();
    render();
    showMessage(`Deleted the ${TYPES[members[0].event.type].toLowerCase()}.`, false, {
      label: 'Undo',
      fn: () => {
        for (const { course, event } of members) {
          const now = courses.find(c => c.id === course.id);
          if (!now) continue;
          (now.events ||= []).push(event);
          if (event.slot) now.blockSkips = (now.blockSkips || []).filter(s => s !== event.slot);
        }
        save();
        render();
      },
    });
  }
  document.getElementById('event-delete').addEventListener('click', () => {
    const id = editing;
    closeEvent();
    if (id) deleteEvent(id);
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
    blockWeek = 0;
    blockSelected = null;
    blockUndo = null;
    document.getElementById('block-title').textContent = `Two-week block · ${TERM_NAMES[term]}`;
    blockProblem.hidden = true;
    renderBlock();
    blockModal.hidden = false;
  }
  let blockWeek = 0; // The week shown: 0 (1st week) or 1 (2nd week)
  let blockDay = 1; // On a phone, the day shown: 0 Sunday … 6 Saturday
  let blockSelected = null; // The entry clicked, whose details show under the grid
  function renderBlock() {
    const scrolled = blockWeeks.querySelector('.cal-scroll')?.scrollTop;
    blockWeeks.innerHTML = '';
    const list = blockCourses();
    const start = settings.termStarts[blockTerm];
    document.getElementById('block-copy').disabled = !list.length;
    if (!list.length) {
      blockWeeks.append(el('p', 'muted', `Add your ${TERM_NAMES[blockTerm]} term courses first (Courses, in the menu).`));
      return;
    }
    const entries = list.flatMap(course => (course.block || []).map(entry => ({ course, entry })));
    if (!entries.some(x => x.entry.id === blockSelected)) blockSelected = null;

    // 1st week / 2nd week
    const tabs = el('div', 'block-tabs');
    tabs.setAttribute('role', 'tablist');
    for (const week of [0, 1]) {
      const tab = el('button', 'block-tab');
      tab.type = 'button';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(week === blockWeek));
      tab.append(el('strong', '', `${week ? '2nd' : '1st'} week`));
      if (start) tab.append(el('span', 'muted', `from ${formatDate(addDays(start, week * 7))}`));
      const n = entries.filter(x => Math.floor(x.entry.day / 7) === week).length;
      tab.append(el('span', 'block-tab-count', String(n)));
      tab.addEventListener('click', () => {
        blockWeek = week;
        renderBlock();
      });
      tabs.append(tab);
    }
    blockWeeks.append(tabs);

    // Clicking a course's type, instead of dragging it, adds it at 10:00 on Monday (or the day shown)
    const paletteBox = palette(list, (courseId, type) =>
      addBlockEntry(courseId, type, blockWeek * 7 + (phone.matches ? blockDay : 1), '10:00', '11:00'));
    if (phone.matches) {
      blockWeeks.append(paletteBox);
      const strip = el('div', 'cal-daytabs');
      for (let i = 0; i < 7; i++) {
        const day = blockWeek * 7 + i;
        const b = el('button', 'cal-daytab');
        b.type = 'button';
        b.setAttribute('aria-pressed', String(i === blockDay));
        if (start) b.append(el('span', '', DAY_NAMES[i].slice(0, 1)), el('strong', '', String(Number(addDays(start, day).slice(8)))));
        else b.append(el('strong', '', DAY_NAMES[i].slice(0, 3)));
        if (entries.some(x => x.entry.day === day)) b.classList.add('has-events');
        b.addEventListener('click', () => {
          blockDay = i;
          renderBlock();
        });
        strip.append(b);
      }
      blockWeeks.append(strip);
    }

    // The week, Sunday to Saturday as Oxford weeks go
    const shown = phone.matches ? [blockWeek * 7 + blockDay] : Array.from({ length: 7 }, (_, i) => blockWeek * 7 + i);
    let from = 7;
    let to = 21;
    for (const { entry } of entries) {
      from = Math.min(from, Math.floor(minutes(entry.start) / 60));
      to = Math.max(to, Math.ceil(minutes(entry.end) / 60));
    }
    const grid = el('div', 'cal-grid');
    grid.style.setProperty('--days', shown.length);
    const head = el('div', 'cal-head');
    head.append(el('div', 'cal-corner'));
    for (const day of shown) {
      const h = el('div', 'cal-dayhead');
      h.append(el('span', '', DAY_NAMES[day % 7].slice(0, 3)));
      if (start) h.append(el('strong', '', String(Number(addDays(start, day).slice(8)))));
      head.append(h);
    }
    const scrollBox = el('div', 'cal-scroll');
    scrollBox.append(timeGrid({
      from, to, edit: true,
      cols: shown.map(day => ({ key: `b${day}` })),
      items: blockGroups(entries.filter(x => shown.includes(x.entry.day))).map(group => {
        const entry = group[0].event;
        const start = groupStart(group);
        const end = groupEnd(group);
        const names = group.map(x => x.course.name).join(' + ');
        const place = group.find(x => x.event.place)?.event.place;
        return {
          id: entry.id, col: `b${entry.day}`, start, end, type: entry.type,
          selected: group.some(x => x.event.id === blockSelected),
          lines: [
            ['span', 'cal-event-time', `${start}–${end}`],
            ['strong', '', names],
            ['span', '', [TYPES[entry.type], place].filter(Boolean).join(' · ')],
          ],
          title: `${TYPES[entry.type]}${group.length > 1 ? ' together' : ''}: ${names}, ${DAY_NAMES[entry.day % 7]} ${start}–${end}` + (place ? `, ${place}` : ''),
          label: `${TYPES[entry.type]} · ${names}`,
        };
      }),
      onOpen: id => {
        blockSelected = id;
        blockUndo = null;
        renderBlock();
      },
      onDrop: d => {
        const day = Number(d.col.slice(1));
        if (d.kind === 'new') {
          addBlockEntry(d.courseId, d.type, day, d.start, d.end);
          return;
        }
        // A shared tutorial moves as one, and one dropped onto a tutorial with the same tutor joins it
        const all = blockCourses().flatMap(course => (course.block || []).map(entry => ({ course, entry })));
        const group = blockGroups(all).find(g => g.some(x => x.event.id === d.id));
        if (!group) return;
        const to = { day: d.kind === 'move' ? day : group[0].event.day, start: d.start, end: d.end };
        for (const x of group) Object.assign(x.event, to);
        const joined = blockGroups(all).find(g => g.some(x => x.event.id === d.id));
        for (const x of joined) Object.assign(x.event, to);
        blockSelected = d.id;
        save();
        renderBlock();
      },
      onEdge: phone.matches ? dir => {
        const day = clamp(blockWeek * 7 + blockDay + dir, 0, 13);
        blockWeek = Math.floor(day / 7);
        blockDay = day % 7;
        renderBlock();
      } : null,
    }));
    const top = el('div', 'cal-top');
    top.append(head);
    scrollBox.prepend(top);
    grid.append(scrollBox);
    if (phone.matches) {
      blockWeeks.append(grid);
    } else {
      const layout = el('div', 'cal-edit-layout');
      layout.append(paletteBox, grid);
      blockWeeks.append(layout);
    }
    scrollBox.scrollTop = scrolled ?? Math.max(0, (9 - from) * HOUR_PX - 8);

    // The one clicked: its course, type, times and place, to change
    const detail = el('div', 'block-detail');
    const picked = blockGroups(entries).find(g => g.some(x => x.event.id === blockSelected));
    if (picked) {
      for (const x of picked) detail.append(blockRow(x.course, x.event));
    } else if (blockUndo) {
      // The last one deleted, to bring back (messages are hidden behind this window)
      const note = el('p', 'muted block-hint block-undo', blockUndo.text + ' ');
      const undo = el('button', 'link-btn', 'Undo');
      undo.type = 'button';
      undo.addEventListener('click', () => {
        blockUndo.fn();
        blockUndo = null;
        save();
        renderBlock();
      });
      note.append(undo);
      detail.append(note);
    } else {
      detail.append(el('p', 'muted block-hint', phone.matches
        ? 'Press and hold a lecture, tutorial or class, then drag it onto the day; hold it at the side of the screen to go to the next day. Drag one in the day to move it, or its bottom edge to change how long it is. Tap one to set its place or exact times.'
        : 'Drag a lecture, tutorial or class onto a day. Drag one to move it, or its bottom edge to change how long it is. Click one to set its place or exact times.'));
    }
    blockWeeks.append(detail);
  }
  // Deletes a block entry (all of a shared tutorial); Undo shows under the grid
  let blockUndo = null;
  function deleteBlockEntry(id) {
    const all = blockCourses().flatMap(course => (course.block || []).map(entry => ({ course, entry })));
    const group = blockGroups(all).find(g => g.some(x => x.event.id === id));
    if (!group) return;
    for (const { course, event } of group) {
      course.block = course.block.filter(x => x.id !== event.id);
      if (!course.block.length) delete course.block;
    }
    blockSelected = null;
    blockUndo = {
      text: `Deleted the ${TYPES[group[0].event.type].toLowerCase()} (${group.map(x => x.course.name).join(' + ')}).`,
      fn: () => {
        for (const { course, event } of group) {
          const now = courses.find(c => c.id === course.id);
          if (now) (now.block ||= []).push(event);
        }
        blockSelected = group[0].event.id;
      },
    };
    save();
    renderBlock();
  }
  // Delete (or Backspace) deletes the activity clicked: the one picked in the block, the one open
  // in its window, or a calendar box with the keyboard focus. Not while typing in a field.
  document.addEventListener('keydown', e => {
    if ((e.key !== 'Delete' && e.key !== 'Backspace') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest?.('input, select, textarea, [contenteditable="true"]')) return;
    if (!blockModal.hidden) {
      if (!blockSelected) return;
      e.preventDefault();
      deleteBlockEntry(blockSelected);
    } else if (!eventModal.hidden) {
      if (!editing) return;
      e.preventDefault();
      document.getElementById('event-delete').click();
    } else if (view === 'calendar') {
      const box = e.target.closest?.('#calendar-view .cal-event');
      if (!box) return;
      e.preventDefault();
      deleteEvent(box.dataset.id);
    }
  });
  // The block's entries ({ course, entry }) in groups, as the calendar groups events
  const blockGroups = list => groupEvents(list.map(x => ({ course: x.course, event: x.entry })), x => x.event.day);
  function addBlockEntry(courseId, type, day, start, end) {
    const course = courses.find(c => c.id === courseId);
    if (!course) return;
    const entry = { id: 'b' + nextId(), type, day, start, end };
    (course.block ||= []).push(entry);
    // Onto a tutorial with the same tutor: it joins it, at these times
    const all = blockCourses().flatMap(c => (c.block || []).map(e => ({ course: c, entry: e })));
    for (const x of blockGroups(all).find(g => g.some(y => y.event.id === entry.id))) Object.assign(x.event, { day, start, end });
    blockCourseId = courseId;
    blockSelected = entry.id;
    save();
    renderBlock();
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
      blockSelected = null;
      blockUndo = null;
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

  // After Ctrl+Z: the block redrawn, and an event's window closed (it may be gone)
  function refresh() {
    if (!blockModal.hidden) renderBlock();
    if (!eventModal.hidden) closeEvent();
  }
  window.Calendar = { chips, render: renderCalendar, cleanCourse, refresh };
  setView(view);
  render();
})();
