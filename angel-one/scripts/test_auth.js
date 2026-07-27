#!/usr/bin/env node
// Phase 1 sanity check: log in via TOTP and fetch profile.
// Run: cd ~/Projects/trading-flow/angel-one && node scripts/test_auth.js

import { login, getProfile } from '../src/auth.js';

(async () => {
  try {
    console.log('[1/2] Logging in via TOTP …');
    const session = await login();
    console.log('  ✓ jwtToken length:', session.jwtToken.length);
    console.log('  ✓ feedToken length:', session.feedToken.length);
    console.log('  ✓ session saved to data/credentials/angel_session.json (mode 600)');

    console.log('[2/2] Fetching profile …');
    const profile = await getProfile(session);
    const p = profile?.data || {};
    console.log('  Client code   :', p.clientcode);
    console.log('  Name          :', p.name);
    console.log('  Email         :', p.email);
    console.log('  Broker        :', p.broker);
    console.log('  Exchanges     :', (p.exchanges || []).join(', '));
    console.log('  Products      :', (p.products || []).join(', '));
    console.log('\nAll good — credentials work. Proceed to instruments + LTP test.');
    process.exit(0);
  } catch (e) {
    console.error('FAILED:', e.message);
    console.error('\nCommon causes:');
    console.error('  • Wrong MPIN (must be the 4-digit MPIN, NOT the web login password)');
    console.error('  • TOTP secret in .env is the 6-digit code or QR text (must be the base32 secret)');
    console.error('  • API key disabled / expired in smartapi.angelbroking.com');
    console.error('  • Account locked or KYC pending');
    process.exit(1);
  }
})();
