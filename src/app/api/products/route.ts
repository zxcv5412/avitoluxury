import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import mongoose from 'mongoose';
import Product from '../../models/Product';
import Subscriber from '../../models/Subscriber';
import connectMongoDB from '@/app/lib/mongodb';
import { sendProductNotificationEmail } from '@/app/lib/email-utils';
import { requireAdmin } from '@/app/lib/require-admin';

// GET all products with optional filtering
export async function GET(request: NextRequest) {
  try {
    await connectMongoDB();
    
    // Parse query parameters
    const url = new URL(request.url);
    const category = url.searchParams.get('category');
    const productType = url.searchParams.get('productType');
    const tag = url.searchParams.get('tag');
    const gender = url.searchParams.get('gender');
    
    // Build filter object
    const filter: any = {};
    
    if (category) {
      // Handle category mapping
      if (category === 'aesthetic-attars') {
        filter.productType = 'Aesthetic Attars';
      } else if (category === 'perfumes') {
        filter.productType = 'Perfumes';
      } else if (category === 'air-fresheners') {
        filter.productType = 'Air Fresheners';
      } else if (category === 'waxfume') {
        filter.productType = 'Waxfume (Solid)';
      } else {
        filter.category = category;
      }
    }
    
    if (productType) {
      filter.productType = productType;
    }
    
    if (gender) {
      filter.gender = gender;
    }
    
    // Handle special tag filters
    if (tag) {
      switch (tag) {
        case 'best-seller':
          filter.isBestSelling = true;
          break;
        case 'new-arrival':
          filter.isNewArrival = true;
          break;
        case 'best-buy':
          filter.isBestBuy = true;
          break;
        default:
          // For other tags, you might have a tags array field
          filter.subCategories = tag;
          break;
      }
    }
    
    // Execute query with filters - retrieve only the catalog fields to shrink response size and optimize database load time
    const products = await Product.find(filter).select(
      '_id name slug price comparePrice mainImage images videos rating featured isNewArrival isBestSelling productType category subCategories volume gender isPinned isPinnedSecond description createdAt isNewProduct'
    );
    
    console.log(`Found ${products.length} products matching filter`);
    
    return NextResponse.json({ success: true, products }, { status: 200 });
  } catch (err) {
    console.error('Error fetching products:', err);
    return NextResponse.json({ 
      success: false, 
      error: err instanceof Error ? err.message : 'Server error'
    }, { status: 500 });
  }
}

