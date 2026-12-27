import {quoteFreshness} from './_upstox-market-data.js';
import {observeSetupExit} from '../research/setup-exits.js';
import {tradingSessionsHeld} from './_position-risk.js';
import {rupees as round,settlement} from '../research/fees.js';

// The trigger and the executable side of the book are independent. Once
// observed, an exit survives missing depth, price recovery and a process restart.
export function reviewPosition(p,q,{at,date,negative,config,trades}){
  const unavailable=reason=>({ticker:p.ticker,status:'unusable_price',reason});
  const nowMs=at.getTime();
  if(!q||q.instrumentKey!==p.instrumentKey||q.symbol!==p.symbol)return unavailable('missing or mismatched instrument');
  const freshness=quoteFreshness(q,{nowMs,futureToleranceMs:0});
  if(!freshness.fresh){
    const minute=Math.floor((nowMs/60000+330)%1440);
    return unavailable(minute>=920?'late session / '+freshness.reason:freshness.reason);
  }
  if(Date.parse(q.lastTradeAt)<Date.parse(p.lastObservedAt))return unavailable('out of order');
  const result=observeSetupExit(p,q,{nowMs});
  if(result.status==='unavailable')return unavailable(result.reason);
  Object.assign(p,result.state,{currentPrice:q.price,lastPriceUpdate:q.lastTradeAt});
  const held=tradingSessionsHeld(p.date,at),risk=p.entryPrice-p.initialStopPrice;
  const floor=Math.max(p.initialStopPrice,p.trailingStopPrice||0);
  let decision=p.pendingExit||result.decision;
  if(!decision&&q.price<=floor)decision={triggerPrice:floor,reason:'observed stop breach'};
  if(!decision&&negative)decision={reason:'verified negative event invalidates setup'};
  if(!decision&&config.nextSessionExit&&held>=1&&
      (held>1||Math.floor(at.getTime()%86400000/300000)>=Math.floor(Date.parse(p.addedAt)%86400000/300000)))
    decision={reason:'next-session time exit'};
  if(!decision&&held>=config.maximumSessions)decision={reason:'experimental five-session horizon'};
  if(!decision&&held>=config.noProgressSessions&&q.price-p.entryPrice<risk*.5)
    decision={reason:'setup failed to make progress after three sessions'};
  const validDepth=Number.isFinite(q.bidPrice)&&q.bidPrice>0
    && (q.askPrice==null||q.askPrice>=q.bidPrice)
    && (q.bidQuantity===undefined?!p.requireDepth:Number.isSafeInteger(q.bidQuantity)&&q.bidQuantity>=p.shares);
  if(!validDepth){
    if(decision&&!p.pendingExit)p.pendingExit={reason:decision.reason,triggerPrice:decision.triggerPrice??null,
      observedAt:q.lastTradeAt,recordedAt:at.toISOString()};
    delete p.exitIntent;
    return unavailable('executable bid depth unavailable');
  }
  const info={ticker:p.ticker,...(result.policyWarning?{warning:result.policyWarning}:{})};
  if(!decision)return {...info,status:'hold'};
  const fill=Math.min(decision.observedFillPrice??q.bidPrice,q.bidPrice)*(1-config.exitSlippageBps/10000);
  const proceeds=round(fill*p.shares);
  const {entryCost,exitCost,fees}=settlement(p,proceeds,date,trades,config);
  const gross=round(proceeds-p.investedAmount),net=round(gross-entryCost-exitCost);
  const exitAt=p.pendingExit?q.responseAt:q.lastTradeAt;
  const trade={...p,entryAt:p.addedAt,entryDate:p.date,exitAt,exitDate:date,exitPrice:fill,
    triggerPrice:decision.triggerPrice??null,exitReason:decision.reason,realizedPnl:gross,realizedNetPnl:net,
    realizedPnlPct:round((fill/p.entryPrice-1)*100),reservedEntryCost:p.entryCost,entryCost,exitCost,fees,
    estimatedCostAmount:round(entryCost+exitCost),executionModel:'observed-bid-plus-slippage-paper-only',
    riskOverrun:round(Math.max(0,-net-p.modeledInitialRisk)),exitObservedAt:at.toISOString()};
  return {...info,status:'sold',reason:trade.exitReason,netPnl:net,trade,
    credit:round(proceeds-exitCost+p.entryCost-entryCost)};
}
