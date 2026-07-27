// CLI: send a test message to TELEGRAM_DEFAULT_CHAT_ID.
// Usage: node ui/src/telegram_test.js
//        node ui/src/telegram_test.js <chat_id>   (override)
import { sendIdeaNotification, ping, isConfigured } from './telegram.js';

const overrideChat = process.argv[2];

const p = await ping();
if (!p.ok) { console.error('❌ Bot unreachable:', p.reason); process.exit(1); }
console.log(`✓ Bot: @${p.bot.username} (${p.bot.first_name})`);
console.log(`✓ Configured: ${isConfigured()}`);

const sampleIdea = {
  id: 'TEST',
  symbol: 'NSE:NIFTY',
  trade_type: 'CE_buy',
  confidence: 'Medium',
  spot: 24024.20,
  stop: 23955.25,
  target_1: 24093.15,
  target_2: 24162.10,
  risk_points: 68.95,
  strike: 24050,
  leg_symbol: 'NIFTY26MAY2624050CE',
  premium_at_emit: 80.65,
  delta: 0.48,
  theta: -64.9,
  iv: 13.5,
  iv_regime: 'normal',
  max_pain: 24000,
  pcr: 1.15,
  reasoning: [
    '1H bias Bullish: price>EMA20>EMA50, RSI 68',
    '15m bias Bullish: above TPMA',
    '5m trigger: MACD hist 13.31',
  ],
  enrichment: {
    underlying: 'NIFTY',
    expiry: '26MAY2026',
    pickedStrike: 24050,
    premium: { entry: 80.65, target_1: 99.00, target_2: 124.00, stop: 50.50, pct_t1: 22.7, pct_t2: 53.7 },
    confidenceAdjustments: ['PCR 1.15 supportive (PE writers bullish)'],
  },
  created_at: new Date().toISOString(),
};

console.log('Sending test idea…');
const r = await sendIdeaNotification(sampleIdea, overrideChat ? { chatId: overrideChat } : {});
if (r.ok) {
  console.log(`✓ Sent! message_id = ${r.message_id}`);
} else {
  console.error(`❌ Failed: ${r.reason}`);
  process.exit(1);
}
