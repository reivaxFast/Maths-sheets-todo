// Preload for the tests' windows: stands in for the Supabase library before the page loads it, so
// sync.js talks to the fake server in tests/run.js (one account store shared by every window,
// each window being one device). Only what sync.js uses is here. Realtime isn't simulated: the
// tests pull by hand. Also answers confirm() with window.confirmAnswer (true if unset).
const { ipcRenderer } = require('electron');

const call = (op, ...args) => ipcRenderer.invoke('fake', op, ...args);

function table(name) {
  let range = [0, 999];
  const query = {
    select: () => query,
    order: () => query,
    range(from, to) {
      range = [from, to];
      return query;
    },
    then: (resolve, reject) => call('select', name, range).then(resolve, reject),
    upsert: rows => call('upsert', name, rows),
  };
  return query;
}

const client = {
  auth: {
    onAuthStateChange(callback) {
      call('session').then(session => callback(session ? 'SIGNED_IN' : 'INITIAL_SESSION', session));
      return { data: { subscription: { unsubscribe() {} } } };
    },
    getUser: () => call('getUser'),
    updateUser: ({ data }) => call('updateUser', data),
    signOut: () => call('signOut'),
  },
  from: table,
  storage: {
    from: () => ({
      upload: async (path, blob) => call('upload', path, await blob.text()),
      async download(path) {
        const result = await call('download', path);
        return result.error ? result : { data: new Blob([result.text]), error: null };
      },
      list: (folder, { limit = 100, offset = 0 } = {}) => call('list', folder, limit, offset),
      remove: paths => call('remove', paths),
    }),
  },
  channel: () => ({
    on() {
      return this;
    },
    subscribe(callback) {
      setTimeout(() => callback('SUBSCRIBED'));
      return this;
    },
    send() {},
  }),
  removeChannel() {},
};

// Not writable, so the real library loading after this can't replace it
Object.defineProperty(window, 'supabase', { value: { createClient: () => client }, writable: false });
window.confirm = () => window.confirmAnswer ?? true;
