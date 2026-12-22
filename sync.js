// Sync across devices through Supabase, once signed in.
//
// Everything is still saved locally first, so the app works offline. Each save sends what
// changed, and changes made on other devices arrive live (or on the next pull). When the same
// task or course was edited on two devices, the newer edit wins. PDFs are uploaded to storage
// and downloaded on other devices the first time they're opened.

const SUPABASE_URL = 'https://ssvuujysnypxtalyvopg.supabase.co';
// The publishable key is meant to be public: the database rules keep each user's data private
const SUPABASE_KEY = 'sb_publishable_Kzc44pgNpZGmAVZZZ4PbCg_A0vNZwb4';
const PDF_BUCKET = 'pdfs';
const RETRY_SECONDS = 15;
const PAGE_SIZE = 1000;

const cloud = window.supabase ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY) : null;

// The synced lists, read through functions since `courses` is sometimes replaced
const SYNCED = { tasks: () => tasks, courses: () => courses };

// What this device last sent or received, so a save can tell what changed:
// { userId, tasks: { [id]: { json, at, dirty, deleted } }, courses: { ... }, pdfs: { [key]: identity } }
// `at` is when the item was last edited, `dirty` means it hasn't been sent yet,
// and `pdfs` holds the PDFs known to be in storage (by pdfIdentity, script.js: the name, plus
// when it was added).
let syncState = loadSyncState();
let user = null;
let channel = null;
let syncError = false;
let pulling = false;
let pushing = false;
let pdfsRunning = false;
let pdfsAgain = false;
let pushTimer;
let retryTimer;

function loadSyncState() {
  try {
    const state = JSON.parse(localStorage.getItem('sync'));
    return state?.userId ? state : null;
  } catch {
    return null;
  }
}

function storeSyncState() {
  if (syncState) localStorage.setItem('sync', JSON.stringify(syncState));
  else localStorage.removeItem('sync');
}

const hasDirtyItems = () => !!user && hasDirty();
const hasDirty = () => Object.keys(SYNCED).some(t => Object.values(syncState[t]).some(e => e.dirty));

// Called by save(): marks new, edited and deleted items to be sent
function syncChanged() {
  if (!user) return;
  const now = Date.now();
  for (const [table, items] of Object.entries(SYNCED)) {
    const known = syncState[table];
    const present = new Set();
    for (const item of items()) {
      const id = String(item.id);
      const json = JSON.stringify(item);
      const entry = known[id];
      present.add(id);
      if (!entry || entry.deleted || entry.json !== json) {
        // Always later than the last edit, even if this computer's clock is behind
        known[id] = { json, at: Math.max(now, (entry?.at || 0) + 1), dirty: true, deleted: false };
      }
    }
    // Deleted items are kept as deleted, so other devices remove them too
    for (const [id, entry] of Object.entries(known)) {
      if (!present.has(id) && !entry.deleted) {
        known[id] = { json: entry.json, at: Math.max(now, entry.at + 1), dirty: true, deleted: true };
      }
    }
  }
  storeSyncState();
  clearTimeout(pushTimer);
  pushTimer = setTimeout(push, 400);
  syncPdfs();
  showSyncStatus();
}

// Applies a row from the server; returns true if the local lists changed.
// An item this device has never synced takes the server's version.
function applyRemote(table, row) {
  const at = Date.parse(row.updated_at);
  const entry = syncState[table][row.id];
  if (entry && entry.at >= at) return false; // Already have this edit, or a newer local one

  const list = SYNCED[table]();
  const index = list.findIndex(item => String(item.id) === row.id);
  remotePdfs(table, index >= 0 ? list[index] : null, row.deleted ? null : row.data);
  if (row.deleted) {
    if (index >= 0) list.splice(index, 1);
  } else if (index >= 0) {
    list[index] = row.data;
  } else {
    list.push(row.data);
  }
  syncState[table][row.id] = { json: JSON.stringify(row.data), at, dirty: false, deleted: row.deleted };
  return true;
}

