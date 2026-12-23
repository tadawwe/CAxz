
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import {
  PAYOUT_CHECKLIST_COOKIE_NAME,
  recordBackendPayoutSettlement,
  serializeChecklistCookie,
  verifySettlementAgainstBackendChecklist,
} from '@/lib/payout-checklist-store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function isTransientStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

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
      console.warn('Deriv trade route error: Neural Session Expired (missing deriv_pat cookie and Authorization header)');
      return NextResponse.json({ error: 'Neural Session Expired' }, { status: 401 });
    }

    const DERIV_APP_ID = process.env.DERIV_APP_ID || '33IM5dIMuFaBupAhk042L';
    
    // Multi-pathing for Real vs Demo strikes
    const endpoint = is_virtual 
      ? 'https://api.derivws.com/trading/v1/options/contracts/bulk-purchase/demo' 
      : 'https://api.derivws.com/trading/v1/options/contracts/bulk-purchase/real';

    const barrierRequiredTypes = ['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'];
    const needsBarrier = barrierRequiredTypes.includes(contract_type);

    const normalizedAmount = Math.round((parseFloat(String(stake)) + Number.EPSILON) * 100) / 100;
    const normalizedBarrier =
      needsBarrier && barrier !== undefined && barrier !== null && String(barrier).trim() !== ''
        ? String(barrier).trim()
        : undefined;

    const body = {
      contract_parameters: {
        contract_type,
        underlying_symbol: symbol,
        currency: currency,
        amount: normalizedAmount,
        basis: 'stake',
        duration: parseInt(String(duration), 10),
        duration_unit,
        ...(normalizedBarrier !== undefined ? { barrier: normalizedBarrier } : {})
      },
      accounts: [
        {
          token: token,
          account_id: account_id
        }
      ]
    };

    const requestBodyStr = JSON.stringify(body);
    let response: Response | null = null;
    let lastFetchErr: any = null;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          signal: AbortSignal.timeout(15000),
          headers: {
            'Content-Type': 'application/json',
            'Deriv-App-ID': DERIV_APP_ID
          },
          body: requestBodyStr
        });

        if (isTransientStatus(response.status) && attempt === 0) {
          console.warn(`Deriv upstream returned transient HTTP ${response.status}; retrying once...`);
          await new Promise((resolve) => setTimeout(resolve, 400));
          continue;
        }
        break;
      } catch (fetchErr: any) {
        lastFetchErr = fetchErr;
        if (attempt === 0 && fetchErr?.name !== 'TimeoutError' && fetchErr?.name !== 'AbortError') {
          await new Promise((resolve) => setTimeout(resolve, 400));
          continue;
        }
      }
    }

    if (!response) {
      const msg = lastFetchErr?.message || 'Broker gateway unreachable';
      console.warn('Deriv trade upstream fetch failed:', msg);
      return NextResponse.json(
        { error: `Broker gateway temporarily unavailable (${msg}). Please retry.`, source: 'fetch_error' },
        { status: 502 }
      );
    }

    const rawText = await response.text().catch(() => '');
    let json: any = null;
    if (rawText && rawText.trim()) {
      try {
        json = JSON.parse(rawText);
      } catch {
        json = null;
      }
    }

    if (!response.ok) {
      const arrayErrorMsg =
        Array.isArray(json?.errors) && json.errors[0]?.message
          ? String(json.errors[0].message)
          : null;
      const errorMsg =
        arrayErrorMsg ||
        json?.error?.message ||
        json?.message ||
        (typeof json?.error === 'string' ? json.error : null) ||
        (isTransientStatus(response.status)
          ? `Broker gateway temporarily unavailable (HTTP ${response.status}). Please retry.`
          : `Handshake Error (${response.status})`);
      console.warn('Deriv trade API error:', response.status, errorMsg);
      return NextResponse.json(
        { error: errorMsg, source: 'deriv_upstream', ...(json ? { details: json } : {}) },
        { status: response.status }
      );
    }

    if (!json || typeof json !== 'object') {
      console.warn('Deriv trade audit failure: Non-JSON broker response', response.status);
      return NextResponse.json(
        { error: 'Broker gateway returned an unreadable response. Please retry.', source: 'non_json' },
        { status: 502 }
      );
    }

    const tx = json.data?.transactions?.[0];
    
    if (!tx) {
       console.warn('Deriv trade audit failure: No transaction found', json);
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
    const parsedBarrier =
      normalizedBarrier !== undefined ? parseInt(normalizedBarrier, 10) : undefined;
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
