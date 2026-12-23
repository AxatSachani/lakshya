// Run with: node --test ui/src/local_only.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { hostnameOf, isAllowedHost, isCrossSiteWrite } from './local_only.js';

test('hostnameOf strips ports, including IPv6', () => {
  assert.equal(hostnameOf('localhost:3737'), 'localhost');
  assert.equal(hostnameOf('[::1]:3737'), '[::1]');
  assert.equal(hostnameOf('127.0.0.1'), '127.0.0.1');
});

test('only local host names are allowed unless ALLOWED_HOSTS adds one', () => {
  assert.ok(isAllowedHost('localhost:3737', []));
  assert.ok(isAllowedHost('127.0.0.1:5173', []));
  assert.ok(isAllowedHost('[::1]:3737', []));
  assert.ok(!isAllowedHost('192.168.1.20:3737', []));
  assert.ok(!isAllowedHost('rebind.attacker.example', []));
  assert.ok(isAllowedHost('mini.local:3737', ['mini.local']));
});

const req = (method, headers = {}) => ({ method, headers });

test('reads are never treated as cross-site writes', () => {
  assert.ok(!isCrossSiteWrite(req('GET', { 'sec-fetch-site': 'cross-site' }), []));
});

test('writes from another site are refused', () => {
  assert.ok(isCrossSiteWrite(req('POST', { 'sec-fetch-site': 'cross-site' }), []));
  assert.ok(isCrossSiteWrite(req('POST', { 'sec-fetch-site': 'same-site' }), []));
  assert.ok(isCrossSiteWrite(req('POST', { origin: 'https://evil.example' }), []));
  assert.ok(isCrossSiteWrite(req('POST', { origin: 'null' }), []));
});

test('writes from the dashboard itself and from local scripts are allowed', () => {
  assert.ok(!isCrossSiteWrite(req('POST', { 'sec-fetch-site': 'same-origin', origin: 'http://localhost:3737' }), []));
  assert.ok(!isCrossSiteWrite(req('POST', { origin: 'http://127.0.0.1:5173' }), []));
  assert.ok(!isCrossSiteWrite(req('POST', {}), [])); // curl, cron jobs
});
