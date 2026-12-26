import { sendOrderConfirmationEmail } from '@/app/lib/email-utils';
import { sendOrderConfirmationSMS } from '@/app/lib/sms-utils';

// Don't keep the customer waiting at checkout if the SMS or mail server hangs
const MAX_WAIT_MS = 10_000;

/**
 * Tells everyone about a confirmed order: an SMS with the order ID to the
 * customer, and an email with the full details to the shop.
 *
 * Used for paid Razorpay orders and for COD orders. Never throws, because a
 * failed message must not fail an order that is already saved.
 *
 * `order.items.product` may be populated; if it isn't, the item's own fields
 * are used.
 */
export async function sendOrderNotifications(
  order: any,
  { email, paymentId, sendSms = true }: { email: string; paymentId: string; sendSms?: boolean }
): Promise<void> {
  const { shippingAddress } = order;

  const emailData = {
    user: {
      fullName: shippingAddress.fullName,
      email,
      phone: shippingAddress.phone,
      alternatePhone: order.alternatePhone || '',
      address: {
        line1: shippingAddress.address,
        line2: '',
        city: shippingAddress.city,
        state: shippingAddress.state,
        zip: shippingAddress.postalCode,
        country: shippingAddress.country
      }
    },
    order: {
      items: order.items.map((item: any) => ({
        name: item.name,
        category: item.product?.category || item.category || 'N/A',
        subCategory: item.product?.subCategories?.[0] || item.subCategory || 'N/A',
        volume: item.product?.volume || item.volume || 'N/A',
        image: item.product?.mainImage || item.image || '/placeholder-product.jpg',
        quantity: item.quantity,
        price: item.price,
        total: item.price * item.quantity
      }))
    },
    payment: {
      id: paymentId,
      amount: order.totalPrice,
      method: order.paymentMethod,
      date: new Date().toLocaleString('en-IN', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Asia/Kolkata'
      })
    }
  };

  const sending = Promise.allSettled([
    sendOrderConfirmationEmail(emailData),
    ...(sendSms
      ? [sendOrderConfirmationSMS({
          phone: shippingAddress.phone,
          trackingId: order.trackingId,
          transactionId: paymentId,
          totalAmount: order.totalPrice
        })]
      : [])
  ]);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), MAX_WAIT_MS); });
  const results = await Promise.race([sending, timeout]);
  clearTimeout(timer);

  if (!results) {
    console.error('Order notifications are taking too long, continuing without them');
    return;
  }

  for (const result of results) {
    if (result.status === 'rejected') {
      console.error('Failed to send an order notification:', result.reason instanceof Error ? result.reason.message : 'unknown error');
    }
  }
}