// taskPdfs and coursePdfs come from script.js, which loads after this file
const pdfsOf = (table, item) => (table === 'tasks' ? taskPdfs : coursePdfs)(item);

// Keeps PDF records in step with an item changed on another device. A PDF removed or
// replaced there is dropped here too, so the new one is downloaded when it's opened.
function remotePdfs(table, oldItem, newItem) {
  const before = oldItem ? pdfsOf(table, oldItem) : new Map();
  const after = newItem ? pdfsOf(table, newItem) : new Map();
  for (const [key, identity] of before) {
    if (after.get(key) !== identity) {
      deletePdf(key).catch(() => {});
      delete syncState.pdfs[key];
    }
  }
  for (const [key, identity] of after) {
    // The same file as before: whether it's in storage is as it was. If it was added here and
    // hasn't been uploaded yet, it still has to be.
    if (before.get(key) !== identity) syncState.pdfs[key] = identity;
  }
}

async function pull() {
  let changed = false;
  for (const table of Object.keys(SYNCED)) {
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await cloud.from(table)
        .select('id, data, updated_at, deleted')
        .order('id')
        .range(from, from + PAGE_SIZE - 1);
      if (error) throw error;
      if (!user) return false; // Signed out meanwhile
      for (const row of data) if (applyRemote(table, row)) changed = true;
      if (data.length < PAGE_SIZE) break;
    }
  }
  return changed;
}

// Brings down other devices' changes, then sends this device's
async function pullAndPush() {
  if (!user || pulling) return;
  pulling = true;
  showSyncStatus();
  try {
    const changed = await pull();
    await pullSettings().catch(() => {});
    if (user) {
      syncError = false;
      checkStorage = true;
      save(changed); // Saves what arrived and sends anything not sent yet
      if (changed) render();
    }
  } catch {
    failed();
  } finally {
    pulling = false;
    showSyncStatus();
  }
}

async function push() {
  if (!user || pushing) return;
  pushing = true;
  showSyncStatus();
  try {
    for (const table of Object.keys(SYNCED)) {
      const dirty = Object.entries(syncState[table]).filter(([, e]) => e.dirty);
      if (dirty.length === 0) continue;
      const { error } = await cloud.from(table).upsert(dirty.map(([id, e]) => ({
        user_id: user.id,
        id,
        data: JSON.parse(e.json),
        updated_at: new Date(e.at).toISOString(),
        deleted: e.deleted,
      })));
      if (error) throw error;
      if (!user) return;
      // An item edited again while sending stays dirty and goes in the next push
      for (const [id, e] of dirty) if (syncState[table][id] === e) e.dirty = false;
      storeSyncState();
    }
    syncError = false;
  } catch {
    failed();
  } finally {
    pushing = false;
    if (user && !syncError && hasDirty()) {
      clearTimeout(pushTimer);
      pushTimer = setTimeout(push, 400);
    }
    showSyncStatus();
  }
}

// Offline or the server couldn't be reached: everything is tried again shortly
function failed() {
  syncError = true;
  retryLater();
}
function retryLater() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(pullAndPush, RETRY_SECONDS * 1000);
}

// PDFs
//
// Local keys can be numbers (submissions use the plain task id), but `syncState.pdfs` is
// saved as JSON, so its keys are always strings.

// Files live in a folder named after the user, which the storage rules require
// A file has its own path for each version, so another device can never download the old file
// in place of a replacement that hasn't finished uploading (or keep it as if it were current).
// Files from before versions existed keep the plain path.
const identityName = identity => identity.split(REV_SEPARATOR)[0];
function pdfPath(key, identity) {
  const rev = identity?.split(REV_SEPARATOR)[1];
  return `${user.id}/${String(key).replaceAll(':', '-')}${rev ? `-${rev}` : ''}`;
}

// Removes a stored version once the undo window has passed, unless it's wanted again by then
function removeLater(key, identity) {
  setTimeout(() => {
    if (!user) return;
    const current = [...storedPdfs()].find(([k]) => String(k) === key)?.[1];
    if (current === undefined || pdfPath(key, current) !== pdfPath(key, identity)) {
      cloud.storage.from(PDF_BUCKET).remove([pdfPath(key, identity)]);
    }
  }, (UNDO_SECONDS + 2) * 1000);
}

