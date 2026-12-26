import { NextResponse } from 'next/server';
import mongoose from 'mongoose';
import Order from '@/app/models/Order';
import connectMongoDB from '@/app/lib/mongodb';
import { isAdminRequest } from '@/app/lib/require-admin';
import { getCustomerId } from '@/app/lib/customer-auth';
import { phoneMatches } from '@/app/lib/order-access';

// Function to generate invoice for delivered orders
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    console.log('Invoice API: Generating invoice for order ID:', id);
    
    // Three ways in: a signed-in admin, the phone number used for the order
    // (for customers opening the SMS link), or the signed-in customer who owns it.
    const isAdmin = await isAdminRequest(request);
    const phone = new URL(request.url).searchParams.get('phone');
    const userId = await getCustomerId(request);
    
    if (!isAdmin && !phone && !userId) {
      return NextResponse.json({ 
        success: false, 
        error: 'Enter the phone number used for this order' 
      }, { status: 401 });
    }
    
    await connectMongoDB();
    
    const isObjectId = mongoose.Types.ObjectId.isValid(id);
    const query = {
      ...(!isAdmin && !phone ? { user: userId } : {}),
      $or: [
        { trackingId: id },
        { orderId: id },
        ...(isObjectId ? [{ _id: new mongoose.Types.ObjectId(id) }] : [])
      ]
    };
    
    // Find the order
    const order = await Order.findOne(query).populate('user', 'name email');
    
    // Same answer for "no such order" and "wrong phone", so neither can be guessed
    if (!order || (!isAdmin && phone && !phoneMatches(phone, order.shippingAddress?.phone, order.alternatePhone))) {
      console.error('Invoice API: Order not found with ID:', id);
      return NextResponse.json({ 
        success: false, 
        error: 'Order not found' 
      }, { status: 404 });
    }
    
    // Check if order is delivered - only generate invoice for delivered orders
    if (order.status !== 'Delivered' && !isAdmin && !phone) {
      console.error('Invoice API: Order is not delivered yet, current status:', order.status);
      return NextResponse.json({ 
        success: false, 
        error: `Invoice is only available for delivered orders. Current status: ${order.status}` 
      }, { status: 400 });
    }
    
    // Get order items and calculate totals if needed
    const orderItems = order.items || [];
    let subtotal = order.itemsPrice || 0;
    
    if (subtotal === 0 && orderItems.length > 0) {
      subtotal = orderItems.reduce((sum: number, item: any) => sum + (item.price * item.quantity), 0);
    }
    
    const shippingPrice = order.shippingPrice || 0;
    const taxPrice = order.taxPrice || 0;
    const discountPrice = order.discountPrice || 0;
    const totalPrice = order.totalPrice || (subtotal + shippingPrice + taxPrice - discountPrice);
    
    // Create invoice data
    const invoice = {
      orderId: order.trackingId || order._id.toString(),
      invoiceNumber: `INV-${order._id.toString().slice(-8)}`,
      date: order.createdAt,
      deliveryDate: order.deliveredAt || new Date(),
      customer: {
        name: order.shippingAddress?.fullName || (order.user?.name || 'Customer'),
        email: order.user?.email || 'Not provided',
        phone: order.shippingAddress?.phone || 'Not provided',
        address: {
          line1: order.shippingAddress?.address || 'Not provided',
          city: order.shippingAddress?.city || 'Not provided',
          state: order.shippingAddress?.state || '',
          postalCode: order.shippingAddress?.postalCode || 'Not provided',
          country: order.shippingAddress?.country || 'India'
        }
      },
      items: orderItems.map((item: any) => ({
        name: item.name,
        quantity: item.quantity || 1,
        price: item.price || 0,
        total: (item.price || 0) * (item.quantity || 1)
      })),
      subtotal,
      shipping: shippingPrice,
      tax: taxPrice,
      discount: discountPrice,
      total: totalPrice,
      paymentMethod: order.paymentMethod
    };
    
    return NextResponse.json({ 
      success: true, 
      invoice
    });
  } catch (error) {
    console.error('Invoice API: Error generating invoice:', error);
    return NextResponse.json({ 
      success: false, 
      error: 'Failed to generate invoice' 
    }, { status: 500 });
  }
}