// POST a new product
export async function POST(request: Request) {
  const denied = await requireAdmin(request);
  if (denied) return denied;

  try {
    // Authentication check
    const cookieStore = await cookies();
    const adminToken = cookieStore.get('admin_token');
    const regularToken = cookieStore.get('token');
    
    if (!adminToken?.value && !regularToken?.value) {
      return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 });
    }
    
    await connectMongoDB();
    
    // Get form data
    const formData = await request.formData();
    
    // Parse product info from form data
    const productInfoJson = formData.get('productInfo') as string;
    if (!productInfoJson) {
      return NextResponse.json({ success: false, error: 'Product information is required' }, { status: 400 });
    }
    
    const productInfo = JSON.parse(productInfoJson);
    console.log('Received product info:', productInfo);
    
    // Extract media URLs from the product info
    // The media URLs should already be uploaded to Cloudinary at this point
    const images = productInfo.images || [];
    const videos = productInfo.videos || [];
    
    // Set main image or default if none provided
    const mainImage = productInfo.mainImage || (images.length > 0 ? images[0] : '/placeholder.jpg');
    
    // Generate clean unique slug
    let base = productInfo.slug || productInfo.name;
    if (/-\d{6}$/.test(base)) {
      base = base.replace(/-\d{6}$/, '');
    }
    const cleanSlug = await generateUniqueSlug(base);

    // Create product with all fields
    const productData = {
      name: productInfo.name,
      slug: cleanSlug,
      description: productInfo.description,
      price: parseFloat(productInfo.price.toString()),
      comparePrice: productInfo.comparePrice ? parseFloat(productInfo.comparePrice.toString()) : undefined,
      images: images,
      videos: videos,
      mainImage: mainImage,
      
      // New categorization fields
      productType: productInfo.productType,
      category: productInfo.category,
      subCategories: productInfo.subCategories || [],
      volume: productInfo.volume,
      gender: productInfo.gender || 'Unisex', // Default to Unisex if not provided
      bulletPoints: Array.isArray(productInfo.bulletPoints) ? productInfo.bulletPoints : [],
      
      // Marketing flags
      isBestSelling: productInfo.isBestSelling || false,
      isNewArrival: productInfo.isNewArrival || false,
      isBestBuy: productInfo.isBestBuy || false,
      isPinned: productInfo.isPinned || false,
      isPinnedSecond: productInfo.isPinnedSecond || false,
      
      // Keep existing fields
      brand: productInfo.brand || 'A V I T O   S C E N T S',
      sku: productInfo.sku,
      quantity: parseInt(productInfo.quantity.toString() || '0'),
      featured: productInfo.featured || false,
      isNewProduct: productInfo.isNewArrival || false, // For backward compatibility
      onSale: Boolean(productInfo.comparePrice && productInfo.comparePrice !== productInfo.price && productInfo.comparePrice > 0),
    };
    
    console.log('Creating new product:', productData);
    
    // If the new product is pinned, unpin all other products first
    if (productData.isPinned === true) {
      await Product.updateMany({ isPinned: true }, { isPinned: false });
    }
    if (productData.isPinnedSecond === true) {
      await Product.updateMany({ isPinnedSecond: true }, { isPinnedSecond: false });
    }
    
    // Save to database
    const product = await Product.create(productData);

    // Send notification to subscribers
    try {
      // Get all active subscribers
      const activeSubscribers = await Subscriber.find({ isActive: true });
      
      if (activeSubscribers.length > 0) {
        console.log(`Sending notifications to ${activeSubscribers.length} subscribers`);
        
        // Prepare product data for notification
        const notificationData = {
          name: product.name,
          type: product.productType,
          subCategory: product.subCategories.length > 0 ? product.subCategories[0] : product.category,
          volume: product.volume,
          image: product.mainImage,
          slug: product.slug
        };
        
        // Send emails in the background without waiting for completion
        setTimeout(async () => {
          try {
            // Send emails to all active subscribers
            const emailPromises = activeSubscribers.map(subscriber => 
              sendProductNotificationEmail(subscriber.email, notificationData)
            );
            
            // Wait for all emails to be sent
            const results = await Promise.allSettled(emailPromises);
            
            // Count successful and failed emails
            const successful = results.filter(r => r.status === 'fulfilled' && (r as PromiseFulfilledResult<boolean>).value === true).length;
            const failed = activeSubscribers.length - successful;
            
            console.log(`Notifications sent to ${successful} subscribers${failed > 0 ? `, ${failed} failed` : ''}`);
          } catch (error) {
            console.error('Error sending product notifications:', error);
          }
        }, 0);
      }
    } catch (notifyError) {
      // Log error but don't fail the product creation
      console.error('Error notifying subscribers:', notifyError);
    }
    
    return NextResponse.json({ 
      success: true, 
      message: 'Product created successfully',
      product 
    }, { status: 201 });
  } catch (err) {
    console.error('Error creating product:', err);
    return NextResponse.json({ 
      success: false, 
      error: err instanceof Error ? err.message : 'Server error'
    }, { status: 500 });
  }
}

async function generateUniqueSlug(nameOrSlug: string, excludeProductId?: string) {
  let cleaned = nameOrSlug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '');
  
  if (!cleaned) {
    cleaned = 'product';
  }

  // Check if it already has a 6-digit suffix
  const hasSuffix = /-\d{6}$/.test(cleaned);
  let baseSlug = cleaned;
  
  if (hasSuffix) {
    let slug = baseSlug;
    let counter = 1;
    while (true) {
      const query: any = { slug };
      if (excludeProductId) {
        if (mongoose.Types.ObjectId.isValid(excludeProductId)) {
          query._id = { $ne: new mongoose.Types.ObjectId(excludeProductId) };
        } else {
          query._id = { $ne: excludeProductId };
        }
      }
      
      const existingProduct = await Product.findOne(query);
      if (!existingProduct) {
        break;
      }
      
      slug = `${baseSlug}-${counter}`;
      counter++;
    }
    return slug;
  } else {
    let slug = `${baseSlug}-${Date.now().toString().slice(-6)}`;
    let counter = 1;
    while (true) {
      const query: any = { slug };
      if (excludeProductId) {
        if (mongoose.Types.ObjectId.isValid(excludeProductId)) {
          query._id = { $ne: new mongoose.Types.ObjectId(excludeProductId) };
        } else {
          query._id = { $ne: excludeProductId };
        }
      }
      
      const existingProduct = await Product.findOne(query);
      if (!existingProduct) {
        break;
      }
      
      slug = `${baseSlug}-${Date.now().toString().slice(-6)}-${counter}`;
      counter++;
    }
    return slug;
  }
}

export const dynamic = 'force-dynamic';