// Files over the storage size limit are skipped (and reported once) rather than retried forever
const tooBig = new Set(); // Their paths, so a smaller one put in its place is tried
const isTooBig = error => String(error.statusCode ?? error.status) === '413' || /size/i.test(error.message);

// Files on this device that aren't in storage yet: { [key]: { name, tooBig } }. And the names of
// those that are neither here nor in storage, so the device they were added on has to send them.
const unsent = new Map();
let elsewhere = [];

// `syncState.pdfs` can be wrong, e.g. when another device had the sheet before its file was
// uploaded, so on each pull it's compared with what's really in storage. Returns the keys whose
// files aren't there.
let checkStorage = false;
async function missingFromStorage(refs) {
  const names = new Set();
  // Until a page is empty, as the server may give fewer at a time than asked for
  for (let offset = 0; ;) {
    const { data, error } = await cloud.storage.from(PDF_BUCKET)
      .list(user.id, { limit: PAGE_SIZE, offset, sortBy: { column: 'name', order: 'asc' } });
    if (error) throw error;
    if (!user) return new Set();
    if (data.length === 0) break;
    for (const { name } of data) names.add(`${user.id}/${name}`);
    offset += data.length;
  }
  const missing = new Set();
  for (const [key, identity] of refs) {
    if (!names.has(pdfPath(key, identity))) missing.add(String(key));
    else syncState.pdfs[key] ??= identity; // There already, so not sent again
  }
  return missing;
}

// An upload cut off when an iPad puts the app to sleep may never finish or fail by itself
function withTimeout(promise, seconds) {
  let timer;
  return Promise.race([promise, new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out')), seconds * 1000);
  })]).finally(() => clearTimeout(timer));
}

// Uploads PDFs attached here, and removes uploaded ones that are no longer attached
async function syncPdfs() {
  if (!user) return;
  if (pdfsRunning) {
    pdfsAgain = true;
    return;
  }
  pdfsRunning = true;
  try {
    const refs = storedPdfs();
    const checked = checkStorage;
    const missing = checked ? await missingFromStorage(refs) : new Set();
    if (!user) return;
    checkStorage = false;
    // What's to be sent is worked out first, so it's known even if sending stops part way
    const sending = [];
    const notHere = [];
    unsent.clear();
    for (const [key, identity] of refs) {
      if (syncState.pdfs[key] === identity && !missing.has(String(key))) continue;
      const name = identityName(identity);
      if (await getPdf(key)) {
        if (missing.has(String(key))) delete syncState.pdfs[key]; // Until it's really there
        sending.push([key, identity, name]);
        unsent.set(String(key), { name, tooBig: tooBig.has(pdfPath(key, identity)) });
      } else {
        notHere.push(name);
      }
    }
    if (checked) elsewhere = notHere;
    let refused = false;
    for (const [key, identity, name] of sending) {
      const known = syncState.pdfs[key];
      const path = pdfPath(key, identity);
      if (tooBig.has(path)) continue;
      const blob = await getPdf(key);
      if (!blob || storedPdfs().get(key) !== identity) continue; // Deleted or replaced meanwhile
      const { error } = await withTimeout(cloud.storage.from(PDF_BUCKET)
        .upload(path, blob, { upsert: true, contentType: fileMime(name) }), 60 + blob.size / 25000);
      if (error && isTooBig(error)) {
        tooBig.add(path);
        unsent.set(String(key), { name, tooBig: true });
        showMessage(`${name} is too large to sync. It stays on this device only.`, true);
        continue;
      }
      if (error) {
        if (!(error.statusCode ?? error.status)) throw error; // No answer: offline
        refused = true; // Only this file: the others are still sent, and it's tried again
        continue;
      }
      if (!user) return;
      unsent.delete(String(key));
      syncState.pdfs[key] = identity;
      storeSyncState();
      // Replaced: the old version isn't needed any more
      if (known !== undefined && pdfPath(key, known) !== pdfPath(key, identity)) removeLater(String(key), known);
    }
    const wanted = new Set([...refs.keys()].map(String));
    for (const [key, identity] of Object.entries(syncState.pdfs)) {
      if (wanted.has(key)) continue;
      delete syncState.pdfs[key];
      // Waits out the undo window, so undoing a delete still has the uploaded copy
      removeLater(key, identity);
    }
    storeSyncState();
    if (refused) retryLater();
  } catch {
    if (user) failed();
  } finally {
    pdfsRunning = false;
    showSyncStatus();
    if (pdfsAgain) {
      pdfsAgain = false;
      syncPdfs();
    }
  }
}

