const STATUSES = [
  { id: 'mostly', label: 'Mostly complete' },
  { id: 'complete', label: 'Complete' },
  { id: 'submitted', label: 'Submitted' },
];

const form = document.getElementById('add-form');
const sheetInput = document.getElementById('task-sheet');
const dueInput = document.getElementById('task-due');
const timeInput = document.getElementById('task-time');
const courseSelect = document.getElementById('task-course');
// Only submitted tasks move to their own section; completed ones stay in the list (shown green)
// Pinned tasks (task.pinned) sit at the top whatever their status; the section shows only when
// there are some
const SECTIONS = ['pinned', 'incomplete', 'submitted'];
const NEW_COURSE = '__new';

function sectionOf(task) {
  if (task.pinned) return 'pinned';
  return task.status === 'submitted' ? 'submitted' : 'incomplete';
}

let tasks = load('tasks');
let courses = load('courses');

// Settings. Kept on this device, and in the account when signed in to sync (see sync.js)
const SETTINGS_STORAGE = 'settings';
// theme: 'device' (light or dark, as the device is set), 'light', 'dark' or 'classic'
// sheets, the colours the PDFs in darkFiles open in: 'light' (as they are), 'dark',
// 'device' (dark when the device is in dark mode) or 'custom' (sheetBg and sheetText)
// reminder, how long before a deadline to notify: 'custom' uses reminderAmount and reminderUnit
// claude: whether the Ask Claude buttons are shown
// term: the term whose courses and sheets are shown (see courseTerm)
const SETTING_CHOICES = {
  theme: ['device', 'light', 'dark', 'classic'],
  sheets: ['light', 'dark', 'device', 'custom'],
  reminder: ['off', '1h', '3h', '1d', 'custom'],
  claude: ['show', 'hide'],
  calendar: ['show', 'hide'], // The Calendar tab (calendar.js)
  autoCount: ['off', 'on'], // Claude Haiku counting sheets' questions by itself (autoCountQuestions)
  term: ['michaelmas', 'hilary', 'trinity'],
};
const TERM_NAMES = { michaelmas: 'Michaelmas', hilary: 'Hilary', trinity: 'Trinity' };
const isTerm = term => SETTING_CHOICES.term.includes(term);
// Each course belongs to a term (courses from before terms are in Michaelmas), and its tasks go
// with it. A task left with no course keeps the term its course was in.
const courseTerm = course => (isTerm(course?.term) ? course.term : 'michaelmas');
const taskTerm = task => courseTerm(courses.find(c => c.id === task.courseId) || task);
const inTerm = task => taskTerm(task) === settings.term;
const termCourses = () => courses.filter(c => courseTerm(c) === settings.term)
  .sort((a, b) => a.name.localeCompare(b.name));
// The files that can be recoloured: lecture notes, and each of PDF_KINDS
const DARK_FILES = ['notes', 'problem', 'work', 'marked'];
const REMINDER_UNITS = { minutes: 60e3, hours: 3600e3, days: 86400e3 };
const isReminderAmount = n => Number.isInteger(n) && n >= 1 && n <= 999;
const NAME_SETTINGS = ['firstName', 'lastName', 'firstInitial', 'lastInitial'];
// Fills in anything missing or unknown, and carries over settings from older versions
function settingsFrom(saved) {
  const s = saved && typeof saved === 'object' ? { ...saved } : {};
  if (s.sheets === undefined) {
    // 1.10.3 called it darkSheets (off, on, device); 1.10.0–1.10.2 called it darkPdfs, and
    // saved "match device" without it being picked, so only a deliberate "on" carries over
    s.sheets = { on: 'dark', device: 'device' }[s.darkSheets] || (s.darkPdfs === 'on' ? 'dark' : 'light');
  }
  delete s.darkSheets;
  delete s.darkPdfs;
  for (const [name, choices] of Object.entries(SETTING_CHOICES)) {
    if (!choices.includes(s[name])) s[name] = choices[0];
  }
  s.darkFiles = Array.isArray(s.darkFiles) ? DARK_FILES.filter(f => s.darkFiles.includes(f)) : ['notes', 'problem'];
  if (!isReminderAmount(s.reminderAmount) || !Object.hasOwn(REMINDER_UNITS, s.reminderUnit)) {
    s.reminderAmount = 12;
    s.reminderUnit = 'hours';
  }
  if (typeof s.reminderSince !== 'number') s.reminderSince = 0; // When the time was picked
  for (const name of NAME_SETTINGS) {
    if (typeof s[name] !== 'string') s[name] = '';
  }
  // The email template, kept only where it differs from the built-in one
  for (const name of ['emailSubject', 'emailBody']) {
    if (typeof s[name] !== 'string' || !s[name].trim()) delete s[name];
  }
  // The Sunday of 1st week in each term ({ michaelmas: '2026-10-11', … }), and the 0th week the
  // term shown was last changed for by date (see switchTermByDate)
  const starts = s.termStarts && typeof s.termStarts === 'object' ? s.termStarts : {};
  s.termStarts = Object.fromEntries(SETTING_CHOICES.term
    .filter(t => typeof starts[t] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(starts[t])).map(t => [t, starts[t]]));
  if (typeof s.termAuto !== 'string') s.termAuto = '';
  if (typeof s.changedAt !== 'number') s.changedAt = 0; // When last changed, so the newest wins in sync
  return s;
}
// PDF colours can be kept to this device (Settings), so each device can have its own. Then
// localColours is { own, synced }: this device's colours, and the account's, which this device
// sends on unchanged when it syncs, so its own never reach the other devices.
const PDF_COLOUR_KEYS = ['sheets', 'sheetBg', 'sheetText', 'darkFiles'];
const LOCAL_COLOURS_STORAGE = 'pdfColoursHere';
const pickColours = s => Object.fromEntries(PDF_COLOUR_KEYS.filter(k => s[k] !== undefined).map(k => [k, structuredClone(s[k])]));
// Copies colours over, including taking away ones `from` doesn't have (e.g. no custom colours)
function putColours(to, from) {
  for (const k of PDF_COLOUR_KEYS) {
    if (from[k] === undefined) delete to[k];
    else to[k] = structuredClone(from[k]);
  }
  return to;
}
let localColours = null;
try {
  localColours = JSON.parse(localStorage.getItem(LOCAL_COLOURS_STORAGE));
} catch {}
const storeLocalColours = () => {
  try {
    if (localColours) localStorage.setItem(LOCAL_COLOURS_STORAGE, JSON.stringify(localColours));
    else localStorage.removeItem(LOCAL_COLOURS_STORAGE);
  } catch {}
};
// The settings as sent to the account (sync.js)
const settingsForSync = () => (localColours ? putColours({ ...settings }, localColours.synced) : { ...settings });

let settings = {};
try {
  settings = JSON.parse(localStorage.getItem(SETTINGS_STORAGE));
} catch {}
settings = settingsFrom(settings);
if (localColours) putColours(settings, localColours.own);
// The colours recoloured PDFs open in (Settings)
const hexToRgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
const DEFAULT_SHEET_COLOURS = { bg: '#191919', text: '#e6e6e6' };
const isHex = v => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const sheetColours = () => ({
  bg: isHex(settings.sheetBg) ? settings.sheetBg.toLowerCase() : DEFAULT_SHEET_COLOURS.bg,
  text: isHex(settings.sheetText) ? settings.sheetText.toLowerCase() : DEFAULT_SHEET_COLOURS.text,
});
// A colour on the page after recolouring (see darkPdf): text + (background − text)·c
function recolour(rgb, { bg, text }) {
  const B = hexToRgb(bg);
  const T = hexToRgb(text);
  return rgb.map((c, i) => T[i] + (B[i] - T[i]) * c);
}
const rgbToHex = rgb => '#' + rgb.map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');

// Why two colours can't be used, or null if they can. Graphs need every channel: if the
// background and text are close in, say, blue, then everything that differs only in blue
// (a blue line and the black text) comes out nearly the same colour.
const MIN_CHANNEL_GAP = 96 / 255;
function sheetColourProblem({ bg, text }) {
  const B = hexToRgb(bg);
  const T = hexToRgb(text);
  const luminance = rgb => {
    const [r, g, b] = rgb.map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [hi, lo] = [luminance(B), luminance(T)].sort((a, b) => b - a);
  if ((hi + 0.05) / (lo + 0.05) < 4.5) return 'The text would be hard to read on that background. Pick colours with more contrast.';
  const names = ['red', 'green', 'blue'];
  const close = names.filter((_, i) => Math.abs(B[i] - T[i]) < MIN_CHANNEL_GAP);
  if (close.length) {
    return `With these colours, ${close.join(' and ')} graphs in your notes would look almost the same as the text. ` +
      `Pick a background and text that differ more in ${close.length > 1 ? 'those colours' : 'that colour'}.`;
  }
  return null;
}

const deviceDark = matchMedia('(prefers-color-scheme: dark)');
// The colours a kind of file (one of DARK_FILES) opens in right now, or null to open it as it is
function sheetColoursNow(file) {
  if (!settings.darkFiles.includes(file)) return null;
  if (settings.sheets === 'custom') return sheetColours();
  if (settings.sheets === 'dark' || (settings.sheets === 'device' && deviceDark.matches)) return DEFAULT_SHEET_COLOURS;
  return null;
}

// The colours of the page (the first setting happens in index.html, before anything is drawn)
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
function applyTheme() {
  const theme = settings.theme === 'device' ? (deviceDark.matches ? 'dark' : 'light') : settings.theme;
  const root = document.documentElement;
  const set = () => {
    root.dataset.theme = theme;
    // The phone's status bar and the installed app's title bar match the page
    document.querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', { light: '#faf9f5', dark: '#191919', classic: '#1e1e2e' }[theme]);
    // Android app: dark status bar icons on the light theme, light ones otherwise, and the colour
    // behind them (BackdropPlugin.java, which setStyle then paints, so it must come first)
    window.Capacitor?.Plugins?.Backdrop?.setTheme({ theme }).catch(() => {});
    window.Capacitor?.Plugins?.SystemBars?.setStyle({ style: theme === 'light' ? 'LIGHT' : 'DARK' }).catch(() => {});
    window.titleBarColours?.();
  };
  // A change of theme crossfades the whole page at once (fading each colour separately made
  // parts of the page flicker out of step). Browsers without view transitions switch at once.
  if (root.dataset.theme && root.dataset.theme !== theme && document.startViewTransition && !reduceMotion.matches) {
    document.startViewTransition(set);
  } else {
    set();
  }
}
// Hides or shows the Ask Claude buttons (style.css)
const applyClaude = () => (document.documentElement.dataset.claude = settings.claude);
applyTheme();
applyClaude();
deviceDark.addEventListener('change', applyTheme);

const settingsModal = document.getElementById('settings-modal');
const settingGroups = [...settingsModal.querySelectorAll('.segmented')];
const storeSettings = () => {
  try {
    localStorage.setItem(SETTINGS_STORAGE, JSON.stringify(settings));
  } catch {}
};
// After a change here: kept on this device and sent to the account (sync.js)
function saveSettings() {
  settings.changedAt = Date.now();
  if (localColours) {
    localColours.own = pickColours(settings);
    storeLocalColours();
  }
  storeSettings();
  if (typeof pushSettings === 'function') pushSettings();
}
// Settings changed on another device
function useSettings(remote) {
  const before = settings;
  settings = settingsFrom(remote);
  // Kept to this device: the account's colours are noted, and this device's stay
  if (localColours) {
    localColours.synced = pickColours(settings);
    putColours(settings, localColours.own);
    storeLocalColours();
  }
  storeSettings();
  applyTheme();
  applyClaude();
  if (settings.term !== before.term) {
    selected.clear();
    showTerm(true);
  }
  // The name is part of submissions' file names, and the term dates give the weeks
  if (settings.term !== before.term || settings.calendar !== before.calendar || NAME_SETTINGS.some(name => settings[name] !== before[name]) ||
    JSON.stringify(settings.termStarts) !== JSON.stringify(before.termStarts)) render();
  else updateReminders();
  resizeSmoothly(() => showSettings(true));
}

// Option bars: a highlight sits behind the picked option and slides to a newly picked one
for (const group of settingGroups) {
  group.prepend(Object.assign(document.createElement('span'), { className: 'segmented-pill', hidden: true }));
  // Keeps room for the bold text of the picked option, so the bar never changes width
  for (const b of group.querySelectorAll('button')) b.dataset.label = b.textContent;
  // Puts it back in place when the bar first shows or its size changes (e.g. a narrower screen)
  new ResizeObserver(() => movePill(group, false)).observe(group);
}
function movePill(group, slide) {
  const pill = group.querySelector('.segmented-pill');
  const b = group.querySelector('[aria-checked="true"]');
  pill.hidden = !b || !group.offsetWidth;
  if (pill.hidden) return;
  pill.classList.toggle('still', !slide);
  Object.assign(pill.style, {
    left: b.offsetLeft + 'px',
    top: b.offsetTop + 'px',
    width: b.offsetWidth + 'px',
    height: b.offsetHeight + 'px',
  });
}

// Runs change(), then grows or shrinks the dialog to its new size smoothly instead of jumping,
// fading in anything that appeared
const settingsBox = settingsModal.querySelector('.modal-box');
function resizeSmoothly(change) {
  const shown = () => [...settingsBox.querySelectorAll('[hidden]')];
  const hiddenBefore = new Set(shown());
  const before = settingsBox.offsetHeight;
  change();
  if (reduceMotion.matches || settingsModal.hidden) return;
  const after = settingsBox.offsetHeight;
  if (before !== after) {
    settingsBox.animate([{ height: before + 'px' }, { height: after + 'px' }], { duration: 240, easing: 'ease' });
  }
  for (const el of hiddenBefore) {
    if (!el.hidden) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: 'ease' });
  }
}

const darkFiles = settingsModal.querySelector('.dark-files');
// "Only on this device": ticked, the colours picked here stay here. Unticked again, this device
// goes back to the colours the other devices use.
const coloursHere = document.getElementById('pdf-colours-here');
coloursHere.addEventListener('change', () => {
  if (coloursHere.checked) {
    localColours = { own: pickColours(settings), synced: pickColours(settings) };
  } else if (localColours) {
    putColours(settings, localColours.synced);
    localColours = null;
    storeSettings();
  }
  storeLocalColours();
  resizeSmoothly(() => showSettings(true));
});
function showSettings(slide = false) {
  for (const group of settingGroups) {
    for (const b of group.querySelectorAll('button')) {
      b.setAttribute('aria-checked', String(b.dataset.value === settings[group.dataset.setting]));
    }
  }
  coloursHere.checked = !!localColours;
  darkFiles.hidden = settings.sheets === 'light';
  for (const box of darkFiles.querySelectorAll('input')) box.checked = settings.darkFiles.includes(box.value);
  // The colour pickers are for Custom; the preview shows any choice that changes the colours
  settingsModal.querySelector('.sheet-colours').hidden = settings.sheets !== 'custom';
  const colours = settings.sheets === 'light' ? null : settings.sheets === 'custom' ? sheetColours() : DEFAULT_SHEET_COLOURS;
  settingsModal.querySelector('.sheet-preview').hidden = !colours;
  if (colours) showSheetColours(colours);
  else sheetProblem.hidden = true;
  showName();
  showTermDates();
  showEmailTemplate();
  showReminderSetting();
  for (const group of settingGroups) movePill(group, slide);
}
for (const group of settingGroups) {
  group.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const name = group.dataset.setting;
    settings[name] = b.dataset.value;
    if (name === 'reminder') settings.reminderSince = Date.now();
    saveSettings();
    resizeSmoothly(() => showSettings(true));
    applyTheme();
    applyClaude();
    if (name === 'calendar') render();
    if (name === 'autoCount') autoCountQuestions();
    if (name === 'reminder') {
      updateReminders();
      if (settings.reminder !== 'off') allowReminders();
    }
  });
}
darkFiles.addEventListener('change', () => {
  settings.darkFiles = [...darkFiles.querySelectorAll('input:checked')].map(box => box.value);
  saveSettings();
});

// Term, beside the course filter: only that term's courses and sheets are shown. Kept with the settings.
const termChoices = document.getElementById('term-choices');
termChoices.prepend(Object.assign(document.createElement('span'), { className: 'segmented-pill', hidden: true }));
for (const b of termChoices.querySelectorAll('button')) b.dataset.label = b.textContent;
new ResizeObserver(() => movePill(termChoices, false)).observe(termChoices);
function showTerm(slide) {
  for (const b of termChoices.querySelectorAll('button')) {
    b.setAttribute('aria-checked', String(b.dataset.value === settings.term));
  }
  movePill(termChoices, slide);
  document.getElementById('courses-term').textContent = `· ${TERM_NAMES[settings.term]}`;
  document.getElementById('new-course-term').textContent = `to ${TERM_NAMES[settings.term]} term`;
}
showTerm(false);
function setTerm(term) {
  if (term === settings.term) return;
  settings.term = term;
  saveSettings();
  // Ticked sheets from the old term are out of sight, so they shouldn't stay ticked
  selected.clear();
  showTerm(true);
  render();
}
termChoices.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (b) setTerm(b.dataset.value);
});

// Term dates (Settings). Oxford weeks run Sunday to Saturday, from 1st week.
const addDays = (iso, n) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5);
// The week of its term a sheet is due in (1 for 1st week, 0 for 0th week), or null without the dates
function termWeek(task) {
  const start = settings.termStarts[taskTerm(task)];
  if (!start) return null;
  const week = Math.floor(daysBetween(start, task.due) / 7) + 1;
  return week >= -1 && week <= 12 ? week : null;
}
// The term whose 0th week began most recently, and when that was
function termByDate() {
  let best = null;
  for (const [term, start] of Object.entries(settings.termStarts)) {
    const from = addDays(start, -7);
    if (from <= today() && (!best || from > best.from)) best = { term, from };
  }
  return best;
}
// From 0th week of a term, that term is shown. Only once per term, so picking another one stays.
function switchTermByDate() {
  const now = termByDate();
  if (!now || settings.termAuto === now.from) return;
  settings.termAuto = now.from;
  if (settings.term === now.term) {
    saveSettings();
    return;
  }
  setTerm(now.term);
  showMessage(`It's ${TERM_NAMES[now.term]} term, so its courses and sheets are shown now.`);
}
const termDates = settingsModal.querySelector('.term-dates');
const termDatesProblem = document.getElementById('term-dates-problem');
function showTermDates() {
  for (const input of termDates.querySelectorAll('input')) input.value = settings.termStarts[input.dataset.term] || '';
}
termDates.addEventListener('change', e => {
  const input = e.target;
  const value = input.value;
  if (value && new Date(value).getUTCDay() !== 0) {
    termDatesProblem.textContent = `${formatDate(value)} isn't a Sunday. Oxford weeks start on Sunday: pick the Sunday of 1st week.`;
    resizeSmoothly(() => (termDatesProblem.hidden = false));
    return;
  }
  resizeSmoothly(() => (termDatesProblem.hidden = true));
  if (value) settings.termStarts[input.dataset.term] = value;
  else delete settings.termStarts[input.dataset.term];
  // Dates typed in now don't change the term shown: only the start of the next term does
  settings.termAuto = termByDate()?.from || '';
  saveSettings();
  render();
});
document.addEventListener('visibilitychange', () => document.hidden || switchTermByDate());
// Background and text colours for recoloured PDFs. Colours that would make text hard to
// read, or graphs in the notes blend in, are shown in the preview but not saved.
const sheetBgInput = document.getElementById('sheet-bg');
const sheetTextInput = document.getElementById('sheet-text');
const sheetProblem = document.getElementById('sheet-colours-problem');

// A small page: a heading, lines of text, and a graph in the colours notes usually use
const PREVIEW_GRAPH = [[0.84, 0.15, 0.16], [0.12, 0.47, 0.71], [0.17, 0.63, 0.17], [1, 0.5, 0.05]];
function previewPage(map) {
  const c = rgb => rgbToHex(map(rgb));
  const ink = c([0, 0, 0]);
  const lines = [22, 28, 34].map((y, i) => `<rect x="8" y="${y}" width="${[44, 40, 30][i]}" height="2.4" rx="1" fill="${ink}"/>`).join('');
  const curves = ['M62 52 Q72 18 82 34 T104 22', 'M62 40 Q76 54 90 30 T104 46', 'M62 30 L72 44 L84 26 L104 36', 'M62 48 C74 48 80 20 104 18']
    .map((d, i) => `<path d="${d}" fill="none" stroke="${c(PREVIEW_GRAPH[i])}" stroke-width="2.2" stroke-linecap="round"/>`).join('');
  return `<svg viewBox="0 0 112 64" role="img" aria-hidden="true">
    <rect width="112" height="64" fill="${c([1, 1, 1])}"/>
    <text x="8" y="14" font-family="Georgia, serif" font-size="9" font-weight="600" fill="${ink}">Analysis I</text>
    ${lines}
    <path d="M60 6 V56 H106" fill="none" stroke="${ink}" stroke-width="1"/>
    ${curves}
  </svg>`;
}
function showSheetColours(colours = sheetColours()) {
  sheetBgInput.value = colours.bg;
  sheetTextInput.value = colours.text;
  document.getElementById('sheet-preview-before').innerHTML = previewPage(rgb => rgb);
  document.getElementById('sheet-preview-after').innerHTML = previewPage(rgb => recolour(rgb, colours));
  const problem = sheetColourProblem(colours);
  sheetProblem.textContent = problem ? `${problem} These colours aren't saved.` : '';
  sheetProblem.hidden = !problem;
}
function pickSheetColours() {
  const colours = { bg: sheetBgInput.value.toLowerCase(), text: sheetTextInput.value.toLowerCase() };
  resizeSmoothly(() => showSheetColours(colours)); // The warning may come or go
  if (sheetColourProblem(colours)) return;
  settings.sheetBg = colours.bg;
  settings.sheetText = colours.text;
  saveSettings();
}
sheetBgInput.addEventListener('input', pickSheetColours);
sheetTextInput.addEventListener('input', pickSheetColours);
document.getElementById('sheet-colours-reset').addEventListener('click', () => {
  sheetBgInput.value = DEFAULT_SHEET_COLOURS.bg;
  sheetTextInput.value = DEFAULT_SHEET_COLOURS.text;
  pickSheetColours();
});

