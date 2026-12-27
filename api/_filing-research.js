import {parseNseDateMs,istDateTimeToUtcMs} from './_nse-date.js';
import {previousSession} from './_market-calendar.js';
import {classifyCatalyst,scoreCatalyst} from './_catalyst.js';

const routine=/certificate|loss of share|duplicate|trading window|book closure|record date|newspaper|publication|shareholders? meeting|\bagm\b|\begm\b|postal ballot|investor meet|analyst meet|esop|allotment of equity|regulation (74|39)|spurt in volume|reconciliation of share/i;
const material=/contract|order|approval|result|capacity|resign|acqui|default|fraud|investigation|penalty|insolvenc|guidance|expansion|cancellation/i;

export function filingURL(value) {
  try {
    const url=new URL(value);
    if(url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&
      ['nsearchives.nseindia.in','nsearchives.nseindia.com','archives.nseindia.com','www.nseindia.com'].includes(url.hostname))
      return url.href;
  } catch {}
  return null;
}
// NSE has used different attachment field names across feeds. Accept
// public exchange URLs only. Never interpret arbitrary text as a download.
export function attachmentLink(a){
  const fields=Object.entries(a).filter(([k,v])=>typeof v==='string'&&
    /att.*(?:file|url|link|path)|^att(?:ach|ch)m(?:en|n)t$|^(?:url|file|fileUrl|attachment|pdfUrl|link)$/i.test(k));
  for(const [,value] of fields){
    const raw=value.trim();
    const direct=filingURL(raw);
    if(direct)return direct;
    if(/^\/?corporate\/[A-Za-z0-9_.%()+ -]+\.pdf$/i.test(raw))
      return filingURL('https://nsearchives.nseindia.com/'+raw.replace(/^\//,''));
  }
  return null;
}

export function normalizeFilings(list, {now,cutoff,eligible}) {
  const byId=new Map();
  for(const a of list){
    if(!a)continue;
    const symbol=String(a.symbol||a.SYMBOL||'').toUpperCase().trim();
    if(!eligible.has(symbol))continue;
    const date=a.an_dt||a.sort_date||a.exchdisstime||a.broadcastdate;
    const ms=parseNseDateMs(date);
    if(!Number.isFinite(ms)||ms<cutoff||ms>now)continue;
    const subject=[...new Set([a.desc,a.attchmntText,a.sub].filter(Boolean))].join(' — ').replace(/\s+/g,' ').trim().slice(0,400);
    if(!subject)continue;
    const url=attachmentLink(a);
    const filingId=symbol+'|'+(a.seq_id||a.seqId||url||ms+'|'+subject);
    byId.set(filingId,{symbol,date,subject,filingId,url,ingestedAt:new Date(now).toISOString()});
  }
  return [...byId.values()].sort((a,b)=>parseNseDateMs(b.date)-parseNseDateMs(a.date));
}

// Use the same registry as the price scanner. The price snapshot is optional
// enrichment. Held symbols must remain visible to the adverse-event screen.
export function filingQueue({members,held=[],surveillance=[],announcements,date,now=Date.now()}){
  const prior=previousSession(date);
  if(!prior)throw Error('Previous NSE session unavailable');
  const cutoff=istDateTimeToUtcMs(prior,'15:30:00');
  const holding=new Set(held),blocked=new Set(surveillance);
  const allowed=new Set(members.filter(m=>m.instrumentKey&&['mid','small'].includes(m.marketCapBucket)).map(m=>m.symbol));
  const groups=new Map(),seen=new Set();
  for(const a of announcements){
    if(!a)continue;
    const symbol=String(a.symbol||'').toUpperCase(),ms=parseNseDateMs(a.date);
    const id=a.filingId||[symbol,ms,a.subject].join('|');
    if(seen.has(id)||!Number.isFinite(ms)||ms<cutoff||ms>now||!a.subject||routine.test(a.subject))continue;
    if(!holding.has(symbol)&&(!allowed.has(symbol)||blocked.has(symbol)))continue;
    seen.add(id);
    const list=groups.get(symbol)||[];
    list.push({...a,ms,filingId:id,url:filingURL(a.url),priority:Number(material.test(a.subject))});
    groups.set(symbol,list);
  }
  const order=(a,b)=>b.priority-a.priority||b.ms-a.ms;
  for(const group of groups.values())group.sort(order);
  return [...groups].sort(([a,x],[b,y])=>Number(holding.has(b))-Number(holding.has(a))||order(x[0],y[0])||a.localeCompare(b));
}

export function eventMemory(existing,updates,now=Date.now()){
  const map=new Map();
  for(const e of [...(existing?.events||[]),...updates]){
    if(!e.eventId||!Number.isFinite(e.eventPublishedAt)||e.eventPublishedAt>now||now-e.eventPublishedAt>72*3600000)continue;
    const prev=map.get(e.eventId);
    map.set(e.eventId,{...e,firstSeenMs:prev?.firstSeenMs??e.eventPublishedAt});
  }
  return {version:1,events:[...map.values()]};
}

// Only unambiguous single INR amounts are comparable. Ranges, dates,
// percentages, other currencies and missing units remain unknown.
export function croreAmount(value){
  if(typeof value!=='string')return null;
  const m=value.trim().match(/^(?:₹|Rs\.?|INR)\s*([\d,]+(?:\.\d+)?)\s*(crores?|cr\.?|lakhs?)$/i);
  if(!m)return null;
  const n=Number(m[1].replaceAll(',',''));
  return n>0&&Number.isFinite(n)?n*(/^l/i.test(m[2])?.01:1):null;
}

// Preserve exact source text. Passage IDs are scoped to one article in this
// request, and are resolved only against articles cited for this event.
function filingPassages(row,articleId){
  const parts=[];
  for(let text of [row.subject,row.excerpt].filter(Boolean)){
    while(text.length>260){
      const window=text.slice(0,260);
      const sentence=window.lastIndexOf('. ')+1;
      const end=sentence>=120?sentence:window.lastIndexOf(' ');
      if(end<=0)break;
      parts.push(text.slice(0,end));text=text.slice(end).trimStart();
    }
    if(text&&text.length<=260)parts.push(text);
  }
  return parts.map((text,i)=>({id:articleId+'-'+(i+1),text}));
}

function supportingEvidence(response,scored,articles){
  const id=response.supporting_passage_id;
  for(const {articleId} of scored.evidence){
    const a=articles[articleId-1];
    if(id!=null){
      const passage=a.passages.find(p=>p.id===id);
      if(passage)return {evidenceQuote:passage.text,passageId:id,evidenceArticle:articleId};
    }else if(typeof response.supporting_quote==='string'){
      const quote=response.supporting_quote.trim();
      if(quote.length>=6&&a.passages.some(p=>p.text.includes(quote)))
        return {evidenceQuote:quote.slice(0,260),evidenceArticle:articleId};
    }
  }
  return null;
}

export async function classifyFilings(queue,{key,limit=8,classify=classifyCatalyst,now=Date.now,
  wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),spacingMs=classify===classifyCatalyst?9000:0}={}){
  const selected=queue.slice(0,limit),outcomes=[];
  if(!key)return {events:[],attempted:0,unavailable:selected.length,reason:'classifier unavailable'};
  // Spread the eight calls across three batches to allow token replenishment.
  // Reserve time for provider reads and persistence inside the 55s worker limit.
  const started=now();
  let retries=0,pauseUntil=0;
  async function run([symbol,rows]){
    const articles=rows.slice(0,10).map((r,index)=>({passages:filingPassages(r,index+1),title:'[OFFICIAL NSE FILING] '+r.subject,
      excerpt:r.excerpt||'',url:r.url,publishedAt:r.ms,source:'nse-filing'}));
    try{
      const diagnostics={};
      const response=await classify(symbol,articles,key,diagnostics);
      if(!response&&diagnostics.failure==='http_429'){
        const delay=(diagnostics.retryAfterMs||4000)+250;
        pauseUntil=Math.max(pauseUntil,now()+delay);
        return {failed:true,reason:'http_429'};
      }
      if(!response)return {failed:true,reason:diagnostics.failure||'no_response'};
      const scored=scoreCatalyst(response,articles,now());
      if(!scored.negative&&!scored.hasCatalyst)return {};
      const sources=scored.evidence.map(e=>rows[e.articleId-1]);
      if(!sources.length||sources.some(r=>!filingURL(r?.url)))return {missingLink:true};
      const eventId=[...new Set(sources.map(r=>r.filingId))].sort().join(';');
      const sourceText=sources.map(s=>[s.subject,s.excerpt].filter(Boolean).join(' '));
      const extract=k=>typeof response[k]==='string'&&response[k].trim()&&sourceText.some(text=>text.includes(response[k]))?response[k].slice(0,160):null;
      const proof=supportingEvidence(response,scored,articles);
      if(!proof)return {unsupported:true};
      const terms={...proof,amount:extract('order_value'),guidance:extract('guidance'),effectiveDate:extract('effective_date'),
        uncertainty:String(response.uncertainty||'').slice(0,160)};
      if(!scored.negative&&String(response.direction).toLowerCase().trim()!=='bullish')
        return {unsupported:true};
      if(['government order','large contract','contract win'].includes(scored.type)&&
        (!/award|contract|purchase order|work order|government order|bagging|supply order/i.test(terms.evidenceQuote)||
         /tax demand|penalty|adjudication|show cause|cancellation/i.test(terms.evidenceQuote)))
        return {unsupported:true};
      if(scored.type==='sebi action'&&(!/SEBI/i.test(terms.evidenceQuote)||
        !/penalty|sanction|fine|barred|prohibit|show cause|enforcement|investigation/i.test(terms.evidenceQuote)))
        return {unsupported:true};
      if(scored.type==='earnings beat'&&!/consensus|estimat|expectation|forecast/i.test(terms.evidenceQuote))
        return {unsupported:true};
      terms.annualSales=extract('annual_sales');
      const order=croreAmount(terms.amount),sales=croreAmount(terms.annualSales);
      terms.orderPctOfSales=order&&sales&&sourceText.some(s=>s.includes(terms.amount)&&s.includes(terms.annualSales))
        ?Math.round(order/sales*10000)/100:null;
      return {event:{...scored,symbol,eventId,terms,summary:String(scored.summary||'').slice(0,500),
        classifiedAt:new Date(now()).toISOString(),ingestedAt:sources[0].ingestedAt??null}};
    }catch{return {failed:true};}
  }
  for(let i=0;i<selected.length;i+=3){
    const delay=Math.max(started+Math.floor(i/3)*spacingMs,pauseUntil)-now();
    if(delay>0&&now()+delay-started<=26000)await wait(delay);
    if(now()<pauseUntil||now()-started>26000){
      outcomes.push(...selected.slice(i).map(()=>({failed:true,reason:'deadline',skipped:true})));
      break;
    }
    const batch=await Promise.all(selected.slice(i,i+3).map(run));
    outcomes.push(...batch);
  }
  // Retry only rate-limited companies, once each, with a hard ten-call cap.
  for(let i=0;i<outcomes.length&&retries<2;i++){
    if(outcomes[i].reason!=='http_429')continue;
    const next=Math.max(pauseUntil,now());
    if(next-started>26000)break;
    if(next>now())await wait(next-now());
    if(now()<pauseUntil||now()-started>26000)break;
    retries++;
    outcomes[i]=await run(selected[i]);
  }
  return {events:outcomes.flatMap(o=>o.event?[o.event]:[]),attempted:outcomes.filter(o=>!o.skipped).length,retries,
    failures:outcomes.filter(o=>o.failed).map(o=>o.reason||'provider_failure'),
    unreviewed:queue.slice(limit).map(([symbol])=>symbol),
    unsupported:outcomes.filter(o=>o.unsupported).length,abstained:outcomes.filter(o=>!Object.keys(o).length).length,
    unavailable:outcomes.filter(o=>o.failed).length,missingLink:outcomes.filter(o=>o.missingLink).length};
}
