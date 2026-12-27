const crypto=require("crypto");
const {env,readSession,db,json}=require("../lib/api");
const {skinsflow}=require("../lib/skinsflow");
module.exports.config={api:{bodyParser:false}};

let cs2ImageMapPromise=null;
function normalizeImageName(value){
 return String(value||"").normalize("NFKC").toLowerCase()
  .replace(/^★\s*/,"").replace(/^stattrak™?\s*/,"").replace(/^souvenir\s*/,"")
  .replace(/\s*\((factory new|minimal wear|field-tested|well-worn|battle-scarred)\)$/i,"")
  .replace(/\s+/g," ").trim();
}
async function loadCs2ImageMap(){
 if(!cs2ImageMapPromise){
  cs2ImageMapPromise=(async()=>{
   const response=await fetch("https://raw.githubusercontent.com/0xM14N/cs2-item-icons-csgoroll/main/cs2-item-icons.json");
   if(!response.ok)throw new Error("CS2 image catalog HTTP "+response.status);
   const source=await response.json(),exact=new Map(),normalized=new Map();
   for(const [name,url] of Object.entries(source||{})){
    if(typeof url!=="string"||!url.startsWith("https://"))continue;
    exact.set(name.normalize("NFKC").toLowerCase().trim(),url);
    const key=normalizeImageName(name);if(key&&!normalized.has(key))normalized.set(key,url);
   }
   return {exact,normalized};
  })().catch(error=>{cs2ImageMapPromise=null;throw error;});
 }
 return cs2ImageMapPromise;
}
async function attachNewSkinImages(items){
 if(!items.length)return {matched:0,failed:false};
 try{
  const map=await loadCs2ImageMap();let matched=0;
  for(const item of items){
   const name=String(item.name||"");
   const url=map.exact.get(name.normalize("NFKC").toLowerCase().trim())||map.normalized.get(normalizeImageName(name));
   if(url){item.image_url=url;matched++;}
  }
  return {matched,failed:false};
 }catch(error){
  console.error("New CS2 skin image lookup failed:",error);
  return {matched:0,failed:true};
 }
}

function readRawBody(req){return new Promise((resolve,reject)=>{const chunks=[];let size=0;req.on("data",chunk=>{size+=chunk.length;if(size>1024*1024){reject(new Error("Payload too large"));req.destroy();return;}chunks.push(chunk)});req.on("end",()=>resolve(Buffer.concat(chunks)));req.on("error",reject)});}
function validTradeUrl(value){try{const u=new URL(value);return u.protocol==="https:"&&u.hostname==="steamcommunity.com"&&u.pathname==="/tradeoffer/new/"&&/^[0-9]+$/.test(u.searchParams.get("partner")||"")&&/^[A-Za-z0-9_-]{5,64}$/.test(u.searchParams.get("token")||"")}catch{return false}}
function verifySignature(rawBody,header,secret){if(!header)return false;const parts=header.split(",").map(x=>x.trim().split("=",2));const timestamp=parts.find(([k])=>k==="t")?.[1],signatures=parts.filter(([k])=>k==="v1").map(([,v])=>v);if(!timestamp||!/^[0-9]+$/.test(timestamp)||!signatures.length||Math.abs(Date.now()/1000-Number(timestamp))>300)return false;const expected=crypto.createHmac("sha256",secret).update(timestamp+".").update(rawBody).digest("hex"),expectedBuffer=Buffer.from(expected,"hex");return signatures.some(sig=>{if(!/^[a-f0-9]{64}$/i.test(sig))return false;const supplied=Buffer.from(sig,"hex");return supplied.length===expectedBuffer.length&&crypto.timingSafeEqual(expectedBuffer,supplied)})}

