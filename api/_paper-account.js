import {paisa} from '../research/fees.js';

const amount = x=>Number.isSafeInteger(paisa(x))&&Number.isFinite(x) && x>=0 && Math.abs(paisa(x)-x*100)<1e-6;
const localDay=t=>new Date(Date.parse(t)+19800000).toISOString().slice(0,10);
const date = x=>typeof x==='string' && /^\d{4}-\d{2}-\d{2}$/.test(x)
  && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10)===x;

// Reconstruct cash from debits/credits, including the original rounded sale
// proceeds for the November v1 ledger. Never silently repair a saved balance.
export function reconcileAccount(s) {
  const purchases=new Map(),sales=new Map();
  let cash=paisa(s.contributions), funded=0;
  if(!amount(s.cash)||!amount(s.contributions)) throw Error('Invalid cash precision');
  for(const p of [...s.positions,...s.trades]){
    if(!p.id || !p.ticker || !p.instrumentKey || !date(p.date) || !Number.isFinite(Date.parse(p.addedAt))||localDay(p.addedAt)!==p.date
      || !Number.isSafeInteger(p.shares)||p.shares<1 || !Number.isFinite(p.entryPrice) || p.entryPrice<=0
      || (p.strategyVersion==='paper-one-share-v2'&&p.shares!==1)
      || !amount(p.investedAmount)||paisa(p.entryPrice*p.shares)!==paisa(p.investedAmount)
      || !amount(p.entryCost)||!amount(p.reservedEntryCost??p.entryCost)
      || !Number.isFinite(p.initialStopPrice)||!(p.initialStopPrice>0&&p.initialStopPrice<p.entryPrice)
      || !(p.modeledInitialRisk>0) || !Number.isFinite(p.modeledInitialRisk)) throw Error('Invalid paper position or trade');
    const reserved=paisa(p.reservedEntryCost??p.entryCost);
    const paid=paisa(p.investedAmount)+reserved;
    cash-=paid;
    const day=purchases.get(p.date)||{paid:0,buys:[]};
    day.paid+=paid;
    day.buys.push(p.ticker);
    purchases.set(p.date,day);
  }
  for(const t of s.trades){
    if(!date(t.exitDate)||t.exitDate<t.date||!Number.isFinite(Date.parse(t.exitAt))
      ||localDay(t.exitAt)!==t.exitDate||Date.parse(t.exitAt)<Date.parse(t.addedAt)||!Number.isFinite(t.exitPrice)||t.exitPrice<=0
      ||!amount(t.exitCost)||!Number.isFinite(t.realizedPnl)||!Number.isFinite(t.realizedNetPnl))
      throw Error('Invalid closed trade');
    if(t.entryDate&&t.entryDate!==t.date||t.entryAt&&t.entryAt!==t.addedAt)throw Error('Mismatched trade dates');
    const proceeds=paisa(t.exitPrice*t.shares);
    const delta=proceeds-paisa(t.investedAmount)-paisa(t.realizedPnl);
    if(Math.abs(delta)>(t.strategyVersion==='paper-breakout-v1'?1:0)
      ||paisa(t.realizedNetPnl)!==paisa(t.realizedPnl)-paisa(t.entryCost)-paisa(t.exitCost))
      throw Error('Invalid closed trade P&L');
    cash+=proceeds-paisa(t.exitCost)+paisa(t.reservedEntryCost??t.entryCost)-paisa(t.entryCost);
    const sold=sales.get(t.exitDate)||[];
    sold.push(t.ticker);sales.set(t.exitDate,sold);
  }
  const match=(a,b)=>Array.isArray(a)&&a.length===b.length&&new Set(a).size===a.length&&b.every(t=>a.includes(t));
  for(const [key,d] of Object.entries(s.days)){
    const entries=purchases.get(key);
    if(!date(key)||!amount(d.contribution)||!amount(d.invested)||paisa(d.invested)!==(entries?.paid||0)
      ||!match(d.buys,entries?.buys||[])||!match(d.exits,sales.get(key)||[]))throw Error('Invalid session ledger '+key);
    funded+=paisa(d.contribution);
  }
  if([...purchases.keys(),...sales.keys()].some(k=>!s.days[k]) || funded!==paisa(s.contributions)
    ||cash!==paisa(s.cash))throw Error('Unreconciled simulation cash or contributions');
}
