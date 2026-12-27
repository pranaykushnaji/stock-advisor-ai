// Optional text extraction on the NSE snapshot runner. Only official NSE PDFs
// and bounded public text excerpts, no credentials or third-party PDF service.
import {execFile} from 'node:child_process';
import {filingURL} from '../api/_filing-research.js';
export async function filingExcerpt(url,fetchImpl=fetch){
  const source=filingURL(url);
  if(!source||!new URL(source).pathname.toLowerCase().endsWith('.pdf'))return null;
  try{
    const response=await fetchImpl(source,{redirect:'error',signal:AbortSignal.timeout(4500)});
    if(!response.ok||Number(response.headers.get('content-length'))>4e6)return null;
    const parts=[];
    let size=0;
    for await(const b of response.body){
      size+=b.length;
      if(size>4e6)return null;
      parts.push(b);
    }
    const pdf=Buffer.concat(parts);
    if(pdf.subarray(0,5).toString()!=='%PDF-')return null;
    const text=await new Promise((resolve,reject)=>{
      const child=execFile('pdftotext',['-f','1','-l','5','-','-'],{timeout:3000,maxBuffer:180000},
        (err,stdout)=>err?reject(err):resolve(stdout));
      child.stdin.on('error',reject);
      child.stdin.end(pdf);
    });
    const normalized=text.replace(/\s+/g,' ').trim();
    const i=normalized.search(/crore|order value|letter of award|guidance|effective date|contract value|regulatory approval/i);
    return normalized.slice(Math.max(0,i-550),Math.max(0,i-550)+1800)||null;
  }catch{return null;}
}
