import {entryCapital,tradeNetAmount,excludedFromPerformance} from './performance.js';

const toPaise=n=>Math.round(n*100);
const istDate=t=>Number.isFinite(Date.parse(t))?new Date(Date.parse(t)+19800000).toISOString().slice(0,10):null;
const valid=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&istDate(d)===d;
const formatDate=new Intl.DateTimeFormat('en-IN',{day:'numeric',month:'short',year:'numeric',timeZone:'Asia/Kolkata'});

// Entry notional is comparable with performanceSummary.deployedCapital.
// Never assign a later exit to the day on which a position was opened.
export function investmentHistory(sim){
  if(!Array.isArray(sim?.positions)||!Array.isArray(sim?.trades))return null;
  const days=new Map(),ids=new Set();
  function session(date){
    if(!days.has(date))days.set(date,{date,investment:0,net:0,entries:0,exits:0,funding:null});
    return days.get(date);
  }
  for(const [d,day] of Object.entries(sim.days||{})){
    if(!valid(d))return null;
    const row=session(d);
    if(Number.isFinite(day?.contribution)&&day.contribution>=0)row.funding=day.contribution;
  }
  for(const [closed,records] of [[true,sim.trades],[false,sim.positions]])for(const t of records){
    if(!t)return null;
    if(excludedFromPerformance(t))continue;
    const start=t.entryDate||t.date||istDate(t.addedAt||t.entryAt);
    const end=t.exitDate||istDate(t.exitAt);
    const id=t.id||[t.ticker,start].join('|'),value=entryCapital(t);
    if(!t.ticker||ids.has(id)||!valid(start)||value===null)return null;
    ids.add(id);
    const entry=session(start);
    entry.investment+=toPaise(value);
    entry.entries++;
    if(closed){
      const profit=tradeNetAmount(t);
      if(!valid(end)||end<start||profit===null)return null;
      const exit=session(end);
      exit.net+=toPaise(profit);
      exit.exits++;
    }
  }
  let invested=0,realized=0;
  return [...days.values()].sort((a,b)=>a.date.localeCompare(b.date)).map(row=>{
    invested+=row.investment;
    realized+=row.net;
    return {...row,investment:row.investment/100,net:row.net/100,
      cumulativeInvestment:invested/100,cumulativeNet:realized/100};
  });
}

export function renderInvestments(sim,{money,e},rows=investmentHistory(sim)){
  if(!rows)return '<p class="notice warning">Investment history unavailable. Check dates, amounts and duplicate trades.</p>';
  if(!rows.length)return '<p class="muted">Investment history starts with the first saved trading session.</p>';
  const last=rows.at(-1),date=d=>e(formatDate.format(new Date(d)));
  const amount=n=>e(money(n));
  const pnl=n=>'<span class="'+(n>0?'positive':n<0?'negative':'')+'">'+(n>0?'+':'')+amount(n)+'</span>';
  const pair=(heading,investment,net,caption)=>`
    <section class="investment-period">
      <h3>${heading}<small>${caption}</small></h3>
      <dl><div><dt>Invested</dt><dd>${amount(investment)}</dd></div>
      <div><dt>Realized P&amp;L</dt><dd>${pnl(net)}</dd></div></dl>
    </section>`;
  const body=[...rows].reverse().map(r=>`
    <tr><th scope="row"><time datetime="${r.date}">${date(r.date)}</time></th>
    <td data-label="Invested">${amount(r.investment)}</td>
    <td data-label="Realized P&amp;L">${pnl(r.net)}</td>
    <td data-label="Total invested">${amount(r.cumulativeInvestment)}</td>
    <td data-label="Total realized">${pnl(r.cumulativeNet)}</td>
    <td data-label="Funding added">${r.funding===null?'—':amount(r.funding)}</td></tr>`).join('');
  return `<section class="investment-panel" aria-labelledby="investment-title">
    <h2 id="investment-title">Investment &amp; profit</h2>
    <div class="investment-split">
    ${pair('Latest session',last.investment,last.net,date(last.date))}
    ${pair('Cumulative',last.cumulativeInvestment,last.cumulativeNet,rows.length+(rows.length===1?' session':' sessions'))}
    </div>
    <details><summary>Daily breakdown <span>${date(rows[0].date)} – ${date(last.date)}</span></summary>
      <p>Latest session · ${last.entries} bought · ${last.exits} closed${last.funding===null?'':' · '+amount(last.funding)+' added'}</p>
      <p>Paper contributions ${amount(sim.contributions)} · No daily investment cap</p>
      <p>Invested counts each purchase before fees, including reused cash. Net profit counts closed trades on the sale date after estimated fees. Total return includes saved open gains before future exit costs. Added funding is separate from profit.</p>
      <div class="investment-scroll" role="region" aria-label="Investment history, newest session first" tabindex="0">
        <table><caption>Paper activity by trading session in IST</caption>
          <thead><tr><th scope="col">Session</th><th scope="col">Invested</th><th scope="col">Realized P&amp;L</th><th scope="col">Total invested</th><th scope="col">Total realized</th><th scope="col">Funding added</th></tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
    </details>
  </section>`;
}
