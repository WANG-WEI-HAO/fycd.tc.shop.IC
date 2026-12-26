// Firebase 初始化與 SDK 統一匯出
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInAnonymously,
  signOut
} from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  writeBatch,
  runTransaction,
  increment,
  query,
  orderBy,
  where,
  limit,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-firestore.js';
import {
  getFunctions,
  httpsCallable
} from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-functions.js';
import {
  getAI,
  getGenerativeModel,
  AgentPlatformBackend
} from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-ai.js';
import {
  initializeAppCheck,
  ReCaptchaEnterpriseProvider
} from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-app-check.js';
import { FIREBASE_CONFIG, RECAPTCHA_SITE_KEY } from './config.js?v=1.34.6';

export const app = initializeApp(FIREBASE_CONFIG);

try {
  initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(RECAPTCHA_SITE_KEY),
    isTokenAutoRefreshEnabled: true
  });
} catch (e) {
  console.warn('App Check init skipped:', e);
}

export const auth = getAuth(app);
export const db = getFirestore(app);
export const functions = getFunctions(app, 'asia-east1');

let _firebaseAI = null;
export function getAIInstance() {
  if (!_firebaseAI) _firebaseAI = getAI(app, { backend: new AgentPlatformBackend('global') });
  return _firebaseAI;
}

export {
  onAuthStateChanged,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInAnonymously,
  signOut,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  writeBatch,
  runTransaction,
  increment,
  query,
  orderBy,
  where,
  limit,
  serverTimestamp,
  httpsCallable,
  getAI,
  getGenerativeModel,
  AgentPlatformBackend
};
