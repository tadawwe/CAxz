import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import {
  PAYOUT_CHECKLIST_COOKIE_NAME,
  loadBackendPayoutChecklist,
  recordBackendPayoutSettlement,
  serializeChecklistCookie,
  verifySettlementAgainstBackendChecklist,
} from '@/lib/payout-checklist-store';
import type { PayoutChecklistSource } from '@/lib/deriv-types';

function isHttpsRequest(request: Request): boolean {
  return (
    request.headers.get('x-forwarded-proto') === 'https' ||
    request.url.startsWith('https://') ||
    (request.headers.get('origin') || '').startsWith('https://') ||
    (request.headers.get('referer') || '').startsWith('https://')
  );
}

async function getAuthorizedToken(request: Request): Promise<string | undefined> {
  const cookieStore = await cookies();
  const authHeader = request.headers.get('authorization');
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
  return cookieStore.get('deriv_pat')?.value || bearerToken;
}

export async function GET(request: Request) {
  try {
    const token = await getAuthorizedToken(request);
    if (!token) {
      return NextResponse.json({ error: 'Neural Session Expired' }, { status: 401 });
    }

    const cookieStore = await cookies();
    const rawCookie = cookieStore.get(PAYOUT_CHECKLIST_COOKIE_NAME)?.value;
    const checklist = await loadBackendPayoutChecklist(rawCookie);

    return NextResponse.json({ ok: true, checklist });
  } catch (error: any) {
    console.error('Deriv payout checklist GET error:', error);
    return NextResponse.json({ error: error.message || 'Checklist read failed' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const token = await getAuthorizedToken(request);
    if (!token) {
      return NextResponse.json({ error: 'Neural Session Expired' }, { status: 401 });
    }

    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid checklist payload' }, { status: 400 });
    }

    const cookieStore = await cookies();
    const rawCookie = cookieStore.get(PAYOUT_CHECKLIST_COOKIE_NAME)?.value;
    const action = String(body?.action || 'record');

    if (action === 'verify') {
      const result = await verifySettlementAgainstBackendChecklist(
        {
          symbol: String(body.symbol || 'R_10'),
          contractType: String(body.contract_type || body.contractType || ''),
          barrier: body.barrier !== undefined ? Number(body.barrier) : undefined,
          stake: Number(body.stake || 0),
          appProfit: body.app_profit !== undefined ? Number(body.app_profit) : undefined,
        },
        rawCookie
      );
      return NextResponse.json({ ok: true, ...result });
    }

    if (action === 'batch_sync' && Array.isArray(body.items)) {
      let currentCookie = rawCookie;
      let latestChecklist = await loadBackendPayoutChecklist(currentCookie);

      for (const item of body.items) {
        if (!item || !item.symbol || !(item.contract_type || item.contractType) || !(Number(item.stake) > 0)) {
          continue;
        }
        const res = await recordBackendPayoutSettlement(
          {
            symbol: String(item.symbol),
            contractType: String(item.contract_type || item.contractType),
            barrier: item.barrier !== undefined ? Number(item.barrier) : undefined,
            stake: Number(item.stake),
            profit: item.profit !== undefined ? Number(item.profit) : undefined,
            totalPayout: item.total_payout !== undefined ? Number(item.total_payout) : undefined,
            appProfit: item.app_profit !== undefined ? Number(item.app_profit) : undefined,
            contractId: item.contract_id,
            source: (item.source as PayoutChecklistSource) || 'deriv_settlement',
            won: typeof item.won === 'boolean' ? item.won : undefined,
          },
          currentCookie
        );
        latestChecklist = res.checklist;
        currentCookie = serializeChecklistCookie(latestChecklist);
      }

      const response = NextResponse.json({ ok: true, checklist: latestChecklist });
      const isHttps = isHttpsRequest(request);
      response.cookies.set(PAYOUT_CHECKLIST_COOKIE_NAME, serializeChecklistCookie(latestChecklist), {
        httpOnly: true,
        secure: isHttps,
        sameSite: isHttps ? 'none' : 'lax',
        path: '/',
        maxAge: 60 * 60 * 24 * 7,
      });
      return response;
    }

    const result = await recordBackendPayoutSettlement(
      {
        symbol: String(body.symbol || 'R_10'),
        contractType: String(body.contract_type || body.contractType || ''),
        barrier: body.barrier !== undefined ? Number(body.barrier) : undefined,
        stake: Number(body.stake || 0),
        profit: body.profit !== undefined ? Number(body.profit) : undefined,
        totalPayout: body.total_payout !== undefined ? Number(body.total_payout) : undefined,
        appProfit: body.app_profit !== undefined ? Number(body.app_profit) : undefined,
        contractId: body.contract_id,
        source: (body.source as PayoutChecklistSource) || 'deriv_settlement',
        won: typeof body.won === 'boolean' ? body.won : undefined,
      },
      rawCookie
    );

    const response = NextResponse.json({ ok: true, ...result });
    const isHttps = isHttpsRequest(request);
    response.cookies.set(PAYOUT_CHECKLIST_COOKIE_NAME, serializeChecklistCookie(result.checklist), {
      httpOnly: true,
      secure: isHttps,
      sameSite: isHttps ? 'none' : 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 7,
    });
    return response;
  } catch (error: any) {
    console.error('Deriv payout checklist POST error:', error);
    return NextResponse.json({ error: error.message || 'Checklist update failed' }, { status: 500 });
  }
}
