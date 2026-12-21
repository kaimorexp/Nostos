#!/usr/bin/env node
// Builds scripture.json from authoritative sources so no verse or ayah is ever typed by hand.
//   node build-scripture.mjs                      -> writes scripture.json
//   node build-scripture.mjs --verify scripture.json  -> re-fetches every passage and compares (exit 1 on any difference)
// Bible: King James Version (public domain) via bible-api.com.  Quran: Marmaduke Pickthall translation via api.alquran.cloud (en.pickthall).
import fs from "node:fs";
import {fileURLToPath} from "node:url";
const sleep=(ms)=>new Promise((r)=>setTimeout(r,ms));
export const clean=(t)=>String(t||"").replace(/<[^>]*>/g," ").replace(/¶/g,"").replace(/\s+/g," ").trim();
export const norm=(t)=>clean(t).toLowerCase().replace(/[’‘`]/g,"'").replace(/[“”]/g,'"');
export function parseBibleRef(ref){const m=/^((?:[1-3] )?[A-Za-z ]+?) (\d+):(\d+)(?:-(\d+))?$/.exec(String(ref).trim());if(!m)throw new Error("bad Bible reference: "+ref);return {book:m[1],ch:+m[2],v1:+m[3],v2:m[4]?+m[4]:+m[3]}}
export function parseQuranRef(ref){const m=/^(\d+):(\d+)(?:-(\d+))?$/.exec(String(ref).trim());if(!m)throw new Error("bad Quran reference: "+ref);return {s:+m[1],a1:+m[2],a2:m[3]?+m[3]:+m[2]}}
export async function fetchBible(ref,f=fetch){
  const p=parseBibleRef(ref),r=await f("https://bible-api.com/"+ref.replace(/ /g,"+")+"?translation=kjv");
  if(!r.ok)throw new Error("bible-api HTTP "+r.status+" for "+ref);
  const j=await r.json();if(j.error)throw new Error("bible-api: "+j.error);
  if(!Array.isArray(j.verses)||!j.verses.length)throw new Error("no verses returned for "+ref);
  const text=clean(j.verses.map((v)=>v.text).join(" "));if(text.length<8)throw new Error("empty text for "+ref);
  const first=j.verses[0],last=j.verses[j.verses.length-1];
  return {ref:j.reference||ref,book:first.book_name||p.book,ch:first.chapter||p.ch,v:first.verse===last.verse?String(first.verse):first.verse+"-"+last.verse,text};
}
export async function fetchQuran(ref,f=fetch,delay=0){
  const p=parseQuranRef(ref);let text="",name="",num=p.s;
  for(let a=p.a1;a<=p.a2;a++){
    const url="https://api.alquran.cloud/v1/ayah/"+p.s+":"+a+"/en.pickthall";
    let r;
    for(let attempt=0;attempt<6;attempt++){
      r=await f(url);
      if(r.ok)break;
      if(r.status!==429&&r.status<500)throw new Error("alquran.cloud HTTP "+r.status+" for "+p.s+":"+a);
      if(attempt===5)throw new Error("alquran.cloud HTTP "+r.status+" for "+p.s+":"+a+" after retries");
      const retryAfter=Number(r.headers?.get?.("retry-after"));
      const wait=Number.isFinite(retryAfter)&&retryAfter>0?Math.min(retryAfter*1000,30000):Math.min(1000*(2**attempt),16000);
      await sleep(wait);
    }
    const j=await r.json();if(!(j&&j.code===200&&j.data&&j.data.text))throw new Error("bad response for "+p.s+":"+a);
    text+=(text?" ":"")+clean(j.data.text);name=(j.data.surah&&(j.data.surah.englishName||j.data.surah.name))||name;num=(j.data.surah&&j.data.surah.number)||num;
    if(delay)await sleep(delay);
  }
  if(text.length<8)throw new Error("empty text for "+ref);
  return {ref:name+" "+p.s+":"+(p.a1===p.a2?p.a1:p.a1+"-"+p.a2),surah:name,surahNo:num,ayah:p.a1===p.a2?String(p.a1):p.a1+"-"+p.a2,text};
}
export function validate(out){
  const errs=[];for(const k of ["christian","muslim"]){const b=out[k];if(!b||!b.translation||!b.items)errs.push(k+": missing block");else{const seen=new Set();for(const it of b.items){if(!it.ref||!it.text||it.text.length<8||/[<>]/.test(it.text))errs.push(k+": bad item "+(it.ref||"?"));if(seen.has(it.ref))errs.push(k+": duplicate "+it.ref);seen.add(it.ref);if(!Array.isArray(it.themes)||!it.themes.length)errs.push(k+": no themes "+it.ref)}}}
  return errs;
}
export async function build({refs,fetchImpl=fetch,delay=2300,maxLen=380}){
  const out={version:1,generated:new Date().toISOString().slice(0,10),
    christian:{translation:"King James Version (KJV)",short:"KJV",license:"Public domain",source:"bible-api.com (KJV)",origin:"verified-build",items:[]},
    muslim:{translation:"The Meaning of the Glorious Koran",translator:"Marmaduke Pickthall (1930)",short:"Pickthall",license:"Public domain",source:"api.alquran.cloud, edition en.pickthall",origin:"verified-build",items:[]}};
  const skipped=[];
  for(const r of refs.christian||[]){try{const b=await fetchBible(r.ref,fetchImpl);if(b.text.length>maxLen)skipped.push([r.ref,"longer than "+maxLen+" characters"]);else if(!out.christian.items.some((x)=>x.ref===b.ref))out.christian.items.push({...b,themes:r.themes})}catch(e){skipped.push([r.ref,e.message])}if(delay)await sleep(delay)}
  for(const r of refs.muslim||[]){try{const b=await fetchQuran(r.ref,fetchImpl,Math.min(delay,300));if(b.text.length>maxLen)skipped.push([r.ref,"longer than "+maxLen+" characters"]);else if(!out.muslim.items.some((x)=>x.ref===b.ref))out.muslim.items.push({...b,themes:r.themes})}catch(e){skipped.push([r.ref,e.message])}}
  return {out,skipped};
}
export async function verify(data,{fetchImpl=fetch,delay=2300}={}){
  const bad=[];
  for(const it of data.christian.items){const b=await fetchBible(it.ref,fetchImpl);if(norm(b.text)!==norm(it.text))bad.push({ref:it.ref,stored:it.text,source:b.text});if(delay)await sleep(delay)}
  for(const it of data.muslim.items){const m=it.ref.match(/(\d+):(\d+(?:-\d+)?)$/);const b=await fetchQuran(m[1]+":"+m[2],fetchImpl,Math.min(delay,500));if(norm(b.text)!==norm(it.text))bad.push({ref:it.ref,stored:it.text,source:b.text})}
  return bad;
}
async function main(){
  const a=process.argv.slice(2),arg=(k,d)=>{const i=a.indexOf(k);return i>=0?a[i+1]:d};
  const refs=JSON.parse(fs.readFileSync(arg("--refs","scripture-refs.json"),"utf8"));
  if(a.includes("--verify")){const f=arg("--verify","scripture.json"),data=JSON.parse(fs.readFileSync(f,"utf8"));
    const bad=await verify(data);if(bad.length){console.error("VERIFY FAILED for "+bad.length+" passage(s):");bad.forEach((b)=>console.error(" - "+b.ref+"\n   stored: "+b.stored+"\n   source: "+b.source));process.exit(1)}
    console.log("VERIFIED: all "+(data.christian.items.length+data.muslim.items.length)+" passages match their source.");return}
  const {out,skipped}=await build({refs});const errs=validate(out);
  if(errs.length){console.error(errs.join("\n"));process.exit(1)}
  if(out.christian.items.length<40||out.muslim.items.length<40){console.error("Too few passages fetched (christian "+out.christian.items.length+", muslim "+out.muslim.items.length+"). Not overwriting scripture.json.");skipped.forEach((s)=>console.error(" skipped "+s[0]+": "+s[1]));process.exit(1)}
  fs.writeFileSync(arg("--out","scripture.json"),JSON.stringify(out,null,1));
  console.log("Wrote "+out.christian.items.length+" Bible passages and "+out.muslim.items.length+" Quran passages. Skipped "+skipped.length+".");skipped.forEach((s)=>console.log(" skipped "+s[0]+": "+s[1]));
}
if(process.argv[1]===fileURLToPath(import.meta.url))main().catch((e)=>{console.error(e.message);process.exit(1)});