module.exports=async function(req,res){
 const path=Array.isArray(req.query.path)?req.query.path.join("/"):String(req.query.path||"");
 if(path==="market/items"||path==="market/search"){
  if(req.method!=="GET")return json(res,405,{error:"Method not allowed"});
  try{const q=new URLSearchParams();const game=["cs2","dota2","rust"].includes(String(req.query.game||"cs2"))?String(req.query.game||"cs2"):"cs2";q.set("game",game);
   if(path==="market/items"){const result=await skinsflow("/market/items?"+q.toString());res.setHeader("Cache-Control","s-maxage=60, stale-while-revalidate=120");return json(res,200,{...result.data,mode:result.mode})}
   for(const key of ["name","names[]","price_from","price_to","float_from","float_to","only_unlocked","sort_by","limit","offset","cursor"]){const v=req.query[key];if(typeof v==="string"&&v.length&&v.length<=200)q.set(key,v)}
   const delivery=req.query["delivery_types[]"]||req.query.delivery_types;if(delivery){const values=Array.isArray(delivery)?delivery:String(delivery).split(",");for(const v of values)if(["1","2"].includes(String(v)))q.append("delivery_types[]",String(v))}
   const result=await skinsflow("/market/search?"+q.toString());res.setHeader("Cache-Control","s-maxage=15, stale-while-revalidate=30");return json(res,200,{...result.data,mode:result.mode})
  }catch(error){console.error("SkinsFlow market:",error);return json(res,error.status||502,{error:error.code||"market_unavailable",message:error.message})}
 }
 if(path==="prices/refresh"){
  if(req.method!=="POST")return json(res,405,{error:"Method not allowed"});
  try{
   const supplied=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"");
   const expected=env("IMAGE_SYNC_SECRET");
   const a=Buffer.from(supplied),b=Buffer.from(expected);
   if(a.length!==b.length||!crypto.timingSafeEqual(a,b))return json(res,401,{error:"Unauthorized"});
   const market=await skinsflow("/market/items?game=cs2");
   const marketRows=Array.isArray(market.data&&market.data.data)?market.data.data:[];
   if(!marketRows.length)throw new Error("SkinsFlow returned an empty CS2 price list");
   const prices=new Map();
   const maxPriceRub=2000000,usdToRub=82.5556,maxPriceUsd=maxPriceRub/usdToRub;
   for(const row of marketRows){
    const name=String(row.name||row.market_hash_name||"").trim(),price=Number(row.price_usd);
    if(name&&Number.isFinite(price)&&price>0&&price*usdToRub<=maxPriceRub)prices.set(name.toLowerCase(),{name,price_usd:price});
   }
   const local=await db("items?select=id,name,skinsflow_item_id,skinsflow_game&skinsflow_game=eq.cs2&limit=10000");
   const knownIds=new Set((local||[]).map(x=>Number(x.skinsflow_item_id)).filter(Number.isSafeInteger));
   const normalizeExactName=value=>String(value||"").normalize("NFKC").toLowerCase().trim();
   const knownNames=new Set((local||[]).map(x=>normalizeExactName(x.name)).filter(Boolean));
   // Prioritize expensive live offers first: /market/items is grouped and ordered
   // by source defaults, so it can hide rare high-value items beyond the first batch.
   const missingNames=[],seenNames=new Set();
   const addCandidate=(name,priceUsd)=>{
    const key=normalizeExactName(name),price=Number(priceUsd);
    if(!name||!key||!Number.isFinite(price)||price<=0||price*usdToRub<10||price*usdToRub>maxPriceRub||knownNames.has(key)||seenNames.has(key))return;
    seenNames.add(key);missingNames.push(String(name).trim());
   };
   // Scan descending live offers from $300 up to the configured RUB ceiling.
   // Cursor paging is bounded; each cycle still imports at most 200 new names.
   let highCursor=null;
   for(let page=0;page<4&&missingNames.length<200;page++){
    const q=new URLSearchParams({game:"cs2",price_from:"300",price_to:String(maxPriceUsd),sort_by:"-price"});
    if(highCursor)q.set("cursor",highCursor);
    const result=await skinsflow("/market/search?"+q.toString());
    const rows=Array.isArray(result.data&&result.data.data)?result.data.data:[];
    for(const offer of rows)addCandidate(String(offer.name||""),offer.price_usd);
    highCursor=result.data&&result.data.next_cursor||null;
    if(!highCursor||!rows.length)break;
   }
   // Fill remaining slots with the highest-priced names from the grouped feed.
   const sortedMarketRows=[...marketRows].sort((a,b)=>Number(b.price_usd||0)-Number(a.price_usd||0));
   for(const row of sortedMarketRows){
    if(missingNames.length>=200)break;
    addCandidate(String(row.name||row.market_hash_name||""),row.price_usd);
   }
   const offers=[];
   for(let offset=0;offset<missingNames.length;offset+=100){
    const q=new URLSearchParams({game:"cs2"});
    for(const name of missingNames.slice(offset,offset+100))q.append("names[]",name);
    const result=await skinsflow("/market/search?"+q.toString());
    for(const offer of Array.isArray(result.data&&result.data.data)?result.data.data:[])offers.push(offer);
   }
   const bestByName=new Map();
   for(const offer of offers){
    const name=String(offer.name||"").trim(),key=normalizeExactName(name),price=Number(offer.price_usd),itemId=Number(offer.item_id);
    if(!key||knownNames.has(key)||!Number.isSafeInteger(itemId)||itemId<=0||!Number.isFinite(price)||price<=0||price*usdToRub<10||price*usdToRub>maxPriceRub||knownIds.has(itemId))continue;
    const previous=bestByName.get(key);
    if(!previous||price<previous.skinsflow_price_usd)bestByName.set(key,{skinsflow_game:"cs2",skinsflow_item_id:itemId,name:name.slice(0,200),skinsflow_price_usd:price,skinsflow_synced_at:new Date().toISOString(),market_price_kopecks:Math.max(1,Math.round(price*usdToRub*100)),active:true});
   }
   const newItems=Array.from(bestByName.values());
   // A new catalog row is eligible only when its own item-name match produced an HTTPS image.
   const imageResult=await attachNewSkinImages(newItems);
   const verifiedItems=newItems.filter(item=>typeof item.image_url==="string"&&item.image_url.startsWith("https://"));
   if(verifiedItems.length)await db("items?on_conflict=skinsflow_game,skinsflow_item_id",{method:"POST",body:JSON.stringify(verifiedItems),headers:{Prefer:"resolution=merge-duplicates,return=minimal"}});
   const updates=[];
   for(const item of local||[]){
    const p=prices.get(String(item.name||"").trim().toLowerCase());
    if(item.skinsflow_item_id&&p)updates.push({name:item.name,price_usd:p.price_usd});
   }
   let updated=0;
   if(updates.length){
    const result=await db("rpc/refresh_item_market_prices",{method:"POST",body:JSON.stringify({p_items:updates,p_usd_to_rub:82.5556})});
    updated=Number(result)||updates.length;
   }
   return json(res,200,{updated,added:verifiedItems.length,images_added:imageResult.matched,image_lookup_failed:imageResult.failed,market_items:prices.size,matched:updates.length,mode:market.mode,market_updated_at:market.data.updated_at||null});
  }catch(error){console.error("SkinsFlow price refresh:",error);return json(res,error.status||502,{error:error.code||"price_refresh_failed",message:error.message})}
 }
 if(path==="purchases"){
  if(req.method!=="POST")return json(res,405,{error:"Method not allowed"});
  try{const raw=await readRawBody(req);let body={};try{body=raw.length?JSON.parse(raw.toString("utf8")):{}}catch{return json(res,400,{error:"Invalid JSON"})}
   const session=readSession(req);if(!session)return json(res,401,{error:"Steam sign-in required"});
   const itemId=Number(body.item_id),maxPrice=Number(body.max_price_usd),requestId=String(body.request_id||"");
   if(!Number.isSafeInteger(itemId)||itemId<=0)return json(res,400,{error:"Invalid item_id"});
   if(!Number.isFinite(maxPrice)||maxPrice<=0||maxPrice>100000)return json(res,400,{error:"Invalid max_price_usd"});
   if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId))return json(res,400,{error:"request_id must be a UUID"});
   const profiles=await db("profiles?steam_id=eq."+encodeURIComponent(session.steamId)+"&select=steam_id,steam_trade_url"),profile=profiles&&profiles[0];
   if(!profile||!validTradeUrl(profile.steam_trade_url||""))return json(res,400,{error:"Сначала сохрани действительную Steam Trade URL в профиле."});
   const customId="fc-"+session.steamId+"-"+requestId,existing=await db("skinsflow_purchases?custom_id=eq."+encodeURIComponent(customId)+"&select=custom_id,purchase_id,status,item_id,max_price_usd&limit=1");
   if(existing&&existing[0])return json(res,200,{purchase:existing[0],replayed:true});
   const result=await skinsflow("/market/purchases",{method:"POST",body:{custom_id:customId,trade_url:profile.steam_trade_url,max_price:Math.round(maxPrice*100)/100,item_id:itemId}}),p=result.data;
   await db("skinsflow_purchases",{method:"POST",body:JSON.stringify({custom_id:customId,steam_id:session.steamId,purchase_id:p.id||null,status:p.status||"unknown",item_id:itemId,item_name:p.item_name||null,max_price_usd:Math.round(maxPrice*100)/100,mode:result.mode,payload:p}),headers:{Prefer:"resolution=merge-duplicates,return=minimal"}});
   return json(res,result.status,{purchase:p,mode:result.mode});
  }catch(error){console.error("SkinsFlow purchase:",error);return json(res,error.status||502,{error:error.code||"purchase_failed",message:error.message})}
 }
 if(path==="webhook"){
  if(req.method!=="POST")return json(res,405,{error:"Method not allowed"});
  try{const raw=await readRawBody(req);if(!verifySignature(raw,req.headers["skinsflow-signature"],env("SKINSFLOW_WEBHOOK_SECRET")))return json(res,400,{error:"Invalid webhook signature"});
   let event;try{event=JSON.parse(raw.toString("utf8"))}catch{return json(res,400,{error:"Invalid JSON"})}
   const eventId=event.event_id,deliveryId=event.id,eventType=event.event||"unknown";if(typeof eventId!=="string"||!eventId)return json(res,400,{error:"Missing event_id"});
   await db("skinsflow_webhook_events",{method:"POST",body:JSON.stringify({event_id:eventId,delivery_id:typeof deliveryId==="string"?deliveryId:null,event_type:String(eventType).slice(0,120),livemode:event.livemode===true,payload:event}),headers:{Prefer:"resolution=ignore-duplicates,return=minimal"}});
   const data=event.data||{};if(String(eventType).startsWith("purchase.")&&typeof data.custom_id==="string")await db("skinsflow_purchases?custom_id=eq."+encodeURIComponent(data.custom_id),{method:"PATCH",body:JSON.stringify({purchase_id:data.id||null,status:data.status||String(eventType).slice("purchase.".length),item_name:data.item_name||null,payload:data,updated_at:new Date().toISOString()})});
   return json(res,200,{received:true});
  }catch(error){console.error("SkinsFlow webhook error:",error);return json(res,500,{error:"Webhook processing failed"})}
 }
 return json(res,404,{error:"Unknown SkinsFlow endpoint"});
};