// A PDF attached on another device is downloaded the first time it's needed, then kept here
async function remotePdf(key) {
  if (!user) return null;
  const identity = [...storedPdfs()].find(([k]) => String(k) === String(key))?.[1];
  if (identity === undefined) return null;
  const { data, error } = await cloud.storage.from(PDF_BUCKET).download(pdfPath(key, identity));
  if (error) return null;
  // Replaced again while downloading: this copy is already out of date
  if ([...storedPdfs()].find(([k]) => String(k) === String(key))?.[1] !== identity) return null;
  const blob = new Blob([data], { type: fileMime(identityName(identity)) });
  await putPdf(key, blob).catch(() => {});
  return blob;
}

// Starting and stopping

// Settings live in the account itself (its user metadata). Whichever device changed them last
// wins. A device that changes them tells the others over the live connection to fetch them.
let settingsTimer;
function pushSettings() {
  if (!user) return;
  clearTimeout(settingsTimer); // Colour pickers change many times a second while dragged
  settingsTimer = setTimeout(async () => {
    const sent = settingsForSync(); // Without PDF colours kept to this device (script.js)
    const { error } = await cloud.auth.updateUser({ data: { settings: sent } });
    if (!error) channel?.send({ type: 'broadcast', event: 'settings', payload: {} });
  }, 800);
}
async function pullSettings() {
  if (!user) return;
  const { data, error } = await cloud.auth.getUser();
  if (error || !user) return;
  const remote = data.user?.user_metadata?.settings;
  const remoteAt = typeof remote?.changedAt === 'number' ? remote.changedAt : -1;
  if (remoteAt > settings.changedAt) useSettings(remote);
  else if (remoteAt < settings.changedAt || !remote) pushSettings();
  await pullClaude(data.user?.user_metadata?.claude);
}

// The Claude API key and model (claude.js) are synced the same way, newest wins, but kept in a
// private file in the user's storage folder rather than the account's metadata, which is copied
// into every sign-in token. 1.20.0 kept them in the metadata: moved out the first time through.
const claudePath = () => `${user.id}/claude-key.json`;
let claudeTimer;
let claudeInMetadata = false;
function pushClaude() {
  if (!user || !window.claudeAccount) return;
  clearTimeout(claudeTimer);
  claudeTimer = setTimeout(async () => {
    if (!user) return;
    const body = new Blob([JSON.stringify(window.claudeAccount.get())], { type: 'application/json' });
    const { error } = await cloud.storage.from(PDF_BUCKET)
      .upload(claudePath(), body, { upsert: true, contentType: 'application/json', cacheControl: '0' });
    if (error) return;
    if (claudeInMetadata) {
      // Setting a metadata field to null removes it
      const { error: notCleared } = await cloud.auth.updateUser({ data: { claude: null } });
      if (!notCleared) claudeInMetadata = false;
    }
    channel?.send({ type: 'broadcast', event: 'settings', payload: {} });
  }, 800);
}
async function pullClaude(inMetadata) {
  if (!window.claudeAccount || !user) return;
  claudeInMetadata = inMetadata !== undefined && inMetadata !== null;
  let remote = null;
  const { data, error } = await cloud.storage.from(PDF_BUCKET).download(claudePath());
  if (error) {
    const missing = /not.?found/i.test(error.message) || String(error.statusCode) === '404';
    if (!missing) return; // Offline: tried again on the next pull
    if (claudeInMetadata) remote = inMetadata;
  } else {
    try {
      remote = JSON.parse(await data.text());
    } catch {}
  }
  if (!user) return;
  const local = window.claudeAccount.get();
  const remoteAt = typeof remote?.changedAt === 'number' ? remote.changedAt : -1;
  if (remoteAt > local.changedAt) window.claudeAccount.use(remote);
  // Sent when changed here since, when the account has none yet and this device has a key, or
  // to move it out of the metadata
  if (remoteAt < local.changedAt || (!remote && local.key) || claudeInMetadata) pushClaude();
}