// Your name and initials, for the {FirstName}, {LastName}, {FirstInitial} and {LastInitial} tags
// (see fillOwnName)
const nameInputs = {
  firstName: document.getElementById('first-name'),
  lastName: document.getElementById('last-name'),
  firstInitial: document.getElementById('first-initial'),
  lastInitial: document.getElementById('last-initial'),
};
function showName() {
  for (const [name, input] of Object.entries(nameInputs)) {
    if (document.activeElement !== input) input.value = settings[name];
  }
  // Left empty, the first letter of the name is used
  nameInputs.firstInitial.placeholder = firstLetter(settings.firstName) || 'Initial';
  nameInputs.lastInitial.placeholder = firstLetter(settings.lastName) || 'Initial';
}
for (const [name, input] of Object.entries(nameInputs)) {
  input.addEventListener('input', () => {
    settings[name] = input.value.trim();
    saveSettings();
    showName();
    showEmailTemplate();
    render(); // Submissions' file names
  });
}

// The email template for courses without their own (see defaultEmailSubject)
const templateSubject = document.getElementById('default-email-subject');
const templateBody = document.getElementById('default-email-body');
const templateReset = document.getElementById('default-email-reset');
function showEmailTemplate() {
  // A field being typed in is left alone, e.g. when settings arrive from another device
  if (document.activeElement !== templateSubject) templateSubject.value = defaultEmailSubject();
  if (document.activeElement !== templateBody) templateBody.value = defaultEmailBody();
  templateReset.hidden = !settings.emailSubject && !settings.emailBody;
  const { name, tutor, email } = courses[0] || { name: 'Analysis I', tutor: 'Dr Jane Smith', email: 'jane.smith@example.com' };
  const course = { name, tutor };
  const groups = [{ course, sheets: ['3', '4'] }];
  document.getElementById('default-email-tags').textContent = `Tags: ${EMAIL_TAGS}`;
  document.getElementById('default-email-example-label').textContent = `Example for ${name} sheets 3 and 4:`;
  document.getElementById('default-email-example').textContent =
    `To: ${email}
Subject: ${emailSubject(course, groups)}

${emailBody(course, groups)}`;
}
function setEmailTemplate(subject, body) {
  const set = (name, text, builtIn) => {
    if (text && text !== builtIn) settings[name] = text;
    else delete settings[name];
  };
  set('emailSubject', subject.trim(), DEFAULT_EMAIL_SUBJECT);
  set('emailBody', body.trim(), DEFAULT_EMAIL_BODY);
  saveSettings();
  showEmailTemplate();
}
for (const field of [templateSubject, templateBody]) {
  field.addEventListener('input', () => setEmailTemplate(templateSubject.value, templateBody.value));
  field.addEventListener('blur', showEmailTemplate); // Left empty: the built-in text comes back
}
templateReset.addEventListener('click', () => setEmailTemplate('', ''));

// Deadline reminders: the choices here; updateReminders (further down) sets the reminders
const reminderAmount = document.getElementById('reminder-amount');
const reminderUnit = document.getElementById('reminder-unit');
const reminderAllow = document.getElementById('reminder-allow');
function showReminderSetting() {
  const on = settings.reminder !== 'off';
  document.getElementById('reminder-custom').hidden = settings.reminder !== 'custom';
  // A field being typed in is left alone
  if (document.activeElement !== reminderAmount) reminderAmount.value = settings.reminderAmount;
  reminderUnit.value = settings.reminderUnit;
  const note = document.getElementById('reminder-note');
  note.textContent = window.reminders?.note || '';
  note.hidden = !on || !note.textContent;
  showReminderPermission();
}
// Whether this device lets the app notify. The setting syncs, but each device asks for itself.
async function showReminderPermission() {
  const permission = await (window.reminders?.permission() ?? 'unsupported');
  const on = settings.reminder !== 'off';
  const problem = document.getElementById('reminder-problem');
  const text = !on ? '' : {
    denied: "Notifications are blocked for Worksheets on this device. Allow them in the device's or browser's settings.",
    unsupported: "This browser can't show notifications. On an iPhone or iPad, add Worksheets to the Home Screen first.",
  }[permission] || '';
  const ask = on && permission === 'prompt';
  if (problem.textContent === text && problem.hidden === !text && reminderAllow.hidden === !ask) return;
  resizeSmoothly(() => {
    problem.textContent = text;
    problem.hidden = !text;
    reminderAllow.hidden = !ask;
  });
}
async function allowReminders() {
  if (await window.reminders?.permission() === 'prompt') await window.reminders.request();
  showReminderPermission();
  updateReminders(true);
}
reminderAllow.addEventListener('click', allowReminders);
function pickReminderTime() {
  const amount = Number(reminderAmount.value);
  if (!isReminderAmount(amount)) return; // Still being typed, or not a usable number
  settings.reminderAmount = amount;
  settings.reminderUnit = reminderUnit.value;
  settings.reminderSince = Date.now();
  saveSettings();
  updateReminders();
}
reminderAmount.addEventListener('input', pickReminderTime);
reminderAmount.addEventListener('blur', () => (reminderAmount.value = settings.reminderAmount));
reminderUnit.addEventListener('change', pickReminderTime);

document.getElementById('app-version').textContent = typeof APP_VERSION === 'string' ? `Version ${APP_VERSION}` : '';

// Settings' tabs: General, Appearance, Calendar, Claude
const settingsTabs = [...settingsModal.querySelectorAll('.settings-tab')];
function showSettingsTab(name, smooth) {
  const change = () => {
    for (const tab of settingsTabs) tab.setAttribute('aria-selected', String(tab.dataset.tab === name));
    for (const row of settingsModal.querySelectorAll('.setting[data-tab]')) row.classList.toggle('off-tab', row.dataset.tab !== name);
  };
  if (smooth) resizeSmoothly(change);
  else change();
}
showSettingsTab('general');
for (const tab of settingsTabs) {
  tab.addEventListener('click', () => showSettingsTab(tab.dataset.tab, true));
  tab.addEventListener('keydown', e => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const next = settingsTabs[(settingsTabs.indexOf(tab) + step + settingsTabs.length) % settingsTabs.length];
    next.focus();
    next.click();
  });
}
const closeSettings = () => (settingsModal.hidden = true);
document.getElementById('settings-btn').addEventListener('click', () => {
  showSettings();
  settingsModal.hidden = false;
  settingsModal.querySelector('[aria-checked="true"]')?.focus();
});
document.getElementById('settings-close').addEventListener('click', closeSettings);
settingsModal.addEventListener('click', e => e.target === settingsModal && closeSettings());
document.addEventListener('keydown', e => e.key === 'Escape' && !settingsModal.hidden && closeSettings());

// The website, rather than the desktop app (which has a title bar to set) or the Android app.
// All three have window.files: the website's comes from web.js.
const onWebsite = () => !window.titleBar && !window.Capacitor?.isNativePlatform();

// Which app each kind of PDF opens in: kept on this device only, as the apps are this device's.
// { [kind]: 'browser' | 'system' | 'ask' | an app id from window.files.pdfApps }
// 'browser' is the default: the browser (desktop, website) or the default PDF app (Android).
// 'ask' is Windows' or Android's list of apps, or the share sheet (website, e.g. on an iPad).
const OPEN_WITH_STORAGE = 'openWith';
const openWithChoices = (() => {
  try {
    return JSON.parse(localStorage.getItem(OPEN_WITH_STORAGE)) || {};
  } catch {
    return {};
  }
})();
// Notability through a shortcut: on the website on an iPad or iPhone (or a Mac), where Shortcuts is
const canUseShortcut = () => onWebsite() && /iPad|iPhone|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 0;
const canChooseApp = () => !!(window.files?.pdfApps || window.files?.openWithChooser || canUseShortcut());
const openWithFor = kind => (canChooseApp() && openWithChoices[kind]) || 'browser';
// Found when the app starts, as Windows takes a few seconds to list them
const pdfAppsList = window.files?.pdfApps ? window.files.pdfApps().catch(() => []) : Promise.resolve([]);
const OPEN_WITH_FIXED = [
  { id: 'browser', name: 'Default browser' },
  { id: 'system', name: "Windows' default PDF app" },
];

// The choices on this device
async function openWithOptions() {
  if (window.files?.pdfApps) return [...OPEN_WITH_FIXED, ...await pdfAppsList, { id: 'ask', name: 'Ask each time' }];
  if (onWebsite()) {
    return [
      { id: 'browser', name: 'This browser' },
      ...(window.files?.openWithChooser ? [{ id: 'ask', name: 'Another app (share sheet)' }] : []),
      ...(canUseShortcut() ? [{ id: 'shortcut', name: 'A new note in Notability (shortcut)' }] : []),
    ];
  }
  return [{ id: 'browser', name: 'Default PDF app' }, { id: 'ask', name: 'Ask each time' }];
}

async function showOpenWithSetting() {
  const box = document.getElementById('open-with-setting');
  if (!canChooseApp()) return;
  box.hidden = false;
  // The details about Windows apps are for the desktop app
  document.getElementById('open-with-desktop').hidden = !window.files.pdfApps;
  document.getElementById('open-with-web').hidden = !onWebsite();
  const choices = await openWithOptions();
  for (const select of box.querySelectorAll('select')) {
    const kind = select.dataset.kind;
    const current = openWithFor(kind);
    const options = [...choices];
    // Picked before, but not installed any more: shown, so the setting isn't silently different
    if (!options.some(o => o.id === current)) options.push({ id: current, name: 'An app that\'s no longer installed' });
    select.replaceChildren(...options.map(o => new Option(o.name, o.id)));
    select.value = current;
  }
  showShortcutHelp();
}
// How to make the shortcut, while any kind of PDF is set to it
const showShortcutHelp = () => {
  document.getElementById('shortcut-help').hidden = !Object.values(openWithChoices).includes('shortcut') || !canUseShortcut();
};
for (const select of document.querySelectorAll('#open-with-setting select')) {
  select.addEventListener('change', () => {
    openWithChoices[select.dataset.kind] = select.value;
    try {
      localStorage.setItem(OPEN_WITH_STORAGE, JSON.stringify(openWithChoices));
    } catch {}
    resizeSmoothly(showShortcutHelp);
  });
}
showOpenWithSetting();

// A file's Open with menu: the apps to open it in this once (desktop), or Android's own list
async function openWithMenu(view, x, y, key, name, kind, page) {
  if (!window.files?.pdfApps) {
    openPdf(key, name, kind, page, 'ask');
    return;
  }
  const apps = await pdfAppsList;
  const current = openWithFor(kind);
  openFileMenu(view, x, y, [...OPEN_WITH_FIXED, ...apps].map(app => ({
    label: app.name,
    checked: app.id === current,
    run: () => openPdf(key, name, kind, page, app.id),
  })).concat({ label: 'Another app…', run: () => openPdf(key, name, kind, page, 'ask') }));
}

// Space to write (writing.js): problem sheets split into questions or parts with blank paper
// under each, for doing them on a tablet. Kept on this device only.
// { mode: 'off' | 'questions' | 'parts', space: pages of blank paper under each (0.5, 1 or 2) }
const WRITING_STORAGE = 'writingSpace';
const writingSpace = (() => {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(WRITING_STORAGE)) || {};
  } catch {}
  return {
    mode: ['off', 'questions', 'parts'].includes(saved.mode) ? saved.mode : 'off',
    space: [0.5, 1, 2].includes(saved.space) ? saved.space : 1,
  };
})();
const writingMode = document.getElementById('writing-mode');
const writingSpaceSelect = document.getElementById('writing-space');
writingMode.value = writingSpace.mode;
writingSpaceSelect.value = String(writingSpace.space);
for (const select of [writingMode, writingSpaceSelect]) {
  select.addEventListener('change', () => {
    writingSpace.mode = writingMode.value;
    writingSpace.space = Number(writingSpaceSelect.value);
    try {
      localStorage.setItem(WRITING_STORAGE, JSON.stringify(writingSpace));
    } catch {}
    render(); // The ✦ Find questions buttons
  });
}

// Where the questions start, as saved by Claude, if they're for the sheet attached now
const sheetIdentity = task => pdfIdentity(task.problemName, task.problemRev);
const savedSplits = task => (task.splits?.sheet === sheetIdentity(task) ? task.splits : null);

// The sheet's lines of text and the questions found from them (writing.js), kept for while
// the app is open: { lines, splits }, with splits null if they couldn't be found
const sheetTexts = new Map(); // key -> { identity, lines, splits }
async function sheetText(task, blob) {
  const key = PDF_KINDS.problem.key(task.id);
  const known = sheetTexts.get(key);
  if (known?.identity === sheetIdentity(task)) return known;
  await loadPdfjs();
  const loading = window.pdfjsLib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false });
  let lines = null;
  let splits = null;
  try {
    lines = await window.WritingSpace.sheetLines(await loading.promise);
    splits = window.WritingSpace.findSplits(lines);
  } catch {
  } finally {
    loading.destroy();
  }
  const found = { identity: sheetIdentity(task), lines, splits };
  sheetTexts.set(key, found);
  return found;
}

// The sheet with space to write, or null (with a message) if the questions can't be found
async function writingCopy(task, blob) {
  const { lines, splits: found } = await sheetText(task, blob);
  const splits = savedSplits(task) || found;
  if (!splits) {
    showMessage("Couldn't find where the questions start on this sheet, so it opens as it is.", true,
      window.ClaudeTutor ? { label: '✦ Find with Claude', fn: () => findSplitsWithClaude(task) } : null, 10);
    return null;
  }
  try {
    await loadPdfLib();
    const bytes = await window.WritingSpace.writingPdf(window.PDFLib, await blob.arrayBuffer(),
      writingSpace.mode === 'parts' ? splits.parts : splits.questions, writingSpace.space, lines);
    return new Blob([bytes], { type: 'application/pdf' });
  } catch {
    showMessage("Couldn't add the space to write to this sheet (it may be password-protected), so it opens as it is.", true);
    return null;
  }
}

// Claude Haiku finds where the questions and parts start, and they're saved on the task (synced,
// so other devices use them too)
async function findSplitsWithClaude(task, button) {
  const claude = window.ClaudeTutor;
  if (!claude) return;
  if (!claude.connected()) {
    claude.connect(() => findSplitsWithClaude(task, button));
    return;
  }
  const identity = sheetIdentity(task);
  if (button) {
    button.disabled = true;
    button.textContent = 'Finding…';
  }
  try {
    const { questions, parts, cost } = await claude.findSplits(
      { key: PDF_KINDS.problem.key(task.id), name: task.problemName },
      text => showMessage(text, false, null, 600),
    );
    const now = tasks.find(t => t.id === task.id);
    // Saved only if it's still the same sheet
    if (now && sheetIdentity(now) === identity) {
      now.splits = { questions, parts, sheet: identity };
      save();
      render();
    }
    const more = parts.length > questions.length ? ` and ${parts.length} parts` : '';
    showMessage(`Claude found ${questions.length} question${questions.length === 1 ? '' : 's'}${more} (cost ${cost}).`);
  } catch (e) {
    showMessage(claude.explain(e), true);
    render();
  }
}

// Side menu: the ☰ button beside the title opens it. Picking anything in it closes it.
const menuBtn = document.getElementById('menu-btn');
const sideMenu = document.getElementById('side-menu');
function setMenu(open) {
  document.body.classList.toggle('menu-open', open);
  menuBtn.setAttribute('aria-expanded', String(open));
  sideMenu.inert = !open;
  if (open) sideMenu.querySelector('.actions button:not([hidden])')?.focus();
  else if (sideMenu.contains(document.activeElement)) menuBtn.focus();
}
setMenu(false);
menuBtn.addEventListener('click', () => setMenu(!document.body.classList.contains('menu-open')));

// The desktop app has no title bar: the header is the top of the window (style.css), with the
// window buttons over its right end, as tall as the header
if (window.titleBar) {
  document.body.classList.add('frameless');
  const header = document.querySelector('header');
  const fit = () => window.titleBar.set({ height: header.offsetHeight });
  fit();
  new ResizeObserver(fit).observe(header);
  // The buttons in the theme's colours, dimmed like the page while a window or the menu is open
  const rgb = colour => {
    const hex = colour.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1];
    if (hex) return (hex.length === 3 ? [...hex].map(c => c + c) : hex.match(/../g)).map(h => parseInt(h, 16)).concat(1);
    const [r, g, b, a = 1] = (colour.match(/[\d.]+/g) || [0, 0, 0]).map(Number);
    return [r, g, b, a];
  };
  const toHex = parts => '#' + parts.slice(0, 3).map(n => Math.round(n).toString(16).padStart(2, '0')).join('');
  const dimmed = (colour, over) => {
    const [r, g, b] = rgb(colour);
    const [or, og, ob, oa] = rgb(over);
    return toHex([r + (or - r) * oa, g + (og - g) * oa, b + (ob - b) * oa]);
  };
  let last = '';
  window.titleBarColours = () => {
    const css = getComputedStyle(document.documentElement);
    const bg = css.getPropertyValue('--bg').trim();
    const text = css.getPropertyValue('--text').trim();
    const over = css.getPropertyValue('--overlay').trim();
    const dim = document.body.classList.contains('menu-open') || !!document.querySelector('.modal:not([hidden])');
    const colours = { color: dim ? dimmed(bg, over) : toHex(rgb(bg)), symbolColor: dim ? dimmed(text, over) : toHex(rgb(text)) };
    if (JSON.stringify(colours) === last) return;
    last = JSON.stringify(colours);
    window.titleBar.set(colours);
  };
  window.titleBarColours();
  new MutationObserver(window.titleBarColours).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
}
document.getElementById('menu-close').addEventListener('click', () => setMenu(false));
document.getElementById('menu-backdrop').addEventListener('click', () => setMenu(false));
sideMenu.querySelector('.actions').addEventListener('click', e => {
  if (e.target.closest('button')) setMenu(false);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.body.classList.contains('menu-open')) setMenu(false);
});

// "Show" filter: a course id, or '' for all courses. Kept on this device only.
const FILTER_STORAGE = 'courseFilter';
const courseFilter = document.getElementById('course-filter');
let filterCourse = '';
try {
  filterCourse = localStorage.getItem(FILTER_STORAGE) || '';
} catch {}

courseFilter.addEventListener('change', () => {
  filterCourse = courseFilter.value;
  try {
    localStorage.setItem(FILTER_STORAGE, filterCourse);
  } catch {}
  // Ticked tasks that are now hidden shouldn't go into an email without being seen
  if (filterCourse) {
    for (const t of tasks) if (t.courseId !== filterCourse) selected.delete(t.id);
  }
  render();
});

function load(key) {
  try {
    return JSON.parse(localStorage.getItem(key)) || [];
  } catch {
    return [];
  }
}

