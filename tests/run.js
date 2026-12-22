// Tests for sync and undo, the two places where a bug loses work. Run with: npm test
//
// Each test device is a hidden window running the real app (index.html) with its own storage.
// Supabase is replaced by a fake server here in memory (tests/fake-supabase.js), so nothing
// reaches the real one. Prints each check and exits with 1 if any failed.

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const wait = ms => new Promise(r => setTimeout(r, ms));

// The fake server: accounts by user id, each with metadata, the two tables and stored files
const accounts = new Map();
function account(id) {
  if (!accounts.has(id)) accounts.set(id, { metadata: {}, tasks: new Map(), courses: new Map(), files: new Map() });
  return accounts.get(id);
}
const devices = new Map(); // webContents id -> { user: { id, email } | null }

ipcMain.handle('fake', (event, op, ...args) => {
  const device = devices.get(event.sender.id);
  const user = device.user;
  const acc = user && account(user.id);
  const sessionUser = () => ({ id: user.id, email: user.email, user_metadata: structuredClone(acc.metadata) });
  switch (op) {
    case 'session':
      return user ? { user: sessionUser() } : null;
    case 'getUser':
      return user ? { data: { user: sessionUser() }, error: null } : { data: { user: null }, error: { message: 'Signed out' } };
    case 'updateUser':
      // As Supabase does: fields merge into the metadata, and null removes one
      for (const [key, value] of Object.entries(args[0])) {
        if (value === null) delete acc.metadata[key];
        else acc.metadata[key] = structuredClone(value);
      }
      return { error: null };
    case 'select': {
      const [name, [from, to]] = args;
      const rows = [...acc[name].values()].sort((a, b) => a.id.localeCompare(b.id));
      return { data: rows.slice(from, to + 1), error: null };
    }
    case 'upsert': {
      const [name, rows] = args;
      for (const row of rows) acc[name].set(row.id, structuredClone(row));
      return { error: null };
    }
    case 'upload': {
      const [file, text] = args;
      if (!file.startsWith(user.id + '/')) return { error: { message: 'Not your folder' } };
      // Tests can have some uploads turned down: acc.refuse(file) gives the error, if any
      if (acc.refuse?.(file)) return { data: null, error: acc.refuse(file) };
      acc.files.set(file, text);
      return { data: { path: file }, error: null };
    }
    case 'download': {
      const [file] = args;
      if (!acc.files.has(file)) return { error: { message: 'Object not found', statusCode: '404' } };
      return { text: acc.files.get(file) };
    }
    case 'list': {
      const [folder, limit, offset] = args;
      const names = [...acc.files.keys()].filter(f => f.startsWith(folder + '/')).map(f => ({ name: f.slice(folder.length + 1) }));
      return { data: names.sort((a, b) => a.name.localeCompare(b.name)).slice(offset, offset + limit), error: null };
    }
    case 'remove':
      for (const file of args[0]) acc.files.delete(file);
      return { error: null };
    case 'signOut':
      device.user = null;
      return { error: null };
  }
  return { error: { message: `Unknown ${op}` } };
});

let counter = 0;
async function device(name, user) {
  const win = new BrowserWindow({
    show: false,
    width: 1100,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, 'fake-supabase.js'),
      contextIsolation: false,
      sandbox: false,
      partition: `test-${name}-${process.pid}-${++counter}`, // In memory, gone when the tests end
    },
  });
  devices.set(win.webContents.id, { user });
  await win.loadFile(path.join(ROOT, 'index.html'));
  await wait(1200); // Sign-in, the first pull and push
  const run = code => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
  return {
    win,
    run,
    signIn(next) {
      devices.get(win.webContents.id).user = next;
    },
    async reload() {
      await win.webContents.reloadIgnoringCache();
      await new Promise(r => win.webContents.once('did-finish-load', r));
      await wait(1200);
    },
  };
}

const results = [];
function check(name, ok, detail) {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
}
const u1 = { id: 'user-1', email: 'one@example.com' };
const u2 = { id: 'user-2', email: 'two@example.com' };

const SEED = `
  const d = n => { const x = new Date(); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
  localStorage.setItem('courses', JSON.stringify([{ id: 'cA', name: 'Linear Algebra', tutor: 'Dr X', email: 'x@example.com', term: 'michaelmas',
    files: [{ id: 'f1', name: 'notes.pdf' }],
    events: [{ id: 'e1', type: 'lecture', date: d(1), start: '10:00', end: '11:00' }] }]));
  localStorage.setItem('tasks', JSON.stringify([{ id: 501, sheet: '3', due: d(2), time: '12:00', status: null, courseId: 'cA',
    notesPages: { f1: 14 }, notesRanges: { f1: '12–18' }, questions: 6 }]));
  localStorage.setItem('claudeApiKey', 'sk-ant-test-1234');
`;