// The account whose sheets were left on this device by "Sign out" ({ id, email }), so signing in
// to a different one can ask before adding them to it
const SIGNED_OUT_STORAGE = 'syncSignedOut';
function signedOutAccount() {
  try {
    return JSON.parse(localStorage.getItem(SIGNED_OUT_STORAGE));
  } catch {
    return null;
  }
}

function startSync(session) {
  user = session.user;
  const left = signedOutAccount();
  localStorage.removeItem(SIGNED_OUT_STORAGE);
  if (syncState?.userId !== user.id) {
    // The sync record starts from scratch for a different account. What's on this device is
    // added to the account, which is what's wanted the first time someone signs in. But when it
    // belongs to another account, the user decides: added to this one too, or removed from here.
    syncState = { userId: user.id, tasks: {}, courses: {}, pdfs: {} };
    storeSyncState();
    if (left && left.id !== user.id && (tasks.length || courses.length)) {
      const other = left.email || 'that account';
      const add = confirm(`This device still has the sheets and courses of ${other}. Add them to ${user.email} as well?\n\n` +
        `OK adds them. Cancel removes them from this device (they stay in ${other}) and loads ${user.email}'s instead.`);
      if (!add) {
        tasks.length = 0;
        courses.length = 0;
        save(true);
        render();
        cleanUpPdfs();
      }
    }
  }
  channel = cloud.channel('sync-' + user.id);
  for (const table of Object.keys(SYNCED)) {
    channel.on('postgres_changes',
      { event: '*', schema: 'public', table, filter: `user_id=eq.${user.id}` },
      payload => {
        if (payload.new?.id && applyRemote(table, payload.new)) {
          save(true);
          render();
        }
      });
  }
  channel.on('broadcast', { event: 'settings' }, () => pullSettings().catch(() => {}));
  // Pulls again whenever the live connection (re)connects, to catch anything missed
  channel.subscribe(status => {
    if (status === 'SUBSCRIBED') pullAndPush();
  });
  pullAndPush();
}

function stopSync() {
  if (channel) cloud.removeChannel(channel);
  channel = null;
  user = null;
  syncState = null;
  syncError = false;
  unsent.clear();
  elsewhere = [];
  storeSyncState();
  clearTimeout(pushTimer);
  clearTimeout(retryTimer);
  showSyncStatus();
}

// Called once script.js has loaded the lists
function startCloud() {
  if (!cloud) {
    syncBtn.hidden = true; // Supabase library missing: the app works as before, unsynced
    return;
  }
  cloud.auth.onAuthStateChange((event, session) => {
    // Supabase asks that other calls wait until this callback has returned
    setTimeout(() => {
      if (session && !user) startSync(session);
      else if (!session && user) stopSync();
      else if (session) user = session.user;
      showSyncStatus();
    });
  });
  window.addEventListener('online', pullAndPush);
  // Coming back to the app: settings may have changed elsewhere while the connection slept, and
  // on an iPad, leaving the app stops anything still being sent
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (syncError || unsent.size || hasDirtyItems()) pullAndPush();
    else pullSettings().catch(() => {});
  });
  window.addEventListener('offline', showSyncStatus);
}

// Sign-in dialog

