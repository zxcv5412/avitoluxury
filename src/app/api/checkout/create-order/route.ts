import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { connectToDatabase } from '@/app/lib/db-connect';
import { v4 as uuidv4 } from 'uuid';
import User from '@/app/models/User';
import Order from '@/app/models/Order';
import Product from '@/app/models/Product';
import { sendOrderNotifications } from '@/app/lib/order-notifications';

// Anyone can place a COD order without paying, so cap the texts one number can get
const MAX_COD_SMS_PER_DAY = 3;

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { userData, cartItems, totalAmount } = body;
    
    // Validate input
    if (!userData || !Array.isArray(cartItems) || cartItems.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Invalid order data' },
        { status: 400 }
      );
    }
    
    // Connect to database
    await connectToDatabase();
    
    // Check if user exists or create new user
    let user = await User.findOne({ email: userData.email });
    
    if (!user) {
      // Create new user (using provided password or generating secure random guest account)
      const userPassword = userData.password && userData.password.length >= 6 
        ? userData.password 
        : `guest_${uuidv4()}_${Date.now()}`;

      user = new User({
        name: userData.fullName || 'Customer',
        email: userData.email,
        password: userPassword,
        phone: userData.phone,
        role: 'user',
        addresses: [{
          addressId: uuidv4(),
          fullName: userData.fullName,
          addressLine1: userData.houseNo,
          addressLine2: userData.address,
          landmark: userData.landmark || '',
          city: userData.city,
          state: userData.state,
          pincode: userData.pincode,
          phone: userData.phone,
          country: 'India',
          isDefault: true
        }]
      });
      
      await user.save();
    }
    
    // Generate tracking ID
    const trackingId = `ORD-${Math.floor(100000 + Math.random() * 900000)}`;
    
    // All prices are worked out here from the database. Prices, subtotals and
    // totals sent by the browser are ignored, so they cannot be tampered with.
    // Selling price rule matches the storefront: comparePrice is the sale price
    // when it is set and lower than price; otherwise price is charged.
    const getSellingPrice = (dbProduct: any): number => {
      const p = Number(dbProduct?.price) || 0;
      const cp = Number(dbProduct?.comparePrice) || 0;
      return cp > 0 && cp < p ? cp : p;
    };

    // Custom 2ml 3-pack: sum of each fragrance's selling price (₹49 if missing), 15% off,
    // matching CustomComboFloatingBar.
    const COMBO_SLOTS = 3;
    const COMBO_FALLBACK_ITEM_PRICE = 49;
    const COMBO_DISCOUNT = 0.15;

    const findProduct = async (id: any, name?: string) => {
      if (id && mongoose.Types.ObjectId.isValid(String(id))) {
        const byId = await Product.findById(String(id)) as any;
        if (byId) return byId;
      }
      return name ? await Product.findOne({ name }) as any : null;
    };

    const productFields = (product: any) => ({
      sku: product?.sku || '',
      productType: product?.productType || '',
      category: product?.category || '',
      subCategory: Array.isArray(product?.subCategories) && product?.subCategories.length > 0
        ? product.subCategories[0]
        : '',
      volume: product?.volume || '',
      gender: product?.gender || ''
    });

    const orderItems: any[] = [];
    for (const item of cartItems) {
      const quantity = Math.floor(Number(item.quantity));
      if (!Number.isFinite(quantity) || quantity < 1 || quantity > 99) {
        return NextResponse.json(
          { success: false, error: `Invalid quantity for ${item.name || 'an item'}` },
          { status: 400 }
        );
      }

      if (item.isBundle) {
        const bundleItems = Array.isArray(item.bundleItems) ? item.bundleItems : [];
        if (bundleItems.length !== COMBO_SLOTS) {
          return NextResponse.json(
            { success: false, error: 'A combo must contain exactly 3 fragrances' },
            { status: 400 }
          );
        }
        let base = 0;
        for (const b of bundleItems) {
          const bp = await findProduct(b?.id, b?.name);
          if (!bp) {
            return NextResponse.json(
              { success: false, error: `${b?.name || 'A combo fragrance'} is no longer available. Please rebuild your combo.` },
              { status: 400 }
            );
          }
          base += getSellingPrice(bp) || COMBO_FALLBACK_ITEM_PRICE;
        }
        const comboPrice = base - Math.round(base * COMBO_DISCOUNT);
        orderItems.push({
          product: null,
          name: item.name,
          price: comboPrice,
          quantity,
          image: item.image,
          sku: 'COMBO-2ML',
          productType: 'Discovery Set',
          category: 'Combos',
          subCategory: '2ml Combos',
          volume: '2ml',
          gender: 'Unisex',
          isBundle: true,
          bundleItems
        });
        continue;
      }

      const product = await findProduct(item._id, item.name);
      if (!product) {
        return NextResponse.json(
          { success: false, error: `${item.name || 'An item in your cart'} is no longer available. Please remove it and try again.` },
          { status: 400 }
        );
      }
      orderItems.push({
        product: product._id,
        name: product.name || item.name,
        price: getSellingPrice(product),
        quantity,
        image: item.image,
        ...productFields(product)
      });
    }

    const serverSubtotal = orderItems.reduce((sum, i) => sum + i.price * i.quantity, 0);
    const finalShippingPrice = serverSubtotal >= 500 ? 0 : 70;
    const codFee = body.paymentMethod === 'COD' ? 50 : 0;
    const finalTotalPrice = serverSubtotal + finalShippingPrice + codFee;

    if (Number(totalAmount) !== finalTotalPrice) {
      console.warn('Checkout API: client total differs from server total', {
        clientTotal: totalAmount,
        serverTotal: finalTotalPrice
      });
    }

    // Create order
    const order = new Order({
      trackingId,
      user: user._id,
      items: orderItems,
      shippingAddress: {
        fullName: userData.fullName,
        address: `${userData.houseNo}, ${userData.address}, ${userData.landmark}`,
        city: userData.city,
        postalCode: userData.pincode,
        state: userData.state,
        country: 'India',
        phone: userData.phone
      },
      alternatePhone: userData.alternatePhone,
      paymentMethod: body.paymentMethod || 'Razorpay',
      itemsPrice: serverSubtotal,
      shippingPrice: finalShippingPrice,
      totalPrice: finalTotalPrice,
      isPaid: false,
      isDelivered: false,
      status: 'Pending'
    });
    
    await order.save();
    
    // Prepaid orders are confirmed once the payment is verified. COD has no
    // payment step, so it is confirmed here.
    if (order.paymentMethod === 'COD') {
      const codOrdersToday = await Order.countDocuments({
        'shippingAddress.phone': order.shippingAddress.phone,
        paymentMethod: 'COD',
        createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }
      }).catch(() => 0); // the order is saved, so a failed count must not fail it
      await sendOrderNotifications(order, {
        email: user.email,
        paymentId: 'Cash on Delivery',
        sendSms: codOrdersToday <= MAX_COD_SMS_PER_DAY
      });
    }
    
    return NextResponse.json({
      success: true,
      orderId: order._id.toString(),
      trackingId,
      totalPrice: finalTotalPrice
    });
    
  } catch (error) {
    console.error('Error creating order:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to create order' },
      { status: 500 }
    );
  }
} 