export interface RatioRecoveryState {
  mode: number; // 0 = Default Stage, 1 = Mode 1, 2 = Mode 2, ...
  consecutiveLossesInMode: number;
  defaultStageLoss: number;
  modePoolTarget: number;
  stepTargetProfit: number;
  modeLossesAccumulator: number;
  subLossPool: number;
}

export const RATIO_RECOVERY_PROFIT_BUFFER = 0.29;
export const RATIO_MIN_STAKE = 0.35;

export const DEFAULT_RATIO_RECOVERY_STATE: RatioRecoveryState = {
  mode: 0,
  consecutiveLossesInMode: 0,
  defaultStageLoss: 0,
  modePoolTarget: 0,
  stepTargetProfit: 0,
  modeLossesAccumulator: 0,
  subLossPool: 0,
};

function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

function round4(val: number): number {
  return Math.round((val + Number.EPSILON) * 10000) / 10000;
}

/**
 * Normalizes a trade type (`over`, `under`, `even`, `odd`, `match`, `diff`) + optional barrier
 * into a canonical Deriv contract yield key (e.g. `DIGITOVER_3`, `DIGITEVEN`).
 */
export function getContractYieldKey(type: string, barrier?: number | string): string {
  const clean = String(type || '').toUpperCase().replace(/^DIGIT/, '');
  const contractType = clean.startsWith('DIGIT') ? clean : `DIGIT${clean}`;
  const needsBarrier = ['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'].includes(contractType);
  if (needsBarrier && barrier !== undefined && barrier !== '') {
    const bNum = parseInt(String(barrier), 10);
    if (!Number.isNaN(bNum)) {
      return `${contractType}_${bNum}`;
    }
  }
  return contractType;
}

/**
 * Calculates the exact stake needed so that winning at `payoutRatio` (e.g. 0.66 for 66%)
 * yields at least `targetProfit`. Uses ceil-to-cent rounding so recovery never falls short.
 */
export function calcRecoveryStake(targetProfit: number, payoutRatio: number): number {
  if (!Number.isFinite(targetProfit) || targetProfit <= 0) {
    return RATIO_MIN_STAKE;
  }
  const safeRatio = Number.isFinite(payoutRatio) && payoutRatio > 0.01 ? payoutRatio : 0.88;
  const rawStake = targetProfit / safeRatio;
  const ceiled = Math.ceil((rawStake - 1e-9) * 100) / 100;
  return Math.max(RATIO_MIN_STAKE, round2(ceiled));
}

/**
 * Sums the consecutive settled real/demo losses from newest trade backward,
 * ignoring virtual, open, and interrupted ('nil') trades and stopping immediately
 * at the first winning trade or once `martingaleLevel` losses are counted.
 */
export function calcAutoMartingaleLoss(
  history: ReadonlyArray<{
    is_virtual_trade?: boolean;
    status: string;
    stake: number;
    profit?: number;
  }>,
  martingaleLevel: number
): number {
  if (!Number.isFinite(martingaleLevel) || martingaleLevel <= 0) {
    return 0;
  }
  const maxCount = Math.floor(martingaleLevel);
  let totalLoss = 0;
  let counted = 0;

  for (const item of history) {
    if (!item || item.is_virtual_trade) continue;
    if (item.status === 'open' || item.status === 'nil') continue;
    if (item.status === 'won') break;
    if (item.status === 'lost') {
      const lossAmt =
        item.profit !== undefined && Number.isFinite(item.profit) && item.profit < 0
          ? Math.abs(item.profit)
          : Math.abs(Number(item.stake) || 0);
      totalLoss += lossAmt;
      counted += 1;
      if (counted >= maxCount) break;
    }
  }

  return round4(totalLoss);
}

/**
 * Computes the maximum consecutive settled real/demo loss streak from a newest-first
 * trade history array, ignoring virtual, open, and interrupted ('nil') trades.
 */
export function calcMaxConsecutiveLosses(
  history: ReadonlyArray<{
    is_virtual_trade?: boolean;
    status: string;
  }>
): number {
  let currentStreak = 0;
  let maxStreak = 0;

  for (let i = history.length - 1; i >= 0; i--) {
    const item = history[i];
    if (!item || item.is_virtual_trade) continue;
    if (item.status === 'open' || item.status === 'nil') continue;
    if (item.status === 'lost') {
      currentStreak += 1;
      if (currentStreak > maxStreak) {
        maxStreak = currentStreak;
      }
    } else if (item.status === 'won') {
      currentStreak = 0;
    }
  }

  return maxStreak;
}

/**
 * Calculates the exact next trade stake for Auto Martingale using the selected
 * contract's payout ratio so that winning recovers 100% of the accumulated loss.
 */
export function getAutoMartingaleNextStake(
  history: ReadonlyArray<{
    is_virtual_trade?: boolean;
    status: string;
    stake: number;
    profit?: number;
  }>,
  martingaleLevel: number,
  baseStake: number,
  payoutRatio: number
): number {
  const safeBase = Math.max(RATIO_MIN_STAKE, round2(baseStake || RATIO_MIN_STAKE));
  const totalLoss = calcAutoMartingaleLoss(history, martingaleLevel);
  if (totalLoss <= 0.005) {
    return safeBase;
  }
  return calcRecoveryStake(totalLoss, payoutRatio);
}

/**
 * Determines the exact next trade stake according to the current Ratio Recovery state:
 * - Mode 0 (Default Stage):
 *   - No loss yet -> baseStake
 *   - After loss(es) before switching threshold -> exact stake to recover `defaultStageLoss`
 * - Mode >= 1:
 *   - If recovering a lost Mode step (`subLossPool > 0`) -> exact stake to recover ONLY `subLossPool`
 *   - Otherwise -> exact stake whose win profit recovers `min(stepTargetProfit, modePoolTarget)`
 */
