import {sideFees,rupees as round} from './fees.js';

// Unlimited paper funding is explicit. Risk and liquidity still bind.
// Fixed brokerage is per order, so risk sizing uses an integer search.
export function paperEntryAllocation({fill,stop,positions,cash,day,config,depth=Infinity}) {
  const fail=reason=>({shares:0,reason});
  if(!(fill>stop&&stop>0)||!Number.isFinite(fill)||!Number.isFinite(cash)||cash<0
    ||positions.some(p=>!Number.isFinite(p.modeledInitialRisk)||p.modeledInitialRisk<0))return fail('invalid sizing evidence');
  const openRisk=positions.reduce((s,p)=>s+p.modeledInitialRisk,0);
  const risk=Math.min(config.modeledRiskPerTrade,config.maxModeledOpenRisk-openRisk);
  const remaining=config.dailyInvestment==null?Infinity:Math.max(0,config.dailyInvestment-day.invested);
  const flexible=config.fundingMode==='as-needed-paper-capital';
  const capital=Math.min(config.maxPositionInvestment??Infinity,remaining,flexible?Infinity:cash);
  const fee=(value,side)=>config.feeSchedule ? sideFees(value,side,{schedule:config.feeSchedule}).total
    :round(value*config.costBpsPerSide/10000);
  function proposal(shares){
    const invested=round(shares*fill), entryCost=fee(invested,'buy'), total=round(invested+entryCost);
    const stopValue=shares*stop*(1-(config.exitSlippageBps+(config.stopBufferBps||0))/10000);
    const modeledInitialRisk=config.feeSchedule
      ?round(total-stopValue+fee(stopValue,'sell'))
      :round(shares*(fill-stop+fill*(config.costBpsPerSide*2+config.exitSlippageBps)/10000));
    return {shares,invested,entryCost,modeledInitialRisk,contribution:flexible?round(Math.max(0,total-cash)):0};
  }
  let hi=Math.floor(Math.min(config.sharesPerEntry??Infinity,depth,capital/fill,risk/(fill-stop)));
  let lo=0, best=null;
  if(!Number.isSafeInteger(hi))return fail('invalid sizing limit');
  while(lo<hi){
    const mid=Math.ceil((lo+hi)/2),p=proposal(mid);
    if(p.modeledInitialRisk<=round(risk)&&round(p.invested+p.entryCost)<=capital){best=p;lo=mid;}
    else hi=mid-1;
  }
  return best||fail(config.sharesPerEntry===1?'one share exceeds per-position or aggregate modeled risk':'remaining capital or modeled risk cannot fund a whole share');
}