// Ctrl+Z undoes the last change: each save keeps what was there before (the last 100). A change
// from another device (remote) clears them, since undoing past it would undo it too.
const UNDO_STEPS = 100;
const undoStack = [];
let savedState = { tasks: JSON.stringify(tasks), courses: JSON.stringify(courses) };
function save(remote) {
  const state = { tasks: JSON.stringify(tasks), courses: JSON.stringify(courses) };
  if (state.tasks !== savedState.tasks || state.courses !== savedState.courses) {
    if (remote) undoStack.length = 0;
    else if (!undoing) undoStack.push(savedState);
    if (undoStack.length > UNDO_STEPS) undoStack.shift();
  }
  savedState = state;
  localStorage.setItem('tasks', state.tasks);
  localStorage.setItem('courses', state.courses);
  syncChanged();
}
let undoing = false;
function undoLast() {
  const before = undoStack.pop();
  if (!before) {
    showMessage('Nothing to undo.');
    return;
  }
  tasks.splice(0, tasks.length, ...JSON.parse(before.tasks));
  courses.splice(0, courses.length, ...JSON.parse(before.courses));
  for (const id of [...selected]) if (!tasks.some(t => t.id === id)) selected.delete(id);
  undoing = true;
  try {
    save();
  } finally {
    undoing = false;
  }
  render();
  window.Calendar?.refresh();
  showMessage('Undone.');
}
// Not while typing in a field, where Ctrl+Z undoes the typing
document.addEventListener('keydown', e => {
  if (e.key.toLowerCase() !== 'z' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
  if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  e.preventDefault();
  undoLast();
});

// Timestamp-based ids with random last digits, so items made at the same moment on two
// synced devices don't collide, bumped so two made here in one millisecond don't either
let lastId = 0;
function nextId() {
  lastId = Math.max(Date.now() * 1000 + Math.floor(Math.random() * 1000), lastId + 1);
  return lastId;
}

function courseOf(task) {
  return courses.find(c => c.id === task.courseId) || null;
}

// Each task can hold three PDFs. `field` is the task property holding the file name;
// submissions are keyed by plain task id (as before), the others by "id:problem" and "id:marked".
// Marked work can only be added once the task is submitted (`afterSubmit`).
// `scannable` kinds get a Scan button in the Android app.
// `display` is the short name on task cards (the real file name is in the button's tooltip,
// and is still used when opening, saving, sharing and emailing).
const PDF_KINDS = {
  problem: { field: 'problemName', rev: 'problemRev', key: id => `${id}:problem`, icon: '📋', label: 'Problem sheet', display: 'Sheet' },
  work: { field: 'pdfName', rev: 'pdfRev', key: id => id, icon: '📄', label: 'Submission', display: 'Submission', scannable: true, types: ['pdf', 'html', 'htm', 'py'] },
  marked: { field: 'markedName', rev: 'markedRev', key: id => `${id}:marked`, icon: '✅', label: 'Marked work', display: 'Marked work', afterSubmit: true, scannable: true },
};

function pdfKeys(task) {
  return Object.values(PDF_KINDS).filter(k => task[k.field]).map(k => k.key(task.id));
}

// Courses hold any number of notes PDFs in `files` ([{ id, name }]), keyed by "courseId:notes:fileId"
const noteKey = (course, file) => `${course.id}:notes:${file.id}`;

// The PDFs an item refers to, as a Map of storage key to file name
// Each stored file's identity for syncing: its name plus when it was added (its `rev`), so a
// replacement with the same name, e.g. a rescan, still counts as a new file on other devices.
// Files added before revs existed have none, and are known by their name alone.
// (A line break separates them, since file names can't contain one.)
const REV_SEPARATOR = '\n';
const pdfIdentity = (name, rev) => (rev ? `${name}${REV_SEPARATOR}${rev}` : name);
function taskPdfs(task) {
  return new Map(Object.values(PDF_KINDS).filter(k => task[k.field])
    .map(k => [k.key(task.id), pdfIdentity(task[k.field], task[k.rev])]));
}
function coursePdfs(course) {
  return new Map((course.files || []).map(f => [noteKey(course, f), f.name]));
}
function storedPdfs() {
  return new Map([...tasks.flatMap(t => [...taskPdfs(t)]), ...courses.flatMap(c => [...coursePdfs(c)])]);
}

// PDFs are too large for localStorage, so they live in IndexedDB
const dbReady = new Promise((resolve, reject) => {
  const req = indexedDB.open('todo-files', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('pdfs');
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

async function pdfStore(mode, fn) {
  const db = await dbReady;
  return new Promise((resolve, reject) => {
    const req = fn(db.transaction('pdfs', mode).objectStore('pdfs'));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
const putPdf = async (id, file) => {
  await pdfStore('readwrite', s => s.put(file, id));
  // Recoloured copies of the file it replaces (see darkPdf)
  for (const copy of [...darkCopies.keys()]) if (copy.startsWith(`${id}|`)) darkCopies.delete(copy);
};
const getPdf = id => pdfStore('readonly', s => s.get(id));
const deletePdf = id => pdfStore('readwrite', s => s.delete(id));

const pdfInput = document.createElement('input');
pdfInput.type = 'file';
let pdfTarget = null; // { task, kind }

// Files are PDFs, except that submissions can also be HTML or Python (some courses take code).
// The type always comes from the file name, since stored and synced copies don't keep theirs.
const FILE_TYPES = { pdf: 'application/pdf', html: 'text/html', htm: 'text/html', py: 'text/x-python' };
function fileExt(name) {
  const ext = (/\.([a-z0-9]+)$/i.exec(name || '')?.[1] || '').toLowerCase();
  return FILE_TYPES[ext] ? ext : 'pdf';
}
const fileMime = name => FILE_TYPES[fileExt(name)];
const isPdfName = name => fileMime(name) === 'application/pdf';
const kindTypes = kind => kind.types || ['pdf'];

function choosePdf(task, kind) {
  pdfTarget = { task, kind };
  pdfInput.accept = kindTypes(kind).map(t => `.${t}`).join(',');
  pdfInput.click();
}

pdfInput.addEventListener('change', async () => {
  const file = pdfInput.files[0];
  pdfInput.value = '';
  if (!file || !pdfTarget) return;
  const types = kindTypes(pdfTarget.kind);
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1].toLowerCase();
  if (!types.includes(ext) && !(file.type === 'application/pdf' && types.includes('pdf'))) {
    showMessage(types.length > 1 ? 'Please choose a PDF, HTML or Python (.py) file.' : 'Please choose a PDF file.', true);
    return;
  }
  // A PDF without ".pdf" on the end gets it, so its type is known later
  const name = file.type === 'application/pdf' && !/\.pdf$/i.test(file.name) ? `${file.name}.pdf` : file.name;
  const { task, kind } = pdfTarget;
  if (await storePdf(task, kind, file, name) && kind === PDF_KINDS.work && isPdfName(name)) submissionAdded(task);
});

function submissionAdded(task) {
  showMessage(`Added the submission for ${taskTitle(task)}.`, false,
    { label: 'Remove blank space', fn: () => removeBlankSpace(task) }, 20);
}

// PDFs shared from another app, e.g. Notability (website on an iPad or iPhone)
//
// Safari can't put a web app in the share sheet, so a shortcut there (Settings shows how to make
// it) copies the PDF as base64 text and opens the app. Reading the clipboard needs a tap, on
// 📥 Shared PDF; then the worksheet it's for is picked from a list.
const pasteSharedBtn = document.getElementById('paste-shared-btn');
if (canUseShortcut()) {
  pasteSharedBtn.hidden = false;
  document.getElementById('share-in-setting').hidden = false;
  document.getElementById('web-app-url').textContent = `webapp://${location.host}${location.pathname.replace(/index\.html$/, '')}`;
}

// The PDF in the clipboard's text, or null if it isn't one
function pdfFromText(text) {
  const b64 = text.replace(/\s+/g, ''); // Shortcuts breaks base64 into lines
  if (!b64.startsWith('JVBER')) return null; // "%PDF" in base64
  try {
    return new Blob([base64ToBytes(b64)], { type: 'application/pdf' });
  } catch {
    return null;
  }
}

pasteSharedBtn.addEventListener('click', async () => {
  let text;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    showMessage("Couldn't read the shared PDF. Tap 📥 Shared PDF again, then Paste.", true);
    return;
  }
  const blob = pdfFromText(text);
  if (blob) pickSheetFor(blob);
  else showMessage('There\'s no shared PDF waiting. In Notability, share the note as a PDF and pick Worksheets. Settings shows how to set that up.', true, null, 10);
});

// Asks which of the term's worksheets a shared PDF is the submission for
function pickSheetFor(blob) {
  const kind = PDF_KINDS.work;
  const modal = document.createElement('div');
  modal.className = 'modal';
  const box = document.createElement('div');
  box.className = 'modal-box sheet-picker';
  const head = document.createElement('div');
  head.className = 'modal-head';
  const title = document.createElement('h2');
  title.textContent = 'Which worksheet is this for?';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = 'Cancel';
  head.append(title, cancel);
  box.append(head);

  const onKey = e => e.key === 'Escape' && hide();
  function hide() {
    modal.remove();
    document.removeEventListener('keydown', onKey);
  }
  // Unfinished ones first, soonest due at the top; then submitted ones, latest first
  const list = tasks.filter(inTerm).sort((a, b) => dueKey(a).localeCompare(dueKey(b)));
  const groups = [
    ['Incomplete', list.filter(t => t.status !== 'submitted')],
    ['Submitted', list.filter(t => t.status === 'submitted').reverse()],
  ];
  for (const [label, group] of groups) {
    if (!group.length) continue;
    const heading = document.createElement('h3');
    heading.textContent = label;
    box.append(heading);
    for (const { id } of group) {
      const task = tasks.find(t => t.id === id);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'sheet-choice';
      const name = document.createElement('span');
      name.textContent = taskTitle(task);
      const about = document.createElement('span');
      about.className = 'muted';
      const due = task.due ? `Due ${new Date(`${task.due}T00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}` : '';
      about.textContent = [due, task[kind.field] && 'has a submission'].filter(Boolean).join(' · ');
      row.append(name, about);
      row.addEventListener('click', async () => {
        const now = tasks.find(t => t.id === id); // Syncing can replace the task meanwhile
        if (!now) {
          hide();
          showMessage('That worksheet has since been deleted.', true);
          return;
        }
        if (now[kind.field] && !confirm(`Replace the submission already on ${taskTitle(now)}?`)) return;
        hide();
        if (await storePdf(now, kind, blob, scanName(now, kind))) submissionAdded(now);
      });
      box.append(row);
    }
  }
  if (!list.length) {
    const none = document.createElement('p');
    none.className = 'muted';
    none.textContent = 'There are no worksheets this term. Add one, or change the term, then tap 📥 Shared PDF again.';
    box.append(none);
  }
  modal.append(box);
  cancel.addEventListener('click', hide);
  modal.addEventListener('click', e => e.target === modal && hide());
  document.addEventListener('keydown', onKey);
  document.body.append(modal);
  (box.querySelector('.sheet-choice') || cancel).focus({ preventScroll: true });
}

// Takes the blank space out of a submission (writing.js), e.g. one handwritten with lots of room
// left. The original is kept for Undo while the message shows.
async function removeBlankSpace({ id }) {
  const find = () => tasks.find(t => t.id === id);
  const task = find();
  const kind = PDF_KINDS.work;
  if (!task?.[kind.field] || !isPdfName(task[kind.field])) return;
  const key = kind.key(id);
  const { [kind.field]: name, [kind.rev]: rev } = task;
  const original = await getPdf(key) || await remotePdf(key);
  if (!original) {
    showMessage("That PDF couldn't be found.", true);
    return;
  }
  showMessage('Removing blank space…', false, null, 600);
  let result = null;
  try {
    await Promise.all([loadPdfjs(), loadPdfLib()]);
    const bytes = await original.arrayBuffer();
    const loading = window.pdfjsLib.getDocument({ data: new Uint8Array(bytes.slice(0)), isEvalSupported: false });
    try {
      result = await window.WritingSpace.withoutBlankSpace(window.PDFLib, await loading.promise, bytes);
    } finally {
      loading.destroy();
    }
  } catch {
    showMessage("Couldn't remove the blank space from this PDF (it may be password-protected).", true);
    return;
  }
  if (!result) {
    showMessage('There isn\'t much blank space to remove from this submission.');
    return;
  }
  // Replaced only if it's still the same file
  const now = find();
  if (!now || now[kind.field] !== name || now[kind.rev] !== rev) return;
  if (!await storePdf(now, kind, new Blob([result.bytes], { type: 'application/pdf' }), name)) return;
  const newRev = now[kind.rev];
  const pages = n => `${n} page${n === 1 ? '' : 's'}`;
  showMessage(result.after < result.before ? `Removed the blank space: ${pages(result.before)} down to ${pages(result.after)}.`
    : `Removed the blank space: now ${pages(result.after)} of A4.`, false, {
    label: 'Undo',
    fn: async () => {
      const current = find();
      if (current?.[kind.field] === name && current[kind.rev] === newRev) await storePdf(current, kind, original, name);
    },
  }, 20);
}

async function storePdf(task, kind, blob, name) {
  try {
    await putPdf(kind.key(task.id), blob);
  } catch {
    showMessage("Couldn't save that PDF.", true);
    return false;
  }
  task[kind.field] = name;
  task[kind.rev] = Date.now();
  save();
  render();
  return true;
}

// Android only: scans paper with the camera into a PDF (see mobile.js)
async function scanPdf(task, kind) {
  const result = await window.files.scanPdf(status => showMessage(status));
  if (!result.ok) {
    if (!result.cancelled) showMessage(result.error || "Couldn't scan. Please try again.", true);
    return;
  }
  const blob = new Blob([result.data], { type: 'application/pdf' });
  if (await storePdf(task, kind, blob, scanName(task, kind))) {
    showMessage(`Scanned ${result.pages} page${result.pages === 1 ? '' : 's'} as ${pdfName(task, kind)}`);
  }
}

// Saves a copy under its shown name (desktop: a Save dialog), or on Android opens the share
// sheet, e.g. to upload a submission with the course's file name
async function savePdfCopy(key, name) {
  const blob = await getPdf(key) || await remotePdf(key);
  if (!blob) {
    showMessage("That PDF couldn't be found.", true);
    return;
  }
  if (window.files?.sharePdf) {
    const result = await window.files.sharePdf(name, await blob.arrayBuffer());
    if (!result.ok) showMessage("Couldn't share that PDF.", true);
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([blob], { type: fileMime(name) }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

const notesInput = document.createElement('input');
notesInput.type = 'file';
notesInput.accept = 'application/pdf,.pdf';
notesInput.multiple = true;
let notesCourse = null;

notesInput.addEventListener('change', async () => {
  const files = [...notesInput.files];
  notesInput.value = '';
  if (!notesCourse) return;
  const pdfs = files.filter(f => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'));
  if (pdfs.length < files.length) showMessage('Only PDF files can be added as course notes.', true);
  notesCourse.files ||= [];
  for (const file of pdfs) {
    const entry = { id: nextId(), name: file.name };
    try {
      await putPdf(noteKey(notesCourse, entry), file);
    } catch {
      showMessage(`Couldn't save ${file.name}.`, true);
      continue;
    }
    notesCourse.files.push(entry);
  }
  carryOverNotesPages(notesCourse);
  save();
  render();
});

// Each sheet's pages are kept by notes file. When a course's notes are swapped for a new copy (the
// old file removed, a new one added), the pages found for the old one go to the new one, as long
// as there's just one of each and the new one has no pages of its own yet. Returns true if any moved.
function carryOverNotesPages(course) {
  const files = course.files || [];
  const current = new Set(files.map(f => String(f.id)));
  const own = tasks.filter(t => t.courseId === course.id);
  const keys = t => [...Object.keys(t.notesPages || {}), ...Object.keys(t.notesRanges || {})];
  const removed = new Set(own.flatMap(keys).filter(id => !current.has(id)));
  const fresh = files.filter(f => !own.some(t => keys(t).includes(String(f.id))));
  if (removed.size !== 1 || fresh.length !== 1) return false;
  const [from] = removed;
  const to = fresh[0].id;
  for (const task of own) {
    for (const field of ['notesPages', 'notesRanges']) {
      if (!task[field]?.[from]) continue;
      task[field] = { ...task[field], [to]: task[field][from] };
      delete task[field][from];
    }
  }
  return true;
}

// Shows an HTML or Python submission in the app. HTML is shown as a page in a sandboxed frame
// (its own origin, so its scripts can't reach the app's storage), with a button for the code.
function showCodeFile(name, text) {
  const modal = document.createElement('div');
  modal.className = 'modal code-modal';
  const box = document.createElement('div');
  box.className = 'modal-box code-box';
  const head = document.createElement('div');
  head.className = 'modal-head';
  const title = document.createElement('h2');
  title.textContent = name;
  title.title = name;
  const actions = document.createElement('div');
  actions.className = 'code-actions';
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Close';

  const code = document.createElement('pre');
  code.className = 'code-view';
  code.textContent = text;
  let frame = null;
  if (fileMime(name) === 'text/html') {
    frame = document.createElement('iframe');
    frame.className = 'code-frame';
    frame.sandbox = 'allow-scripts';
    frame.srcdoc = text;
    frame.title = name;
    code.hidden = true;
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'secondary';
    toggle.textContent = 'Show code';
    toggle.addEventListener('click', () => {
      code.hidden = !code.hidden;
      frame.hidden = !code.hidden;
      toggle.textContent = code.hidden ? 'Show code' : 'Show page';
    });
    actions.append(toggle);
  }
  actions.append(close);
  head.append(title, actions);
  box.append(head, ...(frame ? [frame] : []), code);
  modal.append(box);

  const onKey = e => e.key === 'Escape' && hide();
  function hide() {
    modal.remove();
    document.removeEventListener('keydown', onKey);
  }
  close.addEventListener('click', hide);
  modal.addEventListener('click', e => e.target === modal && hide());
  document.addEventListener('keydown', onKey);
  document.body.append(modal);
  close.focus();
}

// `file`: which of DARK_FILES it is, for the colours it opens in. `page`: the page to open at.
async function openPdf(key, name, file, page, appId = openWithFor(file)) {
  // To Notability through a shortcut (website): the clipboard is claimed now, straight after the
  // tap, which Safari insists on; the PDF goes on it once it's ready
  const handoff = appId === 'shortcut' && canUseShortcut() && isPdfName(name) ? shortcutHandoff() : null;
  // Going to another app from the website (e.g. Notability on an iPad): sent in its own colours,
  // as such apps darken PDFs in their own dark mode, and turned a dark copy back light
  const toOtherApp = onWebsite() && (appId === 'ask' || handoff);
  // Not here yet if it was attached on another device
  let blob = await getPdf(key) || await remotePdf(key);
  if (!blob) {
    handoff?.cancel();
    showMessage(user
      ? navigator.onLine
        ? "That PDF hasn't been uploaded from the device it was added on. Open Worksheets there and leave it open until the menu says Synced, then try again."
        : "That PDF isn't on this device yet. Connect to the internet to download it."
      : "That PDF couldn't be found.", true, null, 10);
    return;
  }
  // HTML and Python: the desktop app opens HTML in the browser (from a temp file, away from
  // the app's storage); everything else is shown in the app
  if (!isPdfName(name) && !(fileExt(name) !== 'py' && window.files?.openEmailDraft)) {
    showCodeFile(name, await blob.text());
    return;
  }
  // Space to write (Settings, this device): the problem sheet split up with blank paper, which
  // is recoloured below like the sheet itself
  let darkKey = key;
  if (file === 'problem' && isPdfName(name) && writingSpace.mode !== 'off') {
    const task = tasks.find(t => PDF_KINDS.problem.key(t.id) === key);
    const copy = task && await writingCopy(task, blob);
    if (copy) {
      blob = copy;
      name = unsafeFileChars(`${taskTitle(task)}.pdf`);
      darkKey = `${key}|${writingSpace.mode}|${writingSpace.space}`; // Its own recoloured copy
    }
  }
  const colours = !toOtherApp && isPdfName(name) && sheetColoursNow(file); // Submissions can be HTML
  if (colours) {
    try {
      blob = await darkPdf(darkKey, blob, colours);
    } catch {
      showMessage(`Couldn't make a dark copy of ${name} (it may be password-protected), so it opens as it is.`, true);
    }
  }
  if (handoff) {
    await handoff.give(name, blob);
    return;
  }
  if (window.files) {
    // In the app: saved to a temp file and opened in the default browser
    // (the browser's PDF viewer opens at `page`; Android's don't take one)
    const result = await window.files.openPdf(name, await blob.arrayBuffer(), page, isPdfName(name) ? appId : undefined);
    // Website: the share sheet needs a fresh tap if getting the PDF ready took a while
    if (result.needsTap) showMessage(`${name} is ready.`, false, { label: 'Choose an app…', fn: result.needsTap }, 60);
    else if (!result.ok) showMessage(appId && appId !== 'browser' ? `Couldn't open ${name} in that app.` : "Couldn't open that PDF in your browser.", true);
  } else {
    // Running in a plain browser (e.g. testing): open in a new tab
    window.open(URL.createObjectURL(new Blob([blob], { type: 'application/pdf' })) + (page > 1 ? `#page=${page}` : ''));
  }
}

// pdf.js, for showing pages (here) and reading their text (claude.js)
let pdfjsLoaded = null;
function loadPdfjs() {
  pdfjsLoaded ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'vendor/pdfjs.js';
    s.onload = resolve;
    s.onerror = () => {
      pdfjsLoaded = null;
      reject(new Error("Couldn't load vendor/pdfjs.js"));
    };
    document.head.append(s);
  });
  return pdfjsLoaded;
}

// Picking the page a task's notes open at, with a preview of it
const pageModal = document.getElementById('page-modal');
const pageCanvas = document.getElementById('page-canvas');
const pageStatus = document.getElementById('page-status');
const pageNumber = document.getElementById('page-number');
const pageCount = document.getElementById('page-count');
const pagePrev = document.getElementById('page-prev');
const pageNext = document.getElementById('page-next');
const pageRange = document.getElementById('page-range');
const pageRangeProblem = document.getElementById('page-range-problem');
const MAX_PAGE = 99999;

// "12-18, 23" (or with – or ;) -> "12–18, 23"; '' for nothing; null if it doesn't make sense, or
// goes past `count` pages when that's known
function tidyPageRanges(text, count = MAX_PAGE) {
  const runs = [];
  for (const part of text.replace(/[–—]/g, '-').split(/[,;]+/).map(p => p.replace(/\s+/g, '')).filter(Boolean)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) return null;
    const [from, to] = [Number(m[1]), Number(m[2] || m[1])];
    if (from < 1 || to < from || to > count) return null;
    runs.push(from === to ? `${from}` : `${from}–${to}`);
  }
  return runs.join(', ');
}
let pagePick = null; // { task, file, loading, doc, count, want, shown, busy }

async function pickNotesPage(task, course, file) {
  closeNotesPage();
  const pick = pagePick = { task, file, doc: null, count: 0 };
  document.getElementById('page-file').textContent = file.name;
  const ranges = task.notesRanges?.[file.id] || '';
  pageNumber.value = task.notesPages?.[file.id] || Number(ranges.match(/\d+/)?.[0]) || 1;
  pageRange.value = ranges;
  pageRangeProblem.hidden = true;
  pageNumber.removeAttribute('max');
  pageCount.textContent = '';
  pageCanvas.hidden = true;
  pageStatus.textContent = 'Loading…';
  updatePageButtons();
  pageModal.hidden = false;
  document.getElementById('page-save').focus();
  try {
    const key = noteKey(course, file);
    const blob = await getPdf(key) || await remotePdf(key);
    if (!blob) throw new Error('Not here');
    await loadPdfjs();
    if (pagePick !== pick) return;
    pick.loading = window.pdfjsLib.getDocument({
      data: new Uint8Array(await blob.arrayBuffer()),
      isEvalSupported: false,
    });
    const doc = await pick.loading.promise;
    if (pagePick !== pick) return;
    pick.doc = doc;
    pick.count = doc.numPages;
    pageNumber.max = pick.count;
    pageCount.textContent = `of ${pick.count}`;
    if (Number(pageNumber.value) > pick.count) pageNumber.value = pick.count;
    updatePageButtons();
    showPagePreview();
  } catch {
    if (pagePick === pick) pageStatus.textContent = "Couldn't show these notes here, but you can still type a page number.";
  }
}

