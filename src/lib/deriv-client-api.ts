export const IS_STATIC_HOST = process.env.NEXT_PUBLIC_STATIC_EXPORT === 'true';

export const DERIV_APP_ID =
  process.env.NEXT_PUBLIC_DERIV_APP_ID || '33IM5dIMuFaBupAhk042L';

export const APP_BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || '';

export interface DirectDerivAccount {
  account_id: string;
  account_type: string;
  currency: string;
  balance: number;
  is_virtual: boolean;
  displayName: string;
}

export async function directDerivLogin(token: string): Promise<{
  ok: boolean;
  accounts: DirectDerivAccount[];
  error?: string;
}> {
  const cleanToken = token.trim();
  if (!cleanToken) {
    return { ok: false, accounts: [], error: 'Token is required' };
  }

  const response = await fetch('https://api.derivws.com/trading/v1/options/accounts', {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${cleanToken}`,
      'Deriv-App-ID': DERIV_APP_ID,
    },
  });

  const json = await response.json().catch(() => null);
  if (!response.ok) {
    const errMsg =
      (Array.isArray(json?.errors) && json.errors[0]?.message) ||
      json?.error?.message ||
      json?.message ||
      response.statusText ||
      'Identity Verification Failed';
    return { ok: false, accounts: [], error: String(errMsg) };
  }

  const accounts: DirectDerivAccount[] = (json?.data || []).map((a: any) => ({
    account_id: a.account_id,
    account_type: a.account_type,
    currency: a.currency || 'USD',
    balance: parseFloat(a.balance || 0),
    is_virtual: a.account_type === 'demo' || String(a.account_id || '').startsWith('VRTC'),
    displayName: a.account_type === 'demo' ? 'Demo Wallet' : `${a.currency || 'USD'} Wallet`,
  }));

  return { ok: true, accounts };
}

export async function directDerivWsOtp(
  accountId: string,
  token: string,
  signal?: AbortSignal
): Promise<{
  status: number;
  ok: boolean;
  ws_url?: string;
  error?: string;
}> {
  const response = await fetch(
    `https://api.derivws.com/trading/v1/options/accounts/${encodeURIComponent(accountId)}/otp`,
    {
      method: 'POST',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        'Deriv-App-ID': DERIV_APP_ID,
      },
    }
  );

  const json = await response.json().catch(() => null);
  if (!response.ok) {
    const errMsg =
      (Array.isArray(json?.errors) && json.errors[0]?.message) ||
      json?.error?.message ||
      json?.message ||
      response.statusText ||
      'OTP generation failed';
    return { status: response.status, ok: false, error: String(errMsg) };
  }

  const wsUrl = json?.data?.url;
  if (!wsUrl) {
    return { status: 502, ok: false, error: 'Missing WebSocket OTP URL from broker' };
  }

  return { status: response.status, ok: true, ws_url: wsUrl };
}

export async function directDerivBulkPurchase(
  params: {
    account_id: string;
    is_virtual: boolean;
    contract_type: string;
    symbol: string;
    stake: string | number;
    barrier?: number;
    currency?: string;
    duration?: number;
    duration_unit?: string;
  },
  token: string,
  signal?: AbortSignal
): Promise<{
  status: number;
  body: any;
}> {
  const {
    account_id,
    is_virtual,
    contract_type,
    symbol,
    stake,
    barrier,
    currency = 'USD',
    duration = 1,
    duration_unit = 't',
  } = params;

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

  const response = await fetch(endpoint, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      'Deriv-App-ID': DERIV_APP_ID,
    },
    body: JSON.stringify({
      contract_parameters: {
        contract_type,
        underlying_symbol: symbol,
        currency,
        amount: normalizedAmount,
        basis: 'stake',
        duration: parseInt(String(duration), 10),
        duration_unit,
        ...(normalizedBarrier !== undefined ? { barrier: normalizedBarrier } : {}),
      },
      accounts: [{ token, account_id }],
    }),
  });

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
    const errMsg =
      (Array.isArray(json?.errors) && json.errors[0]?.message) ||
      json?.error?.message ||
      json?.message ||
      `Broker gateway temporarily unavailable (HTTP ${response.status}). Please retry.`;
    return {
      status: response.status,
      body: { ok: false, error: String(errMsg), source: 'deriv_upstream' },
    };
  }

  const tx = json?.data?.transactions?.[0];
  if (!tx) {
    return {
      status: 502,
      body: { ok: false, error: 'Broker Audit Failure: No transaction found', source: 'deriv_upstream' },
    };
  }
  if (tx.error) {
    return {
      status: 400,
      body: { ok: false, error: tx.error.message || 'Trade Authorization Denied', code: tx.error.code },
    };
  }

  const buyPriceNum = Number(tx.buy_price) > 0 ? Number(tx.buy_price) : normalizedAmount;
  const txPayoutNum = Number(tx.payout);
  const ratio =
    Number.isFinite(txPayoutNum) && txPayoutNum > buyPriceNum
      ? Math.round(((txPayoutNum - buyPriceNum) / buyPriceNum) * 10000) / 10000
      : undefined;

  return {
    status: 200,
    body: {
      ok: true,
      data: {
        contract_id: tx.contract_id,
        transaction_id: tx.transaction_id,
        buy_price: tx.buy_price ?? buyPriceNum,
        ...(Number.isFinite(txPayoutNum) && txPayoutNum > 0 ? { payout: txPayoutNum } : {}),
        ...(tx.purchase_time !== undefined ? { purchase_time: tx.purchase_time } : {}),
        ...(tx.date_start !== undefined ? { date_start: tx.date_start } : {}),
        ...(tx.start_time !== undefined ? { start_time: tx.start_time } : {}),
        ...(ratio !== undefined ? { checklist_payout_ratio: ratio } : {}),
      },
    },
  };
}
