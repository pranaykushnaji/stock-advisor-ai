// Illustrative NSE cash schedule, not broker reconciliation. Prices already
// include the spread and slippage. Never add the legacy 15 bp to this schedule.
// https://upstox.com/brokerage-charges/ (reviewed 2026-12-27)
export const NSE_FEES = Object.freeze({
  id: 'nse-cash-estimate-2026-12', deliveryBrokerage: 20, dp: 20,
  intradayRate: .001, intradayMax: 20, exchange: .0000297, sebi: .000001,
  ipft: .000001, gst: .18, deliveryStt: .001, intradaySellStt: .00025,
  deliveryStamp: .00015, intradayStamp: .00003
});
export const paisa = x => Math.round(x * 100);
export const rupees = x => paisa(x) / 100;

export function sideFees(value, side, {schedule=NSE_FEES, intraday=false, dpPaid=false}={}) {
  if (!Number.isFinite(value) || value<=0 || !['buy','sell'].includes(side)) throw Error('Invalid fee input');
  const sell=side==='sell';
  const brokerage = intraday ? Math.min(schedule.intradayMax,value*schedule.intradayRate) : schedule.deliveryBrokerage;
  const dp = sell && !intraday && !dpPaid ? schedule.dp : 0;
  const exchange=value*schedule.exchange, sebi=value*schedule.sebi, ipft=value*schedule.ipft;
  const stt=value*(intraday ? (sell?schedule.intradaySellStt:0) : schedule.deliveryStt);
  const stamp=sell ? 0 : value*(intraday?schedule.intradayStamp:schedule.deliveryStamp);
  const gst=(brokerage+exchange+dp+ipft)*schedule.gst;
  const parts={brokerage,dp,exchange,sebi,ipft,stt,stamp,gst};
  if (Object.values(parts).some(n=>!Number.isFinite(n)||n<0)) throw Error('Invalid fee schedule');
  return {...parts,total:rupees(Object.values(parts).reduce((a,b)=>a+b,0))};
}

// Reserve delivery costs on entry. Reprice both legs on an intraday exit and
// credit the difference to cash. The original posted cost remains auditable.
export function settlement(p, proceeds, date, trades, config) {
  if(!p.feeSchedule) return {entryCost:p.entryCost,exitCost:rupees(proceeds*config.costBpsPerSide/10000)};
  const intraday=p.date===date;
  const dpPaid=trades.some(t=>t.instrumentKey===p.instrumentKey && t.exitDate===date && t.fees?.sell?.dp>0);
  const options={schedule:p.feeSchedule,intraday,dpPaid};
  const buy=sideFees(p.investedAmount,'buy',options),sell=sideFees(proceeds,'sell',options);
  return {entryCost:buy.total,exitCost:sell.total,fees:{intraday,buy,sell}};
}

// Approximate break-even bid after entry fees, scheduled sell fees and exit
// slippage. Use a floor only once the observed peak could actually cover it.
export function breakEvenBid(position,intraday) {
  const {investedAmount:value,shares,feeSchedule:schedule}=position;
  const paid=value+sideFees(value,'buy',{schedule,intraday}).total;
  let required=paid;
  for(let i=0;i<4;i++)required=paid+sideFees(required,'sell',{schedule,intraday}).total;
  return required/shares/(1-(position.exitSlippageBps??5)/10000);
}