// The page typed in, kept within the notes' pages
function chosenPage() {
  const n = Math.round(Number(pageNumber.value));
  return Math.min(Math.max(Number.isFinite(n) ? n : 1, 1), pagePick?.count || MAX_PAGE);
}
function updatePageButtons() {
  const n = chosenPage();
  pagePrev.disabled = n <= 1;
  pageNext.disabled = n >= (pagePick?.count || MAX_PAGE);
}

// Draws the chosen page. Pages asked for while one is drawing wait, and only the latest is drawn.
async function showPagePreview() {
  const pick = pagePick;
  if (!pick?.doc) return;
  pick.want = chosenPage();
  if (pick.busy) return;
  pick.busy = true;
  try {
    while (pick.shown !== pick.want && pagePick === pick) {
      const n = pick.want;
      const page = await pick.doc.getPage(n);
      const box = pageCanvas.parentElement;
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(box.clientWidth / base.width, box.clientHeight / base.height) * (window.devicePixelRatio || 1);
      const viewport = page.getViewport({ scale });
      // Drawn off screen, so the old page stays until the new one is ready
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      if (pagePick !== pick) return;
      pageCanvas.width = canvas.width;
      pageCanvas.height = canvas.height;
      pageCanvas.getContext('2d').drawImage(canvas, 0, 0);
      pageCanvas.hidden = false;
      pageStatus.textContent = '';
      pick.shown = n;
    }
  } catch {
    if (pagePick === pick) {
      pageCanvas.hidden = true;
      pageStatus.textContent = "Couldn't show that page.";
      pick.shown = pick.want;
    }
  } finally {
    pick.busy = false;
  }
}

// Saves the page the notes open at and the pages the sheet covers ('' for none)
function setNotesPage(page, ranges = pageRange.value) {
  const { file } = pagePick;
  const task = tasks.find(t => t.id === pagePick.task.id);
  if (!task) {
    closeNotesPage(); // Deleted meanwhile, e.g. on another device
    return;
  }
  const tidy = tidyPageRanges(ranges, pagePick.count || MAX_PAGE);
  if (tidy === null) {
    pageRangeProblem.textContent = `Write the pages as numbers and ranges${pagePick.count ? ` up to ${pagePick.count}` : ''}, e.g. 12–18, 23–25.`;
    resizeSmoothly(() => (pageRangeProblem.hidden = false));
    pageRange.focus();
    return;
  }
  setNotesFields(task, file.id, page, tidy);
  closeNotesPage();
  save();
  render();
}
// Page 1 isn't kept, as that's where notes open anyway
function setNotesFields(task, fileId, page, ranges) {
  for (const [field, value] of [['notesPages', page > 1 ? page : null], ['notesRanges', ranges || null]]) {
    const all = { ...task[field] };
    if (value) all[fileId] = value;
    else delete all[fileId];
    if (Object.keys(all).length) task[field] = all;
    else delete task[field];
  }
}
function closeNotesPage() {
  pagePick?.loading?.destroy(); // Frees the notes, which can be large
  pagePick = null;
  pageModal.hidden = true;
}

pageNumber.addEventListener('input', () => {
  updatePageButtons();
  if (pageNumber.value !== '') showPagePreview();
});
pageNumber.addEventListener('change', () => {
  pageNumber.value = chosenPage();
  updatePageButtons();
});
pageNumber.addEventListener('keydown', e => {
  if (e.key === 'Enter') setNotesPage(chosenPage());
});
pageRange.addEventListener('keydown', e => {
  if (e.key === 'Enter') setNotesPage(chosenPage());
});
pageRange.addEventListener('input', () => {
  if (!pageRangeProblem.hidden) resizeSmoothly(() => (pageRangeProblem.hidden = true));
});
for (const [button, step] of [[pagePrev, -1], [pageNext, 1]]) {
  button.addEventListener('click', () => {
    pageNumber.value = chosenPage() + step;
    pageNumber.value = chosenPage();
    updatePageButtons();
    showPagePreview();
  });
}
document.getElementById('page-save').addEventListener('click', () => setNotesPage(chosenPage()));
document.getElementById('page-clear').addEventListener('click', () => setNotesPage(1, ''));
document.getElementById('page-close').addEventListener('click', closeNotesPage);
pageModal.addEventListener('click', e => e.target === pageModal && closeNotesPage());
document.addEventListener('keydown', e => {
  if (pageModal.hidden) return;
  if (e.key === 'Escape') closeNotesPage();
  // Arrow keys turn the page, except while typing a number
  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && e.target !== pageNumber) {
    (e.key === 'ArrowLeft' ? pagePrev : pageNext).click();
  }
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !coursesModal.hidden) closeCourses();
});

function today() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

const ordinal = n => n + ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || 'th');

function formatDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric',
  });
}

const isDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isTime = v => typeof v === 'string' && /^\d{2}:\d{2}$/.test(v);

function formatTime(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

// "YYYY-MM-DD HH:MM" strings sort and compare correctly as text.
// Tasks from before times were added count as due at the end of the day.
function dueKey(task) {
  return `${task.due} ${task.time || '23:59'}`;
}

function nowKey() {
  const d = new Date();
  return `${today()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// Tasks are sheets ("Maths – Sheet 3"); older tasks from before sheets keep their typed text
function taskTitle(task) {
  if (!task.sheet) return task.text;
  return `${courseOf(task)?.name || 'No course'} – Sheet ${task.sheet}`;
}

const firstLetter = name => [...name][0]?.toUpperCase() || '';

// Your names and initials, in file names and email text: {FirstName}, {LastName} (or {Surname}),
// {FirstInitial} and {LastInitial}, from Settings. One that isn't set leaves its tag showing, and
// emails can't be drafted until it is.
const NAME_TAGS = /\{\s*(first\s*name|last\s*name|surname|first\s*initial|last\s*initial)\s*\}/gi;
const fillOwnName = text => text.replace(NAME_TAGS, (tag, word) => {
  const { firstName, lastName, firstInitial, lastInitial } = settings;
  const value = {
    firstname: firstName,
    lastname: lastName,
    surname: lastName,
    firstinitial: firstInitial || firstLetter(firstName),
    lastinitial: lastInitial || firstLetter(lastName),
  }[word.replace(/\s+/g, '').toLowerCase()];
  return value || tag;
});
const needsName = text => fillOwnName(text || '').search(NAME_TAGS) !== -1;

const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The reverse, for sharing: your name written out in a file name or email text becomes the tags,
// so whoever imports it gets theirs. Only whole names ("Sam" isn't replaced in "Samples"),
// including run together ("SamLee"), and never inside another tag. Initials are left as they are,
// since a single letter could be anything.
function withNameTags(text) {
  for (const [name, tag] of [[settings.firstName, '{FirstName}'], [settings.lastName, '{LastName}']]) {
    if (name.length < 2) continue;
    const whole = new RegExp(`(?<!\\p{L})${escapeRegExp(name)}(?!\\p{Ll})`, 'gu');
    text = text.split(/(\{[^{}]*\})/).map((part, i) => (i % 2 ? part : part.replace(whole, tag))).join('');
  }
  return text;
}

// A course's file name format, e.g. "{FirstName}_{LastName}_IntroCalculus_{sheet}.pdf".
// {sheet} or {sheet number} is replaced with the task's sheet number.
const SHEET_PLACEHOLDER = /\{\s*sheet(?:\s*(?:number|no\.?|#))?\s*\}/gi;
const unsafeFileChars = name => name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');

// The extension follows the file, e.g. a Python submission gets ".py" whatever the format ends in.
function formatFileName(format, sheet, ext = 'pdf') {
  const name = unsafeFileChars(fillOwnName(format.replace(SHEET_PLACEHOLDER, sheet))).trim()
    .replace(/\.(pdf|html?|py)$/i, '');
  return `${name}.${ext}`;
}

// The name a PDF is shown, opened, saved and shared under. Submissions use the course's
// format when it has one, so changing the format renames every submission in the course.
function pdfName(task, kind) {
  const uploaded = task[kind.field];
  const format = courseOf(task)?.fileFormat;
  if (uploaded && kind === PDF_KINDS.work && format && task.sheet) {
    return formatFileName(format, task.sheet, fileExt(uploaded));
  }
  return uploaded;
}

// Email templates. Each course can set its own subject and body. Otherwise the ones in Settings
// are used, which start as these.
// Tags are filled in when the email is drafted (case doesn't matter).
const DEFAULT_EMAIL_SUBJECT = '{Course} – {SheetLabel}';
const DEFAULT_EMAIL_BODY = 'Dear {TutorFirstName},\n\nPlease find attached my work for {SheetLabel}.\n\nBest wishes,';
const defaultEmailSubject = () => settings.emailSubject || DEFAULT_EMAIL_SUBJECT;
const defaultEmailBody = () => settings.emailBody || DEFAULT_EMAIL_BODY;
const EMAIL_TAGS = '{FirstName} {LastName} {FirstInitial} {LastInitial} (yours, from Settings) {TutorFirstName} {TutorSurname} {TutorName} {Course} {Sheets} (e.g. "3 and 4") {SheetLabel} (e.g. "Sheets 3 and 4")';
const TITLES = /^(dr|prof|professor|mr|mrs|ms|miss|mx|sir|dame)\.?$/i;

// "Dr Jane Smith" → { first: 'Jane', surname: 'Smith' }. With only one name besides a
// title ("Dr Smith"), both tags use it.
function tutorNames(tutor) {
  const words = String(tutor || '').trim().split(/\s+/).filter(Boolean);
  const names = words.filter(w => !TITLES.test(w));
  const use = names.length ? names : words;
  return { first: use[0] || '', surname: use[use.length - 1] || '' };
}

// "3", "3 and 4", "3, 4 and 5"
function joinSheets(sheets) {
  return joinList([...sheets].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
}

// "A", "A and B", "A, B and C"
function joinList(items) {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

const sheetLabel = sheets => `${sheets.length === 1 ? 'Sheet' : 'Sheets'} ${joinSheets(sheets)}`;

// The sheets an email is about, as [{ course, sheets }], one entry per course.
// One course: "Sheets 3 and 4". Several: "Intro Calculus Sheets 3 and 4, Linear Algebra Sheet 2".
function describeSheets(groups, withCourses = groups.length > 1) {
  if (!withCourses) return sheetLabel(groups[0].sheets);
  return groups.map(g => `${g.course.name} ${sheetLabel(g.sheets)}`).join(', ');
}

// `course` is the course whose template and tutor names are used; `groups` is as above.
// `combined` (one course, sent as one merged PDF) lists the numbers plainly instead:
// {Sheets} "1 2" and {Sheet} "1_2", to match how such courses name combined work.
function fillTemplate(template, course, groups, combined = false) {
  const { first, surname } = tutorNames(course.tutor);
  const single = groups.length === 1;
  // A course without a tutor's name (it's optional) reads "Dear Tutor,"
  const values = {
    tutorfirstname: first || 'Tutor',
    tutorsurname: surname || 'Tutor',
    tutorname: course.tutor || 'Tutor',
    course: joinList(groups.map(g => g.course.name)),
    // With several courses each sheet number needs its course, so these match {SheetLabel}
    sheets: single ? joinSheets(groups[0].sheets) : describeSheets(groups),
    sheet: single ? joinSheets(groups[0].sheets) : describeSheets(groups),
    sheetlabel: describeSheets(groups),
  };
  if (combined && single) {
    values.sheets = groups[0].sheets.join(' ');
    values.sheet = groups[0].sheets.join('_');
  }
  // Spaces are ignored and "Tutur" is read as "Tutor", so small typos in a tag still work
  return fillOwnName(template).replace(/\{\s*([a-z ]+?)\s*\}/gi, (tag, word) => {
    const key = word.replace(/\s+/g, '').toLowerCase().replace(/^tutur/, 'tutor');
    return values[key] ?? tag;
  });
}

const emailSubject = (course, groups, combined) =>
  fillTemplate(course.emailSubject || defaultEmailSubject(), course, groups, combined);
const emailBody = (course, groups, combined) =>
  fillTemplate(course.emailBody || defaultEmailBody(), course, groups, combined);

// Name for several sheets merged into one PDF: the course's format with {sheet} as "1_2"
function combinedFileName(course, sheets) {
  const numbers = sheets.join('_');
  return course.fileFormat
    ? formatFileName(course.fileFormat, numbers)
    : unsafeFileChars(`${course.name} Sheets ${numbers}.pdf`);
}

// pdf-lib (window.PDFLib) is only loaded the first time it's needed
let pdfLibLoaded = null;
function loadPdfLib() {
  pdfLibLoaded ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'node_modules/pdf-lib/dist/pdf-lib.min.js';
    s.onload = resolve;
    s.onerror = () => {
      pdfLibLoaded = null;
      reject(new Error('pdf-lib failed to load'));
    };
    document.head.append(s);
  });
  return pdfLibLoaded;
}

// Merges PDFs (Blobs) into one, in order
async function mergePdfs(blobs) {
  await loadPdfLib();
  const { PDFDocument } = window.PDFLib;
  const merged = await PDFDocument.create();
  for (const blob of blobs) {
    const doc = await PDFDocument.load(await blob.arrayBuffer(), { ignoreEncryption: true });
    for (const page of await merged.copyPages(doc, doc.getPageIndices())) merged.addPage(page);
  }
  const bytes = await merged.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

// Dark mode for PDFs (Settings), in the colours chosen there.
// Every colour c on the page (each of red, green and blue, from 0 to 1) becomes
// text + (background − text)·c, so white paper turns the background colour, black text the text
// colour, and coloured graphs move along with them, staying as distinct as the colours allow
// (Settings refuses colours that would merge them; see sheetColourProblem).
// This is done with blend-mode layers over each page, so the text stays sharp and selectable:
//   1. Difference with 1, in channels where the background is the lighter one (else 0: no change)
//   2. Multiply by |background − text|
//   3. Difference with the lighter of the two
// e.g. #191919 on #E6E6E6 text: Multiply by 205/255, then Difference with 230/255.
// Dark copies are kept until the app closes, so opening the same notes again is instant.
const darkCopies = new Map();

// Annotations (e.g. a tutor's pen strokes and typed comments) are drawn over the page, so the layers
// wouldn't reach them, and dark ink would be lost on the dark background. This returns the drawing
// commands that put them into the page itself. The annotations stay, with nothing left to draw, so
// their pop-up comments still open; typed text goes, since its words are now on the page. Links, forms and
// sticky notes (icons with their own background), are left alone.
function drawAnnotations(page, multiply) {
  const { PDFName, PDFDict, PDFStream, PDFArray, PDFNumber } = window.PDFLib;
  const ctx = page.doc.context;
  const name = text => PDFName.of(text);
  const annots = page.node.Annots();
  const numbers = array => (array instanceof PDFArray
    ? array.asArray().map(n => ctx.lookup(n)).map(n => (n instanceof PDFNumber ? n.asNumber() : NaN)) : []);
  let commands = '';
  for (let i = (annots?.size() ?? 0) - 1; i >= 0; i--) {
    const annot = annots.lookup(i);
    if (!(annot instanceof PDFDict)) continue;
    const type = annot.lookup(name('Subtype'));
    if ([name('Link'), name('Popup'), name('Text'), name('Widget')].includes(type)) continue;
    const flags = annot.lookup(name('F'));
    if (flags instanceof PDFNumber && flags.asNumber() & (2 | 32)) continue; // Hidden, or not for viewing
    // The normal appearance: a drawing, or one for each state (e.g. a ticked box)
    let from = annot.lookup(name('AP'));
    let key = name('N');
    if (from instanceof PDFDict && from.lookup(key) instanceof PDFDict) {
      from = from.lookup(key);
      key = annot.lookup(name('AS'));
    }
    const look = from instanceof PDFDict && key instanceof PDFName && from.lookup(key);
    if (!(look instanceof PDFStream)) continue;
    const rect = numbers(annot.lookup(name('Rect')));
    const box = numbers(look.dict.lookup(name('BBox')));
    const matrix = numbers(look.dict.lookup(name('Matrix')));
    const [a, b, c, d, e, f] = matrix.length === 6 ? matrix : [1, 0, 0, 1, 0, 0];
    // As the PDF standard says: the box, turned by its matrix, is stretched to fit the rectangle
    const corners = [[0, 1], [0, 3], [2, 1], [2, 3]].map(([x, y]) =>
      [a * box[x] + c * box[y] + e, b * box[x] + d * box[y] + f]);
    const xs = corners.map(p => p[0]);
    const ys = corners.map(p => p[1]);
    const [left, bottom] = [Math.min(...xs), Math.min(...ys)];
    const [width, height] = [Math.max(...xs) - left, Math.max(...ys) - bottom];
    const sx = width ? Math.abs(rect[2] - rect[0]) / width : 1;
    const sy = height ? Math.abs(rect[3] - rect[1]) / height : 1;
    const place = [sx, 0, 0, sy, Math.min(rect[0], rect[2]) - left * sx, Math.min(rect[1], rect[3]) - bottom * sy];
    if (!place.every(Number.isFinite)) continue;
    look.dict.set(name('Type'), name('XObject'));
    look.dict.set(name('Subtype'), name('Form'));
    const drawing = page.node.newXObject('Annotation', from.get(key));
    // Last to first, so each goes before those already there
    const blend = type === name('Highlight') ? `${multiply} gs ` : ''; // Over text without hiding it
    commands = `q ${blend}${place.map(n => n.toFixed(5)).join(' ')} cm ${drawing} Do Q\n` + commands;
    if (type === name('FreeText')) {
      annots.remove(i);
      continue;
    }
    const blank = ctx.register(ctx.stream('', { Type: 'XObject', Subtype: 'Form', BBox: box }));
    annot.set(name('AP'), ctx.obj({ N: blank }));
    annot.delete(name('AS'));
  }
  return commands;
}

const pdfRgb = rgb => rgb.map(v => v.toFixed(6)).join(' ');

// Notability through a shortcut (Settings > Open PDFs in, website on an iPad): the PDF goes on
// the clipboard as {"name": …, "data": base64}, and the Shortcuts app runs the user's shortcut,
// which makes it into a file and opens it in Notability, as a new note
const SHORTCUT_NAME = 'Open in Notability';
function runShortcut() {
  location.href = `shortcuts://run-shortcut?name=${encodeURIComponent(SHORTCUT_NAME)}`;
}
function shortcutHandoff() {
  let resolve;
  let reject;
  const text = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  text.catch(() => {});
  // Safari lets the clipboard be written later only if it's claimed during the tap
  let claimed = null;
  try {
    claimed = navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })]);
    claimed.catch(() => {});
  } catch {}
  return {
    cancel: () => reject(new Error('cancelled')),
    async give(name, blob) {
      const json = JSON.stringify({ name, data: await pdfData(blob) });
      resolve(new Blob([json], { type: 'text/plain' }));
      let copied = false;
      try {
        await claimed;
        copied = !!claimed;
      } catch {}
      // Taking too long (or not claimed in time): a button, as a fresh tap can copy it
      const offer = () => showMessage(`${name} is ready for Notability.`, false, {
        label: 'Open in Notability',
        fn: () => (copied ? Promise.resolve() : navigator.clipboard.writeText(json).then(() => { copied = true; }))
          .then(runShortcut, () => showMessage("Couldn't copy the sheet for the shortcut.", true)),
      }, 60);
      if (!copied) {
        offer();
        return;
      }
      runShortcut();
      // Still here: the shortcut didn't open (Safari may want a tap for that too)
      setTimeout(() => document.visibilityState === 'visible' && offer(), 2500);
    },
  };
}
async function darkPdf(key, blob, { bg, text } = sheetColours()) {
  const id = `${key}|${blob.size}|${bg}|${text}`;
  if (darkCopies.has(id)) return darkCopies.get(id);
  showMessage('Recolouring…');
  const B = hexToRgb(bg);
  const T = hexToRgb(text);
  const flip = B.map((b, i) => (b > T[i] ? 1 : 0));
  const scale = B.map((b, i) => Math.abs(b - T[i]));
  const lighter = B.map((b, i) => Math.max(b, T[i]));
  await loadPdfLib();
  const { PDFDocument } = window.PDFLib;
  const doc = await PDFDocument.load(await blob.arrayBuffer(), { updateMetadata: false });
  const ctx = doc.context;
  const multiply = ctx.register(ctx.obj({ Type: 'ExtGState', BM: 'Multiply' }));
  const difference = ctx.register(ctx.obj({ Type: 'ExtGState', BM: 'Difference' }));
  for (const page of doc.getPages()) {
    const { x, y, width, height } = page.getMediaBox();
    const box = `${x} ${y} ${width} ${height} re f`;
    page.node.normalize();
    const m = page.node.newExtGState('DarkMultiply', multiply);
    const d = page.node.newExtGState('DarkDifference', difference);
    // The page's own drawing is wrapped in q … Q, so nothing it leaves set affects the layers
    const before = ctx.register(ctx.flateStream(`q 1 1 1 rg ${box} Q q\n`));
    const after = ctx.register(ctx.flateStream('\nQ ' + drawAnnotations(page, m) +
      (flip.some(Boolean) ? `q ${d} gs ${pdfRgb(flip)} rg ${box} Q ` : '') +
      `q ${m} gs ${pdfRgb(scale)} rg ${box} Q q ${d} gs ${pdfRgb(lighter)} rg ${box} Q\n`));
    if (!page.node.wrapContentStreams(before, after)) {
      page.node.addContentStream(before);
      page.node.addContentStream(after);
    }
  }
  const dark = new Blob([await doc.save({ updateFieldAppearances: false })], { type: 'application/pdf' });
  message.hidden = true;
  // Only the latest few, since lecture notes can be tens of MB
  darkCopies.set(id, dark);
  while (darkCopies.size > 4) darkCopies.delete(darkCopies.keys().next().value);
  return dark;
}