async function syncAndUndo() {
  // Sync: what one device has reaches another, both ways
  const a = await device('a', null);
  await a.run(SEED);
  a.signIn(u1);
  await a.reload();
  await wait(1500);
  const server = account(u1.id);
  check('A sends its sheet and course', server.tasks.has('501') && server.courses.has('cA'), [...server.tasks.keys()]);
  check('the Claude key goes to a private file, not the account metadata',
    server.files.has('user-1/claude-key.json') && !('claude' in server.metadata), { files: [...server.files.keys()], metadata: server.metadata });

  const b = await device('b', u1);
  await wait(1500);
  const onB = await b.run(`return { task: tasks.find(t => t.id === 501), course: courses[0], key: localStorage.getItem('claudeApiKey') }`);
  check('B gets the sheet with its notes pages and questions',
    onB.task?.notesPages?.f1 === 14 && onB.task?.notesRanges?.f1 === '12–18' && onB.task?.questions === 6, onB.task);
  check('B gets the course with its calendar', onB.course?.events?.length === 1, onB.course);
  check('B gets the Claude key', onB.key === 'sk-ant-test-1234', onB.key);

  await b.run(`tasks[0].status = 'complete'; save(); render();`);
  await wait(1000);
  await a.run(`await pullAndPush();`);
  const statusOnA = await a.run(`return tasks[0].status`);
  check("B's change reaches A", statusOnA === 'complete', statusOnA);

  await a.run(`tasks.length = 0; save(); render();`);
  await wait(1000);
  await b.run(`await pullAndPush();`);
  const leftOnB = await b.run(`return tasks.length`);
  check("A's delete reaches B", leftOnB === 0, leftOnB);

  // Undo: adding a sheet, then changing its status, each undone in turn
  const undo = await b.run(`
    courseSelect.value = 'cA';
    sheetInput.value = '7';
    dueInput.value = today();
    document.getElementById('task-time').value = '12:00';
    form.requestSubmit();
    const added = tasks.some(t => t.sheet === '7');
    const task = tasks.find(t => t.sheet === '7');
    task.status = 'mostly'; save(); render();
    undoLast();
    const back = tasks.find(t => t.sheet === '7');
    const statusAfterUndo = back ? back.status : 'gone';
    undoLast();
    return { added, statusAfterUndo, stillThere: tasks.some(t => t.sheet === '7') };
  `);
  check('undo takes back a status change', undo.added && undo.statusAfterUndo === null, undo);
  check('undo takes back adding a sheet', undo.stillThere === false, undo);
  await wait(1000);
  check('undone changes sync too', ![...server.tasks.values()].some(r => r.data.sheet === '7' && !r.deleted),
    [...server.tasks.values()].map(r => [r.data.sheet, r.deleted]));

}

async function oldClaudeKey() {
  // The 1.20.0 copy of the key in the account metadata is moved into the file
  const old = account('user-3');
  old.metadata.claude = { key: 'sk-ant-old-9999', model: null, changedAt: 5 };
  const c = await device('c', { id: 'user-3', email: 'three@example.com' });
  await wait(1500);
  const keyOnC = await c.run(`return localStorage.getItem('claudeApiKey')`);
  check('a key kept in the metadata by 1.20.0 is picked up', keyOnC === 'sk-ant-old-9999', keyOnC);
  check('and moved out of the metadata into the file',
    !('claude' in old.metadata) && old.files.has('user-3/claude-key.json'), { metadata: old.metadata, files: [...old.files.keys()] });

}

async function accountsApart() {
  // Accounts don't mix: after "Sign out" (keeping the sheets), signing in to another account
  // asks first. Signing in happens without a reload, as after typing the code.
  const d = await device('d', null);
  await d.run(SEED);
  d.signIn({ id: 'user-5', email: 'five@example.com' });
  await d.reload();
  await d.run(`await signOut(false);`);
  const remembered = await d.run(`return JSON.parse(localStorage.getItem('syncSignedOut'))?.id`);
  check('signing out remembers whose sheets stay on the device', remembered === 'user-5', remembered);
  d.signIn(u2);
  await d.run(`window.confirmAnswer = true; startSync({ user: { id: 'user-2', email: 'two@example.com' } }); await new Promise(r => setTimeout(r, 1500));`);
  const second = account(u2.id);
  check('told to add them, the other account gets them', second.tasks.has('501'), [...second.tasks.keys()]);

  const e = await device('e', null);
  await e.run(SEED + `localStorage.setItem('syncSignedOut', JSON.stringify({ id: 'user-5', email: 'five@example.com' }));`);
  await e.reload(); // Loads the seeded sheets, still signed out
  await e.run(`window.confirmAnswer = false;`);
  e.signIn({ id: 'user-4', email: 'four@example.com' });
  await e.run(`startSync({ user: { id: 'user-4', email: 'four@example.com' } }); await new Promise(r => setTimeout(r, 1500));`);
  const fourth = account('user-4');
  const onE = await e.run(`return tasks.length`);
  check("told not to add them, another account doesn't get them", !fourth.tasks.has('501') && onE === 0,
    { server: [...fourth.tasks.keys()], onDevice: onE });
}

