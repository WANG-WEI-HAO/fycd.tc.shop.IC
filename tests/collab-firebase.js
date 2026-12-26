// Two same-origin pages share disposable test data. No production SDK or credentials.
export const db = {}, auth = {};
export const doc = (_, ...parts) => 'qa/' + parts.join('/');
export const collection = doc;
export const serverTimestamp = () => new Date().toISOString();
export const onAuthStateChanged = (_, cb) => queueMicrotask(() => cb({ uid: 'editor' }));
function snapshot(key) {
  const value = key === 'qa/users/editor'
    ? { status: 'approved', active: true, roles: ['admin'], role: 'admin' }
    : JSON.parse(localStorage.getItem(key));
  return { exists: () => !!value, data: () => value };
}
export const getDoc = async key => snapshot(key);
export const setDoc = async (key, value) => localStorage.setItem(key, JSON.stringify(value));
export const deleteDoc = async key => localStorage.removeItem(key);
export function onSnapshot(key, cb) {
  const emit = () => {
    if (key.endsWith('/presence')) {
      cb({ docs: Object.keys(localStorage).filter(k => k.startsWith(key + '/')).map(snapshot) });
    } else if (key.startsWith('qa/collab_docs/')) cb(snapshot(key));
  };
  const notify = e => {
    if (e.key === key || (key.endsWith('/presence') && e.key?.startsWith(key + '/'))) emit();
  };
  addEventListener('storage', notify);
  emit();
  return () => removeEventListener('storage', notify);
}
export const runTransaction = (_, fn) => window.transaction
  ? window.transaction(fn)
  : fn({ get: getDoc, set: setDoc, update: setDoc });
