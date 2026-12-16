// Saves every day to the signed-in account (Firebase), so nothing is lost when the
// app is deleted, the phone is replaced, or iOS clears the app's storage.
// Days are stored at users/{account id}/days/{YYYY-MM-DD} = { score, note, updatedAt }.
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
  let unsub = null;

  const dayRef = (k) => F.doc(db, "users", uid, "days", k);
  const put = (k, score, note) =>
    F.setDoc(dayRef(k), { score, note: note || "", updatedAt: F.serverTimestamp() })
      .catch((err) => { console.error(err); App.setSync("error"); });
  const remove = (k) =>
    F.deleteDoc(dayRef(k)).catch((err) => { console.error(err); App.setSync("error"); });

  window.TrackerSync = {
    ready: () => !!uid,
    put,
    remove,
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
    if (unsub) { unsub(); unsub = null; }
    if (!user) {
      uid = null;
      App.signedOut();
      return;
    }
    uid = user.uid;
    App.signedIn(user.email);

    // Changes made in the moment before the account loaded
    const pending = App.takePending();
    Object.keys(pending).forEach((k) => {
      if (pending[k] == null) remove(k);
      else put(k, pending[k].score, pending[k].note);
    });

    // Days saved on this phone before it had an account get added once, without overwriting the account
    const guest = App.takeGuest();
    let merged = false;

    unsub = F.onSnapshot(
      F.collection(db, "users", uid, "days"),
      { includeMetadataChanges: true },
      (snap) => {
        const r = {}, n = {};
        snap.forEach((d) => {
          const v = d.data();
          if (typeof v.score === "number") { r[d.id] = v.score; n[d.id] = v.note || ""; }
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
        App.replaceAll(r, n);
        App.setSync(snap.metadata.hasPendingWrites ? "saving" : snap.metadata.fromCache ? "offline" : "saved");
      },
      (err) => { console.error(err); App.setSync("error"); }
    );
  });
}
