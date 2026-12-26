import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestEnvironment, stopTestEnvironment, request, routeParams } from './helpers';

let Order: any, GuestOrder: any, User: any;
let trackOrder: any, guestOrders: any, invoice: any, orders: any, orderById: any;
let profile: any, addresses: any, cart: any, encrypt: any;
let owner: any, stranger: any, order: any;

before(async () => {
  await startTestEnvironment();
  Order = (await import('@/app/models/Order')).default;
  GuestOrder = (await import('@/app/models/GuestOrder')).default;
  User = (await import('@/app/models/User')).default;
  trackOrder = (await import('@/app/api/checkout/track-order/route')).GET;
  guestOrders = (await import('@/app/api/guest-orders/route')).GET;
  invoice = (await import('@/app/api/orders/[id]/invoice/route')).GET;
  orders = (await import('@/app/api/orders/route')).GET;
  orderById = (await import('@/app/api/orders/[id]/route')).GET;
  profile = await import('@/app/api/user/profile/route');
  addresses = await import('@/app/api/user/addresses/route');
  cart = await import('@/app/api/cart/route');
  encrypt = (await import('@/app/lib/server-auth')).encrypt;
  await (await import('@/app/lib/db-connect')).connectToDatabase();
});
after(stopTestEnvironment);

beforeEach(async () => {
  await Promise.all([Order.deleteMany({}), GuestOrder.deleteMany({}), User.deleteMany({})]);
  owner = await User.create({ name: 'Asha', email: 'asha@example.com', password: 'secret123', phone: '9876543210' });
  stranger = await User.create({ name: 'Ravi', email: 'ravi@example.com', password: 'secret123', phone: '9123456780' });
  order = await Order.create({
    trackingId: 'ORD-123456',
    user: owner._id,
    items: [{ name: 'Perfume', price: 500, quantity: 1 }],
    shippingAddress: {
      fullName: 'Asha', address: '1 MG Road', city: 'Pune', postalCode: '411001',
      state: 'Maharashtra', country: 'India', phone: '9876543210'
    },
    paymentMethod: 'COD',
    totalPrice: 570,
    status: 'Delivered'
  });
});

const PRIVATE = /9876543210|MG Road|asha@example\.com|Asha/;

async function expectRefused(res: Response, status: number) {
  const text = await res.text();
  assert.equal(res.status, status, text);
  assert.doesNotMatch(text, PRIVATE);
}

const lookups: Array<[string, (id: string, phone?: string) => Promise<Response>]> = [
  ['track-order', (id, phone) => trackOrder(request(
    `/api/checkout/track-order?tracking_id=${encodeURIComponent(id)}${phone ? `&phone=${encodeURIComponent(phone)}` : ''}`))],
  ['guest-orders', (id, phone) => guestOrders(request(
    `/api/guest-orders?id=${encodeURIComponent(id)}${phone ? `&phone=${encodeURIComponent(phone)}` : ''}`))]
];

for (const [name, lookup] of lookups) {
  test(`${name}: a tracking ID alone reveals nothing`, async () => {
    await expectRefused(await lookup('ORD-123456'), 400);
  });
  test(`${name}: a tracking ID with the wrong phone reveals nothing`, async () => {
    await expectRefused(await lookup('ORD-123456', '9123456780'), 404);
  });
  test(`${name}: part of the phone number is not enough`, async () => {
    await expectRefused(await lookup('ORD-123456', '3210'), 400);
  });
  test(`${name}: a wildcard is not treated as a pattern`, async () => {
    await expectRefused(await lookup('.*', '9876543210'), 404);
  });
  test(`${name}: tracking ID plus the order's phone shows the order`, async () => {
    const res = await lookup('ord-123456', '+91 98765 43210');
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.order.trackingId, 'ORD-123456');
  });
  test(`${name}: guest orders need the matching phone too`, async () => {
    await GuestOrder.create({
      customerInfo: { name: 'Meera', email: 'meera@example.com', phone: '9000000001' },
      shippingAddress: { addressLine1: '2 Park St', city: 'Kolkata', state: 'WB', pincode: '700001' },
      items: [{ name: 'Attar', price: 300, quantity: 1 }],
      totalPrice: 370,
      trackingNumber: 'GST-1'
    });
    assert.equal((await lookup('GST-1', '9876543210')).status, 404);
    assert.equal((await lookup('GST-1', '9000000001')).status, 200);
  });
}