// Name for a scanned PDF, before the course's format (if any) is applied
function scanName(task, kind) {
  const suffix = kind === PDF_KINDS.work ? '' : ` ${kind.label.toLowerCase()}`;
  return unsafeFileChars(`${taskTitle(task)}${suffix}.pdf`);
}

function courseOptions(select, selectedId, withNew) {
  select.innerHTML = '';
  // In the add form the empty option is a prompt, and the form requires a real course
  select.append(new Option(withNew ? 'Choose course…' : 'No course', ''));
  for (const c of termCourses()) {
    select.append(new Option(c.name, c.id));
  }
  if (withNew) select.append(new Option('+ New course…', NEW_COURSE));
  select.value = courses.some(c => c.id === selectedId) ? selectedId : '';
}

function render() {
  const counts = {};
  for (const section of SECTIONS) {
    document.getElementById('list-' + section).innerHTML = '';
    counts[section] = 0;
  }

  // The course filter's options; a filtered course that's since been deleted shows all
  courseFilter.innerHTML = '';
  courseFilter.append(new Option('All courses', ''));
  for (const c of termCourses()) {
    courseFilter.append(new Option(c.name, c.id));
  }
  if (!termCourses().some(c => c.id === filterCourse)) filterCourse = '';
  courseFilter.value = filterCourse;

  const sorted = [...tasks].sort((a, b) => dueKey(a).localeCompare(dueKey(b)));
  for (const task of sorted) {
    if (!inTerm(task) || (filterCourse && task.courseId !== filterCourse)) continue;
    const section = sectionOf(task);
    counts[section]++;

    const li = document.createElement('li');
    li.className = 'task' + (task.status ? ` status-${task.status}` : '');
    li.dataset.id = task.id;
    if (dueKey(task) < nowKey() && task.status !== 'submitted') li.classList.add('overdue');
    li.classList.toggle('selected', selected.has(task.id));

    const pick = document.createElement('input');
    pick.type = 'checkbox';
    pick.className = 'task-pick';
    pick.title = 'Select, e.g. to email several sheets to the tutor at once';
    pick.checked = selected.has(task.id);
    pick.addEventListener('change', () => {
      if (pick.checked) selected.add(task.id);
      else selected.delete(task.id);
      li.classList.toggle('selected', pick.checked);
      renderSelection();
    });
    li.append(pick);

    const info = document.createElement('div');
    info.className = 'info';
    // Title and due date on one line (wrapping under each other if there isn't room)
    const head = document.createElement('div');
    head.className = 'task-head';
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = taskTitle(task);
    const due = document.createElement('button');
    due.type = 'button';
    due.className = 'due';
    due.title = "Change when it's due";
    due.textContent = 'Due ' + formatDate(task.due) + (task.time ? ', ' + formatTime(task.time) : '');
    due.addEventListener('click', () => openDue(task));
    head.append(title, due);
    // How soon, until it's submitted: "Overdue", "Today", "Tomorrow", "In 3 days" (up to a week)
    if (task.status !== 'submitted') {
      const days = daysBetween(today(), task.due);
      const soon = dueKey(task) < nowKey() ? 'Overdue' : days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days <= 7 ? `In ${days} days` : '';
      if (soon) {
        const tag = document.createElement('span');
        tag.className = 'due-soon' + (soon === 'Overdue' ? ' late' : days <= 1 ? ' near' : '');
        tag.textContent = soon;
        head.append(tag);
      }
    }
    const week = termWeek(task);
    if (week !== null) {
      const label = document.createElement('span');
      label.className = 'week';
      label.textContent = `Wk ${week}`;
      label.title = `Due in ${week < 1 ? `${week === 0 ? '0th' : '-1st'}` : ordinal(week)} week of ${TERM_NAMES[taskTerm(task)]} term`;
      head.append(label);
    }
    // Whether its lectures have happened, and its tutorial (calendar.js)
    if (window.Calendar) head.append(...Calendar.chips(task));
    info.append(head);

    const pdf = document.createElement('div');
    pdf.className = 'pdf';
    for (const [kindId, kind] of Object.entries(PDF_KINDS)) {
      const name = pdfName(task, kind);
      if (name) {
        const view = document.createElement('button');
        view.className = 'pdf-link';
        view.title = `${kind.label}: ${name}` +
          (name !== task[kind.field] ? ` (uploaded as ${task[kind.field]})` : '');
        // HTML and Python files show their type, e.g. "💻 Submission · PY"
        view.textContent = isPdfName(name)
          ? `${kind.icon} ${kind.display}`
          : `💻 ${kind.display} · ${fileExt(name).toUpperCase()}`;
        view.addEventListener('click', () => openPdf(kind.key(task.id), name, kindId));
        pdf.append(view);
        addFileMenu(view, kind.key(task.id), name, () => removeTaskFile(task, kind), kindId);
      } else if (!kind.afterSubmit || task.status === 'submitted') {
        const attach = document.createElement('button');
        attach.className = 'pdf-attach';
        attach.textContent = `+ ${kind.label}`;
        if (kind.types) attach.title = `A PDF, HTML or Python (.py) file`;
        attach.addEventListener('click', () => choosePdf(task, kind));
        pdf.append(attach);
        if (kind.scannable && window.files?.scanPdf) {
          const scan = document.createElement('button');
          scan.className = 'pdf-attach pdf-scan';
          scan.textContent = '📷 Scan';
          scan.title = `Scan your ${kind.label.toLowerCase()} with the camera`;
          scan.addEventListener('click', () => scanPdf(task, kind));
          pdf.append(scan);
        }
      }
    }
    // The course's notes, so they can be opened straight from the task (added in Courses).
    // Same row as the task's PDFs, which wraps onto more lines only when it doesn't fit.
    const taskCourse = courseOf(task);
    const several = (taskCourse?.files?.length || 0) > 1;
    (taskCourse?.files || []).forEach((file, i) => {
      const view = document.createElement('button');
      view.className = 'pdf-link course-notes-link';
      view.title = `Course notes: ${file.name}`;
      // Numbered when a course has more than one set, so they can be told apart
      view.textContent = several ? `📚 Notes ${i + 1}` : '📚 Notes';
      const ranges = task.notesRanges?.[file.id] || '';
      // Opens at the page picked, or else the first page the sheet covers
      const page = task.notesPages?.[file.id] || Number(ranges.match(/\d+/)?.[0]) || undefined;
      view.addEventListener('click', () => openPdf(noteKey(taskCourse, file), file.name, 'notes', page));
      addFileMenu(view, noteKey(taskCourse, file), file.name, null, 'notes', page);
      pdf.append(view);
      // The page these notes open at from this task. Not on Android, whose PDF viewers can't be
      // told a page to open at (tested: Google's ignores one set in the file).
      if (window.files?.noOpenAtPage) return;
      const pick = document.createElement('button');
      pick.className = 'pdf-attach notes-page' + (page || ranges ? ' set' : '');
      // e.g. "pp. 12–18, 23" (opening at 12), or "p. 14 · pp. 12–18" when it opens part way in
      const covers = ranges && (/[,–]/.test(ranges) ? `pp. ${ranges}` : `p. ${ranges}`);
      pick.textContent = covers
        ? (page && page !== Number(ranges.match(/\d+/)[0]) ? `p. ${page} · ${covers}` : covers)
        : page ? `p. ${page}` : 'Page';
      const notesName = view.textContent.slice(3);
      pick.title = page || ranges
        ? [page && `${notesName} open at page ${page}.`, ranges && `This sheet covers pages ${ranges}.`, 'Click to change.']
          .filter(Boolean).join(' ')
        : `Pick a page for ${notesName} to open at, and the pages this sheet covers`;
      pick.addEventListener('click', () => pickNotesPage(task, taskCourse, file));
      pdf.append(pick);
    });

    // Ask Claude about the worksheet (claude.js), once it has one
    // The questions done so far, e.g. "✓ 3/8" with a bar filling up. Only while it's mostly complete;
    // the questions ticked are kept for when it is again.
    if (task.status === 'mostly') {
      const q = document.createElement('button');
      q.type = 'button';
      q.addEventListener('click', () => openQuestions(task));
      if (task.questions) {
        const done = task.questionsDone?.length || 0;
        q.className = 'pdf-link questions-chip' + (done === task.questions ? ' all-done' : '');
        q.textContent = `✓ ${done}/${task.questions}`;
        q.title = `${done} of ${task.questions} questions done`;
        const bar = document.createElement('span');
        bar.className = 'questions-bar';
        bar.style.width = `${(100 * done) / task.questions}%`;
        q.append(bar);
      } else {
        q.className = 'pdf-attach';
        q.textContent = '+ Questions';
        q.title = 'Tick off the questions as you do them';
      }
      pdf.append(q);
    }
    // With space to write on: Claude can find where the questions start, for sheets where they
    // can't be found from the text
    if (task.problemName && writingSpace.mode !== 'off' && window.ClaudeTutor) {
      const saved = savedSplits(task);
      const find = document.createElement('button');
      find.type = 'button';
      find.className = 'pdf-attach ask-claude find-splits' + (saved ? ' set' : '');
      find.textContent = saved ? '✦ Questions found' : '✦ Find questions';
      find.title = (saved ? 'Claude found where each question and part starts, for the space to write. Click to find them again. ' :
        'Claude Haiku finds where each question and part starts on the sheet, for the space to write, and saves them. ') +
        'Uses your Claude API key.';
      find.addEventListener('click', () => findSplitsWithClaude(task, find));
      pdf.append(find);
    }
    if (task.problemName && window.ClaudeTutor) pdf.append(ClaudeTutor.taskButton(task));
    info.append(pdf);

    // Its status, as one button that opens a menu of them
    const options = document.createElement('div');
    options.className = 'options';
    const current = STATUSES.find(s => s.id === task.status);
    const statusBtn = document.createElement('button');
    statusBtn.type = 'button';
    statusBtn.className = 'status-btn' + (current ? ' opt-' + current.id : '');
    statusBtn.textContent = current ? current.label : 'Not started';
    statusBtn.title = 'Change its status';
    statusBtn.setAttribute('aria-label', `Status: ${current ? current.label : 'Not started'}`);
    statusBtn.setAttribute('aria-haspopup', 'menu');
    statusBtn.addEventListener('click', () => openMenuBelow(statusBtn,
      [{ id: null, label: 'Not started' }, ...STATUSES].map(s => ({
        label: s.label,
        colour: s.id || 'none',
        checked: (task.status || null) === s.id,
        run: () => {
          if ((task.status || null) === s.id) return;
          task.status = s.id;
          save();
          render();
          if (task.status === 'submitted') showMessage(`✓ ${taskTitle(task)} submitted`);
        },
      }))));
    options.append(statusBtn);

    // Deleting is in the selection bar: tick the task, then Delete
    li.append(info, options);
    document.getElementById('list-' + section).append(li);
  }

  document.getElementById('section-pinned').hidden = counts.pinned === 0;
  for (const section of SECTIONS) {
    document.getElementById('count-' + section).textContent = counts[section];
    if (counts[section] === 0) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = filterCourse ? 'Nothing here for this course.' : `Nothing here for ${TERM_NAMES[settings.term]} term.`;
      if (section === 'submitted') li.textContent = 'Sheets you submit move here.';
      document.getElementById('list-' + section).append(li);
    }
  }
  // Getting started: a course comes first (it has the tutor, notes and calendar), then its sheets
  const firstStep = !filterCourse && counts.incomplete === 0 && counts.submitted === 0 &&
    document.querySelector('#list-incomplete .empty');
  if (firstStep) {
    const noCourses = termCourses().length === 0;
    firstStep.className = 'empty first-step';
    const text = document.createElement('p');
    text.textContent = noCourses
      ? `Start by adding a course for ${TERM_NAMES[settings.term]} term: its name, and if you like its tutor, lecture notes and calendar.`
      : `No sheets for ${TERM_NAMES[settings.term]} term yet. Add one when it's set.`;
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'primary';
    go.textContent = noCourses ? (courses.length ? 'Add a course' : 'Add your first course') : '+ New sheet';
    go.addEventListener('click', () => (noCourses ? openCourses(false) : setAddForm(true)));
    firstStep.replaceChildren(text, go);
  }
  document.getElementById('section-submitted').hidden = !!firstStep && termCourses().length === 0;

  courseOptions(courseSelect, courseSelect.value, true);
  window.Calendar?.render();
  renderCourses();
  renderSelection();
  updateReminders();
  autoCountQuestions();
}

// Deadline reminders
//
// window.reminders comes from preload.js (desktop), mobile.js (Android) or web.js (website):
// - Android is given every coming reminder (`schedule`), and shows them with the app closed.
// - Elsewhere the app has to be running: it checks every so often and shows those now due
//   (`show`). One whose moment passed while the app was closed shows at the next launch, if the
//   deadline is still ahead.

const REMINDER_CHECK_SECONDS = 20;
const REMINDERS_SHOWN = 'remindersShown'; // Kept on this device: the reminders already shown

function reminderLead() {
  const { reminder, reminderAmount: amount, reminderUnit: unit } = settings;
  if (reminder === 'custom') return amount * REMINDER_UNITS[unit];
  return { '1h': 1, '3h': 3, '1d': 24 }[reminder] * REMINDER_UNITS.hours || 0;
}

// "45 minutes", "2 hours 10 minutes", "5 hours", "2 days"
function timeLeft(ms) {
  const minutes = Math.max(1, Math.round(ms / 60e3));
  const say = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (minutes < 60) return say(minutes, 'minute');
  if (minutes < 180 && minutes % 60) return `${say(Math.floor(minutes / 60), 'hour')} ${say(minutes % 60, 'minute')}`;
  const hours = Math.round(minutes / 60);
  return hours % 24 ? say(hours, 'hour') : say(hours / 24, 'day');
}

// Every reminder whose deadline is still ahead, soonest first. `at` is when it shows.
function comingReminders() {
  const lead = reminderLead();
  if (!lead) return [];
  const now = Date.now();
  return tasks.filter(t => t.status !== 'submitted' && inTerm(t)).map(task => {
    const due = new Date(`${task.due}T${task.time || '23:59'}`).getTime();
    return { task, due, at: due - lead, key: `${task.id}|${due - lead}` };
  }).filter(({ task, due, at }) => {
    // Its moment must come after the task was added (ids are timestamps; see nextId) and the
    // time was picked, so neither sets off reminders for a moment that had already gone
    const added = Number(task.id) > 1e14 ? task.id / 1000 : Number(task.id) || 0;
    return due > now && at >= Math.max(added, settings.reminderSince);
  }).sort((a, b) => a.at - b.at);
}

// The time comes first, since phones cut long titles short
function reminderText({ task, due }, when) {
  const tutor = courseOf(task)?.tutor;
  return {
    title: `Due in ${timeLeft(due - when)}: ${taskTitle(task)}`,
    body: `${formatDate(task.due)}${task.time ? ', ' + formatTime(task.time) : ''}. ` +
      `Not submitted yet${tutor ? ` (${tutor})` : ''}.`,
  };
}

let remindersScheduled = null;
let remindersTimer;
function updateReminders(force) {
  if (!window.reminders) return;
  if (!window.reminders.schedule) {
    showDueReminders();
    return;
  }
  if (force) remindersScheduled = null;
  clearTimeout(remindersTimer); // Several changes in a row are handed over once
  remindersTimer = setTimeout(async () => {
    const now = Date.now();
    const list = comingReminders().filter(r => r.at > now)
      .map(r => ({ key: r.key, at: r.at, ...reminderText(r, r.at) }));
    const signature = JSON.stringify(list);
    if (signature === remindersScheduled) return;
    remindersScheduled = signature;
    if (!await window.reminders.schedule(list)) remindersScheduled = null;
  }, 200);
}

let showingReminders = false;
async function showDueReminders() {
  if (showingReminders) return;
  showingReminders = true;
  try {
    const now = Date.now();
    const coming = comingReminders();
    let shown = [];
    try {
      shown = JSON.parse(localStorage.getItem(REMINDERS_SHOWN)) || [];
    } catch {}
    const due = coming.filter(r => r.at <= now && !shown.includes(r.key));
    if (!due.length || await window.reminders.permission() !== 'granted') return;
    // Those whose deadline has passed can be forgotten
    const keys = [...shown.filter(k => coming.some(r => r.key === k)), ...due.map(r => r.key)];
    localStorage.setItem(REMINDERS_SHOWN, JSON.stringify(keys));
    for (const r of due) await window.reminders.show({ key: r.key, ...reminderText(r, now) });
  } catch {
    // Storage or notifications unavailable: nothing to show
  } finally {
    showingReminders = false;
  }
}
if (window.reminders && !window.reminders.schedule) {
  setInterval(showDueReminders, REMINDER_CHECK_SECONDS * 1000);
}

// The menu on every file: right-click, a long press on a touch screen, or the menu key.
// Saving always gives the file itself, never a copy in the colours chosen in Settings (see openPdf).

const fileMenu = document.createElement('div');
fileMenu.id = 'file-menu';
fileMenu.setAttribute('role', 'menu');
fileMenu.hidden = true;
document.body.append(fileMenu);
let fileMenuFor = null; // The file button it was opened from
let fileMenuClosed = { view: null, at: 0 }; // So clicking its button again closes it, not reopens it

function closeFileMenu() {
  if (fileMenuFor) fileMenuClosed = { view: fileMenuFor, at: Date.now() };
  fileMenu.hidden = true;
  fileMenuFor = null;
}

// A menu under a button (the status of a sheet, the calendar's ⋯): clicking the button again closes it
function openMenuBelow(button, items) {
  if (fileMenuClosed.view === button && Date.now() - fileMenuClosed.at < 400) return;
  const box = button.getBoundingClientRect();
  openFileMenu(button, box.right, box.bottom + 4, items, true);
}

// Items: { label, run, danger, checked (a ✓ beside it), colour (a dot, e.g. 'mostly') }
// alignRight: x is where its right edge goes (under the right end of a button)
function openFileMenu(view, x, y, items, alignRight) {
  if (fileMenuFor === view) return; // A long press can also send its own right-click
  fileMenuFor = view;
  fileMenu.replaceChildren(...items.map(({ label, danger, run, checked, colour }) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', checked === undefined ? 'menuitem' : 'menuitemradio');
    if (checked !== undefined) b.setAttribute('aria-checked', String(checked));
    b.textContent = label;
    if (colour) b.dataset.colour = colour;
    b.classList.toggle('danger', !!danger);
    b.addEventListener('click', () => {
      closeFileMenu();
      run();
    });
    return b;
  }));
  fileMenu.hidden = false;
  // The website zooms the whole page on computers (web.js), so positions are scaled to match
  Object.assign(fileMenu.style, { left: '100px', top: '100px' });
  const box = fileMenu.getBoundingClientRect();
  const scale = box.left / 100 || 1;
  if (alignRight) x -= box.width;
  const fit = (at, size, room) => Math.max(4, Math.min(at, room - size - 4)) / scale + 'px';
  fileMenu.style.left = fit(x, box.width, document.documentElement.getBoundingClientRect().width);
  fileMenu.style.top = fit(y, box.height, innerHeight);
  (fileMenu.querySelector('[aria-checked="true"]') || fileMenu.firstChild).focus({ preventScroll: true });
}

// `remove` is left out for files that can't be deleted from here (course notes)
const LONG_PRESS_MS = 500;
// Desktop app: copies the file itself, to paste into an email, a chat or a folder
async function copyFile(key, name) {
  const blob = await getPdf(key) || await remotePdf(key);
  if (!blob) {
    showMessage("That file couldn't be found.", true);
    return;
  }
  showMessage('Copying…', false, null, 30); // Windows takes a second or two
  const { ok } = await window.files.copyFile(name, await blob.arrayBuffer());
  showMessage(ok ? `Copied ${name}` : `Couldn't copy ${name}.`, !ok);
}

// `kind` (one of DARK_FILES) and `page` are what clicking the file opens it with, for Open with
function addFileMenu(view, key, name, remove, kind, page) {
  const canOpenWith = kind && isPdfName(name) && (window.files?.pdfApps || window.files?.openWithChooser);
  view.title += `\nRight-click to ${canOpenWith ? 'open in another app, ' : ''}${window.files?.copyFile ? 'copy, ' : ''}save${remove ? ' or delete' : ''}`;
  const open = (x, y) => openFileMenu(view, x, y, [
    ...(canOpenWith ? [{ label: 'Open with…', run: () => openWithMenu(view, x, y, key, name, kind, page) }] : []),
    ...(kind === 'work' && isPdfName(name) ? [{ label: 'Remove blank space', run: () => removeBlankSpace({ id: tasks.find(t => PDF_KINDS.work.key(t.id) === key)?.id }) }] : []),
    ...(window.files?.copyFile ? [{ label: 'Copy to clipboard', run: () => copyFile(key, name) }] : []),
    { label: window.files?.sharePdf ? 'Save or share' : 'Save', run: () => savePdfCopy(key, name) },
    ...(remove ? [{ label: 'Delete', danger: true, run: remove }] : []),
  ]);
  view.addEventListener('contextmenu', e => {
    e.preventDefault();
    clearTimeout(press);
    // The menu key has no position of its own
    const box = view.getBoundingClientRect();
    if (e.clientX || e.clientY) open(e.clientX, e.clientY);
    else open(box.left, box.bottom);
  });

  // Not every phone turns a long press into a right-click (iPhones don't)
  let press;
  let start = null;
  let pressed = false;
  view.addEventListener('pointerdown', e => {
    pressed = false;
    if (e.pointerType === 'mouse') return;
    start = { x: e.clientX, y: e.clientY };
    clearTimeout(press);
    press = setTimeout(() => {
      pressed = true;
      open(start.x, start.y);
    }, LONG_PRESS_MS);
  });
  view.addEventListener('pointermove', e => {
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) clearTimeout(press);
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
    view.addEventListener(type, () => clearTimeout(press));
  }
  // Letting go after a long press would otherwise open the file too
  view.addEventListener('click', e => {
    if (!pressed) return;
    pressed = false;
    e.stopImmediatePropagation();
  }, true);
}

