
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import {
  PAYOUT_CHECKLIST_COOKIE_NAME,
  recordBackendPayoutSettlement,
  serializeChecklistCookie,
  verifySettlementAgainstBackendChecklist,
} from '@/lib/payout-checklist-store';

export async function POST(request: Request) {
  try {
    let payload: any;
    try {
      payload = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid trade request payload' }, { status: 400 });
    }

    const { 
      account_id, 
      is_virtual, 
      contract_type, 
      symbol, 
      stake, 
      barrier, 
      currency = 'USD',
      duration = 1, 
      duration_unit = 't' 
    } = payload || {};

    if (!account_id || !contract_type || !symbol || !(parseFloat(String(stake)) > 0)) {
      return NextResponse.json({ error: 'Missing or invalid trade parameters' }, { status: 400 });
    }

    // SECURE PAT RETRIEVAL FROM SERVER COOKIES OR BEARER FALLBACK
    const cookieStore = await cookies();
    const authHeader = request.headers.get('authorization');
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
    const token = cookieStore.get('deriv_pat')?.value || bearerToken;

    if (!token) {
      console.error('Deriv trade route error: Neural Session Expired (missing deriv_pat cookie and Authorization header)');
      return NextResponse.json({ error: 'Neural Session Expired' }, { status: 401 });
    }

    const DERIV_APP_ID = process.env.DERIV_APP_ID || '33IM5dIMuFaBupAhk042L';
    
    // Multi-pathing for Real vs Demo strikes
    const endpoint = is_virtual 
      ? 'https://api.derivws.com/trading/v1/options/contracts/bulk-purchase/demo' 
      : 'https://api.derivws.com/trading/v1/options/contracts/bulk-purchase/real';

    const barrierRequiredTypes = ['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'];
    const needsBarrier = barrierRequiredTypes.includes(contract_type);

    const body = {
      contract_parameters: {
        contract_type,
        underlying_symbol: symbol,
        currency: currency,
        amount: parseFloat(String(stake)),
        basis: 'stake',
        duration: parseInt(String(duration)),
        duration_unit,
        ...(needsBarrier && barrier !== undefined && { barrier: String(barrier) })
      },
      accounts: [
        {
          token: token,
          account_id: account_id
        }
      ]
    };

    const response = await fetch(endpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(15000),
      headers: {
        'Content-Type': 'application/json',
        'Deriv-App-ID': DERIV_APP_ID
      },
      body: JSON.stringify(body)
    });

    const json = await response.json().catch(() => ({ error: { message: response.statusText || 'Invalid broker response' } }));

    if (!response.ok) {
      const errorMsg = json.error?.message || json.message || json.error || `Handshake Error (${response.status})`;
      console.error('Deriv trade API error:', response.status, errorMsg, json);
      return NextResponse.json({ error: errorMsg, details: json }, { status: response.status });
    }

    const tx = json.data?.transactions?.[0];
    
    if (!tx) {
       console.error('Deriv trade audit failure: No transaction found', json);
       return NextResponse.json({ error: 'Broker Audit Failure: No transaction found', details: json }, { status: 502 });
    }

    if (tx.error) {
      console.error('Deriv trade transaction error:', tx.error);
      return NextResponse.json({ 
        error: tx.error.message || 'Trade Authorization Denied',
        code: tx.error.code,
        details: tx 
      }, { status: 400 });
    }

    const buyPriceNum = Number(tx.buy_price) > 0 ? Number(tx.buy_price) : parseFloat(String(stake));
    const txPayoutNum = Number(tx.payout);
    const parsedBarrier = needsBarrier && barrier !== undefined && barrier !== '' ? parseInt(String(barrier), 10) : undefined;
    const rawChecklistCookie = cookieStore.get(PAYOUT_CHECKLIST_COOKIE_NAME)?.value;

    let verifiedRatio: number | null = null;
    let updatedCookieValue: string | null = null;

    if (Number.isFinite(txPayoutNum) && txPayoutNum > buyPriceNum) {
      const recorded = await recordBackendPayoutSettlement(
        {
          symbol,
          contractType: contract_type,
          barrier: parsedBarrier,
          stake: buyPriceNum,
          totalPayout: txPayoutNum,
          contractId: tx.contract_id,
          source: 'deriv_contract',
        },
        rawChecklistCookie
      );
      verifiedRatio = recorded.entry?.payoutRatio ?? null;
      updatedCookieValue = serializeChecklistCookie(recorded.checklist);
    } else {
      const checked = await verifySettlementAgainstBackendChecklist(
        {
          symbol,
          contractType: contract_type,
          barrier: parsedBarrier,
          stake: buyPriceNum,
        },
        rawChecklistCookie
      );
      verifiedRatio = checked.verifiedRatio;
    }

    const expectedNetProfit =
      verifiedRatio !== null ? Math.round((buyPriceNum * verifiedRatio + Number.EPSILON) * 100) / 100 : null;

    const res = NextResponse.json({
      ok: true,
      data: {
        contract_id: tx.contract_id,
        transaction_id: tx.transaction_id,
        buy_price: tx.buy_price,
        ...(Number.isFinite(txPayoutNum) && txPayoutNum > 0 ? { payout: txPayoutNum } : {}),
        ...(tx.purchase_time !== undefined ? { purchase_time: tx.purchase_time } : {}),
        ...(tx.date_start !== undefined ? { date_start: tx.date_start } : {}),
        ...(tx.start_time !== undefined ? { start_time: tx.start_time } : {}),
        ...(verifiedRatio !== null ? { checklist_payout_ratio: verifiedRatio } : {}),
        ...(expectedNetProfit !== null ? { expected_net_profit: expectedNetProfit } : {}),
      }
    });

    if (updatedCookieValue) {
      const isHttps =
        request.headers.get('x-forwarded-proto') === 'https' ||
        request.url.startsWith('https://') ||
        (request.headers.get('origin') || '').startsWith('https://') ||
        (request.headers.get('referer') || '').startsWith('https://');
      res.cookies.set(PAYOUT_CHECKLIST_COOKIE_NAME, updatedCookieValue, {
        httpOnly: true,
        secure: isHttps,
        sameSite: isHttps ? 'none' : 'lax',
        path: '/',
        maxAge: 60 * 60 * 24 * 7,
      });
    }

    return res;
  } catch (error: any) {
    console.error('Deriv trade route error:', error);
    return NextResponse.json({ error: error.message || 'Neural Link Timeout' }, { status: 500 });
  }
}
