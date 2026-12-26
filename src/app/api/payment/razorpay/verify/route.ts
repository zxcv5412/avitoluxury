import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { connectToDatabase } from '@/app/lib/db-connect';
import Order from '@/app/models/Order';
import Product from '@/app/models/Product';
import { checkRazorpayPayment } from '@/app/lib/razorpay-verify';
import { sendOrderNotifications } from '@/app/lib/order-notifications';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      orderId,
      razorpay_payment_id,
      razorpay_order_id,
      razorpay_signature
    } = body;
    
    // Validate input
    if (!orderId || !razorpay_payment_id || !razorpay_order_id || !razorpay_signature) {
      return NextResponse.json(
        { success: false, error: 'Missing payment verification parameters' },
        { status: 400 }
      );
    }
    
    // Connect to database
    await connectToDatabase();
    
    // Find order safely by _id, trackingId, or orderId
    const isObjectId = mongoose.Types.ObjectId.isValid(orderId);
    const order = await Order.findOne({
      $or: [
        ...(isObjectId ? [{ _id: new mongoose.Types.ObjectId(orderId) }] : []),
        { trackingId: orderId },
        { orderId }
      ]
    }).populate('user').populate({
      path: 'items.product',
      model: Product
    });
    
    if (!order) {
      return NextResponse.json(
        { success: false, error: 'Order not found' },
        { status: 404 }
      );
    }
    
    // Check the payment is genuine and was made for this order
    const key_secret = process.env.RAZORPAY_KEY_SECRET;
    
    if (!key_secret) {
      return NextResponse.json(
        { success: false, error: 'Payment gateway not configured' },
        { status: 500 }
      );
    }
    
    const paymentError = checkRazorpayPayment(
      order.paymentResult?.razorpayOrderId,
      { razorpay_order_id, razorpay_payment_id, razorpay_signature },
      key_secret
    );

    if (paymentError) {
      return NextResponse.json(
        { success: false, error: paymentError },
        { status: 400 }
      );
    }
    
    // Already confirmed (page refreshed or request repeated): don't email and SMS again
    if (order.isPaid) {
      return NextResponse.json({
        success: true,
        trackingId: order.trackingId,
        totalAmount: order.totalPrice
      });
    }
    
    // Update order
    order.isPaid = true;
    order.paidAt = new Date();
    order.status = 'Processing';
    order.paymentResult = {
      id: razorpay_payment_id,
      status: 'completed',
      update_time: new Date().toISOString(),
      razorpayOrderId: razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature
    };
    
    await order.save();
    
    await sendOrderNotifications(order, { email: order.user?.email || '', paymentId: razorpay_payment_id });
    
    return NextResponse.json({
      success: true,
      trackingId: order.trackingId,
      totalAmount: order.totalPrice
    });
    
  } catch (error) {
    console.error('Error verifying Razorpay payment:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to verify payment' },
      { status: 500 }
    );
  }
} 