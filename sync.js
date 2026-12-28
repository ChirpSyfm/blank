// Saves every day to the signed-in account (Firebase), so nothing is lost when the
// app is deleted, the phone is replaced, or iOS clears the app's storage.
// Days are stored at users/{account id}/days/{YYYY-MM-DD} = { score, note, updatedAt },
// the goon tracker at users/{account id}/goon/{YYYY-MM-DD} = { gooned, porn, times, updatedAt },
// the Bible tracker at users/{account id}/bible/{YYYY-MM-DD} = { prayers, read, updatedAt },
// and golden days at users/{account id}/golden/{YYYY} = { date, updatedAt }.
import { firebaseConfig } from "./firebase-config.js";

const App = window.TrackerApp;
const BASE = "https://www.gstatic.com/firebasejs/10.12.2/";

if (!firebaseConfig || !firebaseConfig.apiKey) {
  App.setConfigured(false);
} else {
  start().catch((err) => {
    console.error(err);
    App.setSync("error");
  });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function start() {
  const [{ initializeApp }, A, F] = await Promise.all([
    import(BASE + "firebase-app.js"),
    import(BASE + "firebase-auth.js"),
    import(BASE + "firebase-firestore.js"),
  ]);
  const fb = initializeApp(firebaseConfig);
  const auth = A.getAuth(fb);
  let db;
  try {
    // Keeps a copy on the phone too, so saving works offline and catches up later
    db = F.initializeFirestore(fb, { localCache: F.persistentLocalCache() });
  } catch (e) {
    db = F.getFirestore(fb);
  }
  App.setConfigured(true);

  let uid = null;
  let unsubs = [];
  // Each live connection reports its own state; the account sheet shows the most important one
  const states = {};
  const RANK = { error: 3, saving: 2, offline: 1, saved: 0 };
  const report = (name, st) => {
    states[name] = st;
    const worst = Object.values(states).sort((a, b) => RANK[b] - RANK[a])[0];
    App.setSync(worst);
  };

  const dayRef = (k) => F.doc(db, "users", uid, "days", k);
  const put = (k, score, note, locked) =>
    F.setDoc(dayRef(k), { score, note: note || "", locked: !!locked, updatedAt: F.serverTimestamp() })
      .catch((err) => { console.error(err); App.setSync("error"); });
  const remove = (k) =>
    F.deleteDoc(dayRef(k)).catch((err) => { console.error(err); App.setSync("error"); });
  const goonRef = (k) => F.doc(db, "users", uid, "goon", k);
  const putGoon = (k, gooned, porn, times) =>
    F.setDoc(goonRef(k), { gooned: !!gooned, porn: !!porn, times: gooned ? Math.max(1, times || 1) : 0, updatedAt: F.serverTimestamp() })
      .catch((err) => { console.error(err); App.setSync("error"); });
  const removeGoon = (k) =>
    F.deleteDoc(goonRef(k)).catch((err) => { console.error(err); App.setSync("error"); });

  const bibleRef = (k) => F.doc(db, "users", uid, "bible", k);
  const putBible = (k, prayers, read) =>
    F.setDoc(bibleRef(k), { prayers: prayers || 0, read: read || "", updatedAt: F.serverTimestamp() })
      .catch((err) => { console.error(err); App.setSync("error"); });
  const removeBible = (k) =>
    F.deleteDoc(bibleRef(k)).catch((err) => { console.error(err); App.setSync("error"); });

  const putGolden = (y, date) =>
    F.setDoc(F.doc(db, "users", uid, "golden", String(y)), { date, updatedAt: F.serverTimestamp() })
      .catch((err) => { console.error(err); App.setSync("error"); });

  const removeGolden = (y) =>
    F.deleteDoc(F.doc(db, "users", uid, "golden", String(y)))
      .catch((err) => { console.error(err); App.setSync("error"); });

  // Reminder settings: users/{account id}/settings/reminders = { on, time, tz, sub, lastSent }
  const remRef = () => F.doc(db, "users", uid, "settings", "reminders");
  const saveReminder = (data) =>
    F.setDoc(remRef(), { ...data, updatedAt: F.serverTimestamp() }, { merge: true })
      .catch((err) => { console.error(err); App.setSync("error"); });

  // Lock password for locked days: users/{account id}/settings/lock = { salt, hash, cred }
  const lockRef = () => F.doc(db, "users", uid, "settings", "lock");
  const saveLockPw = (lp) =>
    F.setDoc(lockRef(), { salt: lp.salt, hash: lp.hash, ci: !!lp.ci, cred: lp.cred || null, updatedAt: F.serverTimestamp() })
      .catch((err) => { console.error(err); App.setSync("error"); });
  // Prove it's really you with the account password (used when the lock password is forgotten)
  const reauth = (pw) => {
    const u = auth.currentUser;
    if (!u || !u.email) return Promise.reject(new Error("not signed in"));
    return A.reauthenticateWithCredential(u, A.EmailAuthProvider.credential(u.email, pw));
  };

  window.TrackerSync = {
    saveLockPw,
    reauth,
    saveReminder,
    putGolden,
    removeGolden,
    ready: () => !!uid,
    put,
    remove,
    putGoon,
    removeGoon,
    putBible,
    removeBible,
    signIn: (email, pw) => A.signInWithEmailAndPassword(auth, email, pw),
    signUp: (email, pw) => A.createUserWithEmailAndPassword(auth, email, pw),
    reset: (email) => A.sendPasswordResetEmail(auth, email),
    async signOut() {
      // Make sure the last changes reached the account before leaving
      try { await Promise.race([F.waitForPendingWrites(db), wait(8000)]); } catch (e) {}
      await A.signOut(auth);
    },
  };

  A.onAuthStateChanged(auth, (user) => {
    unsubs.forEach((u) => u());
    unsubs = [];
    Object.keys(states).forEach((k) => delete states[k]);
    if (!user) {
      uid = null;
      App.signedOut();
      return;
    }
    uid = user.uid;
    App.signedIn(user.email);

    // Changes made in the moment before the account loaded
    const pending = App.takePending();
    Object.keys(pending.days).forEach((k) => {
      const v = pending.days[k];
      if (v == null) remove(k); else put(k, v.score, v.note, v.locked);
    });
    Object.keys(pending.goon).forEach((k) => {
      const v = pending.goon[k];
      if (v == null) removeGoon(k); else putGoon(k, v.gooned, v.porn, v.times);
    });
    Object.keys(pending.bible || {}).forEach((k) => {
      const v = pending.bible[k];
      if (v == null) removeBible(k); else putBible(k, v.prayers, v.read);
    });

    Object.keys(pending.golden || {}).forEach((y) => { if (pending.golden[y]) putGolden(y, pending.golden[y]); else removeGolden(y); });

    // Days saved on this phone before it had an account get added once, without overwriting the account
    const guest = App.takeGuest();
    let merged = false;

    const status = (m) => (m.hasPendingWrites ? "saving" : m.fromCache ? "offline" : "saved");

    unsubs.push(F.onSnapshot(
      F.collection(db, "users", uid, "goon"),
      { includeMetadataChanges: true },
      (snap) => {
        const g = {};
        snap.forEach((d) => {
          const v = d.data();
          g[d.id] = { gooned: !!v.gooned, porn: !!v.porn };
          if (v.gooned && v.times > 1) g[d.id].times = v.times;
        });
        App.replaceGoon(g);
        report("goon", status(snap.metadata));
      },
      (err) => { console.error(err); report("goon", "error"); }
    ));

    unsubs.push(F.onSnapshot(
      lockRef(),
      (snap) => { if (App.replaceLockPw) App.replaceLockPw(snap.exists() ? snap.data() : null); },
      (err) => console.error(err)
    ));

    unsubs.push(F.onSnapshot(
      remRef(),
      (snap) => { if (App.replaceReminder) App.replaceReminder(snap.exists() ? snap.data() : null); },
      (err) => console.error(err)
    ));

    unsubs.push(F.onSnapshot(
      F.collection(db, "users", uid, "golden"),
      { includeMetadataChanges: true },
      (snap) => {
        const g = {};
        snap.forEach((d) => { const v = d.data(); if (v.date) g[d.id] = v.date; });
        App.replaceGolden(g);
        report("golden", status(snap.metadata));
      },
      (err) => { console.error(err); report("golden", "error"); }
    ));

    unsubs.push(F.onSnapshot(
      F.collection(db, "users", uid, "bible"),
      { includeMetadataChanges: true },
      (snap) => {
        const b = {};
        snap.forEach((d) => {
          const v = d.data();
          b[d.id] = { prayers: typeof v.prayers === "number" ? v.prayers : 0, read: v.read || "" };
        });
        App.replaceBible(b);
        report("bible", status(snap.metadata));
      },
      (err) => { console.error(err); report("bible", "error"); }
    ));

    unsubs.push(F.onSnapshot(
      F.collection(db, "users", uid, "days"),
      { includeMetadataChanges: true },
      (snap) => {
        const r = {}, n = {}, l = {};
        snap.forEach((d) => {
          const v = d.data();
          if (typeof v.score === "number") { r[d.id] = v.score; n[d.id] = v.note || ""; if (v.locked) l[d.id] = true; }
        });
        if (guest && !merged) {
          Object.keys(guest.ratings).forEach((k) => {
            if (r[k] == null) {
              r[k] = guest.ratings[k];
              n[k] = guest.notes[k] || "";
              if (!snap.metadata.fromCache) put(k, r[k], n[k]);
            }
          });
          if (!snap.metadata.fromCache) {
            merged = true;
            F.waitForPendingWrites(db).then(() => App.markMigrated(uid));
          }
        }
        App.replaceAll(r, n, l);
        report("days", status(snap.metadata));
      },
      (err) => { console.error(err); report("days", "error"); }
    ));
  });
}