document.addEventListener('pointerdown', e => {
  if (!fileMenu.hidden && !fileMenu.contains(e.target)) closeFileMenu();
}, true);
// Before anything else that uses these keys, e.g. Escape closing the Courses window behind it
window.addEventListener('keydown', e => {
  if (fileMenu.hidden) return;
  const items = [...fileMenu.children];
  const at = items.indexOf(document.activeElement);
  if (e.key === 'Escape' || e.key === 'Tab') {
    const view = fileMenuFor;
    closeFileMenu();
    view.focus();
  } else if (e.key === 'ArrowDown') items[(at + 1) % items.length].focus();
  else if (e.key === 'ArrowUp') items[(at - 1 + items.length) % items.length].focus();
  else return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);
window.addEventListener('scroll', closeFileMenu, true);
window.addEventListener('resize', closeFileMenu);
window.addEventListener('blur', closeFileMenu);

// Deletes one of a task's files. The file itself is kept until Undo is no longer offered.
function removeTaskFile({ id }, kind) {
  const find = () => tasks.find(t => t.id === id); // Syncing can replace the task meanwhile
  const task = find();
  if (!task?.[kind.field]) return;
  const { [kind.field]: name, [kind.rev]: rev } = task;
  delete task[kind.field];
  delete task[kind.rev];
  save();
  render();
  // The PDF stays stored until the app next starts (cleanUpPdfs), so Undo and Ctrl+Z bring it back
  showMessage(`Deleted ${kind.label.toLowerCase()} for ${taskTitle(task)}`, false, {
    label: 'Undo',
    fn: () => {
      const current = find();
      if (!current || current[kind.field]) return;
      current[kind.field] = name;
      if (rev) current[kind.rev] = rev;
      save();
      render();
    },
  });
}

// Selecting tasks
//
// Ticked tasks from one course can be emailed to its tutor together, with their
// submissions attached, using the course's email template.

const selected = new Set();
const selectionBar = document.getElementById('selection-bar');
const selectionText = document.getElementById('selection-text');
// For the space kept clear around the bar (style.css)
new ResizeObserver(() => {
  document.body.style.setProperty('--bar-height', selectionBar.offsetHeight + 'px');
}).observe(selectionBar);
const draftBtn = document.getElementById('draft-email-btn');
const combinedBtn = document.getElementById('draft-combined-btn');
const pinBtn = document.getElementById('pin-btn');
const deleteTasksBtn = document.getElementById('delete-tasks-btn');

function selectedTasks() {
  return tasks.filter(t => selected.has(t.id));
}

function renderSelection() {
  // Drop tasks that were deleted (here or on another device)
  for (const id of selected) if (!tasks.some(t => t.id === id)) selected.delete(id);
  const picked = selectedTasks();
  selectionBar.hidden = picked.length === 0;
  document.body.classList.toggle('has-selection', picked.length > 0);
  if (!picked.length) return;
  // Unpins if every ticked task is pinned already, otherwise pins them all
  const unpin = picked.every(t => t.pinned);
  pinBtn.textContent = unpin ? 'Unpin' : 'Pin to top';
  pinBtn.title = unpin ? 'Put them back in their own lists' : 'Keep them at the top, even once submitted';
  deleteTasksBtn.title = picked.length === 1 ? 'Delete this task' : `Delete these ${picked.length} tasks`;

  const plan = planEmail(picked);
  // Pinning doesn't need a tutor, so a problem with emailing only stops the email buttons
  selectionText.textContent = plan.problem ||
    `${picked.length} selected · ${joinList(plan.groups.map(g => g.course.name))} · to ${plan.course.tutor || plan.course.email}`;
  selectionBar.classList.toggle('problem', !!plan.problem);
  draftBtn.disabled = !!plan.problem;
  // Merging needs one course, since the merged PDF is named by that course's format
  combinedBtn.hidden = !!plan.problem || picked.length < 2 || plan.groups.length > 1;
}

// Works out whether ticked tasks can go in one email: they must all have courses with the same
// tutor email (one course, or several sharing a tutor). Returns { problem } if not, otherwise
// { course, groups }: the course whose template is used (the one with the most ticked sheets,
// or the first if tied) and the tasks grouped by course, that course first.
function planEmail(picked) {
  if (picked.some(t => !courseOf(t))) {
    return { problem: "Some of these tasks don't have a course, so there's no tutor to email." };
  }
  const byCourse = new Map();
  for (const t of picked) {
    const course = courseOf(t);
    if (!byCourse.has(course)) byCourse.set(course, []);
    byCourse.get(course).push(t);
  }
  const noEmail = [...byCourse.keys()].find(c => !c.email);
  if (noEmail) return { problem: `${noEmail.name} has no tutor email. Add one in Courses.` };
  if (new Set([...byCourse.keys()].map(c => c.email.trim().toLowerCase())).size > 1) {
    return { problem: 'These go to different tutors. Pick sheets for one tutor to email them together.' };
  }

  const bySheet = (a, b) => String(a.sheet || a.text).localeCompare(String(b.sheet || b.text), undefined, { numeric: true });
  // Map keeps first-ticked order, and sort is stable, so ties keep the first course first
  const groups = [...byCourse].map(([course, list]) => ({
    course,
    tasks: list.sort(bySheet),
    sheets: list.map(t => t.sheet || t.text),
  })).sort((a, b) => b.tasks.length - a.tasks.length);
  return { course: groups[0].course, groups };
}

document.getElementById('clear-selection-btn').addEventListener('click', () => {
  selected.clear();
  render();
});
draftBtn.addEventListener('click', () => draftEmail(selectedTasks()));
deleteTasksBtn.addEventListener('click', () => {
  const picked = selectedTasks();
  selected.clear();
  deleteTasks(picked);
});
pinBtn.addEventListener('click', () => {
  const picked = selectedTasks();
  const pin = !picked.every(t => t.pinned);
  for (const t of picked) {
    if (pin) t.pinned = true;
    else delete t.pinned;
  }
  selected.clear();
  save();
  render();
  showMessage(`${picked.length === 1 ? taskTitle(picked[0]) : `${picked.length} tasks`} ${pin ? 'pinned to the top' : 'unpinned'}`);
});
combinedBtn.addEventListener('click', () => draftEmail(selectedTasks(), true));

// Moving the ticked sheets' due dates together, e.g. when a tutorial moves. They stay ticked.
const moveModal = document.getElementById('move-modal');
document.getElementById('move-btn').addEventListener('click', () => {
  const count = selectedTasks().length;
  document.getElementById('move-text').textContent =
    `The ${count} ticked sheet${count === 1 ? '' : 's'} keep${count === 1 ? 's' : ''} ${count === 1 ? 'its' : 'their'} time of day.`;
  moveModal.hidden = false;
  moveModal.querySelector('[data-days="7"]').focus();
});
const closeMove = () => (moveModal.hidden = true);
moveModal.querySelector('.move-choices').addEventListener('click', e => {
  const days = Number(e.target.closest('button')?.dataset.days);
  if (!days) return;
  const picked = selectedTasks();
  const before = picked.map(t => [t.id, t.due]);
  for (const task of picked) task.due = addDays(task.due, days);
  save();
  render();
  closeMove();
  const amount = Math.abs(days) === 7 ? '1 week' : '1 day';
  showMessage(`Moved ${picked.length} sheet${picked.length === 1 ? '' : 's'} ${amount} ${days > 0 ? 'later' : 'earlier'}.`, false, {
    label: 'Undo',
    fn: () => {
      for (const [id, due] of before) {
        const task = tasks.find(t => t.id === id);
        if (task) task.due = due;
      }
      save();
      render();
    },
  });
});
document.getElementById('move-close').addEventListener('click', closeMove);
moveModal.addEventListener('click', e => e.target === moveModal && closeMove());
document.addEventListener('keydown', e => e.key === 'Escape' && !moveModal.hidden && closeMove());

// Builds the email from the course's template with each task's submission attached (under
// the course's file name format), and opens it as a draft: in Outlook on desktop, or the
// phone's email app on Android. Nothing is sent; that's left to you.
// `combined`: the submissions are merged into one PDF, named by the course's format with
// {sheet} as e.g. "1_2", and the template's {Sheets} becomes "1 2" (one course only).
async function draftEmail(picked, combined = false) {
  const { course, groups, problem } = planEmail(picked);
  if (problem || (combined && groups.length > 1)) return;
  const texts = [course.emailSubject || defaultEmailSubject(), course.emailBody || defaultEmailBody(),
    ...groups.map(g => g.course.fileFormat)];
  if (texts.some(needsName)) {
    showMessage('Add your name in Settings first: this email or its file names use it.', true);
    return;
  }
  // Attached course by course, in sheet order
  picked = groups.flatMap(g => g.tasks);
  const blobs = [];
  const missing = [];
  for (const task of picked) {
    const key = PDF_KINDS.work.key(task.id);
    const blob = task.pdfName && (await getPdf(key) || await remotePdf(key));
    if (blob) blobs.push({ task, blob });
    else missing.push(task);
  }

  let attachments;
  if (combined) {
    // A merged PDF named for every sheet must contain every sheet
    if (missing.length) {
      const one = missing.length === 1;
      showMessage(`${sheetLabel(missing.map(t => t.sheet || t.text))} ${one ? 'has' : 'have'} no submission, ` +
        'so the sheets can\'t be combined yet.', true);
      return;
    }
    const code = blobs.filter(b => !isPdfName(pdfName(b.task, PDF_KINDS.work)));
    if (code.length) {
      showMessage(`Only PDFs can be combined, and the submission for ${sheetLabel(code.map(b => b.task.sheet || b.task.text))} ` +
        `${code.length === 1 ? 'is an HTML or Python file' : 'are HTML or Python files'}. Use Draft email instead.`, true);
      return;
    }
    combinedBtn.disabled = true;
    combinedBtn.textContent = 'Combining…';
    try {
      attachments = [{
        name: combinedFileName(course, groups[0].sheets),
        data: await mergePdfs(blobs.map(b => b.blob)),
      }];
    } catch {
      showMessage("Couldn't combine the PDFs. One of them may be damaged or password-protected.", true);
      return;
    } finally {
      combinedBtn.disabled = false;
      combinedBtn.textContent = 'Draft as combined';
    }
  } else {
    attachments = await Promise.all(blobs.map(async ({ task, blob }) =>
      ({ name: pdfName(task, PDF_KINDS.work), data: await blob.arrayBuffer() })));
  }

  const email = {
    to: course.email,
    toName: course.tutor,
    subject: emailSubject(course, groups, combined),
    body: emailBody(course, groups, combined),
    attachments,
  };

  let result;
  if (window.files?.draftEmail) {
    result = await window.files.draftEmail({ ...email, eml: buildEmail(email) }); // Android, website
  } else if (window.files?.openEmailDraft) {
    result = await window.files.openEmailDraft({ ...email, eml: buildEmail(email) }); // Desktop
  } else {
    // In a plain browser (e.g. testing): download the draft
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([buildEmail(email)], { type: 'message/rfc822' }));
    a.download = 'draft.eml';
    a.click();
    URL.revokeObjectURL(a.href);
    result = { ok: true };
  }
  if (!result.ok) {
    showMessage("Couldn't open your email app.", true);
    return;
  }
  if (result.mode === 'cancelled') return; // Share sheet closed: keep the selection

  // What's left to do, which depends on how the draft was opened
  const allPdf = attachments.every(a => isPdfName(a.name));
  const pdfs = attachments.length === 1 ? (allPdf ? 'PDF' : 'file') : `${attachments.length} ${allPdf ? 'PDFs' : 'files'}`;
  let howTo = '';
  if (result.mode === 'mailto' && attachments.length) {
    // Desktop app with an email app that can't be handed attachments (folder opened beside it)
    howTo = ` Drag the ${pdfs} from the folder that opened into it.`;
  } else if (result.mode === 'share') {
    howTo = result.copied
      ? " Pick your email app, then paste the tutor's address (it's copied) into To."
      : ` Pick your email app, and send it to ${result.to}.`;
  } else if (result.mode === 'mailto-downloaded') {
    howTo = ` Your phone can't share these files, so the ${pdfs} ${attachments.length === 1 ? 'was' : 'were'} downloaded: attach ${attachments.length === 1 ? 'it' : 'them'} from Downloads.`;
  } else if (result.mode === 'download') {
    howTo = ` Open the downloaded email file: Outlook opens it as a new email with the ${pdfs} attached.`;
  }

  const n = picked.length;
  const one = missing.length === 1;
  // Described like the email's sheets, so with several courses each sheet names its course
  const missingGroups = groups
    .map(g => ({ course: g.course, sheets: g.tasks.filter(t => missing.includes(t)).map(t => t.sheet || t.text) }))
    .filter(g => g.sheets.length);
  const missingText = missing.length ? describeSheets(missingGroups, groups.length > 1) : '';
  const note = missing.length
    ? ` ${missingText} ${one ? 'has' : 'have'} no submission, so nothing is attached for ${one ? 'it' : 'them'}.`
    : '';
  selected.clear();
  render();
  showMessage(`Email to ${course.tutor} drafted.${howTo}${note}`, missing.length > 0, {
    label: `Mark ${n === 1 ? 'as' : `${n} as`} submitted`,
    fn: () => {
      for (const t of picked) t.status = 'submitted';
      save();
      render();
    },
  }, 30);
}

// Email file (.eml) for desktop mail apps

function wrapBase64(bytes) {
  return bytesToBase64(bytes).replace(/.{1,76}/g, '$&\r\n');
}

// Encodes a header value so names with accents etc. survive
function encodeHeader(text) {
  return /^[\x20-\x7e]*$/.test(text)
    ? text
    : '=?UTF-8?B?' + bytesToBase64(new TextEncoder().encode(text)) + '?=';
}

function buildEmail({ to, toName, subject, body, attachments }) {
  const boundary = '----=_worksheets_' + Date.now().toString(36);
  const lines = [
    // Tells Outlook to open this as an unsent draft rather than a received message
    'X-Unsent: 1',
    `To: "${encodeHeader(toName.replace(/"/g, ''))}" <${to}>`,
    `Subject: ${encodeHeader(subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(new TextEncoder().encode(body.replace(/\r?\n/g, '\r\n'))),
  ];
  for (const a of attachments) {
    const name = encodeHeader(a.name.replace(/"/g, ''));
    lines.push(
      `--${boundary}`,
      `Content-Type: ${fileMime(a.name)}; name="${name}"`,
      `Content-Disposition: attachment; filename="${name}"`,
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(new Uint8Array(a.data)),
    );
  }
  lines.push(`--${boundary}--`, '');
  return lines.join('\r\n');
}

const UNDO_SECONDS = 8;

// Deletes tasks, with Undo for a few seconds. Their PDFs are only removed once that's passed.
function deleteTasks(list) {
  // Remembered with their places, so Undo puts each back where it was
  const removed = list.map(task => ({ task, index: tasks.indexOf(task) })).sort((a, b) => a.index - b.index);
  for (const { task } of removed) tasks.splice(tasks.indexOf(task), 1);
  save();
  render();

  // Their PDFs stay stored until the app next starts (cleanUpPdfs), so Undo and Ctrl+Z bring them back
  showMessage(`Deleted ${list.length === 1 ? taskTitle(list[0]) : `${list.length} tasks`}`, false, {
    label: 'Undo',
    fn: () => {
      for (const { task, index } of removed) tasks.splice(Math.min(index, tasks.length), 0, task);
      save();
      render();
    },
  });
}

// Removes PDFs no task or course uses any more, when the app starts (not before, so undoing
// a deletion brings its PDFs back)
async function cleanUpPdfs() {
  const keys = new Set(storedPdfs().keys());
  for (const key of await pdfStore('readonly', s => s.getAllKeys())) {
    if (!keys.has(key)) deletePdf(key);
  }
}

form.addEventListener('submit', e => {
  e.preventDefault();
  const courseId = courseSelect.value;
  const sheet = sheetInput.value.trim();
  if (tasks.some(t => t.courseId === courseId && t.sheet?.toLowerCase() === sheet.toLowerCase())) {
    showMessage(`${courses.find(c => c.id === courseId).name} sheet ${sheet} is already in your list.`, true);
    return;
  }
  tasks.push({
    id: nextId(),
    sheet,
    due: dueInput.value,
    time: timeInput.value,
    status: null,
    courseId,
  });
  // Remembered as the default for the next sheet in this course
  const course = courses.find(c => c.id === courseId);
  course.lastDue = dueInput.value;
  course.lastTime = timeInput.value;
  save();
  render();
  suggestSheet();
  sheetInput.focus();
});

// + New sheet opens the add form under the header; × or Esc closes it. It stays open after
// adding, for adding several in a row.
const newSheetBtn = document.getElementById('new-sheet-btn');
function setAddForm(open) {
  // From the calendar, the worksheets come back first
  if (open && document.body.classList.contains('calendar-open')) {
    document.querySelector('.view-tab[data-view="worksheets"]').click();
  }
  form.hidden = !open;
  newSheetBtn.setAttribute('aria-expanded', String(open));
  newSheetBtn.classList.toggle('open', open);
  if (open) (courseSelect.value ? sheetInput : courseSelect).focus();
}
newSheetBtn.addEventListener('click', () => setAddForm(form.hidden));
document.getElementById('add-cancel').addEventListener('click', () => {
  setAddForm(false);
  newSheetBtn.focus();
});
form.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  e.stopPropagation();
  setAddForm(false);
  newSheetBtn.focus();
});
// On a phone the filters and New sheet sit under the header, above the list
const headerTools = document.getElementById('header-tools');
const narrow = matchMedia('(max-width: 640px)');
const placeHeaderTools = () => {
  if (narrow.matches) form.before(headerTools);
  else document.querySelector('header h1').after(headerTools);
};
placeHeaderTools();
narrow.addEventListener('change', placeHeaderTools);

// Changing when a sheet is due: its due date, on the task, opens this
const dueModal = document.getElementById('due-modal');
const dueDate = document.getElementById('due-date');
const dueTime = document.getElementById('due-time');
let dueTaskId = null;
function openDue(task) {
  dueTaskId = task.id;
  document.getElementById('due-task').textContent = taskTitle(task);
  dueDate.value = task.due;
  dueTime.value = task.time || '';
  dueModal.hidden = false;
  dueDate.focus();
}
function closeDue() {
  dueModal.hidden = true;
  dueTaskId = null;
}
dueModal.querySelector('form').addEventListener('submit', e => {
  e.preventDefault();
  // Found again by id, in case sync replaced it while this was open
  const task = tasks.find(t => t.id === dueTaskId);
  if (task && isDate(dueDate.value)) {
    task.due = dueDate.value;
    if (isTime(dueTime.value)) task.time = dueTime.value;
    else delete task.time;
    save();
    render(); // Re-sorts the list, and moves its reminder
  }
  closeDue();
});
document.getElementById('due-close').addEventListener('click', closeDue);
dueModal.addEventListener('click', e => e.target === dueModal && closeDue());
document.addEventListener('keydown', e => e.key === 'Escape' && !dueModal.hidden && closeDue());

// Ticking off a sheet's questions: task.questions is how many there are, task.questionsDone the
// numbers of those done
const MAX_QUESTIONS = 60;
const questionsModal = document.getElementById('questions-modal');
const questionsNumber = document.getElementById('questions-number');
const questionsGrid = document.getElementById('questions-grid');
const questionsClaude = document.getElementById('questions-claude');
let questionsTaskId = null;
const questionsTask = () => tasks.find(t => t.id === questionsTaskId); // As it is now (sync may replace it)
function openQuestions(task) {
  questionsTaskId = task.id;
  document.getElementById('questions-task').textContent = taskTitle(task);
  questionsNumber.value = task.questions || '';
  questionsClaude.hidden = !(task.problemName && window.ClaudeTutor);
  showQuestions();
  questionsModal.hidden = false;
  if (!task.questions) questionsNumber.focus();
}
function closeQuestions() {
  questionsModal.hidden = true;
  questionsTaskId = null;
}
function showQuestions() {
  const task = questionsTask();
  const count = task?.questions || 0;
  const done = new Set(task?.questionsDone || []);
  questionsGrid.innerHTML = '';
  for (let n = 1; n <= count; n++) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = n;
    b.setAttribute('aria-pressed', String(done.has(n)));
    b.setAttribute('aria-label', `Question ${n}`);
    b.addEventListener('click', () => {
      const t = questionsTask();
      if (!t) return;
      const now = new Set(t.questionsDone || []);
      if (now.has(n)) now.delete(n);
      else now.add(n);
      if (now.size) t.questionsDone = [...now].sort((a, c) => a - c);
      else delete t.questionsDone;
      save();
      render();
      showQuestions();
      questionsGrid.children[n - 1]?.focus();
    });
    questionsGrid.append(b);
  }
  document.getElementById('questions-progress').textContent = count ? `${done.size} of ${count} done` : 'How many questions are on this sheet?';
  document.getElementById('questions-clear').hidden = !done.size;
}
// Sets how many questions a sheet has (0 for none), keeping the ticks that still fit
function setQuestions(task, count) {
  if (count) {
    task.questions = count;
    const done = (task.questionsDone || []).filter(n => n <= count);
    if (done.length) task.questionsDone = done;
    else delete task.questionsDone;
  } else {
    delete task.questions;
    delete task.questionsDone;
  }
}
questionsNumber.addEventListener('change', () => {
  const task = questionsTask();
  const n = Number(questionsNumber.value);
  if (!task) return;
  if (questionsNumber.value !== '' && !(Number.isInteger(n) && n >= 1 && n <= MAX_QUESTIONS)) {
    questionsNumber.value = task.questions || '';
    showMessage(`Pick a whole number of questions from 1 to ${MAX_QUESTIONS}.`, true);
    return;
  }
  setQuestions(task, questionsNumber.value === '' ? 0 : n);
  save();
  render();
  showQuestions();
});
document.getElementById('questions-clear').addEventListener('click', () => {
  const task = questionsTask();
  if (!task) return;
  delete task.questionsDone;
  save();
  render();
  showQuestions();
});
// Claude Haiku counts the questions on the problem sheet
async function countQuestions() {
  const claude = window.ClaudeTutor;
  const task = questionsTask();
  if (!claude || !task?.problemName) return;
  if (!claude.connected()) {
    claude.connect(countQuestions);
    return;
  }
  questionsClaude.disabled = true;
  questionsClaude.textContent = 'Counting…';
  try {
    const { count, cost } = await claude.countQuestions(
      { key: PDF_KINDS.problem.key(task.id), name: task.problemName },
      text => showMessage(text, false, null, 600),
    );
    const now = tasks.find(t => t.id === task.id);
    if (now) {
      setQuestions(now, count);
      save();
      render();
    }
    if (questionsTaskId === task.id) {
      questionsNumber.value = count;
      showQuestions();
    }
    showMessage(`Claude counted ${count} question${count === 1 ? '' : 's'} (cost ${cost}).`);
  } catch (e) {
    showMessage(claude.explain(e), true);
  } finally {
    questionsClaude.disabled = false;
    questionsClaude.textContent = '✦ Count with Claude';
  }
}
questionsClaude.addEventListener('click', countQuestions);

// With "Count questions automatically" on and Claude connected, Claude Haiku counts the questions
// on every sheet with a problem sheet and no count yet, one at a time: those already added, and
// new ones as they're added (render calls this). Submitted sheets are skipped. A sheet it can't
// count isn't tried again until the app is next opened.
const countTried = new Set();
let autoCounting = false;
async function autoCountQuestions() {
  const claude = window.ClaudeTutor;
  const wanted = () => settings.autoCount === 'on' && claude?.connected();
  if (autoCounting || !wanted()) return;
  autoCounting = true;
  let counted = 0;
  let usd = 0;
  try {
    // Started after render has finished, so it doesn't run inside it
    await new Promise(r => setTimeout(r, 1500));
    for (;;) {
      if (!wanted()) break;
      const task = tasks.find(t => t.problemName && !t.questions && t.status !== 'submitted' && !countTried.has(t.id));
      if (!task) break;
      countTried.add(task.id);
      try {
        const result = await claude.countQuestions({ key: PDF_KINDS.problem.key(task.id), name: task.problemName }, () => {});
        usd += result.usd;
        const now = tasks.find(t => t.id === task.id);
        if (now && !now.questions) {
          setQuestions(now, result.count);
          save();
          counted++;
        }
      } catch (e) {
        console.warn(`Couldn't count the questions on ${taskTitle(task)}:`, e);
        // No key, or the key stopped working: stop until next time
        if (!claude.connected() || e?.status === 401 || e?.status === 403) break;
      }
    }
  } finally {
    autoCounting = false;
  }
  if (counted) {
    render();
    showMessage(`Claude counted the questions on ${counted} sheet${counted === 1 ? '' : 's'} (cost ${claude.dollars(usd)}).`);
  }
}
document.getElementById('questions-close').addEventListener('click', closeQuestions);
questionsModal.addEventListener('click', e => e.target === questionsModal && closeQuestions());
document.addEventListener('keydown', e => e.key === 'Escape' && !questionsModal.hidden && closeQuestions());

