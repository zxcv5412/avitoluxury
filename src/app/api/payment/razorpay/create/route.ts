import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { connectToDatabase } from '@/app/lib/db-connect';
import Order from '@/app/models/Order';
import Razorpay from 'razorpay';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { orderId } = body;
    
    if (!orderId) {
      return NextResponse.json(
        { success: false, error: 'Order ID is required' },
        { status: 400 }
      );
    }
    
    // Connect to database
    await connectToDatabase();
    
    // Only the long database ID is accepted. Tracking IDs are short enough to guess.
    const order = mongoose.Types.ObjectId.isValid(orderId)
      ? await Order.findById(orderId)
      : null;
    
    if (!order) {
      return NextResponse.json(
        { success: false, error: 'Order not found' },
        { status: 404 }
      );
    }
    
    if (order.isPaid) {
      return NextResponse.json(
        { success: false, error: 'This order is already paid' },
        { status: 400 }
      );
    }
    
    // Get Razorpay credentials
    const key_id = process.env.RAZORPAY_KEY_ID;
    const key_secret = process.env.RAZORPAY_KEY_SECRET;
    
    if (!key_id || !key_secret) {
      return NextResponse.json(
        { success: false, error: 'Payment gateway not configured' },
        { status: 500 }
      );
    }
    
    // Initialize Razorpay
    const razorpay = new Razorpay({
      key_id,
      key_secret,
    });
    
    // Calculate amount in paise (Razorpay expects amount in smallest currency unit)
    const amountInPaise = Math.round(order.totalPrice * 100);
    
    // Each order keeps one Razorpay order for life. If a customer retries, or has
    // two tabs open, whichever payment goes through still belongs to this order.
    let razorpayOrderId = order.paymentResult?.razorpayOrderId;
    
    if (!razorpayOrderId) {
      const razorpayOrder = await razorpay.orders.create({
        amount: amountInPaise,
        currency: 'INR',
        receipt: order._id.toString(),
        notes: {
          orderId: order._id.toString(),
          trackingId: order.trackingId
        }
      });
      
      // Save it only if a simultaneous request has not saved one first
      await Order.updateOne(
        { _id: order._id, 'paymentResult.razorpayOrderId': null },
        { $set: { 'paymentResult.razorpayOrderId': razorpayOrder.id } }
      );
      const saved = await Order.findById(order._id);
      razorpayOrderId = saved?.paymentResult?.razorpayOrderId;
    }
    
    // Customer details are left out: the checkout page already has them
    return NextResponse.json({
      success: true,
      key_id,
      amount: amountInPaise,
      currency: 'INR',
      razorpayOrderId,
      orderId: order._id.toString()
    });
    
  } catch (error) {
    console.error('Error initializing Razorpay payment:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to initialize payment' },
      { status: 500 }
    );
  }
} 