test('guest-orders: a phone number alone reveals nothing', async () => {
  await expectRefused(await guestOrders(request('/api/guest-orders?phone=9876543210')), 400);
});

const getInvoice = (query = '', options = {}) =>
  invoice(request(`/api/orders/ORD-123456/invoice${query}`, options), routeParams('ORD-123456'));

test('invoice: ?public=true no longer opens any invoice', async () => {
  await expectRefused(await getInvoice('?public=true'), 401);
});
test('invoice: the wrong phone reveals nothing', async () => {
  await expectRefused(await getInvoice('?phone=9123456780'), 404);
});
test("invoice: the order's phone opens it", async () => {
  const res = await getInvoice('?phone=9876543210');
  assert.equal(res.status, 200);
  assert.equal((await res.json()).invoice.orderId, 'ORD-123456');
});
test('invoice: a signed-in admin can open it', async () => {
  const token = await encrypt({ userId: String(stranger._id), role: 'admin' });
  assert.equal((await getInvoice('', { headers: { authorization: `Bearer ${token}` } })).status, 200);
});

const forged = () =>
  `isLoggedIn=true; userData=${encodeURIComponent(JSON.stringify({ userId: String(owner._id), role: 'admin' }))}`;

const signedIn = async (user: any) =>
  `isLoggedIn=true; token=${await encrypt({ userId: String(user._id), role: 'user' })}`;

const address = { fullName: 'X', phone: '9', addressLine1: 'X', city: 'X', state: 'X', pincode: 'X' };
const privateCalls: Array<[string, (cookie: string) => Promise<Response>]> = [
  ['GET orders', (cookie) => orders(request('/api/orders', { cookie }))],
  ['GET order', (cookie) => orderById(request('/api/orders/ORD-123456', { cookie }), routeParams('ORD-123456'))],
  ['GET invoice', (cookie) => getInvoice('', { cookie })],
  ['GET profile', (cookie) => profile.GET(request('/api/user/profile', { cookie }))],
  ['PUT profile', (cookie) => profile.PUT(request('/api/user/profile', { method: 'PUT', cookie, body: { name: 'Hacked' } }))],
  ['GET addresses', (cookie) => addresses.GET(request('/api/user/addresses', { cookie }))],
  ['POST addresses', (cookie) => addresses.POST(request('/api/user/addresses', { method: 'POST', cookie, body: address }))],
  ['PUT addresses', (cookie) => addresses.PUT(request('/api/user/addresses', { method: 'PUT', cookie, body: { addressId: '1' } }))],
  ['DELETE addresses', (cookie) => addresses.DELETE(request('/api/user/addresses?addressId=1', { method: 'DELETE', cookie }))],
  ['POST cart', (cookie) => cart.POST(request('/api/cart', { method: 'POST', cookie, body: { productId: '1' } }))],
  ['PUT cart', (cookie) => cart.PUT(request('/api/cart', { method: 'PUT', cookie, body: { items: [] } }))],
  ['DELETE cart', (cookie) => cart.DELETE(request('/api/cart?productId=1', { method: 'DELETE', cookie }))]
];

for (const [name, call] of privateCalls) {
  test(`${name}: a hand-written userData cookie is not a login`, async () => {
    await expectRefused(await call(forged()), 401);
  });
}

test('a token signed with another key is not a login', async () => {
  const [header, payload] = (await encrypt({ userId: String(owner._id), role: 'user' })).split('.');
  await expectRefused(await orders(request('/api/orders', { cookie: `token=${header}.${payload}.AAAA` })), 401);
});
test('GET cart: a hand-written userData cookie gets the empty guest cart', async () => {
  const Cart = (await import('@/app/models/Cart')).default as any;
  await Cart.deleteMany({});
  await Cart.create({ user: owner._id, items: [{ product: order._id, name: 'Perfume', price: 500, quantity: 1, image: 'x' }], subtotal: 500 });
  const data = await (await cart.GET(request('/api/cart', { cookie: forged() }))).json();
  assert.deepEqual(data.cart.items, []);
});
test('a genuine signed login sees their own orders', async () => {
  const data = await (await orders(request('/api/orders', { cookie: await signedIn(owner) }))).json();
  assert.equal(data.orders.length, 1);
});
test("a genuine signed login cannot see someone else's order", async () => {
  await expectRefused(await orderById(request('/api/orders/ORD-123456', { cookie: await signedIn(stranger) }), routeParams('ORD-123456')), 404);
});
