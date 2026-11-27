import { NextResponse } from 'next/server';
import { timezone } from '@/lib/utils/timezone';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const t = timezone.getTimeToClose();
    return NextResponse.json({
      timeToClose: { hours: t.hours, minutes: t.minutes, seconds: t.seconds },
      shouldForceClose: timezone.shouldTriggerForceClose(),
      isMarketOpen: timezone.isMarketOpen(),
      phase: t.phase,
      displayHK: t.displayHK,
      marketDateET: t.marketDateET,
      minutesSinceOpen: timezone.minutesSinceOpen(),
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}