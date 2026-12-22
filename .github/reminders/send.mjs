// Sends the daily "rate your day" reminders. Runs on GitHub every 10 minutes (see ../workflows/reminders.yml).
// For each account with reminders on, it checks the time in that person's time zone. Once their chosen
// time has come (and within 2 hours of it), it sends one notification for the day, unless they've
// already rated today. The logs are public, so they never name anyone: they only print counts.
import admin from "firebase-admin";
import webpush from "web-push";

const SERVICE_ACCOUNT = process.env.FIREBASE_SERVICE_ACCOUNT;
const VAPID_PRIVATE = process.env.VAPID_PRIVATE_KEY;
const VAPID_PUBLIC = "BDnTn3pQVfKoExQn2p2xBk_8rxP6ROo1b4ARTLTXg1sFP4MHr8oo-VV8eC-wfwuiZWdnOumgEY5gin-rtWTdspk";
const TEST = process.env.TEST === "true";

if (!SERVICE_ACCOUNT || !VAPID_PRIVATE) {
  const missing = [!SERVICE_ACCOUNT && "FIREBASE_SERVICE_ACCOUNT", !VAPID_PRIVATE && "VAPID_PRIVATE_KEY"].filter(Boolean);
  console.log("Missing secret(s): " + missing.join(" and ") + ". Nothing can be sent until they're added.");
  process.exit(0);
}

webpush.setVapidDetails("https://chirpsyfm.github.io/blank/", VAPID_PUBLIC, VAPID_PRIVATE.trim());
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(SERVICE_ACCOUNT)) });
const db = admin.firestore();

function localNow(timeZone) {
  const parts = {};
  new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date()).forEach((p) => { parts[p.type] = p.value; });
  return { day: `${parts.year}-${parts.month}-${parts.day}`, mins: +parts.hour * 60 + +parts.minute };
}

const counts = { checked: 0, sent: 0, alreadyRated: 0, notYet: 0, failed: 0, expired: 0 };
const snap = await db.collectionGroup("settings").get();
for (const doc of snap.docs) {
  if (doc.id !== "reminders") continue;
  const r = doc.data();
  if (!r.on || !r.sub || !r.sub.endpoint) continue;
  counts.checked++;
  let now;
  try { now = localNow(r.tz || "UTC"); } catch (e) { now = localNow("UTC"); }
  const [h, m] = String(r.time || "21:30").split(":").map(Number);
  const late = now.mins - (h * 60 + m);
  const uid = doc.ref.parent.parent.id;

  if (!TEST) {
    if (r.lastSent === now.day || late < 0 || late > 120) { counts.notYet++; continue; }
    const rated = (await db.doc(`users/${uid}/days/${now.day}`).get()).exists;
    if (rated) { counts.alreadyRated++; await doc.ref.update({ lastSent: now.day }); continue; }
  }

  const payload = JSON.stringify({
    title: "The Tracker",
    body: TEST ? "This is a test reminder. It works!" : "How did today go? Tap to rate your day.",
    url: `./#day/month/${now.day}`,
  });
  try {
    await webpush.sendNotification(r.sub, payload, { TTL: 3 * 3600, urgency: "high" });
    counts.sent++;
    if (!TEST) await doc.ref.update({ lastSent: now.day });
  } catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) {
      // The phone's address no longer works; the app gets a new one next time it's opened
      counts.expired++;
      await doc.ref.update({ sub: null });
    } else {
      counts.failed++;
      console.log("Couldn't send one reminder:", e.statusCode || "", (e.body || e.message || "").toString().slice(0, 200));
    }
  }
}
console.log(TEST ? "Test run:" : "Done:", JSON.stringify(counts));
