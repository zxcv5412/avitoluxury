import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import axios from 'axios';
import { startTestEnvironment, stopTestEnvironment, request } from './helpers';

const API_KEY = 'test-sms-key-do-not-log';
const PHONE = '9876543210';
const CODE = '481516';

let OTP: any, verifyOtp: any, sendOTP: any, sms: any;
let logs: string[] = [];
const original = { log: console.log, warn: console.warn, error: console.error, get: axios.get, fetch: globalThis.fetch };

before(async () => {
  await startTestEnvironment();
  process.env.TWOFACTOR_API_KEY = API_KEY;
  process.env.TWO_FACTOR_API_KEY = API_KEY;
  OTP = (await import('@/app/models/OTP')).default;
  verifyOtp = (await import('@/app/api/checkout/verify-otp/route')).POST;
  sendOTP = (await import('@/app/lib/2factor-utils')).sendOTP;
  sms = await import('@/app/lib/sms-utils');
  await (await import('@/app/lib/db-connect')).connectToDatabase();
  const { inspect } = await import('node:util');
  for (const level of ['log', 'warn', 'error'] as const) {
    console[level] = (...args: any[]) => { logs.push(args.map(a => typeof a === 'string' ? a : inspect(a, { depth: 6 })).join(' ')); };
  }
});
after(async () => {
  Object.assign(console, { log: original.log, warn: original.warn, error: original.error });
  (axios as any).get = original.get;
  globalThis.fetch = original.fetch;
  await stopTestEnvironment();
});
beforeEach(async () => {
  logs = [];
  await OTP.deleteMany({});
  await OTP.create({ phone: PHONE, sessionId: 'session-1', expiresAt: new Date(Date.now() + 60000) });
});

const assertNoSecrets = () => {
  const all = logs.join('\n');
  for (const secret of [API_KEY, CODE, PHONE]) assert.ok(!all.includes(secret), `"${secret}" was logged:\n${all}`);
};
const verify = () => verifyOtp(request('/api/checkout/verify-otp', { method: 'POST', body: { phone: PHONE, otp: CODE } }));
// Same shape as a real axios failure, which carries the full request URL
const failingGet = async (url: string) => { throw Object.assign(new Error('Request failed with status code 400'), { config: { url } }); };

test('verifying an OTP does not log the SMS key, code or phone', async () => {
  (axios as any).get = async () => ({ data: { Status: 'Success', Details: 'OTP Matched' } });
  assert.equal((await verify()).status, 200);
  assertNoSecrets();
});

test('a failed OTP check does not log the SMS key, code or phone', async () => {
  (axios as any).get = failingGet;
  assert.equal((await verify()).status, 400);
  assertNoSecrets();
});

test('sending an OTP does not log the SMS key or phone, even on failure', async () => {
  (axios as any).get = async () => ({ data: { Status: 'Success', Details: 'session-1' } });
  assert.equal((await sendOTP(PHONE)).success, true);
  (axios as any).get = failingGet;
  assert.equal((await sendOTP(PHONE)).success, false);
  assertNoSecrets();
});

test('order SMS uses the template with the field names 2Factor expects', async () => {
  const calls: { url: string; body: URLSearchParams }[] = [];
  (globalThis as any).fetch = async (url: string, init: any) => {
    calls.push({ url: String(url), body: new URLSearchParams(init.body) });
    return { json: async () => ({ Status: 'Success', Details: 'ok' }) };
  };
  assert.equal(await sms.sendOrderConfirmationSMS({ phone: PHONE, trackingId: 'ORD-123456', transactionId: 'pay_1', totalAmount: 195 }), true);
  assert.equal(await sms.sendOrderDeliveredSMS({ phone: PHONE, trackingId: 'ORD-123456' }), true);

  assert.equal(calls.length, 2, 'the first (template) attempt should be enough for each SMS');
  const [order, delivered] = calls;
  assert.ok(order.url.endsWith('/ADDON_SERVICES/SEND/TSMS'));
  assert.equal(order.body.get('To'), '91' + PHONE);
  assert.ok(order.body.get('From') && order.body.get('TemplateName'));
  assert.equal(order.body.get('VAR1'), '195');
  assert.equal(order.body.get('VAR2'), 'ORD-123456');
  assert.equal(delivered.body.get('To'), PHONE);
  assert.equal(delivered.body.get('VAR1'), 'ORD-123456');
  assertNoSecrets();
});
