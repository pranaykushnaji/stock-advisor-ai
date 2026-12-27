import test from 'node:test';
import assert from 'node:assert/strict';
import {requireCronAuth} from '../api/_cron-auth.js';
import {runWatchdog} from '../scripts/cron-watchdog.js';
import {classifyCatalyst} from '../api/_catalyst.js';
import {morningResearch} from '../api/_paper-morning.js';

test('watchdog credential requires opt-in, paper mode, POST and a bearer header',()=>{
  const env=process.env;
  const res={status(s){this.code=s;return this;},json(){}};
  const req={method:'POST',headers:{authorization:'Bearer backup'}};
  const allowed=(r=req)=>requireCronAuth(r,res,{paperWatchdog:true});
  try{
    process.env={...env,CRON_SECRET:'primary',PAPER_WATCHDOG_SECRET:'backup',PAPER_SIMULATION_ENABLED:'true'};
    assert.equal(allowed(),true);
    assert.equal(requireCronAuth(req,res),false);
    assert.equal(allowed({...req,method:'GET'}),false);
    assert.equal(allowed({...req,headers:{},query:{key:'backup'}}),false);
    assert.equal(allowed({...req,headers:{authorization:'backup'}}),false);
    process.env.PAPER_SIMULATION_ENABLED='false';
    assert.equal(allowed(),false);
    assert.equal(requireCronAuth({...req,headers:{authorization:'Bearer primary'}},res),true);
    delete process.env.CRON_SECRET;
    assert.equal(allowed(),false);
  }finally{process.env=env;}
});

test('paper verification never persists classification results',async()=>{
  const now=()=>new Date('2026-12-28T08:05:00+05:30');
  const snapshot={fetchedAt:now().toISOString(),diag:{announcements:true,surveillance:true},
    data:{surveillance:[],announcements:[{symbol:'ABC',date:'28-Dec-2026 07:30:00',
      url:'https://nsearchives.nseindia.com/corporate/sample.pdf',subject:'Government order of INR 85 crore'}]}};
  const result=await morningResearch({env:{GROQ_API_KEY:'fixture'},now,diagnostic:true,
    registry:async()=>({members:[{symbol:'ABC',marketCapBucket:'mid',instrumentKey:'NSE_EQ|ABC'}]}),
    read:async path=>path.includes('snapshot')?snapshot:{positions:[]},
    classify:async()=>({direction:'bullish',catalyst_type:'government order',confidence:95,impact_score:9,
      supporting_quote:'Government order',evidence_article_ids:[1]}),save:async()=>assert.fail()});
  assert.equal(result.events,1);assert.equal(result.usable,1);assert.equal(result.writes,0);assert.equal(result.coverage.linkedCandidates,1);
});

test('full production check validates paper flags, fees, data availability and zero writes',async()=>{
  const scan={status:'ready',mode:'experimental-paper-only',ordersExecuted:0,dailyInvestment:null,quotesRequested:4,
    quotesReceived:4,pipeline:{safetyReady:true,timestamped:4},candleAccess:{historicalDaily:60}};
  const research={events:1,usable:1,status:'checked',paperTrading:true,ordersExecuted:0,writes:0,coverage:{attempted:2,unavailable:0,linkedCandidates:2}};
  const opts={env:{PAPER_WATCHDOG_SECRET:'backup',CHECK_PIPELINE:'true'},log:()=>{},
    fetchImpl:async (url,options)=>{
      assert.equal(options.headers.Authorization,'Bearer backup');
      assert.equal(JSON.parse(options.body).mode,'health');
      return Response.json(url.endsWith('/premarket')?research:scan);
    }};
  assert.equal(await runWatchdog(opts),0);
  research.writes=1;assert.equal(await runWatchdog(opts),1);
  research.writes=0;scan.mode='wrong';assert.equal(await runWatchdog(opts),1);
  scan.mode='experimental-paper-only';research.coverage.unavailable=1;assert.equal(await runWatchdog(opts),1);
});
test('classifier diagnostic records only provider status and detects truncated JSON',async()=>{
  const saved=global.fetch;
  try{
    for(const [result,failure] of [[new Response('',{status:429}),'http_429'],
      [Response.json({choices:[{finish_reason:'length',message:{content:'{}'}}]}),'truncated']]){
      global.fetch=async (url,opts)=>{
        const body=JSON.parse(opts.body);
        assert.equal(body.response_format.type,'json_object');return result;
      };
      const meta={};
      assert.equal(await classifyCatalyst('ABC',[{title:'Report'}],'fixture',meta),null);
      assert.deepEqual(meta,{failure});
    }
  }finally{global.fetch=saved;}
});

test('classifier respects retry-after, spaces batches, and limits retries to the worker deadline',async()=>{
  const {classifyFilings}=await import('../api/_filing-research.js');
  let ms=0;
  const calls=[];
  const queue=Array.from({length:8},(_,i)=>['S'+i,[{ms:0,subject:'Contract update'}]]);
  const options={key:'fixture',now:()=>ms,wait:async delay=>{ms+=delay;},spacingMs:9000,
    classify:async(symbol,articles,key,metrics)=>{
      calls.push([symbol,ms]);
      if(ms===18000){
        metrics.failure='http_429';metrics.retryAfterMs=2000;return null;
      }
      return {};
    }};
  const summary=await classifyFilings(queue,options);
  assert.equal(summary.retries,2);assert.equal(summary.unavailable,0);
  assert.equal(calls.length,10);assert.deepEqual(calls.map(x=>x[1]),[0,0,0,9000,9000,9000,18000,18000,20250,20250]);
  const late=await classifyFilings(queue,{...options,classify:async(s,a,k,d)=>{
    d.failure='http_429';d.retryAfterMs=70000;return null;
  }});
  assert.equal(late.retries,0);assert.equal(late.attempted,3);assert.equal(late.unavailable,8);
});
