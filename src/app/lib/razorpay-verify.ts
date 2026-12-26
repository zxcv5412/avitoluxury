import crypto from 'crypto';

interface RazorpayPayment {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

/**
 * Checks that a Razorpay payment is genuine AND was made for this order.
 *
 * The signature only proves that Razorpay took some payment. Comparing the
 * Razorpay order ID with the one saved when this order's payment was started
 * stops a cheap order's payment from being used to mark another order paid.
 *
 * Returns an error message, or null when the payment is good.
 */
export function checkRazorpayPayment(
  savedRazorpayOrderId: string | null | undefined,
  payment: RazorpayPayment,
  keySecret: string
): string | null {
  if (!savedRazorpayOrderId || savedRazorpayOrderId !== payment.razorpay_order_id) {
    return 'This payment does not belong to this order';
  }

  const expected = Buffer.from(
    crypto
      .createHmac('sha256', keySecret)
      .update(`${payment.razorpay_order_id}|${payment.razorpay_payment_id}`)
      .digest('hex')
  );
  const received = Buffer.from(String(payment.razorpay_signature));

  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    return 'Invalid payment signature';
  }
  return null;
}