const syncBtn = document.getElementById('sync-btn');
const syncModal = document.getElementById('sync-modal');
const emailForm = document.getElementById('email-form');
const codeForm = document.getElementById('code-form');
const accountBox = document.getElementById('account');
const syncErrorText = document.getElementById('sync-error');
let signInEmail = '';

function showSyncStatus() {
  let text = 'Sign in to sync';
  let detail = '';
  if (user) {
    if (syncError || !navigator.onLine) {
      text = 'Offline';
      detail = "Can't reach the server. Changes are saved here and will sync when you're back online.";
    } else if (pulling || pushing || pdfsRunning || hasDirty()) {
      text = 'Syncing…';
      detail = 'Syncing your changes…';
    } else if (unsent.size) {
      const files = [...unsent.values()];
      const large = files.filter(f => f.tooBig).map(f => f.name);
      const waiting = files.filter(f => !f.tooBig).map(f => f.name);
      text = `${files.length} file${files.length === 1 ? '' : 's'} not synced`;
      detail = [
        waiting.length && `Not uploaded yet, so other devices can't open ${waiting.length === 1 ? 'it' : 'them'}: ${waiting.join(', ')}. Keep Worksheets open while it tries again.`,
        large.length && `Too large to sync, so on this device only: ${large.join(', ')}.`,
      ].filter(Boolean).join(' ');
    } else {
      text = 'Synced';
      detail = 'Everything on this device is synced.';
      if (elsewhere.length) {
        const shown = elsewhere.slice(0, 5).join(', ') + (elsewhere.length > 5 ? ` and ${elsewhere.length - 5} more` : '');
        detail += ` Not uploaded yet from the device ${elsewhere.length === 1 ? 'it was' : 'they were'} added on: ${shown}. Open Worksheets there to send ${elsewhere.length === 1 ? 'it' : 'them'}.`;
      }
    }
  }
  // The account line at the bottom of the menu: who's signed in, and the sync state under it
  const who = document.createElement('strong');
  who.textContent = user ? user.email : 'Not signed in';
  const state = document.createElement('span');
  state.textContent = user ? text : 'Sign in to sync your devices';
  syncBtn.replaceChildren(who, state);
  syncBtn.className = user ? (text === 'Synced' ? 'synced' : text === 'Offline' ? 'offline' : 'syncing') : '';
  syncBtn.title = user ? `Signed in as ${user.email}` : 'Sync your tasks across devices';
  document.getElementById('account-email').textContent = user?.email || '';
  document.getElementById('account-status').textContent = detail;
}

function showSyncError(text) {
  syncErrorText.textContent = text;
  syncErrorText.hidden = !text;
}

function openSync() {
  showSyncError('');
  emailForm.hidden = !!user || !!signInEmail;
  codeForm.hidden = !!user || !signInEmail;
  accountBox.hidden = !user;
  document.getElementById('sync-title').textContent = user ? 'Sync' : 'Sign in to sync';
  syncModal.hidden = false;
  if (!user) (signInEmail ? codeBoxes[0] : document.getElementById('sync-email')).focus();
}

// The code is typed into one box per digit. Typing moves on to the next box, Backspace
// goes back, pasting fills them all, and filling the last box signs in.
// Matches "Email OTP Length" in the Supabase project's email sign-in settings
const CODE_LENGTH = 8;
const codeBoxes = Array.from({ length: CODE_LENGTH }, (_, i) => {
  const box = document.createElement('input');
  box.type = 'text';
  box.inputMode = 'numeric';
  box.maxLength = 1;
  box.autocomplete = i === 0 ? 'one-time-code' : 'off';
  box.ariaLabel = `Digit ${i + 1}`;
  document.getElementById('code-boxes').append(box);
  return box;
});
const codeValue = () => codeBoxes.map(b => b.value).join('');

function fillCode(digits, from) {
  for (const [i, digit] of [...digits].slice(0, CODE_LENGTH - from).entries()) codeBoxes[from + i].value = digit;
  const next = codeBoxes.find(b => !b.value);
  (next || codeBoxes[CODE_LENGTH - 1]).focus();
  if (!next) codeForm.requestSubmit();
}

