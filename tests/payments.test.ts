import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {
  startTestEnvironment, stopTestEnvironment, request, razorpayPayment, razorpayCalls, sentEmails
} from './helpers';

let Order: any, GuestOrder: any, User: any;
let create: any, verify: any, checkoutPayment: any, checkoutVerify: any, guestVerify: any;
let user: any;

before(async () => {
  await startTestEnvironment();
  Order = (await import('@/app/models/Order')).default;
  GuestOrder = (await import('@/app/models/GuestOrder')).default;
  User = (await import('@/app/models/User')).default;
  create = (await import('@/app/api/payment/razorpay/create/route')).POST;
  verify = (await import('@/app/api/payment/razorpay/verify/route')).POST;
  checkoutPayment = (await import('@/app/api/checkout/payment/route')).POST;
  checkoutVerify = (await import('@/app/api/checkout/verify-payment/route')).POST;
  guestVerify = (await import('@/app/api/checkout/guest-verify-payment/route')).POST;
  await (await import('@/app/lib/db-connect')).connectToDatabase();
});
after(stopTestEnvironment);

beforeEach(async () => {
  await Promise.all([Order.deleteMany({}), GuestOrder.deleteMany({}), User.deleteMany({})]);
  razorpayCalls.length = 0;
  sentEmails.length = 0;
  user = await User.create({ name: 'Asha', email: 'asha@example.com', password: 'secret123', phone: '9876543210' });
});

const makeOrder = (trackingId: string, totalPrice: number, razorpayOrderId?: string) =>
  Order.create({
    trackingId,
    user: user._id,
    items: [{ name: 'Perfume', price: totalPrice, quantity: 1 }],
    shippingAddress: {
      fullName: 'Asha', address: '1 MG Road', city: 'Pune', postalCode: '411001',
      state: 'Maharashtra', country: 'India', phone: '9876543210'
    },
    paymentMethod: 'Razorpay',
    totalPrice,
    ...(razorpayOrderId ? { paymentResult: { razorpayOrderId } } : {})
  });

const post = (handler: any, body: any) => handler(request('/api/test', { method: 'POST', body }));

for (const [name, getHandler] of [
  ['payment/razorpay/verify', () => verify],
  ['checkout/verify-payment', () => checkoutVerify]
] as const) {
  test(`${name}: a cheap order's payment cannot mark an expensive order paid`, async () => {
    await makeOrder('ORD-100001', 100, 'order_cheap');
    const expensive = await makeOrder('ORD-100002', 5000, 'order_expensive');

    const res = await post(getHandler(), { orderId: String(expensive._id), ...razorpayPayment('order_cheap') });

    assert.equal(res.status, 400);
    assert.equal((await Order.findById(expensive._id)).isPaid, false);
  });

  test(`${name}: an order that never started a Razorpay payment cannot be marked paid`, async () => {
    const order = await makeOrder('ORD-100003', 5000);

    const res = await post(getHandler(), { orderId: String(order._id), ...razorpayPayment('order_other') });

    assert.equal(res.status, 400);
    assert.equal((await Order.findById(order._id)).isPaid, false);
  });

  test(`${name}: the order's own payment marks it paid`, async () => {
    const order = await makeOrder('ORD-100004', 500, 'order_own');

    const res = await post(getHandler(), { orderId: String(order._id), ...razorpayPayment('order_own') });

    assert.equal(res.status, 200);
    const saved = await Order.findById(order._id);
    assert.equal(saved.isPaid, true);
    assert.equal(saved.paymentResult.razorpayOrderId, 'order_own');
    assert.equal(saved.paymentResult.id, 'pay_test1');
  });
}

test('verify: a forged signature is rejected', async () => {
  const order = await makeOrder('ORD-100005', 500, 'order_own');

  const res = await post(verify, {
    orderId: String(order._id), ...razorpayPayment('order_own'), razorpay_signature: 'f'.repeat(64)
  });

  assert.equal(res.status, 400);
  assert.equal((await Order.findById(order._id)).isPaid, false);
});

test('verify: repeating a verified payment does not send the confirmation again', async () => {
  const order = await makeOrder('ORD-100006', 500, 'order_own');
  const body = { orderId: String(order._id), ...razorpayPayment('order_own') };
  await post(verify, body);
  const emailsAfterFirst = sentEmails.length;
  assert.ok(emailsAfterFirst > 0);

  const res = await post(verify, body);

  assert.equal(res.status, 200);
  assert.equal(sentEmails.length, emailsAfterFirst);
});

test('guest verify: a payment made for something else cannot mark a guest order paid', async () => {
  const order = await GuestOrder.create({
    customerInfo: { name: 'Asha', email: 'asha@example.com', phone: '9876543210' },
    shippingAddress: { addressLine1: '1 MG Road', city: 'Pune', state: 'Maharashtra', pincode: '411001' },
    items: [{ name: 'Perfume', price: 5000, quantity: 1 }],
    totalPrice: 5000
  });

  const res = await post(guestVerify, { orderId: String(order._id), ...razorpayPayment('order_cheap') });

  assert.equal(res.status, 400);
  assert.equal((await GuestOrder.findById(order._id)).isPaid, false);
});

for (const [name, getHandler] of [
  ['payment/razorpay/create', () => create],
  ['checkout/payment', () => checkoutPayment]
] as const) {
  test(`${name}: retrying keeps the same Razorpay order, so a payment in an older tab still counts`, async () => {
    const order = await makeOrder('ORD-100007', 500);

    const first = await (await post(getHandler(), { orderId: String(order._id) })).json();
    const second = await (await post(getHandler(), { orderId: String(order._id) })).json();

    assert.equal(first.success, true);
    assert.equal(first.amount, 50000);
    assert.equal(second.amount, 50000);
    assert.equal(second.razorpayOrderId, first.razorpayOrderId);
  });

  test(`${name}: does not hand out the customer's contact details`, async () => {
    const order = await makeOrder('ORD-100008', 500);

    const text = await (await post(getHandler(), { orderId: String(order._id) })).text();

    assert.doesNotMatch(text, /9876543210|asha@example\.com|Asha/);
  });

  test(`${name}: cannot be started from a guessable tracking ID`, async () => {
    await makeOrder('ORD-100009', 500);

    const res = await post(getHandler(), { orderId: 'ORD-100009' });

    assert.equal(res.status, 404);
  });

  test(`${name}: a paid order cannot be paid again`, async () => {
    const order = await makeOrder('ORD-100010', 500);
    await Order.updateOne({ _id: order._id }, { isPaid: true });

    const res = await post(getHandler(), { orderId: String(order._id) });

    assert.equal(res.status, 400);
    assert.equal(razorpayCalls.length, 0);
  });
}

test('create: two simultaneous requests end up on one Razorpay order', async () => {
  const order = await makeOrder('ORD-100011', 500);

  const [a, b] = await Promise.all([1, 2].map(async () =>
    (await post(create, { orderId: String(order._id) })).json()));

  assert.equal(a.razorpayOrderId, b.razorpayOrderId);
  assert.equal((await Order.findById(order._id)).paymentResult.razorpayOrderId, a.razorpayOrderId);
});
