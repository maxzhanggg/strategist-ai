import { Position, RiskLevel, RiskMetrics, RiskViolation, PrefilledOrder } from '@/types/trading';
import { TRADING_POLICY } from './position-plan';

interface RiskConfig {
  stopLossPercent: number;
  takeProfitPercent: number;
  timeStopMinutes: number;
  maxPositionPercent: number;
  maxTotalExposure: number;
  maxDrawdownPercent: number;
}

export class RiskEngine {
  private config: RiskConfig;

  constructor(config: RiskConfig) {
    this.config = config;
  }

  calculateRiskLevel(position: Position): RiskLevel {
    const alerts: string[] = [];
    if (position.distanceToStopLoss && Math.abs(position.distanceToStopLoss) < 0.3) {
      if (position.distanceToStopLoss < 0) return 'ALERT';
      return 'WARNING';
    }
    if (position.holdingMinutes && position.holdingMinutes > 8) alerts.push('time_warning');
    if (position.positionType === 'OPTION_0DTE' && position.thesisInvalidPrice && position.currentPrice) {
      const breached = position.quantity > 0
        ? position.currentPrice < position.thesisInvalidPrice
        : position.currentPrice > position.thesisInvalidPrice;
      if (breached) return 'ALERT';
    }
    if (alerts.length > 0) return 'WARNING';
    return 'HEALTHY';
  }

  calculatePortfolioRisk(positions: Position[], accountValue: number, peakValue: number): RiskMetrics {
    const violations: RiskViolation[] = [];
    let totalExposure = 0;
    let largestPosition = 0;

    positions.forEach(pos => {
      const mult = pos.positionType === 'STOCK' ? 1 : TRADING_POLICY.option.multiplier;
      const posValue = Math.abs((pos.currentPrice || pos.entryPrice) * pos.quantity * mult);
      const posPercent = accountValue > 0 ? (posValue / accountValue) * 100 : 0;
      totalExposure += posValue;
      largestPosition = Math.max(largestPosition, posPercent);
      if (posPercent > this.config.maxPositionPercent) {
        violations.push({
          type: 'POSITION_SIZE', severity: 'ALERT',
          message: `${pos.symbol} position ${posPercent.toFixed(1)}% exceeds the ${this.config.maxPositionPercent}% limit`,
          position: pos,
        });
      }
    });

    const exposurePercent = accountValue > 0 ? (totalExposure / accountValue) * 100 : 0;
    if (exposurePercent > this.config.maxTotalExposure) {
      violations.push({
        type: 'TOTAL_EXPOSURE', severity: 'WARNING',
        message: `Total exposure ${exposurePercent.toFixed(1)}% exceeds the ${this.config.maxTotalExposure}% limit`,
      });
    }
    const drawdown = peakValue > 0 ? ((peakValue - accountValue) / peakValue) * 100 : 0;
    if (drawdown > this.config.maxDrawdownPercent) {
      violations.push({
        type: 'DRAWDOWN', severity: 'ALERT',
        message: `Drawdown ${drawdown.toFixed(1)}% exceeds ${this.config.maxDrawdownPercent}% — KILL SWITCH: freeze new entries and reduce risk`,
      });
    }

    return { totalExposure: exposurePercent, maxDrawdown: drawdown, positionCount: positions.length, largestPosition, violations };
  }

  generateStopLossOrder(position: Position): PrefilledOrder {
    return {
      symbol: position.symbol,
      action: position.quantity > 0 ? 'SELL' : 'BUY',
      quantity: Math.abs(position.quantity),
      orderType: 'MARKET',
      reason: position.positionType !== 'STOCK' ? 'Underlying thesis / disaster stop' : `Stop -${position.slPctAdj || this.config.stopLossPercent}%`,
      riskLevel: 'ALERT',
    };
  }

  generateTakeProfitOrder(position: Position): PrefilledOrder {
    return {
      symbol: position.symbol,
      action: position.quantity > 0 ? 'SELL' : 'BUY',
      quantity: Math.abs(position.quantity),
      orderType: 'LIMIT',
      price: position.takeProfit,
      reason: `Take profit $${position.takeProfit}`,
      riskLevel: 'WARNING',
    };
  }

  generateForcedCloseOrders(positions: Position[]): PrefilledOrder[] {
    return positions.map(pos => ({
      symbol: pos.symbol,
      action: pos.quantity > 0 ? 'SELL' : 'BUY',
      quantity: Math.abs(pos.quantity),
      orderType: 'MARKET',
      reason: '15:50 ET forced flat',
      riskLevel: 'ALERT',
    }));
  }
}

export function createRiskEngine(): RiskEngine {
  return new RiskEngine({
    stopLossPercent: TRADING_POLICY.etf.scalp_sl_pct,
    takeProfitPercent: TRADING_POLICY.etf.scalp_tp_pct,
    timeStopMinutes: TRADING_POLICY.etf.time_stop_min,
    maxPositionPercent: TRADING_POLICY.sizing.max_position_pct,
    maxTotalExposure: TRADING_POLICY.sizing.max_total_exposure_pct,
    maxDrawdownPercent: TRADING_POLICY.risk.drawdown_halt_pct,
  });
}