// A file added on one device can be opened on another, and a device doesn't say it's synced while
// files it holds haven't been uploaded
async function filesArrive() {
  const user = { id: 'user-6', email: 'six@example.com' };
  const server = account(user.id);
  const inStorage = text => [...server.files.values()].includes(text);
  const status = device => device.run(`return document.getElementById('sync-btn').textContent.replace(document.getElementById('account-email').textContent, '')`);
  const add = (device, text) => device.run(`await storePdf(tasks.find(t => t.id === 501), PDF_KINDS.work, new Blob(['${text}'], { type: 'application/pdf' }), 'work.pdf');`);
  const open = device => device.run(`const b = await getPdf(501) || await remotePdf(501); return b && b.text();`);

  const ipad = await device('ipad', null);
  await ipad.run(SEED);
  ipad.signIn(user);
  await ipad.reload();

  // The sheet gets through but the file doesn't, e.g. the app was left while it was uploading
  server.refuse = () => ({ message: 'Try later', statusCode: '500' });
  await add(ipad, 'first');
  await wait(1200);
  check("a device doesn't say Synced while a file hasn't been uploaded", !/Synced/.test(await status(ipad)), await status(ipad));
  const pc = await device('pc', user);
  await wait(800);
  await pc.run(`tasks.find(t => t.id === 501).status = 'mostly'; save(); render();`);
  await wait(800);
  server.refuse = null;
  await ipad.run(`await pullAndPush();`);
  await wait(800);
  check('it is still uploaded after the sheet is changed on another device', inStorage('first'), [...server.files.keys()]);
  check('and opens there', await open(pc) === 'first', await open(pc));
  check('then it says Synced', /Synced/.test(await status(ipad)), await status(ipad));

  // One wrongly recorded as uploaded, as versions up to 1.25.0 could
  await add(ipad, 'second');
  await wait(1000);
  for (const [file, text] of server.files) if (text === 'second') server.files.delete(file);
  server.refuse = () => ({ message: 'Try later', statusCode: '500' });
  await ipad.reload();
  await ipad.run(`save();`);
  await wait(500);
  check('a file wrongly thought to be uploaded is not called Synced', !/Synced/.test(await status(ipad)), await status(ipad));
  server.refuse = null;
  await ipad.reload();
  check('a file wrongly thought to be uploaded is sent again', inStorage('second'), [...server.files.keys()]);

  // One file the server won't take doesn't hold up the rest
  server.refuse = file => /problem/.test(file) && { message: 'No thanks', statusCode: '400' };
  await ipad.run(`await storePdf(tasks.find(t => t.id === 501), PDF_KINDS.problem, new Blob(['sheet']), 'sheet.pdf');`);
  await ipad.run(`await storePdf(tasks.find(t => t.id === 501), PDF_KINDS.marked, new Blob(['marked']), 'marked.pdf');`);
  await wait(1200);
  check("a file that can't be uploaded doesn't hold up the others", inStorage('marked'), [...server.files.keys()]);

  // Too large to sync, then replaced by a smaller one
  server.refuse = null;
  await ipad.run(`await pullAndPush();`);
  server.refuse = file => /\/501-\d/.test(file) && { message: 'The object exceeded the maximum allowed size', statusCode: '413' };
  await add(ipad, 'huge');
  await wait(800);
  check('a file too large to sync is not called Synced', !/Synced/.test(await status(ipad)), await status(ipad));
  server.refuse = null;
  await add(ipad, 'smaller');
  await wait(800);
  check('a smaller one put in its place is uploaded', inStorage('smaller'), [...server.files.values()]);
}

app.whenReady().then(async () => {
  try {
    // Side by side: each has its own accounts and devices
    await Promise.all([syncAndUndo(), oldClaudeKey(), accountsApart(), filesArrive()]);
  } catch (err) {
    console.log('FAIL  the tests stopped:', err);
    results.push(false);
  }
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  app.exit(failed ? 1 : 0);
});
