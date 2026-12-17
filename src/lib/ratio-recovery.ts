export interface RatioRecoveryState {
  mode: number; // 0 = Count Stage (flat base stake), >= 1 = Step Recovery Stage
  consecutiveLossesInMode: number; // In Mode 0: cumulative loss count until Count to Switch
  defaultStageLoss: number; // In Mode 0: accumulated flat-stake losses
  modePoolTarget: number; // In Mode >= 1: total unrecovered loss pool
  stepTargetProfit: number; // In Mode >= 1: target profit per step (pool / stepRecovery)
  modeLossesAccumulator: number;
  subLossPool: number;
  awaitingBaseWin?: boolean; // True after a loss in Step Recovery -> drops back to flat base stake until a win
}

export const RATIO_RECOVERY_PROFIT_BUFFER = 0;
export const RATIO_MIN_STAKE = 0.35;

export const DEFAULT_RATIO_RECOVERY_STATE: RatioRecoveryState = {
  mode: 0,
  consecutiveLossesInMode: 0,
  defaultStageLoss: 0,
  modePoolTarget: 0,
  stepTargetProfit: 0,
  modeLossesAccumulator: 0,
  subLossPool: 0,
  awaitingBaseWin: false,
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
 * - Mode 0 (Count Stage): always trades flat `baseStake` (no martingale).
 * - Mode >= 1 (Step Recovery):
 *   - If awaiting a base-stake win (`awaitingBaseWin === true`): trades flat `baseStake`.
 *   - Otherwise: calculates exact stake so winning yields `min(stepTargetProfit, modePoolTarget)`.
 */
export function getRatioRecoveryNextStake(
  state: RatioRecoveryState,
  baseStake: number,
  payoutRatio: number
): number {
  const safeBase = Math.max(RATIO_MIN_STAKE, round2(baseStake || RATIO_MIN_STAKE));

  if (state.mode === 0 || state.awaitingBaseWin) {
    return safeBase;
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
 * Advances the Ratio Recovery state machine after a settled real/demo trade:
 * 1. Mode 0 (Count Stage): keeps flat base stake and counts cumulative losses (wins do not reset the count).
 *    Once loss count reaches `Count to switch`, shifts into Step Recovery with `lossPool / stepRecovery`.
 * 2. Mode >= 1 (Step Recovery):
 *    - On win during Step Recovery: reduces remaining pool; once pool <= 0 (after `stepRecovery` wins), resets to Mode 0.
 *    - On loss during Step Recovery: adds the loss to the pool and drops back to flat base stake (`awaitingBaseWin = true`).
 *    - While `awaitingBaseWin = true`: stays at flat base stake on losses (adding them to pool); on a win,
 *      recalculates `remainingPool / stepRecovery` and resumes Step Recovery.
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

  // MODE 0: FLAT-STAKE LOSS COUNTING STAGE
  if (prev.mode === 0) {
    if (won) {
      if (prev.defaultStageLoss <= 0.005 && prev.consecutiveLossesInMode === 0) {
        return { ...DEFAULT_RATIO_RECOVERY_STATE };
      }
      const remainingLoss = round4(Math.max(0, prev.defaultStageLoss - tradeWinProfit));
      if (remainingLoss <= 0.005) {
        // Running wins recovered the accumulated Mode 0 loss before Count to switch was hit -> reset counter
        return { ...DEFAULT_RATIO_RECOVERY_STATE };
      }
      // Loss not yet fully recovered -> keep counter and update remaining loss
      return {
        ...prev,
        defaultStageLoss: remainingLoss,
        awaitingBaseWin: false,
      };
    }

    const nextLossesCount = prev.consecutiveLossesInMode + 1;
    const nextDefaultLoss = round4(prev.defaultStageLoss + tradeLoss);

    if (nextLossesCount >= switchThreshold) {
      // Shift to Step Recovery: sum unrecovered losses and divide evenly across `steps`
      const stepTarget = round4(nextDefaultLoss / steps);
      return {
        mode: 1,
        consecutiveLossesInMode: 0,
        defaultStageLoss: 0,
        modePoolTarget: nextDefaultLoss,
        stepTargetProfit: stepTarget,
        modeLossesAccumulator: 0,
        subLossPool: 0,
        awaitingBaseWin: false,
      };
    }

    return {
      ...prev,
      consecutiveLossesInMode: nextLossesCount,
      defaultStageLoss: nextDefaultLoss,
      awaitingBaseWin: false,
    };
  }

  // MODE >= 1: STEP RECOVERY STAGE
  if (prev.awaitingBaseWin) {
    if (!won) {
      // Stay at base stake on loss and add loss to recovery pool
      const nextPool = round4(prev.modePoolTarget + tradeLoss);
      return {
        ...prev,
        consecutiveLossesInMode: prev.consecutiveLossesInMode + 1,
        modePoolTarget: nextPool,
        modeLossesAccumulator: round4(prev.modeLossesAccumulator + tradeLoss),
        subLossPool: 0,
        awaitingBaseWin: true,
      };
    }

    // Win at base stake: recalculate remaining pool and divide into `steps`
    const nextPool = round4(Math.max(0, prev.modePoolTarget - tradeWinProfit));
    if (nextPool <= 0.009) {
      return { ...DEFAULT_RATIO_RECOVERY_STATE };
    }

    return {
      ...prev,
      consecutiveLossesInMode: 0,
      modePoolTarget: nextPool,
      stepTargetProfit: round4(nextPool / steps),
      modeLossesAccumulator: 0,
      subLossPool: 0,
      awaitingBaseWin: false,
    };
  }

  if (won) {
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
      awaitingBaseWin: false,
    };
  }

  // Loss during Step Recovery: add loss to pool and reset back to base stake until a win
  const nextPool = round4(prev.modePoolTarget + tradeLoss);
  return {
    ...prev,
    consecutiveLossesInMode: prev.consecutiveLossesInMode + 1,
    modePoolTarget: nextPool,
    modeLossesAccumulator: round4(prev.modeLossesAccumulator + tradeLoss),
    subLossPool: 0,
    awaitingBaseWin: true,
  };
}
