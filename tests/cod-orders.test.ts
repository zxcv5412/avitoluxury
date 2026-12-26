import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestEnvironment, stopTestEnvironment, request, sentEmails } from './helpers';

let Order: any, User: any, Product: any, createOrder: any, product: any;
let texts: URLSearchParams[] = [];
let smsWorks = true;
const originalFetch = globalThis.fetch;

before(async () => {
  await startTestEnvironment();
  process.env.TWO_FACTOR_API_KEY = 'test-key';
  Order = (await import('@/app/models/Order')).default;
  User = (await import('@/app/models/User')).default;
  Product = (await import('@/app/models/Product')).default;
  createOrder = (await import('@/app/api/checkout/create-order/route')).POST;
  await (await import('@/app/lib/db-connect')).connectToDatabase();
  (globalThis as any).fetch = async (_url: string, init: any) => {
    if (!smsWorks) throw new Error('SMS service down');
    texts.push(new URLSearchParams(init.body));
    return { json: async () => ({ Status: 'Success' }) };
  };
});
after(async () => {
  globalThis.fetch = originalFetch;
  await stopTestEnvironment();
});
beforeEach(async () => {
  await Promise.all([Order.deleteMany({}), User.deleteMany({}), Product.collection.deleteMany({})]);
  const { insertedId } = await Product.collection.insertOne({ name: 'Gulab Roll On', price: 70, comparePrice: 49, volume: '2ml' });
  product = insertedId;
  texts = [];
  smsWorks = true;
  sentEmails.length = 0;
});

const place = (paymentMethod: string) => createOrder(request('/api/checkout/create-order', {
  method: 'POST',
  body: {
    paymentMethod,
    totalAmount: 0,
    userData: {
      fullName: 'Asha', email: 'asha@example.com', phone: '9876543210', houseNo: '1', address: 'MG Road',
      landmark: '', city: 'Pune', state: 'Maharashtra', pincode: '411001'
    },
    cartItems: [{ _id: String(product), name: 'Gulab Roll On', quantity: 1 }]
  }
}));

test('a COD order texts the customer the order ID and emails the shop', async () => {
  const data = await (await place('COD')).json();

  assert.equal(data.success, true);
  assert.equal(data.totalPrice, 169);
  assert.equal(texts.length, 1);
  assert.equal(texts[0].get('To'), '919876543210');
  assert.equal(texts[0].get('VAR1'), '169');
  assert.equal(texts[0].get('VAR2'), data.trackingId);
  assert.equal(sentEmails.length, 1);
  assert.match(sentEmails[0].subject, /COD.*169/);
  assert.match(sentEmails[0].html, /Amount to Collect/);
  assert.doesNotMatch(sentEmails[0].html, /successfully received|Amount Paid/);
});

test('a prepaid order is not confirmed before it is paid', async () => {
  assert.equal((await (await place('Razorpay')).json()).success, true);
  assert.equal(texts.length, 0);
  assert.equal(sentEmails.length, 0);
});

test('a COD order still succeeds when the SMS service is down', async () => {
  smsWorks = false;
  const data = await (await place('COD')).json();
  assert.equal(data.success, true);
  assert.equal(await Order.countDocuments({ trackingId: data.trackingId }), 1);
});

test('one number gets at most 3 COD texts a day, but every order reaches the shop', async () => {
  for (let i = 0; i < 5; i++) await place('COD');
  assert.equal(texts.length, 3);
  assert.equal(sentEmails.length, 5);
});