export function getRatioRecoveryNextStake(
  state: RatioRecoveryState,
  baseStake: number,
  payoutRatio: number
): number {
  const safeBase = Math.max(RATIO_MIN_STAKE, round2(baseStake || RATIO_MIN_STAKE));

  if (state.mode === 0) {
    if (state.defaultStageLoss <= 0.005) {
      return safeBase;
    }
    return calcRecoveryStake(state.defaultStageLoss, payoutRatio);
  }

  if (state.subLossPool > 0.005) {
    return calcRecoveryStake(state.subLossPool, payoutRatio);
  }

  const targetStep =
    state.modePoolTarget > 0.005
      ? Math.min(
          state.stepTargetProfit > 0 ? state.stepTargetProfit : state.modePoolTarget,
          state.modePoolTarget
        )
      : 0;

  if (targetStep <= 0.005) {
    return safeBase;
  }

  return calcRecoveryStake(targetStep, payoutRatio);
}

/**
 * Advances the Ratio Recovery state machine after a settled real/demo trade.
 */
export function stepRatioRecoveryState(
  prev: RatioRecoveryState,
  params: {
    won: boolean;
    stake: number;
    profit: number; // positive on win, negative on loss (e.g. -stake)
    consecutivesToSwitch: number;
    stepRecovery: number;
  }
): RatioRecoveryState {
  const { won, stake, profit } = params;
  const switchThreshold = Math.max(1, Math.floor(params.consecutivesToSwitch || 3));
  const steps = Math.max(1, Math.floor(params.stepRecovery || 3));
  const tradeStake = Math.max(0, Number(stake) || 0);
  const tradeLoss = won ? 0 : Math.abs(profit < 0 ? profit : tradeStake);
  const tradeWinProfit = won ? Math.max(0, profit) : 0;

  // MODE 0: DEFAULT STAGE
  if (prev.mode === 0) {
    if (won) {
      return { ...DEFAULT_RATIO_RECOVERY_STATE };
    }

    const nextLossesCount = prev.consecutiveLossesInMode + 1;
    const nextDefaultLoss = round4(prev.defaultStageLoss + tradeLoss);

    if (nextLossesCount >= switchThreshold) {
      // Shift to Mode 1: cumulative default loss + 0.29 added profit buffer, divided by Step Recovery
      const mode1Pool = round4(nextDefaultLoss + RATIO_RECOVERY_PROFIT_BUFFER);
      const stepTarget = round4(mode1Pool / steps);
      return {
        mode: 1,
        consecutiveLossesInMode: 0,
        defaultStageLoss: 0,
        modePoolTarget: mode1Pool,
        stepTargetProfit: stepTarget,
        modeLossesAccumulator: 0,
        subLossPool: 0,
      };
    }

    return {
      ...prev,
      consecutiveLossesInMode: nextLossesCount,
      defaultStageLoss: nextDefaultLoss,
    };
  }

  // MODE >= 1
  if (won) {
    if (prev.subLossPool > 0.005) {
      // Recovering a lost Mode step
      const remainingSub = round4(Math.max(0, prev.subLossPool - tradeWinProfit));
      const surplus = round4(Math.max(0, tradeWinProfit - prev.subLossPool));
      const nextPoolTarget = round4(Math.max(0, prev.modePoolTarget - surplus));

      if (remainingSub <= 0.005) {
        if (nextPoolTarget <= 0.009) {
          return { ...DEFAULT_RATIO_RECOVERY_STATE };
        }
        // Sub-loss recovered! Keep trading Mode base step stake for remaining pool
        return {
          ...prev,
          consecutiveLossesInMode: 0,
          modeLossesAccumulator: 0,
          subLossPool: 0,
          modePoolTarget: nextPoolTarget,
        };
      }

      // Partial recovery (unlikely with ceil rounding, but handled cleanly)
      return {
        ...prev,
        consecutiveLossesInMode: 0,
        modeLossesAccumulator: 0,
        subLossPool: remainingSub,
      };
    }

    // Normal base-step win inside Mode M
    const nextPoolTarget = round4(Math.max(0, prev.modePoolTarget - tradeWinProfit));
    if (nextPoolTarget <= 0.009) {
      return { ...DEFAULT_RATIO_RECOVERY_STATE };
    }

    return {
      ...prev,
      consecutiveLossesInMode: 0,
      modeLossesAccumulator: 0,
      subLossPool: 0,
      modePoolTarget: nextPoolTarget,
    };
  }

  // LOSS INSIDE MODE >= 1
  const nextConsecutiveLosses = prev.consecutiveLossesInMode + 1;
  const nextModeLossesAcc = round4(prev.modeLossesAccumulator + tradeLoss);
  const nextSubLossPool = round4(prev.subLossPool + tradeLoss);

  if (nextConsecutiveLosses >= switchThreshold) {
    // Escalate to Mode M + 1: add accumulated losses in current Mode + remaining pool target, divide by steps
    const escalatedPool = round4(prev.modePoolTarget + nextModeLossesAcc);
    const escalatedStepTarget = round4(escalatedPool / steps);
    return {
      mode: prev.mode + 1,
      consecutiveLossesInMode: 0,
      defaultStageLoss: 0,
      modePoolTarget: escalatedPool,
      stepTargetProfit: escalatedStepTarget,
      modeLossesAccumulator: 0,
      subLossPool: 0,
    };
  }

  return {
    ...prev,
    consecutiveLossesInMode: nextConsecutiveLosses,
    modeLossesAccumulator: nextModeLossesAcc,
    subLossPool: nextSubLossPool,
  };
}
