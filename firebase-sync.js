// Firebase Auth (Google Sign-In) & Firestore Sync Module
import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  deleteDoc,
  onSnapshot
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';

const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write'
};

let app = null;
let auth = null;
let db = null;
let currentUser = null;
let unsubscribeWords = null;
let cloudWordIds = new Set();

function handleFirestoreError(error, operationType, path) {
  const u = auth?.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid || null,
      email: u?.email || null,
      emailVerified: u?.emailVerified || null,
      isAnonymous: u?.isAnonymous || null,
      providerInfo: u?.providerData?.map((p) => ({ providerId: p.providerId, email: p.email })) || []
    }
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function sanitizeWordDoc(w) {
  const now = Date.now();
  return {
    id: String(w.id).slice(0, 100),
    word: String(w.word || '').trim().slice(0, 120),
    pos: String(w.pos || '').trim().slice(0, 40),
    meaning: String(w.meaning || '').trim().slice(0, 300),
    level: Math.max(0, Math.min(6, Number(w.level) || 0)),
    isNew: Boolean(w.isNew),
    correctCount: Math.max(0, Number(w.correctCount) || 0),
    wrongCount: Math.max(0, Number(w.wrongCount) || 0),
    streak: Math.max(0, Number(w.streak) || 0),
    createdAt: Number(w.createdAt) || now,
    lastReviewedAt: w.lastReviewedAt == null ? null : Number(w.lastReviewedAt),
    nextReviewAt: Number(w.nextReviewAt) || now,
    updatedAt: Number(w.updatedAt) || now
  };
}

async function initFirebase() {
  try {
    const res = await fetch('./firebase-applet-config.json');
    if (!res.ok) throw new Error('Missing firebase-applet-config.json');
    const config = await res.json();

    app = initializeApp(config);
    auth = getAuth(app);
    db = config.firestoreDatabaseId
      ? getFirestore(app, config.firestoreDatabaseId)
      : getFirestore(app);

    onAuthStateChanged(auth, async (user) => {
      if (unsubscribeWords) {
        unsubscribeWords();
        unsubscribeWords = null;
      }
      cloudWordIds.clear();
      currentUser = user || null;

      if (window.VocabApp && typeof window.VocabApp.onAuthChanged === 'function') {
        window.VocabApp.onAuthChanged(currentUser);
      }

      if (user) {
        await upsertUserProfile(user);
        startWordsListener(user.uid);
      }
    });
  } catch (err) {
    console.warn('Firebase init skipped or failed:', err);
  }
}

async function upsertUserProfile(user) {
  const path = `users/${user.uid}`;
  try {
    await setDoc(
      doc(db, 'users', user.uid),
      {
        uid: user.uid,
        displayName: (user.displayName || '使用者').slice(0, 100),
        photoURL: (user.photoURL || '').slice(0, 2048),
        updatedAt: Date.now()
      },
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

function startWordsListener(uid) {
  const path = `users/${uid}/words`;
  const wordsCol = collection(db, 'users', uid, 'words');
  let initialSnapshotHandled = false;

  unsubscribeWords = onSnapshot(
    wordsCol,
    async (snap) => {
      if (snap.metadata.hasPendingWrites) return;
      const cloudWords = [];
      cloudWordIds.clear();
      snap.forEach((d) => {
        const data = d.data();
        cloudWordIds.add(d.id);
        cloudWords.push(data);
      });

      // On first sign-in snapshot, merge local words that aren't in cloud yet
      if (!initialSnapshotHandled && window.VocabApp) {
        initialSnapshotHandled = true;
        const localWords = window.VocabApp.getWords();
        const cloudWordKeys = new Set(cloudWords.map((w) => w.word.toLowerCase()));
        const toUpload = localWords.filter((lw) => !cloudWordKeys.has(lw.word.toLowerCase()));
        if (toUpload.length > 0 && cloudWords.length === 0) {
          // Brand new cloud user: upload local words
          await syncWordsToCloud(toUpload);
          return;
        }
      }

      if (window.VocabApp && typeof window.VocabApp.applyCloudWords === 'function') {
        window.VocabApp.applyCloudWords(cloudWords);
      }
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

async function signInWithGoogle() {
  if (!auth) return { ok: false, error: 'Firebase 尚未初始化' };

  // Normalize 127.0.0.1 to localhost for Firebase Auth
  const url = new URL(window.location.href);
  if (url.hostname === '127.0.0.1') {
    url.hostname = 'localhost';
    window.location.replace(url.toString());
    return { ok: false, redirected: true };
  }

  try {
    const provider = new GoogleAuthProvider();
    await signInWithPopup(auth, provider);
    return { ok: true };
  } catch (err) {
    console.error('Google Sign-In error:', err);
    return { ok: false, error: err.code || err.message };
  }
}

async function signOutGoogle() {
  if (!auth) return;
  await signOut(auth);
}

async function saveWordToCloud(wordObj) {
  if (!currentUser || !db) return;
  const clean = sanitizeWordDoc(wordObj);
  const path = `users/${currentUser.uid}/words/${clean.id}`;
  try {
    await setDoc(doc(db, 'users', currentUser.uid, 'words', clean.id), clean, { merge: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

async function syncWordsToCloud(wordsArr) {
  if (!currentUser || !db || !Array.isArray(wordsArr)) return;
  await Promise.all(wordsArr.map((w) => saveWordToCloud(w)));
}

async function deleteWordFromCloud(wordId) {
  if (!currentUser || !db) return;
  const path = `users/${currentUser.uid}/words/${wordId}`;
  try {
    await deleteDoc(doc(db, 'users', currentUser.uid, 'words', wordId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

async function clearAllWordsFromCloud() {
  if (!currentUser || !db) return;
  const ids = Array.from(cloudWordIds);
  await Promise.all(ids.map((id) => deleteWordFromCloud(id)));
}

window.FirebaseSync = {
  initFirebase,
  signInWithGoogle,
  signOutGoogle,
  saveWordToCloud,
  syncWordsToCloud,
  deleteWordFromCloud,
  clearAllWordsFromCloud,
  getCurrentUser: () => currentUser
};

initFirebase();
