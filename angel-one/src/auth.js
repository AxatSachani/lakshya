// Angel One SmartAPI authentication.
// Daily TOTP login → jwt + refresh + feed tokens. Persists session for the day.

import 'dotenv/config';
import axios from 'axios';
import { authenticator } from 'otplib';
import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SESSION_PATH = join(__dirname, '..', '..', 'data', 'credentials', 'angel_session.json');

const BASE = 'https://apiconnect.angelone.in';
const LOGIN_URL = `${BASE}/rest/auth/angelbroking/user/v1/loginByPassword`;
const REFRESH_URL = `${BASE}/rest/auth/angelbroking/jwt/v1/generateTokens`;
const PROFILE_URL = `${BASE}/rest/secure/angelbroking/user/v1/getProfile`;

function envOrThrow(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var: ${name}. Fill in angel-one/.env`);
  return v;
}

function localIP() {
  const ifs = networkInterfaces();
  for (const arr of Object.values(ifs)) {
    for (const i of arr || []) if (i.family === 'IPv4' && !i.internal) return i.address;
  }
  return '127.0.0.1';
}
function macAddr() {
  const ifs = networkInterfaces();
  for (const arr of Object.values(ifs)) {
    for (const i of arr || []) if (i.mac && i.mac !== '00:00:00:00:00:00') return i.mac;
  }
  return '00:00:00:00:00:00';
}
async function publicIP() {
  try {
    const r = await axios.get('https://api.ipify.org?format=json', { timeout: 4000 });
    return r.data?.ip || '127.0.0.1';
  } catch {
    return '127.0.0.1';
  }
}

function commonHeaders(apiKey, clientLocalIP, clientPublicIP, mac) {
  return {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'X-UserType': 'USER',
    'X-SourceID': 'WEB',
    'X-ClientLocalIP': clientLocalIP,
    'X-ClientPublicIP': clientPublicIP,
    'X-MACAddress': mac,
    'X-PrivateKey': apiKey,
  };
}

function loadSession() {
  if (!existsSync(SESSION_PATH)) return null;
  try {
    const s = JSON.parse(readFileSync(SESSION_PATH, 'utf8'));
    // expire daily — JWT lifetime ~28h but TOTP-based login is daily safer
    const ageHours = (Date.now() - new Date(s.issuedAt).getTime()) / 3600000;
    if (ageHours < 20) return s;
    return null;
  } catch {
    return null;
  }
}

function saveSession(s) {
  mkdirSync(dirname(SESSION_PATH), { recursive: true });
  writeFileSync(SESSION_PATH, JSON.stringify(s, null, 2), { mode: 0o600 });
}

// Wipe the on-disk session so the next login() forces a fresh TOTP exchange.
// Called when Angel reports the JWT as truly invalid (AG8001), since refresh()
// using the same dead JWT will fail too.
export function clearSession() {
  try { if (existsSync(SESSION_PATH)) unlinkSync(SESSION_PATH); } catch {}
}

export async function login({ force = false } = {}) {
  if (!force) {
    const cached = loadSession();
    if (cached) return cached;
  }

  const apiKey = envOrThrow('ANGEL_API_KEY');
  const clientCode = envOrThrow('ANGEL_CLIENT_CODE');
  const mpin = envOrThrow('ANGEL_MPIN');
  const totpSecret = envOrThrow('ANGEL_TOTP_SECRET');

  const totp = authenticator.generate(totpSecret.replace(/\s/g, ''));
  const lip = localIP();
  const pip = await publicIP();
  const mac = macAddr();
  const headers = commonHeaders(apiKey, lip, pip, mac);

  const body = { clientcode: clientCode, password: mpin, totp };
  let resp;
  try {
    resp = await axios.post(LOGIN_URL, body, { headers, timeout: 15000 });
  } catch (e) {
    const data = e.response?.data;
    throw new Error(`Login HTTP ${e.response?.status}: ${data?.message || e.message} (errorcode=${data?.errorcode || 'n/a'})`);
  }

  if (!resp.data?.status || !resp.data?.data?.jwtToken) {
    throw new Error(`Login failed: ${JSON.stringify(resp.data)}`);
  }

  const { jwtToken, refreshToken, feedToken } = resp.data.data;
  const session = {
    issuedAt: new Date().toISOString(),
    apiKey,
    clientCode,
    jwtToken,
    refreshToken,
    feedToken,
    clientLocalIP: lip,
    clientPublicIP: pip,
    macAddress: mac,
  };
  saveSession(session);
  return session;
}

export async function getProfile(session) {
  const headers = {
    ...commonHeaders(session.apiKey, session.clientLocalIP, session.clientPublicIP, session.macAddress),
    Authorization: `Bearer ${session.jwtToken}`,
  };
  const resp = await axios.get(PROFILE_URL, { headers, timeout: 10000 });
  return resp.data;
}

export async function refresh(session) {
  const headers = {
    ...commonHeaders(session.apiKey, session.clientLocalIP, session.clientPublicIP, session.macAddress),
    Authorization: `Bearer ${session.jwtToken}`,
  };
  let resp;
  try {
    resp = await axios.post(REFRESH_URL, { refreshToken: session.refreshToken }, { headers, timeout: 10000 });
  } catch (e) {
    // If even refresh fails, the session is dead — caller will fall back to force-login.
    clearSession();
    const data = e.response?.data;
    throw new Error(`Refresh HTTP ${e.response?.status}: ${data?.message || e.message} (errorcode=${data?.errorcode || data?.errorCode || 'n/a'})`);
  }
  // Angel may return HTTP 200 with success=false here too.
  if (!resp.data?.data?.jwtToken) {
    clearSession();
    throw new Error(`Refresh failed: ${JSON.stringify(resp.data)}`);
  }
  session.jwtToken = resp.data.data.jwtToken;
  session.feedToken = resp.data.data.feedToken;
  session.issuedAt = new Date().toISOString();
  saveSession(session);
  return session;
}

export function authHeaders(session) {
  return {
    ...commonHeaders(session.apiKey, session.clientLocalIP, session.clientPublicIP, session.macAddress),
    Authorization: `Bearer ${session.jwtToken}`,
  };
}