// Pre-fills the next sheet number for the chosen course (one more than the highest so far)
function suggestSheet() {
  const numbers = tasks
    .filter(t => t.courseId === courseSelect.value && /^\d+$/.test(t.sheet || ''))
    .map(t => Number(t.sheet));
  sheetInput.value = courseSelect.value && numbers.length ? Math.max(...numbers) + 1 : '';
}

// When a course is picked, fill in its next sheet and the date and time of its last submission
function applyCourseDefaults() {
  suggestSheet();
  const course = courses.find(c => c.id === courseSelect.value);
  if (course?.lastDue) dueInput.value = course.lastDue;
  if (course?.lastTime) timeInput.value = course.lastTime;
}

// Courses

const coursesModal = document.getElementById('courses-modal');
const courseList = document.getElementById('course-list');
const courseForm = document.getElementById('course-form');
// Set when the modal was opened from "+ New course…", so the new course gets selected
let pickNewCourse = false;

const newCourse = document.getElementById('new-course');
function openCourses(fromPicker) {
  renderCourses(); // The default email shown may have changed in Settings
  pickNewCourse = fromPicker;
  coursesModal.hidden = false;
  newCourse.open = fromPicker || termCourses().length === 0;
  if (newCourse.open) document.getElementById('course-name').focus();
}

function closeCourses() {
  coursesModal.hidden = true;
  if (courseSelect.value === NEW_COURSE) courseSelect.value = '';
  pickNewCourse = false;
}

document.getElementById('courses-btn').addEventListener('click', () => openCourses(false));
document.getElementById('courses-close').addEventListener('click', closeCourses);
coursesModal.addEventListener('click', e => {
  if (e.target === coursesModal) closeCourses();
});

let lastCourse = '';
courseSelect.addEventListener('focus', () => (lastCourse = courseSelect.value));
courseSelect.addEventListener('change', () => {
  if (courseSelect.value === NEW_COURSE) {
    courseSelect.value = lastCourse;
    openCourses(true);
  } else {
    lastCourse = courseSelect.value;
    applyCourseDefaults();
  }
});

courseForm.addEventListener('submit', e => {
  e.preventDefault();
  const course = {
    id: 'c' + nextId(),
    name: document.getElementById('course-name').value.trim(),
    tutor: document.getElementById('course-tutor').value.trim(),
    email: document.getElementById('course-email').value.trim(),
    notes: document.getElementById('course-notes').value.trim(),
    fileFormat: document.getElementById('course-format').value.trim(),
    term: settings.term,
  };
  courses.push(course);
  save();
  courseForm.reset();
  newCourse.open = false;
  openCourseCards.add(course.id); // Shown open, to add its notes
  render();
  if (pickNewCourse) {
    courseSelect.value = course.id;
    lastCourse = course.id;
    closeCourses();
    applyCourseDefaults();
    sheetInput.focus();
  }
});

// A course's tasks with problem sheets, in the order they're set: by sheet number, then due date
function courseSheets(course) {
  const number = t => (Number.isFinite(parseFloat(t.sheet)) ? parseFloat(t.sheet) : Infinity);
  return tasks.filter(t => t.courseId === course.id && t.problemName)
    .sort((a, b) => number(a) - number(b) || a.due.localeCompare(b.due) || (a.time || '').localeCompare(b.time || ''));
}

// Asks Claude Haiku where each of a course's problem sheets is in its notes, and saves the page
// each opens at and the pages it covers, replacing those set before (Undo puts them back)
async function findNotesPages(course, button) {
  const claude = window.ClaudeTutor;
  if (!claude) return;
  if (!claude.connected()) {
    claude.connect(() => findNotesPages(course, button));
    return;
  }
  const sheets = courseSheets(course);
  const notes = course.files || [];
  button.disabled = true;
  button.textContent = 'Finding pages…';
  try {
    const { results, questions, cost } = await claude.findNotesPages(
      notes.map(f => ({ id: f.id, key: noteKey(course, f), name: f.name })),
      sheets.map(t => ({ id: t.id, key: PDF_KINDS.problem.key(t.id), name: t.problemName, title: taskTitle(t) })),
      text => showMessage(text, false, null, 600),
    );
    // That can take a minute, and meanwhile sync may have replaced the tasks and course with
    // newer copies (or removed them), so the answer goes on the ones there now
    const liveCourse = courses.find(c => c.id === course.id);
    const liveNotes = (liveCourse?.files || []).filter(f => notes.some(n => n.id === f.id));
    const liveSheets = sheets.map(s => tasks.find(t => t.id === s.id)).filter(Boolean);
    const found = liveSheets.filter(t => results.some(r => r.sheet === String(t.id))).length;
    if (!found) {
      // Nothing to go on, so the pages already there are kept
      showMessage(`Claude couldn't find these sheets in the notes, so nothing was changed (cost ${cost}).`, true, null, 10);
      render();
      return;
    }
    const before = liveSheets.map(t => [t.id, t.notesPages, t.notesRanges]);
    const counted = [];
    for (const task of liveSheets) {
      const q = questions.find(x => x.sheet === String(task.id));
      if (q && !task.questions) {
        setQuestions(task, q.count);
        counted.push(task.id);
      }
      const mine = results.filter(r => r.sheet === String(task.id));
      for (const f of liveNotes) {
        const r = mine.find(x => x.notes === String(f.id));
        setNotesFields(task, f.id, r?.page, r?.ranges);
      }
    }
    save();
    render();
    showMessage(`Found notes pages for ${found} of ${liveSheets.length} sheet${liveSheets.length === 1 ? '' : 's'} (cost ${cost}).`, false, {
      label: 'Undo',
      fn: () => {
        for (const [id, pages, ranges] of before) {
          const task = tasks.find(t => t.id === id);
          if (!task) continue;
          if (counted.includes(id)) setQuestions(task, 0);
          for (const [field, value] of [['notesPages', pages], ['notesRanges', ranges]]) {
            if (value) task[field] = value;
            else delete task[field];
          }
        }
        save();
        render();
      },
    }, 15);
  } catch (e) {
    showMessage(claude.explain(e), true);
    render();
  }
}

// The course cards that are open, kept through redrawing (by course id, and id + ':email')
const openCourseCards = new Set();

// A labelled field in a course card
function courseField(label, control, extra) {
  const field = document.createElement('label');
  field.className = 'field';
  const name = document.createElement('span');
  name.textContent = label;
  field.append(name, control);
  if (extra) field.append(extra);
  return field;
}

function renderCourses() {
  // Redrawing replaces the fields, so the one being typed in is focused again afterwards
  const focused = courseList.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
  courseList.innerHTML = '';
  const shown = termCourses();
  if (shown.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty';
    const elsewhere = courses.length;
    li.textContent = `No ${TERM_NAMES[settings.term]} term courses yet. Add one below` +
      (elsewhere ? ', or switch term in the menu to see the others.' : '.');
    courseList.append(li);
  }
  for (const course of shown) {
    const li = document.createElement('li');
    const card = document.createElement('details');
    card.className = 'course-card';
    card.open = openCourseCards.has(course.id);
    card.addEventListener('toggle', () => {
      if (card.open) openCourseCards.add(course.id);
      else openCourseCards.delete(course.id);
    });
    li.append(card);

    const used = tasks.filter(t => t.courseId === course.id).length;
    const noteCount = course.files?.length || 0;
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const summary = document.createElement('summary');
    summary.className = 'course-summary';
    const heading = document.createElement('span');
    heading.className = 'course-heading';
    const title = document.createElement('span');
    title.className = 'course-title';
    title.textContent = course.name;
    const meta = document.createElement('span');
    meta.className = 'course-meta';
    meta.textContent = [course.tutor, plural(used, 'sheet'), noteCount && plural(noteCount, 'notes file')]
      .filter(Boolean).join(' · ');
    heading.append(title, meta);
    const chevron = document.createElement('span');
    chevron.className = 'chevron';
    chevron.setAttribute('aria-hidden', 'true');
    summary.append(heading, chevron);

    const cardBody = document.createElement('div');
    cardBody.className = 'course-body';
    card.append(summary, cardBody);

    const fields = document.createElement('div');
    fields.className = 'course-fields';
    for (const [field, type, label] of [
      ['name', 'text', 'Name'],
      ['tutor', 'text', 'Tutor'],
      ['email', 'email', 'Tutor email'],
    ]) {
      const input = document.createElement('input');
      input.type = type;
      input.value = course[field] || '';
      input.required = field === 'name'; // The tutor's details are only needed to email work
      input.dataset.focus = `${course.id}:${field}`;
      input.addEventListener('change', () => {
        if ((input.required && !input.value.trim()) || !input.checkValidity()) {
          input.value = course[field];
          return;
        }
        course[field] = input.value.trim();
        save();
        render();
      });
      fields.append(courseField(label, input));
    }

    // Moving a course to another term takes its sheets with it
    const term = document.createElement('select');
    term.dataset.focus = `${course.id}:term`;
    for (const t of SETTING_CHOICES.term) term.append(new Option(TERM_NAMES[t], t));
    term.value = courseTerm(course);
    term.addEventListener('change', () => {
      const before = course.term;
      course.term = term.value;
      save();
      render();
      showMessage(`Moved ${course.name} and its ${plural(used, 'sheet')} to ${TERM_NAMES[course.term]} term.`, false, {
        label: 'Undo',
        fn: () => {
          if (before) course.term = before;
          else delete course.term;
          save();
          render();
        },
      }, 10);
    });
    fields.append(courseField('Term', term));

    const notes = document.createElement('textarea');
    notes.className = 'course-notes';
    notes.rows = 2;
    notes.placeholder = 'Optional, e.g. upload to Moodle, print and hand in…';
    notes.value = course.notes || '';
    notes.dataset.focus = `${course.id}:notes`;
    notes.addEventListener('change', () => {
      course.notes = notes.value.trim();
      save();
      render();
    });

    const format = document.createElement('input');
    format.type = 'text';
    format.className = 'course-format';
    format.placeholder = 'Optional, e.g. {FirstName}_{LastName}_IntroCalculus_{sheet}.pdf';
    format.title = '{sheet} is replaced with the sheet number, and {FirstName}, {LastName}, {FirstInitial} and {LastInitial} with yours from Settings. HTML and Python submissions keep their own extension (.html, .py)';
    format.value = course.fileFormat || '';
    format.dataset.focus = `${course.id}:format`;
    const preview = document.createElement('div');
    preview.className = 'format-preview';
    const showPreview = () => (preview.textContent = formatPreview(format.value));
    showPreview();
    format.addEventListener('input', showPreview);
    format.addEventListener('change', () => {
      course.fileFormat = format.value.trim();
      save();
      render();
    });

    const files = document.createElement('div');
    files.className = 'pdf course-files';
    for (const file of course.files || []) {
      const view = document.createElement('button');
      view.type = 'button';
      view.className = 'pdf-link';
      view.title = `Course notes: ${file.name}`;
      view.textContent = `📚 ${file.name}`;
      view.addEventListener('click', () => openPdf(noteKey(course, file), file.name, 'notes'));
      addFileMenu(view, noteKey(course, file), file.name, null, 'notes');
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'pdf-remove';
      remove.title = 'Remove these notes';
      remove.textContent = '×';
      remove.addEventListener('click', async () => {
        // The PDF stays stored until the app next starts, so Ctrl+Z brings it back
        course.files = course.files.filter(f => f.id !== file.id);
        save();
        render();
      });
      files.append(view, remove);
    }
    const attach = document.createElement('button');
    attach.type = 'button';
    attach.className = 'pdf-attach';
    attach.textContent = '+ Course notes';
    attach.title = 'Add lecture notes or other PDFs for this course (you can pick several)';
    attach.addEventListener('click', () => {
      notesCourse = course;
      notesInput.click();
    });
    files.append(attach);
    // Claude Haiku finds each problem sheet's pages in the notes
    if (course.files?.length) {
      const sheets = courseSheets(course);
      const find = document.createElement('button');
      find.type = 'button';
      find.className = 'pdf-attach find-pages';
      find.textContent = '✦ Find notes pages';
      find.disabled = !sheets.length;
      find.title = sheets.length
        ? `Claude Haiku reads these notes and the ${sheets.length} problem sheet${sheets.length === 1 ? '' : 's'} on this course's tasks, ` +
          'and sets the page each sheet\'s notes open at and the pages it covers. You can change them on each task (the Page button). Uses your Claude API key.'
        : 'Add problem sheets to this course\'s tasks first, then Claude can find their pages in the notes';
      find.addEventListener('click', () => findNotesPages(course, find));
      files.append(find);
    }

    const filesField = document.createElement('div');
    filesField.className = 'field';
    const filesLabel = document.createElement('span');
    filesLabel.textContent = 'Lecture notes';
    filesField.append(filesLabel, files);

    const email = document.createElement('details');
    email.className = 'course-email';
    email.open = openCourseCards.has(course.id + ':email');
    email.addEventListener('toggle', () => {
      if (email.open) openCourseCards.add(course.id + ':email');
      else openCourseCards.delete(course.id + ':email');
    });
    const emailSummary = document.createElement('summary');
    emailSummary.textContent = course.emailSubject || course.emailBody ? 'Email (customised)' : 'Email';
    const subject = document.createElement('input');
    subject.type = 'text';
    subject.placeholder = defaultEmailSubject();
    subject.value = course.emailSubject || '';
    subject.title = 'Subject. Leave empty for the default shown in grey.';
    const body = document.createElement('textarea');
    body.rows = 6;
    body.placeholder = defaultEmailBody();
    body.value = course.emailBody || '';
    body.title = 'Message. Leave empty for the default shown in grey.';
    const help = document.createElement('div');
    help.className = 'email-help';
    help.textContent = `Tags: ${EMAIL_TAGS}`;
    const example = document.createElement('pre');
    example.className = 'email-example';
    const showExample = () => {
      const draft = { ...course, emailSubject: subject.value.trim(), emailBody: body.value.trim() };
      const groups = [{ course: draft, sheets: ['3', '4'] }];
      example.textContent = `To: ${course.email}\nSubject: ${emailSubject(draft, groups)}\n\n${emailBody(draft, groups)}`;
    };
    showExample();
    for (const field of [subject, body]) {
      field.addEventListener('input', showExample);
      field.addEventListener('change', () => {
        course.emailSubject = subject.value.trim();
        course.emailBody = body.value.trim();
        save();
        emailSummary.textContent = course.emailSubject || course.emailBody ? 'Email (customised)' : 'Email';
      });
    }
    const exampleLabel = document.createElement('div');
    exampleLabel.className = 'email-help';
    exampleLabel.textContent = 'Example for sheets 3 and 4:';
    email.append(emailSummary, subject, body, help, exampleLabel, example);

    const del = document.createElement('button');
    del.className = 'delete-course';
    del.type = 'button';
    del.textContent = 'Delete course';
    del.title = used ? `Delete course (${plural(used, 'task')} will have no course)` : 'Delete course';
    del.addEventListener('click', () => {
      const losing = [
        used && `${plural(used, 'task')} will be left with no course`,
        noteCount && `its ${noteCount} course notes PDF${noteCount === 1 ? '' : 's'} will be deleted`,
      ].filter(Boolean);
      if (losing.length && !confirm(`Delete "${course.name}"? ${losing.join(', and ')}.`)) return;
      // Its PDFs stay stored until the app next starts, so Ctrl+Z brings them back
      courses = courses.filter(c => c.id !== course.id);
      for (const t of tasks) {
        if (t.courseId !== course.id) continue;
        t.courseId = null;
        t.term = courseTerm(course); // Still shown in the term it was in
      }
      openCourseCards.delete(course.id);
      save();
      render();
    });
    // A copy for another term (e.g. Analysis I into Hilary for Analysis II): the tutor, email text
    // and file name carry over, but not the sheets or notes
    const copyTo = document.createElement('select');
    copyTo.setAttribute('aria-label', 'Term to copy it to');
    const terms = SETTING_CHOICES.term;
    const here = terms.indexOf(courseTerm(course));
    for (const t of [...terms.slice(here + 1), ...terms.slice(0, here)]) copyTo.append(new Option(`${TERM_NAMES[t]} term`, t));
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'copy-course';
    copy.textContent = 'Copy';
    copy.title = 'A new course with the same tutor, email text and file name, for the term picked. Its sheets and notes stay here.';
    copy.addEventListener('click', () => {
      const term = copyTo.value;
      const fresh = {
        id: 'c' + nextId(),
        name: course.name,
        tutor: course.tutor,
        email: course.email,
        notes: course.notes || '',
        ...(course.fileFormat && { fileFormat: course.fileFormat }),
        ...(course.emailSubject && { emailSubject: course.emailSubject }),
        ...(course.emailBody && { emailBody: course.emailBody }),
        term,
      };
      courses.push(fresh);
      save();
      render();
      showMessage(`Copied ${course.name} to ${TERM_NAMES[term]} term. Rename it there if it's changed, e.g. to part II.`, false, {
        label: 'Show',
        fn: () => {
          setTerm(term);
          openCourseCards.add(fresh.id);
          renderCourses();
          courseList.querySelector(`[data-focus="${fresh.id}:name"]`)?.focus();
        },
      }, 10);
    });
    const copyGroup = document.createElement('div');
    copyGroup.className = 'course-copy';
    copyGroup.append(Object.assign(document.createElement('span'), { textContent: 'Copy to' }), copyTo, copy);

    const actions = document.createElement('div');
    actions.className = 'course-actions';
    actions.append(copyGroup, del);

    cardBody.append(fields, courseField('Submission notes', notes), courseField('Submission file name', format, preview),
      filesField, email, actions);
    courseList.append(li);
  }
  if (focused) courseList.querySelector(`[data-focus="${CSS.escape(focused)}"]`)?.focus();
}

// Shows what a format gives for sheet 3, so mistakes are easy to spot while typing
function formatPreview(format) {
  if (!format.trim()) return '';
  SHEET_PLACEHOLDER.lastIndex = 0;
  if (!SHEET_PLACEHOLDER.test(format)) return 'Add {sheet} where the sheet number goes.';
  return (needsName(format) ? 'Add your name in Settings to fill in its tags. ' : '') +
    `Sheet 3 is saved as ${formatFileName(format.trim(), '3')}; ` +
    `sheets 3 and 4 combined as ${formatFileName(format.trim(), '3_4')}`;
}

const newFormat = document.getElementById('course-format');
const newFormatPreview = document.getElementById('course-format-preview');
newFormat.addEventListener('input', () => (newFormatPreview.textContent = formatPreview(newFormat.value)));
courseForm.addEventListener('reset', () => (newFormatPreview.textContent = ''));