codeBoxes.forEach((box, i) => {
  box.addEventListener('input', () => {
    const digits = box.value.replace(/\D/g, '');
    box.value = '';
    if (digits) fillCode(digits, i);
  });
  box.addEventListener('paste', e => {
    e.preventDefault();
    fillCode(e.clipboardData.getData('text').replace(/\D/g, ''), 0);
  });
  box.addEventListener('keydown', e => {
    if (e.key === 'Backspace' && !box.value && i > 0) {
      codeBoxes[i - 1].value = '';
      codeBoxes[i - 1].focus();
      e.preventDefault();
    } else if (e.key === 'ArrowLeft' && i > 0) {
      codeBoxes[i - 1].focus();
    } else if (e.key === 'ArrowRight' && i < CODE_LENGTH - 1) {
      codeBoxes[i + 1].focus();
    }
  });
  box.addEventListener('focus', () => box.select());
});

function clearCode() {
  codeBoxes.forEach(b => (b.value = ''));
}

function closeSync() {
  syncModal.hidden = true;
}

syncBtn.addEventListener('click', openSync);
document.getElementById('sync-close').addEventListener('click', closeSync);
syncModal.addEventListener('click', e => {
  if (e.target === syncModal) closeSync();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !syncModal.hidden) closeSync();
});

emailForm.addEventListener('submit', async e => {
  e.preventDefault();
  const button = emailForm.querySelector('button');
  const email = document.getElementById('sync-email').value.trim();
  button.disabled = true;
  showSyncError('');
  // Makes the account the first time an email is used, so there's no separate sign-up
  const { error } = await cloud.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
  button.disabled = false;
  if (error) {
    showSyncError(navigator.onLine
      ? `Couldn't send a code: ${error.message}`
      : "You're offline. Connect to the internet to sign in.");
    return;
  }
  signInEmail = email;
  document.getElementById('code-sent').textContent =
    `We sent a sign-in code to ${email}. It can take a minute, and check your spam folder if it doesn't arrive.`;
  openSync();
});

codeForm.addEventListener('submit', async e => {
  e.preventDefault();
  const button = codeForm.querySelector('button[type=submit]');
  const code = codeValue();
  if (code.length < CODE_LENGTH) {
    showSyncError(`Enter all ${CODE_LENGTH} digits of the code.`);
    codeBoxes.find(b => !b.value).focus();
    return;
  }
  if (button.disabled) return; // Already checking this code
  button.disabled = true;
  showSyncError('');
  const { error } = await cloud.auth.verifyOtp({ email: signInEmail, token: code, type: 'email' });
  button.disabled = false;
  if (error) {
    showSyncError("That code didn't work. Check it, or go back and send a new one.");
    clearCode();
    codeBoxes[0].focus();
    return;
  }
  signInEmail = '';
  clearCode();
  closeSync();
  showMessage('Signed in. Your tasks will now sync.');
});

document.getElementById('code-back').addEventListener('click', () => {
  signInEmail = '';
  clearCode();
  openSync();
});

async function signOut(clear) {
  if (hasDirty() && !confirm("Some changes haven't synced yet and won't reach your account. Sign out anyway?")) return;
  if (clear && !confirm('Remove all tasks, courses and PDFs from this computer? They stay in your account.')) return;
  const account = { id: user.id, email: user.email };
  // Only this device: other devices stay signed in
  await cloud.auth.signOut({ scope: 'local' });
  stopSync();
  if (!clear) localStorage.setItem(SIGNED_OUT_STORAGE, JSON.stringify(account));
  if (clear) {
    tasks.length = 0;
    courses.length = 0;
    save();
    render();
    cleanUpPdfs();
  }
  closeSync();
  showMessage(clear ? 'Signed out and removed your data from this computer.' : 'Signed out. Your tasks stay on this computer.');
}

document.getElementById('sign-out').addEventListener('click', () => signOut(false));
document.getElementById('sign-out-clear').addEventListener('click', () => signOut(true));
