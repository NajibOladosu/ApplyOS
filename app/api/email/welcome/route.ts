/**
 * Welcome Email Route
 * POST /api/email/welcome
 * Sends a welcome email to newly signed up users
 */

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/shared/db/supabase/server';
import { sendEmail } from '@/shared/infrastructure/email';
import { welcomeEmailTemplate, welcomeEmailSubject } from '@/shared/infrastructure/email/templates/welcome';
import { emailConfig } from '@/shared/infrastructure/email/config';
import { rateLimitMiddleware, RATE_LIMITS } from '@/lib/middleware/rate-limit';

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();

    // Get authenticated user
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Apply rate limiting for email endpoints
    const rateLimitResponse = await rateLimitMiddleware(
      request,
      RATE_LIMITS.email,
      async () => user.id
    )
    if (rateLimitResponse) return rateLimitResponse

    // Only ever send to the signed-in user's own address; accepting a recipient
    // from the body would turn this into an open relay on our verified domain.
    const userEmail = user.email;

    if (!userEmail) {
      return NextResponse.json(
        { error: 'No email address found' },
        { status: 400 }
      );
    }

    const userName =
      user.user_metadata?.name ||
      userEmail.split('@')[0].charAt(0).toUpperCase() +
        userEmail.split('@')[0].slice(1);

    // Generate welcome email
    const htmlBody = welcomeEmailTemplate(
      {
        userId: user.id,
        userName,
        userEmail,
      },
      emailConfig.appUrl
    );

    const subject = welcomeEmailSubject();

    try {
      await sendEmail({ to: userEmail, subject, html: htmlBody, from: 'noreply' });
    } catch (err) {
      console.error('Failed to send welcome email:', err);
      return NextResponse.json(
        { error: 'Failed to send welcome email' },
        { status: 500 }
      );
    }

    // Log email sent
    console.log(`✓ Welcome email sent to ${userEmail}`);

    return NextResponse.json(
      {
        success: true,
        message: 'Welcome email sent successfully',
        email: userEmail,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error('Welcome email route error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
