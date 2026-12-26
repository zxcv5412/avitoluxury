import { NextResponse } from 'next/server';
import connectMongoDB from '@/app/lib/mongodb';
import mongoose from 'mongoose';
import { getCustomerId } from '@/app/lib/customer-auth';

// Analytics schema if not already defined elsewhere
let Analytics: mongoose.Model<any>;

if (mongoose.models.Analytics) {
  Analytics = mongoose.models.Analytics;
} else {
  const AnalyticsSchema = new mongoose.Schema(
    {
      userId: { type: String },
      sessionId: { type: String, required: true },
      eventType: { type: String, required: true },
      eventData: { type: mongoose.Schema.Types.Mixed, required: true },
      timestamp: { type: Date, default: Date.now },
      url: { type: String },
    },
    { timestamps: true }
  );

  Analytics = mongoose.model('Analytics', AnalyticsSchema);
}

// POST endpoint to track analytics events
export async function POST(request: Request) {
  try {
    const userId = await getCustomerId(request);
    
    // Parse event data
    const eventData = await request.json();
    
    // Override userId if user is logged in
    if (userId) {
      eventData.userId = userId;
    }
    
    // Connect to MongoDB
    await connectMongoDB();
    
    // Create analytics record
    const analytics = new Analytics({
      userId: eventData.userId || null,
      sessionId: eventData.sessionId,
      eventType: eventData.type,
      eventData,
      timestamp: new Date(eventData.timestamp),
      url: eventData.url || null,
    });
    
    // Save analytics record
    await analytics.save();
    
    // Return success response
    return NextResponse.json({
      success: true,
      message: 'Analytics event tracked successfully'
    });
  } catch (error) {
    console.error('Error tracking analytics event:', error);
    return NextResponse.json({ 
      success: false, 
      error: 'Server error' 
    }, { status: 500 });
  }
} 