// Messages

const message = document.getElementById('message');
let messageTimer;

// action is an optional { label, fn } shown as a button, e.g. Undo
function showMessage(text, isError, action, seconds) {
  message.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = text;
  message.append(span);
  if (action) {
    const btn = document.createElement('button');
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      message.hidden = true;
      action.fn();
    });
    message.append(btn);
  }
  message.className = isError ? 'error' : '';
  message.hidden = false;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => (message.hidden = true), (seconds || (action ? UNDO_SECONDS : 4)) * 1000);
}

// Export / import
//
// Exports are .todo files: JSON holding courses, tasks and PDFs (base64). The one to share leaves
// out progress, submissions and marked work, and has name tags in place of your name. Older .json exports (a plain task array, or
// { tasks, courses }) still import as they are.

const EXPORT_FORMAT = 'todo-export';
const EXPORT_VERSION = 2;

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// Where each task PDF goes in an export, keyed by task id: { [taskId]: { name, data } }.
// Exporting to share includes problem sheets only; exporting everything includes every kind.
// Both include course notes, as `courseNotes: { [courseId]: [{ id, name, data }] }`. Older
// versions of the app ignore the extra fields, so these files still import there (without those PDFs).
const EXPORT_PDF_FIELDS = { problem: 'problemSheets', work: 'submissions', marked: 'markedWork' };

const pdfData = async blob => bytesToBase64(new Uint8Array(await blob.arrayBuffer()));

// `full`: export everything. PDFs that can't be found (attached on another device that hasn't
// uploaded them yet) are left out, and the message says how many.
async function exportTasks(full) {
  if (tasks.length === 0 && courses.length === 0) {
    showMessage('Nothing to export yet.', true);
    return;
  }

  const data = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    // PDF names come back from the PDFs themselves, so they're left out here
    courses: courses.map(({ files, ...c }) => {
      if (full) return c;
      const shared = { ...c };
      for (const field of ['fileFormat', 'emailSubject', 'emailBody']) {
        if (shared[field]) shared[field] = withNameTags(shared[field]);
      }
      return shared;
    }),
    tasks: tasks.map(({ problemName, pdfName, markedName, problemRev, pdfRev, markedRev, ...t }) => {
      if (full) return t;
      const { pinned, questionsDone, ...shared } = t;
      return { ...shared, status: null }; // Everyone starts with nothing done (calendar, notes pages and questions stay)
    }),
  };
  let included = 0;
  let missing = 0;

  for (const [kindId, field] of Object.entries(EXPORT_PDF_FIELDS)) {
    if (!full && kindId !== 'problem') continue;
    const kind = PDF_KINDS[kindId];
    data[field] = {};
    for (const task of tasks) {
      if (!task[kind.field]) continue;
      const key = kind.key(task.id);
      const blob = await getPdf(key) || await remotePdf(key);
      if (!blob) {
        missing++;
        continue;
      }
      data[field][task.id] = { name: task[kind.field], data: await pdfData(blob) };
      included++;
    }
  }

  data.courseNotes = {};
  for (const course of courses) {
    for (const file of course.files || []) {
      const key = noteKey(course, file);
      const blob = await getPdf(key) || await remotePdf(key);
      if (!blob) {
        missing++;
        continue;
      }
      (data.courseNotes[course.id] ||= []).push({ id: file.id, name: file.name, data: await pdfData(blob) });
      included++;
    }
  }

  const name = full ? `worksheets-everything-${today()}.todo` : `tasks-${today()}.todo`;
  if (window.files?.saveExport) {
    // On Android: handed to the share sheet, since there's no downloads folder to save into
    const result = await window.files.saveExport(name, JSON.stringify(data));
    if (!result.ok) showMessage("Couldn't export your tasks.", true);
    return;
  }
  const blob = new Blob([JSON.stringify(data)], { type: 'application/octet-stream' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);

  showMessage(`Exported ${tasks.length} task${tasks.length === 1 ? '' : 's'}` +
    (included ? ` with ${included} PDF${included === 1 ? '' : 's'}.` : '.') +
    (missing ? ` ${missing} PDF${missing === 1 ? '' : 's'} couldn't be found here and ` +
      `${missing === 1 ? "wasn't" : "weren't"} included: open the app on the device that added ` +
      `${missing === 1 ? 'it' : 'them'} so ${missing === 1 ? 'it' : 'they'} can sync, then try again.` : ''),
    missing > 0);
}

// Add to calendar: an .ics file with an event for each deadline to come that isn't submitted, in
// every term. A deadline with a time is a 15-minute event ending then; one without is all day.
// Each event's id is its task's, so calendars that remember them update rather than add again.
function calendarFile() {
  const text = s => String(s).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, m => '\\' + m);
  const pad = n => String(n).padStart(2, '0');
  const local = d => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
  const day = iso => iso.replaceAll('-', '');
  // Lines longer than 75 bytes are folded, as the format asks (by characters, to keep it simple)
  const fold = line => line.match(/.{1,60}/gu).join('\r\n ');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const coming = tasks.filter(t => t.status !== 'submitted' && t.due >= today())
    .sort((a, b) => dueKey(a).localeCompare(dueKey(b)));
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Worksheets//Deadlines//EN', 'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:Worksheets'];
  for (const task of coming) {
    const course = courseOf(task);
    let when;
    if (task.time) {
      const [y, m, d] = task.due.split('-').map(Number);
      const [h, min] = task.time.split(':').map(Number);
      const end = new Date(y, m - 1, d, h, min);
      when = [`DTSTART:${local(new Date(end.getTime() - 15 * 60e3))}`, `DTEND:${local(end)}`];
    } else {
      when = [`DTSTART;VALUE=DATE:${day(task.due)}`, `DTEND;VALUE=DATE:${day(addDays(task.due, 1))}`];
    }
    const about = [course?.notes, course?.email && `Tutor: ${course.tutor} (${course.email})`].filter(Boolean).join('\n');
    lines.push('BEGIN:VEVENT', `UID:task-${task.id}@worksheets`, `DTSTAMP:${stamp}`, ...when,
      `SUMMARY:${text(`Due: ${taskTitle(task)}`)}`, ...(about ? [`DESCRIPTION:${text(about)}`] : []), 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return { count: coming.length, ics: lines.map(fold).join('\r\n') + '\r\n' };
}
document.getElementById('calendar-btn').addEventListener('click', async () => {
  document.getElementById('export-modal').hidden = true;
  const { count, ics } = calendarFile();
  if (!count) {
    showMessage('There are no deadlines to come that need adding.');
    return;
  }
  const name = 'worksheets-deadlines.ics';
  if (window.files?.saveExport) {
    // On Android: the share sheet, to open it in a calendar app
    const result = await window.files.saveExport(name, ics);
    if (!result.ok) showMessage("Couldn't make the calendar file.", true);
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
  showMessage(`Saved ${count} deadline${count === 1 ? '' : 's'} to ${name}. Open it, or import it in your calendar, to add them.`, false, null, 8);
});

// The Export window: pick what to export. It closes once the file is made, so the message
// saying what was exported can be seen.
const exportModal = document.getElementById('export-modal');
const exportChoices = [...exportModal.querySelectorAll('.export-choice:not(#calendar-btn)')];
const closeExport = () => (exportModal.hidden = true);
document.getElementById('export-btn').addEventListener('click', () => {
  exportModal.hidden = false;
  exportChoices[0].focus();
});
document.getElementById('export-close').addEventListener('click', closeExport);
exportModal.addEventListener('click', e => e.target === exportModal && closeExport());
document.addEventListener('keydown', e => e.key === 'Escape' && !exportModal.hidden && closeExport());
for (const btn of exportChoices) {
  btn.addEventListener('click', async () => {
    const label = btn.textContent;
    for (const b of exportChoices) b.disabled = true;
    btn.textContent = 'Exporting…';
    try {
      await exportTasks(btn.id === 'export-all-btn');
    } catch {
      showMessage("Couldn't export your tasks.", true);
    } finally {
      for (const b of exportChoices) b.disabled = false;
      btn.textContent = label;
      closeExport();
    }
  });
}

const importFile = document.getElementById('import-file');
document.getElementById('import-btn').addEventListener('click', () => importFile.click());

importFile.addEventListener('change', async () => {
  const file = importFile.files[0];
  importFile.value = '';
  if (file) await importText(await file.text());
});

// Double-clicking a .todo file opens the app, which passes the file in here
window.files?.onImportFile(file => importText(file.text));

async function importText(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    showMessage("That file isn't a valid task export.", true);
    return;
  }
  // Oldest exports were a plain array of tasks with no courses
  const incomingTasks = Array.isArray(data) ? data : data?.tasks;
  const incomingCourses = Array.isArray(data?.courses) ? data.courses : [];
  // Each kind's PDFs, as { [taskId]: { name, data } }; older exports only have problem sheets
  const incomingPdfs = {};
  for (const [kindId, field] of Object.entries(EXPORT_PDF_FIELDS)) {
    incomingPdfs[kindId] = data && typeof data[field] === 'object' && data[field] ? data[field] : {};
  }
  const incomingNotes = data && typeof data.courseNotes === 'object' && data.courseNotes ? data.courseNotes : {};
  if (!Array.isArray(incomingTasks)) {
    showMessage("That file isn't a valid task export.", true);
    return;
  }
  if (data.format === EXPORT_FORMAT && data.version > EXPORT_VERSION) {
    showMessage('That file was made by a newer version of the app. Please update to import it.', true);
    return;
  }

  const courseIds = new Set(courses.map(c => c.id));
  let addedCourses = 0;
  let filledIn = 0; // Courses and tasks already here given a calendar, notes pages or questions
  for (const c of incomingCourses) {
    if (!c || typeof c.id !== 'string' || typeof c.name !== 'string') continue;
    if (courseIds.has(c.id)) {
      // Already here: adds lectures, tutorials and classes it doesn't have, and the block if it has none
      const course = courses.find(x => x.id === c.id);
      const calendar = window.Calendar ? Calendar.cleanCourse(c) : {};
      const have = new Set((course.events || []).map(e => e.id));
      const newEvents = (calendar.events || []).filter(e => !have.has(e.id));
      let changed = false;
      if (newEvents.length) {
        (course.events ||= []).push(...newEvents);
        changed = true;
      }
      if (calendar.block && !course.block?.length) {
        course.block = calendar.block;
        if (calendar.blockSkips) course.blockSkips = calendar.blockSkips;
        changed = true;
      }
      if (changed) filledIn++;
      continue;
    }
    courses.push({
      id: c.id,
      name: c.name,
      tutor: String(c.tutor || ''),
      email: String(c.email || ''),
      notes: String(c.notes || ''),
      ...(typeof c.fileFormat === 'string' && c.fileFormat && { fileFormat: c.fileFormat }),
      ...(typeof c.emailSubject === 'string' && c.emailSubject && { emailSubject: c.emailSubject }),
      ...(typeof c.emailBody === 'string' && c.emailBody && { emailBody: c.emailBody }),
      ...(isDate(c.lastDue) && { lastDue: c.lastDue }),
      ...(isTime(c.lastTime) && { lastTime: c.lastTime }),
      ...(isTerm(c.term) && { term: c.term }),
      ...(window.Calendar ? Calendar.cleanCourse(c) : {}),
    });
    courseIds.add(c.id);
    addedCourses++;
  }

  // Saves a PDF from the file under `key`; returns true if it was saved
  async function importPdf(key, entry) {
    if (!entry || typeof entry.name !== 'string' || typeof entry.data !== 'string') return false;
    try {
      await putPdf(key, new Blob([base64ToBytes(entry.data)], { type: fileMime(entry.name) }));
      return true;
    } catch {
      return false;
    }
  }

  let addedPdfs = 0;
  // Adds each of a task's PDFs from the file that the task doesn't have yet
  async function importTaskPdfs(task) {
    for (const [kindId, kind] of Object.entries(PDF_KINDS)) {
      const entry = incomingPdfs[kindId][task.id];
      if (task[kind.field] || !await importPdf(kind.key(task.id), entry)) continue;
      task[kind.field] = entry.name;
      task[kind.rev] = Date.now();
      addedPdfs++;
    }
  }

  // Course notes, for new and existing courses, skipping files already there
  for (const [courseId, files] of Object.entries(incomingNotes)) {
    const course = courses.find(c => c.id === courseId);
    if (!course || !Array.isArray(files)) continue;
    course.files ||= [];
    for (const f of files) {
      if (!f || typeof f.id !== 'number' || course.files.some(x => x.id === f.id)) continue;
      if (!await importPdf(noteKey(course, f), f)) continue;
      course.files.push({ id: f.id, name: f.name });
      addedPdfs++;
    }
  }

  // The pages a task's notes open at: { notesPages: { [note file id]: page } }, or nothing
  const notesPagesFrom = saved => {
    const pages = Object.fromEntries(Object.entries(saved && typeof saved === 'object' ? saved : {})
      .filter(([, n]) => Number.isInteger(n) && n > 1 && n <= MAX_PAGE));
    return Object.keys(pages).length ? { notesPages: pages } : {};
  };
  // The pages a sheet covers in each set of notes: { notesRanges: { [note file id]: "12–18" } }
  const notesRangesFrom = saved => {
    const ranges = Object.fromEntries(Object.entries(saved && typeof saved === 'object' ? saved : {})
      .map(([id, r]) => [id, typeof r === 'string' && r.length <= 200 ? tidyPageRanges(r) : null])
      .filter(([, r]) => r));
    return Object.keys(ranges).length ? { notesRanges: ranges } : {};
  };
  // How many questions a sheet has and which are done: { questions, questionsDone }, or nothing
  const questionsFrom = t => {
    const count = t.questions;
    if (!Number.isInteger(count) || count < 1 || count > MAX_QUESTIONS) return {};
    const done = Array.isArray(t.questionsDone)
      ? [...new Set(t.questionsDone.filter(n => Number.isInteger(n) && n >= 1 && n <= count))].sort((a, b) => a - b) : [];
    return { questions: count, ...(done.length && { questionsDone: done }) };
  };
  const validStatuses = STATUSES.map(s => s.id);
  let added = 0;
  for (const t of incomingTasks) {
    if (!t || !isDate(t.due)) continue;
    // Tasks are sheets now, but older exports have typed text instead
    const hasSheet = typeof t.sheet === 'string' && t.sheet.trim() !== '';
    if (!hasSheet && typeof t.text !== 'string') continue;

    // A task already in the list isn't duplicated, but gets any PDFs it lacks
    const existing = tasks.find(e => e.id === t.id);
    if (existing) {
      // Its notes pages and number of questions, if it has none
      const filled = {
        ...(!existing.notesPages && notesPagesFrom(t.notesPages)),
        ...(!existing.notesRanges && notesRangesFrom(t.notesRanges)),
        ...(!existing.questions && questionsFrom({ questions: t.questions })),
      };
      if (Object.keys(filled).length) {
        Object.assign(existing, filled);
        filledIn++;
      }
      await importTaskPdfs(existing);
      continue;
    }

    const task = {
      id: typeof t.id === 'number' ? t.id : nextId(),
      ...(hasSheet ? { sheet: t.sheet.trim() } : { text: t.text }),
      due: t.due,
      ...(isTime(t.time) && { time: t.time }),
      status: validStatuses.includes(t.status) ? t.status : null,
      courseId: courseIds.has(t.courseId) ? t.courseId : null,
      ...(isTerm(t.term) && { term: t.term }),
      ...notesPagesFrom(t.notesPages),
      ...notesRangesFrom(t.notesRanges),
      ...questionsFrom(t),
    };
    await importTaskPdfs(task);
    tasks.push(task);
    added++;
  }
  save();
  render();

  const parts = [];
  if (added) parts.push(`${added} task${added === 1 ? '' : 's'}`);
  if (addedCourses) parts.push(`${addedCourses} course${addedCourses === 1 ? '' : 's'}`);
  if (addedPdfs) parts.push(`${addedPdfs} PDF${addedPdfs === 1 ? '' : 's'}`);
  if (filledIn) parts.push(`the calendar, notes pages or questions of ${filledIn} course${filledIn === 1 ? '' : 's'} and sheet${filledIn === 1 ? '' : 's'} you had`);
  showMessage(parts.length ? `Imported ${parts.join(', ')}.` : 'Nothing new to import.');
}

// Updates
//
// window.updates comes from preload.js (desktop) or mobile.js (Android). The Update button
// only appears once a newer release is found on GitHub.

const UPDATE_CHECK_HOURS = 6;
const updateBtn = document.getElementById('update-btn');
let updateVersion = null;

function showUpdateButton() {
  updateBtn.textContent = `Update to ${updateVersion}`;
  updateBtn.disabled = false;
  updateBtn.hidden = false;
}

async function checkForUpdate() {
  if (!window.updates || updateVersion) return;
  updateVersion = await window.updates.check();
  if (updateVersion) showUpdateButton();
}

updateBtn.addEventListener('click', async () => {
  updateBtn.disabled = true;
  updateBtn.textContent = 'Downloading…';
  const result = await window.updates.install(updateVersion);
  if (!result.ok) showMessage("Couldn't download the update. Check your connection and try again.", true);
  // On desktop the app closes to install. On Android the installer opens, and the button
  // comes back in case it was cancelled.
  showUpdateButton();
});

window.updates?.onProgress(percent => {
  if (updateBtn.disabled) updateBtn.textContent = `Downloading… ${percent}%`;
});
window.addEventListener('online', checkForUpdate);
setInterval(checkForUpdate, UPDATE_CHECK_HOURS * 60 * 60 * 1000);

// Website only: asks the browser to keep what's saved here (it may otherwise clear it when space
// runs low, PDFs included). If it won't, and nothing is syncing, a reminder to back up comes
// at most every two weeks. The apps keep their data in their own storage, which isn't cleared.
const BACKUP_NUDGE_STORAGE = 'backupNudgedAt';
const BACKUP_NUDGE_DAYS = 14;
async function keepStorage() {
  if (!onWebsite() || !navigator.storage?.persist) return;
  const kept = (await navigator.storage.persisted().catch(() => false)) || (await navigator.storage.persist().catch(() => false));
  if (kept) return;
  // After sign-in has had a moment to come back
  setTimeout(() => {
    if (user || !(tasks.length || courses.length)) return;
    const last = Number(localStorage.getItem(BACKUP_NUDGE_STORAGE)) || 0;
    if (Date.now() - last < BACKUP_NUDGE_DAYS * 24 * 60 * 60 * 1000) return;
    localStorage.setItem(BACKUP_NUDGE_STORAGE, String(Date.now()));
    showMessage('Your browser may clear what this site saves. Sign in to sync it, or export a backup.', false,
      { label: 'Export', fn: () => document.getElementById('export-btn').click() }, 15);
  }, 5000);
}

dueInput.value = today();
if (courses.map(carryOverNotesPages).some(Boolean)) save();
switchTermByDate();
render();
undoStack.length = 0; // Nothing from opening the app to undo
cleanUpPdfs();
startCloud();
keepStorage();

// Pop-ups are dialogs to screen readers, named by their heading. Those made later (Claude's, the
// code viewer) are marked as they're added.
let dialogCount = 0;
function markDialogs() {
  for (const box of document.querySelectorAll('.modal > .modal-box:not([role])')) {
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    const heading = box.querySelector('h2');
    if (!heading) continue;
    heading.id ||= `dialog-title-${++dialogCount}`;
    box.setAttribute('aria-labelledby', heading.id);
  }
}
markDialogs();
new MutationObserver(markDialogs).observe(document.body, { childList: true });

// Safari can still scroll the page behind a dialog or the side menu when a swipe starts on
// something that can't scroll itself (the dimmed page around it, a dialog short enough to fit),
// so those swipes are stopped. Sliders, and the box being typed in, keep theirs.
document.addEventListener('touchmove', e => {
  if (!e.cancelable || e.touches.length > 1 || !(e.target instanceof Element)) return;
  const layer = e.target.closest('.modal, #side-menu, #menu-backdrop');
  if (!layer || e.target.matches('input[type="range"]') || e.target === document.activeElement) return;
  for (let el = e.target; el; el = el === layer ? null : el.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(el);
    if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(overflowY)) return;
    if (el.scrollWidth > el.clientWidth && /auto|scroll/.test(overflowX)) return;
  }
  e.preventDefault();
}, { passive: false });

// Android's back button (or swipe) closes whatever is on top, one thing at a time
function openOnTop() {
  if (!fileMenu.hidden) return closeFileMenu;
  const scanner = document.querySelector('.scanner'); // The website's (scanner.js): Cancel, Retake or Back
  if (scanner) return () => scanner.querySelector('.scan-secondary')?.click();
  const dialog = [...document.querySelectorAll('.modal:not([hidden])')].at(-1);
  if (dialog) {
    return () => {
      dialog.click(); // As tapping beside it does
      // Ask Claude ignores that while it's answering, but not Escape
      if (dialog.isConnected && !dialog.hidden) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    };
  }
  if (document.body.classList.contains('menu-open')) return () => setMenu(false);
  if (!form.hidden) return () => setAddForm(false);
  return null;
}
if (window.Capacitor?.isNativePlatform()) {
  const { App } = window.Capacitor.Plugins;
  App.addListener('backButton', () => {
    const close = openOnTop();
    if (close) close();
    else App.minimizeApp();
  });
} else if (window.CloseWatcher && onWebsite() && /Android/.test(navigator.userAgent)) {
  // Chrome gives back to the page only while a CloseWatcher is waiting for it
  let watcher = null;
  const watch = () => {
    if (!openOnTop()) {
      watcher?.destroy();
      watcher = null;
    } else if (!watcher) {
      watcher = new CloseWatcher();
      watcher.onclose = () => {
        watcher = null;
        openOnTop()?.();
        watch(); // There may be something else open under it
      };
    }
  };
  new MutationObserver(watch).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'class'] });
}

checkForUpdate();
