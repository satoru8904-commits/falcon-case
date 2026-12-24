const {readSession,db,json,env}=require("../lib/api");
const {skinsflow}=require("../lib/skinsflow");

function readUsdPrice(x){
 for(const key of ["price_usd","min_price_usd","lowest_price_usd","min_price","lowest_price","price"]){
  const raw=x&&x[key];
  if(raw!==undefined&&raw!==null&&raw!==""&&Number.isFinite(Number(raw))&&Number(raw)>0)return Number(raw);
 }
 return NaN;
}


const steamImageCache=new Map();
async function steamImage(name){
 const key=String(name||"").trim();
 if(!key)return null;
 if(steamImageCache.has(key))return steamImageCache.get(key);
 try{
  const url=new URL("https://steamcommunity.com/market/search/render/");
  url.searchParams.set("query",key);url.searchParams.set("appid","730");
  url.searchParams.set("count","10");url.searchParams.set("start","0");
  url.searchParams.set("search_descriptions","0");url.searchParams.set("norender","1");
  const response=await fetch(url.toString(),{headers:{"Accept":"application/json","User-Agent":"Mozilla/5.0 FalconCase/1.0"}});
  if(!response.ok)throw new Error("Steam HTTP "+response.status);
  const data=await response.json(),matches=Array.isArray(data.results)?data.results:[];
  const exact=matches.find(x=>String(x.hash_name||x.name||"").trim().toLowerCase()===key.toLowerCase())||matches[0];
  const icon=exact&&(exact.asset_description&&(exact.asset_description.icon_url_large||exact.asset_description.icon_url)||exact.icon_url||exact.icon);
  const image=typeof icon==="string"&&icon?(icon.startsWith("https://")?icon:"https://community.cloudflare.steamstatic.com/economy/image/"+icon+"/360fx360f"):null;
  steamImageCache.set(key,image);return image;
 }catch(error){console.warn("Steam market image lookup failed for",key,error&&error.message);steamImageCache.set(key,null);return null;}
}
async function lookupImages(req,res){
 if(req.method!=="POST")return json(res,405,{error:"Method not allowed"});
 const session=readSession(req);if(!session)return json(res,401,{error:"Steam sign-in required"});
 const ids=[...new Set((req.body&&Array.isArray(req.body.ids)?req.body.ids:[]).map(Number).filter(Number.isSafeInteger))].slice(0,12);
 if(!ids.length)return json(res,200,{images:[]});
 const rows=await db("items?id=in.("+ids.join(",")+")&skinsflow_game=eq.cs2&active=eq.true&select=id,name,image_url");
 const missing=(rows||[]).filter(x=>!x.image_url);
 const images=[];
 // Steam Community Market rate-limits bursts. Resolve at most two images concurrently
 // instead of launching one request per missing catalog item.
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
async function usdRubRate(){
 const response=await fetch("https://open.er-api.com/v6/latest/USD");
 if(!response.ok)throw new Error("Не удалось получить курс USD/RUB");
 const data=await response.json(),rate=Number(data&&data.rates&&data.rates.RUB);
 if(!Number.isFinite(rate)||rate<=0)throw new Error("Некорректный курс USD/RUB");
 return rate;
}
async function catalog(req,res){
 if(req.method!=="GET")return json(res,405,{error:"Method not allowed"});
 const session=readSession(req);if(!session)return json(res,401,{error:"Steam sign-in required"});
 const params=req.query||{};
 const name=String(params.name||"").trim().slice(0,80);
 // The public catalog is always synchronized from SkinsFlow within this fixed RUB band.
 // Optional UI filters may narrow the band, but can never expand it beyond these limits.
 const CATALOG_MIN_RUB=20;
 const CATALOG_MAX_RUB=500000;
 const requestedMin=params.min_price==null||String(params.min_price).trim()===""?CATALOG_MIN_RUB:Number(params.min_price);
 const requestedMax=params.max_price==null||String(params.max_price).trim()===""?CATALOG_MAX_RUB:Number(params.max_price);
 if(!Number.isFinite(requestedMin)||!Number.isFinite(requestedMax)||requestedMax<requestedMin)return json(res,400,{error:"Invalid price filter"});
 const minRub=Math.max(CATALOG_MIN_RUB,requestedMin);
 const maxRub=Math.min(CATALOG_MAX_RUB,requestedMax);
 if(maxRub<minRub)return json(res,200,{items:[],inventory:[],market:{source:"SkinsFlow",mode:"live-market",game:"cs2",count:0,offers_synced:0,price_min_rub:CATALOG_MIN_RUB,price_max_rub:CATALOG_MAX_RUB}});
 const [profile,inventory,rate]=await Promise.all([
  db("profiles?steam_id=eq."+encodeURIComponent(session.steamId)+"&select=balance_kopecks"),
  db("inventory?steam_id=eq."+encodeURIComponent(session.steamId)+"&status=eq.available&select=id,created_at,item:items!inner(id,name,image_url,market_price_kopecks,skinsflow_game)&item.skinsflow_game=eq.cs2&order=created_at.desc"),
  usdRubRate()
 ]);
 if(!profile||!profile[0])return json(res,404,{error:"Profile not found"});
 // Use SkinsFlow's documented filter mode directly. Price filters are USD,
 // and paging is cursor-based. Do not derive available offers from the grouped
 // /market/items list: that list only contains lowest-price summaries per name.
 // If SkinsFlow is temporarily unavailable, keep the last successfully synced
 // catalog visible instead of replacing it with an empty list.
 let all=[],providerError=null;
 try{
  let cursor="",pages=0;
  while(all.length<300&&pages<6){
   const query=new URLSearchParams({game:"cs2",price_from:(minRub/rate).toFixed(4),price_to:(maxRub/rate).toFixed(4),sort_by:params.sort==="desc"?"-price":"price"});
   if(cursor)query.set("cursor",cursor);
   const result=await skinsflow("/market/search?"+query.toString());
   const batch=Array.isArray(result.data&&result.data.data)?result.data.data:[];
   all.push(...batch);
   const next=String(result.data&&result.data.next_cursor||"");
   if(!next||next===cursor||!batch.length)break;
   cursor=next;pages++;
  }
 }catch(error){providerError=error;console.error("SkinsFlow catalog unavailable; serving cached items:",error);}
 if(providerError){
  const cached=await db("items?skinsflow_game=eq.cs2&active=eq.true&market_price_kopecks=gte."+Math.round(minRub*100)+"&market_price_kopecks=lte."+Math.round(maxRub*100)+"&select=id,name,image_url,market_price_kopecks,skinsflow_price_usd,skinsflow_item_id&order=market_price_kopecks.asc&limit=300");
  return json(res,200,{balance_kopecks:Number(profile[0].balance_kopecks||0),items:cached||[],inventory:inventory||[],market:{source:"SkinsFlow",mode:"cached-market",game:"cs2",count:(cached||[]).length,offers_synced:0,stale:true,provider_error:providerError.code||"market_unavailable",price_min_rub:CATALOG_MIN_RUB,price_max_rub:CATALOG_MAX_RUB,updated_at:new Date().toISOString()}});
 }
 // The same market item can be returned more than once across name batches.
 // Deduplicate by the database's unique (game, item_id) key before UPSERT.
 const uniqueOffers=new Map();
 for(const x of all){
  const itemId=Number(x.item_id),price=readUsdPrice(x),itemName=String(x.name||x.market_hash_name||"").trim();
  if(!Number.isSafeInteger(itemId)||itemId<=0||!itemName||!Number.isFinite(price)||price<=0)continue;
  const rub=price*rate;
  if(rub<minRub||rub>maxRub)continue;
  const previous=uniqueOffers.get(itemId);
  if(previous&&Number(previous.price_usd)<=price)continue;
  uniqueOffers.set(itemId,x);
 }
 const offers=[...uniqueOffers.values()].slice(0,300).map(x=>({skinsflow_game:"cs2",skinsflow_item_id:Number(x.item_id),skinsflow_price_usd:readUsdPrice(x),skinsflow_synced_at:new Date().toISOString(),name:String(x.name||x.market_hash_name||"").trim().slice(0,200),image_url:(typeof x.image_url==="string"&&x.image_url.startsWith("https://")?x.image_url:(typeof x.image==="string"&&x.image.startsWith("https://")?x.image:(typeof x.icon_url==="string"&&x.icon_url.startsWith("https://")?x.icon_url:(typeof x.icon==="string"&&x.icon.startsWith("https://")?x.icon:null)))),market_price_kopecks:Math.max(1,Math.round(readUsdPrice(x)*rate*100)),active:true}));
 if(!offers.length)return json(res,200,{balance_kopecks:Number(profile[0].balance_kopecks||0),items:[],inventory:inventory||[],market:{source:"SkinsFlow",mode:"live-market",game:"cs2",count:0,offers_synced:0,price_min_rub:CATALOG_MIN_RUB,price_max_rub:CATALOG_MAX_RUB,usd_rub_rate:rate,updated_at:new Date().toISOString()}});
 await db("items?on_conflict=skinsflow_game,skinsflow_item_id",{method:"POST",body:JSON.stringify(offers),headers:{Prefer:"resolution=merge-duplicates,return=minimal"}});
 const itemIds=[...new Set(offers.map(x=>x.skinsflow_item_id))];
 const items=itemIds.length?await db("items?skinsflow_game=eq.cs2&skinsflow_item_id=in.("+itemIds.join(",")+")&active=eq.true&select=id,name,image_url,market_price_kopecks,skinsflow_price_usd,skinsflow_item_id&order=market_price_kopecks.asc"):[];
 return json(res,200,{balance_kopecks:Number(profile[0].balance_kopecks||0),items:items||[],inventory:inventory||[],market:{source:"SkinsFlow",images_source:"Steam Community Market",images_enabled:true,images_matched:offers.filter(x=>!!x.image_url).length,mode:"live-market",game:"cs2",count:(items||[]).length,offers_synced:offers.length,price_min_rub:CATALOG_MIN_RUB,price_max_rub:CATALOG_MAX_RUB,usd_rub_rate:rate,updated_at:new Date().toISOString()}});
}
async function attempt(req,res){
 if(req.method!=="POST")return json(res,405,{error:"Method not allowed"});
 const session=readSession(req);if(!session)return json(res,401,{error:"Steam sign-in required"});
 const body=req.body||{},inventoryId=body.inventoryId===null||body.inventoryId===""?null:Number(body.inventoryId),targetItemId=Number(body.targetItemId),balanceKopecks=Number(body.balanceKopecks||0),requestId=String(body.requestId||"");
 if((inventoryId!==null&&(!Number.isSafeInteger(inventoryId)||inventoryId<1))||!Number.isSafeInteger(targetItemId)||targetItemId<1||!Number.isSafeInteger(balanceKopecks)||balanceKopecks<0||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId))return json(res,400,{error:"Invalid upgrade parameters"});
 // Fast stale-balance guard for a clear response; the SQL RPC repeats this check under a row lock to prevent races.
 const currentProfile=await db("profiles?steam_id=eq."+encodeURIComponent(session.steamId)+"&select=balance_kopecks");
 const currentBalance=Number(currentProfile&&currentProfile[0]&&currentProfile[0].balance_kopecks);
 if(!Number.isSafeInteger(currentBalance)||balanceKopecks>currentBalance)return json(res,409,{error:"Недостаточно средств на балансе. Обнови баланс и попробуй снова.",balance_kopecks:Number.isSafeInteger(currentBalance)?currentBalance:0});
 const rows=await db("rpc/falcon_upgrade_attempt",{method:"POST",body:JSON.stringify({p_steam_id:session.steamId,p_inventory_id:inventoryId,p_target_item_id:targetItemId,p_balance_kopecks:balanceKopecks,p_request_id:requestId})});
 if(!rows||!rows[0])return json(res,500,{error:"Upgrade result unavailable"});
 return json(res,200,{upgrade:rows[0]});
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
