import crypto from 'crypto';
import axios from 'axios';
import nodemailer from 'nodemailer';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';

// Everything here runs against a throwaway in-memory database. Razorpay, email
// and SMS are replaced with local stand-ins, so no test touches a real service.
export const RAZORPAY_SECRET = 'test_razorpay_secret';

export const razorpayCalls: any[] = [];
export const sentEmails: any[] = [];

let server: MongoMemoryServer;

export async function startTestEnvironment() {
  server = await MongoMemoryServer.create();
  process.env.MONGODB_URI = server.getUri('ecommerce-test');
  process.env.JWT_SECRET = 'test-only-jwt-secret';
  process.env.RAZORPAY_KEY_ID = 'rzp_test_key';
  process.env.RAZORPAY_KEY_SECRET = RAZORPAY_SECRET;
  delete process.env.TWO_FACTOR_API_KEY;
  delete process.env.TWOFACTOR_API_KEY;

  (axios as any).create = () => ({
    post: async (_url: string, data: any) => {
      razorpayCalls.push(data);
      return {
        data: {
          id: `order_test${razorpayCalls.length}`,
          amount: data.amount,
          currency: data.currency,
          receipt: data.receipt
        }
      };
    }
  });
  (nodemailer as any).createTransport = () => ({
    sendMail: async (mail: any) => {
      sentEmails.push(mail);
      return { messageId: 'test' };
    },
    verify: async () => true
  });
}

export async function stopTestEnvironment() {
  await mongoose.disconnect();
  await server.stop();
}

export function request(path: string, options: { method?: string; body?: any; cookie?: string; headers?: Record<string, string> } = {}) {
  const { method = 'GET', body, cookie, headers = {} } = options;
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
}

export const routeParams = (id: string) => ({ params: Promise.resolve({ id }) });

// What Razorpay sends back after a genuine payment.
export function razorpayPayment(razorpayOrderId: string, paymentId = 'pay_test1') {
  return {
    razorpay_order_id: razorpayOrderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: crypto
      .createHmac('sha256', RAZORPAY_SECRET)
      .update(`${razorpayOrderId}|${paymentId}`)
      .digest('hex')
  };
}
