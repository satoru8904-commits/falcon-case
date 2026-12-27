const {readSession,db,json,env}=require("../lib/api");
const {skinsflow}=require("../lib/skinsflow");

function readUsdPrice(x){
 for(const key of ["price_usd","min_price_usd","lowest_price_usd","min_price","lowest_price","price"]){
  const raw=x&&x[key];
  if(raw!==undefined&&raw!==null&&raw!==""&&Number.isFinite(Number(raw))&&Number(raw)>0)return Number(raw);
 }
 return NaN;
}


const skinCatalogCache={promise:null};
function normalizeSkinName(value){
 return String(value||"").normalize("NFKC").toLowerCase().replace(/^★\s*/,"").replace(/^stattrak™?\s*/,"").replace(/^souvenir\s*/,"").replace(/\s*\((factory new|minimal wear|field-tested|well-worn|battle-scarred)\)$/i,"").replace(/\s+/g," ").trim();
}
function uniqueNamePriceRows(rows){
 const selected=new Map();
 for(const row of rows||[]){
  const name=String(row.name||"").normalize("NFKC").trim().toLowerCase().replace(/\\s+/g," ");
  const price=Number(row.market_price_kopecks);
  if(!name||!Number.isFinite(price))continue;
  const old=selected.get(name);
  if(!old||(!old.image_url&&row.image_url)||(Number(row.market_price_kopecks)<Number(old.market_price_kopecks)))selected.set(name,row);
 }
 return [...selected.values()];
}
async function loadSkinImageCatalog(){
 if(!skinCatalogCache.promise){
  skinCatalogCache.promise=(async()=>{
   const base="https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/";
   const files=["skins.json","stickers.json","agents.json","crates.json","collectibles.json","patches.json","graffiti.json","keychains.json"];
   const map=new Map();
   await Promise.all(files.map(async file=>{
    try{
     const response=await fetch(base+file,{headers:{Accept:"application/json"}});
     if(!response.ok)throw new Error(file+" HTTP "+response.status);
     const rows=await response.json();
     for(const row of Array.isArray(rows)?rows:[]){
      const image=typeof row.image==="string"&&row.image.startsWith("https://")?row.image:null;
      if(!image)continue;
      const keys=[row.name,row.market_hash_name].filter(Boolean);
      for(const key of keys){
       const exact=String(key||"").normalize("NFKC").toLowerCase().replace(/\\s+/g," ").trim();
       const normalized=normalizeSkinName(key);
       if(exact&&!map.has("exact:"+exact))map.set("exact:"+exact,image);
       if(normalized&&!map.has("base:"+normalized))map.set("base:"+normalized,image);
      }
     }
    }catch(error){console.warn("CS2 image catalog source failed:",file,error.message);}
   }));
   return map;
  })();
 }
 return skinCatalogCache.promise;
}
async function steamImage(name){
 try{
  const map=await loadSkinImageCatalog();
  const exact=String(name||"").normalize("NFKC").toLowerCase().replace(/\s+/g," ").trim();
  const normalized=normalizeSkinName(name);
  return map.get("exact:"+exact)||map.get("base:"+normalized)||null;
 }catch(error){console.warn("CS2 catalog image lookup failed for",name,error&&error.message);return null;}
}
async function lookupImages(req,res){
 if(req.method!=="POST")return json(res,405,{error:"Method not allowed"});
 const session=readSession(req);if(!session)return json(res,401,{error:"Steam sign-in required"});
 const ids=[...new Set((req.body&&Array.isArray(req.body.ids)?req.body.ids:[]).map(Number).filter(Number.isSafeInteger))].slice(0,36);
 if(!ids.length)return json(res,200,{images:[]});
 const rows=await db("items?id=in.("+ids.join(",")+")&skinsflow_game=eq.cs2&active=eq.true&select=id,name,image_url");
 const missing=(rows||[]).filter(x=>!x.image_url);
 const images=[];
 // Resolve a small batch with two workers to avoid Steam Market rate limits.
 // Successful image URLs are persisted in public.items.image_url.
 let nextImage=0;
 async function imageWorker(){
  while(nextImage<missing.length){
   const row=missing[nextImage++];
   const image=await steamImage(row.name);
   if(image)await db("items?id=eq."+encodeURIComponent(row.id),{method:"PATCH",body:JSON.stringify({image_url:image}),headers:{Prefer:"return=minimal"}});
   images.push({id:row.id,image_url:image});
  }
 }
 await Promise.all(Array.from({length:Math.min(2,missing.length)},()=>imageWorker()));
 return json(res,200,{images});
}
let usdRubCache={rate:0,expiresAt:0};
async function usdRubRate(){
 if(usdRubCache.rate>0&&usdRubCache.expiresAt>Date.now())return usdRubCache.rate;
 const response=await fetch("https://open.er-api.com/v6/latest/USD");
 if(!response.ok)throw new Error("Не удалось получить курс USD/RUB");
 const data=await response.json(),rate=Number(data&&data.rates&&data.rates.RUB);
 if(!Number.isFinite(rate)||rate<=0)throw new Error("Некорректный курс USD/RUB");
 usdRubCache={rate,expiresAt:Date.now()+60*60*1000};
 return rate;
}
async function catalog(req,res){
 if(req.method!=="GET")return json(res,405,{error:"Method not allowed"});
 const session=readSession(req);if(!session)return json(res,401,{error:"Steam sign-in required"});
 const params=req.query||{};
 const name=String(params.name||"").trim().slice(0,80);
 const CATALOG_MIN_RUB=10,CATALOG_MAX_RUB=500000,CACHE_TTL_MS=120000;
 const requestedMin=params.min_price==null||String(params.min_price).trim()===""?CATALOG_MIN_RUB:Number(params.min_price);
 const requestedMax=params.max_price==null||String(params.max_price).trim()===""?CATALOG_MAX_RUB:Number(params.max_price);
 if(!Number.isFinite(requestedMin)||!Number.isFinite(requestedMax)||requestedMax<requestedMin)return json(res,400,{error:"Invalid price filter"});
 const minRub=Math.max(CATALOG_MIN_RUB,requestedMin),maxRub=Math.min(CATALOG_MAX_RUB,requestedMax);
 if(maxRub<minRub)return json(res,200,{items:[],inventory:[],market:{source:"SkinsFlow",mode:"live-market",game:"cs2",count:0,offers_synced:0}});
 const [profile,inventory]=await Promise.all([
  db("profiles?steam_id=eq."+encodeURIComponent(session.steamId)+"&select=balance_kopecks"),
  db("inventory?steam_id=eq."+encodeURIComponent(session.steamId)+"&status=eq.available&select=id,created_at,item:items!inner(id,name,image_url,market_price_kopecks,skinsflow_game)&item.skinsflow_game=eq.cs2&order=created_at.desc")
 ]);
 if(!profile||!profile[0])return json(res,404,{error:"Profile not found"});
 const cacheQuery="items?skinsflow_game=eq.cs2&active=eq.true&market_price_kopecks=gte."+Math.round(minRub*100)+"&market_price_kopecks=lte."+Math.round(maxRub*100)+"&select=id,name,image_url,market_price_kopecks,skinsflow_price_usd,skinsflow_item_id,skinsflow_synced_at&order=market_price_kopecks.asc";
 let providerError=null,offersSynced=0,mode="live-market";
 // Read every cached row in the selected price band; do not silently truncate at 1000.
 let cachedRows=[],cacheOffset=0,cachePage;
 do{
  cachePage=await db(cacheQuery,{headers:{Range:cacheOffset+"-"+(cacheOffset+999),"Range-Unit":"items"}});
  if(Array.isArray(cachePage)&&cachePage.length)cachedRows.push(...cachePage);
  cacheOffset+=1000;
 }while(Array.isArray(cachePage)&&cachePage.length===1000&&cacheOffset<20000);
 const cachedNewest=(cachedRows||[]).reduce((v,x)=>Math.max(v,Date.parse(x.skinsflow_synced_at||"")||0),0);
 // Reconcile every requested price band against live SkinsFlow offers.
 // A partially populated cache must never suppress discovery of missing market items.
 const hasCachedCatalog=!!(cachedRows&&cachedRows.length);
 let rate=0;
 {
 rate=await usdRubRate();
 // Query the exact price band requested by the visitor. The previous global
 // 300-item cache was biased toward cheap skins and hid expensive offers.
 try{
  let all=[],cursor="",pages=0;
  while(pages<50&&all.length<10000){
   const query=new URLSearchParams({game:"cs2",price_from:(minRub/rate).toFixed(4),price_to:(maxRub/rate).toFixed(4)});
   // SkinsFlow defaults filter-mode results to ascending price. Only send sort_by
   // when descending is explicitly requested; this avoids an unnecessary validator input.
   if(params.sort==="desc")query.set("sort_by","-price");
   if(cursor)query.set("cursor",cursor);
   const result=await skinsflow("/market/search?"+query.toString());
   const batch=Array.isArray(result.data&&result.data.data)?result.data.data:[];
   all.push(...batch);
   pages++;
   const next=String(result.data&&result.data.next_cursor||"");
   if(!next||next===cursor||!batch.length)break;
   cursor=next;
  }
  const unique=new Map();
  for(const x of all){
   const itemId=Number(x.item_id),price=readUsdPrice(x),itemName=String(x.name||x.market_hash_name||"").trim();
   if(!Number.isSafeInteger(itemId)||itemId<=0||!itemName||!Number.isFinite(price)||price<=0)continue;
   const rub=price*rate;if(rub<minRub||rub>maxRub)continue;
   const previous=unique.get(itemId);if(previous&&readUsdPrice(previous)<=price)continue;
   unique.set(itemId,x);
  }
  const syncedAt=new Date().toISOString();
  const offers=[...unique.values()].map(x=>({skinsflow_game:"cs2",skinsflow_item_id:Number(x.item_id),skinsflow_price_usd:readUsdPrice(x),skinsflow_synced_at:syncedAt,name:String(x.name||x.market_hash_name||"").trim().slice(0,200),image_url:(typeof x.image_url==="string"&&x.image_url.startsWith("https://")?x.image_url:(typeof x.image==="string"&&x.image.startsWith("https://")?x.image:(typeof x.icon_url==="string"&&x.icon_url.startsWith("https://")?x.icon_url:(typeof x.icon==="string"&&x.icon.startsWith("https://")?x.icon:null)))),market_price_kopecks:Math.max(1,Math.round(readUsdPrice(x)*rate*100)),active:true}));
  // Only import offers with a verified item-specific HTTPS image.
  const imageMap=await loadSkinImageCatalog();
  const imageOffers=offers.map(x=>{
   const supplied=[x.image_url,x.image,x.icon_url,x.icon].find(v=>typeof v==="string"&&v.startsWith("https://"));
   const exact=String(x.name||"").normalize("NFKC").toLowerCase().replace(/\\s+/g," ").trim();\n   const image=supplied||imageMap.get("exact:"+exact)||imageMap.get("base:"+normalizeSkinName(x.name));
   return image?{...x,image_url:image}:null;
  }).filter(Boolean);
  const existingNames=new Set((cachedRows||[]).map(x=>String(x.name||"").normalize("NFKC").trim().toLowerCase().replace(/\\s+/g," ")));
  const bestByName=new Map();
  for(const x of imageOffers){
   const key=String(x.name||"").normalize("NFKC").trim().toLowerCase().replace(/\\s+/g," ");
   const old=bestByName.get(key);
   if(!old||Number(x.market_price_kopecks)<Number(old.market_price_kopecks))bestByName.set(key,x);
  }
  const dedupedOffers=[...bestByName.entries()].filter(([key,x])=>!existingNames.has(key)||cachedRows.some(old=>Number(old.skinsflow_item_id)===Number(x.skinsflow_item_id))).map(([,x])=>x);
  if(dedupedOffers.length){
   await db("items?on_conflict=skinsflow_game,skinsflow_item_id",{method:"POST",body:JSON.stringify(dedupedOffers),headers:{Prefer:"resolution=merge-duplicates,return=minimal"}});
   offersSynced=dedupedOffers.length;
   // Re-read the expanded market cache so newly imported offers appear immediately.
   cachedRows=[];cacheOffset=0;
   do{
    cachePage=await db(cacheQuery,{headers:{Range:cacheOffset+"-"+(cacheOffset+999),"Range-Unit":"items"}});
    if(Array.isArray(cachePage)&&cachePage.length)cachedRows.push(...cachePage);
    cacheOffset+=1000;
   }while(Array.isArray(cachePage)&&cachePage.length===1000&&cacheOffset<20000);
  }
 }catch(error){providerError=error;console.error("SkinsFlow requested-range refresh failed; serving cached items:",error);}
 }
 // Bounded image backfill: resolve only exact catalog-name matches and persist HTTPS URLs.
 const missingImages=(cachedRows||[]).filter(x=>!x.image_url).slice(0,24);
 if(missingImages.length){
  const imageMap=await loadSkinImageCatalog();
  await Promise.all(missingImages.map(async row=>{
   const exact=String(row.name||"").normalize("NFKC").toLowerCase().replace(/\\s+/g," ").trim();\n   const image=imageMap.get("exact:"+exact)||imageMap.get("base:"+normalizeSkinName(row.name));
   if(!image)return;
   await db("items?id=eq."+encodeURIComponent(row.id),{method:"PATCH",body:JSON.stringify({image_url:image}),headers:{Prefer:"return=minimal"}});
   row.image_url=image;
  }));
 }
 const filters=[];
 filters.push("skinsflow_game=eq.cs2","active=eq.true","market_price_kopecks=gte."+Math.round(minRub*100),"market_price_kopecks=lte."+Math.round(maxRub*100));
 if(name.length>=3)filters.push("name=ilike.*"+encodeURIComponent(name.replace(/[,*()]/g,""))+"*");
 const rawItems=hasCachedCatalog?(cachedRows||[]).filter(x=>!name||String(x.name||"").toLowerCase().includes(name.toLowerCase())).sort((a,b)=>params.sort==="desc"?Number(b.market_price_kopecks)-Number(a.market_price_kopecks):Number(a.market_price_kopecks)-Number(b.market_price_kopecks)) : await db("items?"+filters.join("&")+"&select=id,name,image_url,market_price_kopecks,skinsflow_price_usd,skinsflow_item_id,skinsflow_synced_at&order=market_price_kopecks."+(params.sort==="desc"?"desc":"asc")+"&limit=1000");
 const items=uniqueNamePriceRows(rawItems);
 const newest=items&&items.length?items.reduce((v,x)=>Math.max(v,Date.parse(x.skinsflow_synced_at||"")||0),0):0;
 return json(res,200,{balance_kopecks:Number(profile[0].balance_kopecks||0),items:items||[],inventory:inventory||[],market:{source:"SkinsFlow",images_source:"Steam Community Market",images_enabled:true,mode:providerError?"cached-market":mode,count:(items||[]).length,offers_synced:offersSynced,cache_hit:hasCachedCatalog,stale:!!providerError,provider_error:providerError?(providerError.code||"market_unavailable"):null,price_min_rub:CATALOG_MIN_RUB,price_max_rub:CATALOG_MAX_RUB,usd_rub_rate:rate,updated_at:newest?new Date(newest).toISOString():null}});
}
async function attempt(req,res){
 if(req.method!=="POST")return json(res,405,{error:"Method not allowed"});
 const session=readSession(req);if(!session)return json(res,401,{error:"Steam sign-in required"});
 const body=req.body||{},inventoryIds=Array.isArray(body.inventoryIds)?body.inventoryIds.map(Number):(body.inventoryId===null||body.inventoryId===""||body.inventoryId===undefined?[]:[Number(body.inventoryId)]),targetItemId=Number(body.targetItemId),balanceKopecks=Number(body.balanceKopecks||0),requestId=String(body.requestId||"");
 if(inventoryIds.length>100||inventoryIds.some(id=>!Number.isSafeInteger(id)||id<1)||!Number.isSafeInteger(targetItemId)||targetItemId<1||!Number.isSafeInteger(balanceKopecks)||balanceKopecks<0||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId))return json(res,400,{error:"Invalid upgrade parameters"});
 // Fast stale-balance guard for a clear response; the SQL RPC repeats this check under a row lock to prevent races.
 const currentProfile=await db("profiles?steam_id=eq."+encodeURIComponent(session.steamId)+"&select=balance_kopecks");
 const currentBalance=Number(currentProfile&&currentProfile[0]&&currentProfile[0].balance_kopecks);
 if(!Number.isSafeInteger(currentBalance)||balanceKopecks>currentBalance)return json(res,409,{error:"Недостаточно средств на балансе. Обнови баланс и попробуй снова.",balance_kopecks:Number.isSafeInteger(currentBalance)?currentBalance:0});
 const rows=await db("rpc/falcon_upgrade_attempt",{method:"POST",body:JSON.stringify({p_steam_id:session.steamId,p_inventory_ids:inventoryIds,p_target_item_id:targetItemId,p_balance_kopecks:balanceKopecks,p_request_id:requestId})});
 if(!rows||!rows[0])return json(res,500,{error:"Upgrade result unavailable"});
 const upgrade=rows[0];
 let awardedInventory=null;
 if(upgrade.result==="success"){
  const awardedId=Number(upgrade.awarded_inventory_id);
  if(!Number.isSafeInteger(awardedId)||awardedId<1)return json(res,502,{error:"Победа рассчитана, но сервер не вернул ID выданного предмета. Не повторяй ставку; обнови инвентарь."});
  // The SQL RPC inserts the inventory row and returns its ID in the same
  // transaction. Do not issue a second PostgREST read here: if that follow-up
  // read stalls, the client never receives the already-committed result and
  // cannot animate it. The returned ID is transactionally authoritative.
  awardedInventory={id:awardedId,item_id:targetItemId};
 }
 const chance=Number(upgrade.chance),roll=Number(upgrade.roll_number),winningRolls=Math.round(chance*100);
 const winSpan=winningRolls*360/10000,winStart=270-winSpan/2;
 const wheel={winning_rolls:winningRolls,win_start_deg:winStart,win_span_deg:winSpan,roll_angle_deg:winStart+(roll-0.5)*360/10000};
 return json(res,200,{upgrade,awarded_inventory:awardedInventory,wheel});
}
module.exports=async function(req,res){
 const action=(req.query&&req.query.action)||String(req.url||"").split("?")[0].split("/").filter(Boolean).pop();
 try{
  if(action==="catalog")return await catalog(req,res);
  if(action==="images")return await lookupImages(req,res);
  if(action==="attempt")return await attempt(req,res);
  return json(res,404,{error:"Unknown upgrade action"});
 }catch(e){
  const m=String(e&&e.message||"");
  if(action==="attempt"){
   if(m.includes("Предмет")||m.includes("Целевой")||m.includes("дороже")||m.includes("Недостаточно")||m.includes("Добавь")||m.includes("Шанс"))return json(res,400,{error:m});
   console.error("Upgrade attempt:",e);
   return json(res,400,{error:"Upgrade could not be completed. Refresh your inventory and try again."});
  }
  console.error("Upgrade market catalog:",e);
  return json(res,e.status||502,{error:"Не удалось загрузить реальные скины SkinsFlow",details:m.slice(0,240)});
 }
};
