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
  const name=String(row.name||"").normalize("NFKC").trim().toLowerCase().replace(/\s+/g," ");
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
       const exact=String(key||"").normalize("NFKC").toLowerCase().replace(/\s+/g," ").trim();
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
 const CATALOG_MIN_RUB=10,CATALOG_MAX_RUB=2000000;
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
 // Load persisted rows in bounded 1000-row pages before rendering the market.
 // This is database-only and does not wait for SkinsFlow network requests.
 let cachedRows=[],cacheOffset=0,cachePage;
 do{
  cachePage=await db(cacheQuery,{headers:{Range:cacheOffset+"-"+(cacheOffset+999),"Range-Unit":"items"}});
  if(Array.isArray(cachePage)&&cachePage.length)cachedRows.push(...cachePage);
  cacheOffset+=1000;
 }while(Array.isArray(cachePage)&&cachePage.length===1000&&cacheOffset<20000);
 let providerError=null,offersSynced=0,mode="cached-market";
 // Serve the persisted catalog immediately. Live market pagination here used to
 // make up to 50 sequential provider requests before returning inventory/catalog,
 // causing the entire upgrade screen to remain in a loading state on slow responses.
 // The hourly SkinsFlow refresh job owns market synchronization; the page read is cache-first.
 const hasCachedCatalog=!!(cachedRows&&cachedRows.length);
 const filters=[];
 filters.push("skinsflow_game=eq.cs2","active=eq.true","market_price_kopecks=gte."+Math.round(minRub*100),"market_price_kopecks=lte."+Math.round(maxRub*100));
 if(name.length>=3)filters.push("name=ilike.*"+encodeURIComponent(name.replace(/[,*()]/g,""))+"*");
 const rawItems=hasCachedCatalog?(cachedRows||[]).filter(x=>!name||String(x.name||"").toLowerCase().includes(name.toLowerCase())).sort((a,b)=>params.sort==="desc"?Number(b.market_price_kopecks)-Number(a.market_price_kopecks):Number(a.market_price_kopecks)-Number(b.market_price_kopecks)) : await db("items?"+filters.join("&")+"&select=id,name,image_url,market_price_kopecks,skinsflow_price_usd,skinsflow_item_id,skinsflow_synced_at&order=market_price_kopecks."+(params.sort==="desc"?"desc":"asc")+"&limit=1000");
 const items=uniqueNamePriceRows(rawItems);
 const newest=items&&items.length?items.reduce((v,x)=>Math.max(v,Date.parse(x.skinsflow_synced_at||"")||0),0):0;
 return json(res,200,{balance_kopecks:Number(profile[0].balance_kopecks||0),items:items||[],inventory:inventory||[],market:{source:"SkinsFlow",images_source:"Steam Community Market",images_enabled:true,mode,count:(items||[]).length,offers_synced:offersSynced,cache_hit:hasCachedCatalog,stale:false,provider_error:null,price_min_rub:CATALOG_MIN_RUB,price_max_rub:CATALOG_MAX_RUB,updated_at:newest?new Date(newest).toISOString():null}});
}

async function mines(req,res){
 const session=readSession(req);if(!session)return json(res,401,{error:"Steam sign-in required"});
 const action=String((req.query&&req.query.action)||"");
 if(action==="mines-current"){
  if(req.method!=="GET")return json(res,405,{error:"Method not allowed"});
  const rows=await db("mines_games?steam_id=eq."+encodeURIComponent(session.steamId)+"&status=eq.active&select=id,mine_count,revealed_tiles,safe_reveals,stake_kind,stake_value_kopecks&order=created_at.desc&limit=1");
  return json(res,200,{game:rows&&rows[0]||null});
 }
 if(action==="mines-history"){
  if(req.method!=="GET")return json(res,405,{error:"Method not allowed"});
  const rows=await db("mines_games?steam_id=eq."+encodeURIComponent(session.steamId)+"&select=id,mine_count,safe_reveals,stake_kind,stake_value_kopecks,status,payout_value_kopecks,created_at,finished_at&order=created_at.desc&limit=20");
  return json(res,200,{games:rows||[]});
 }
 if(req.method!=="POST")return json(res,405,{error:"Method not allowed"});
 const body=req.body||{};
 if(action==="mines-start"){
  const mineCount=Number(body.mineCount),stakeKind=String(body.stakeKind||""),inventoryId=body.inventoryId==null?null:Number(body.inventoryId),balance=body.balanceKopecks==null?0:Number(body.balanceKopecks);
  if(!Number.isInteger(mineCount)||mineCount<1||mineCount>24||!["balance","skin"].includes(stakeKind)||!Number.isSafeInteger(balance)||balance<0||(inventoryId!==null&&(!Number.isSafeInteger(inventoryId)||inventoryId<1)))return json(res,400,{error:"Проверь ставку и количество мин"});
  const rows=await db("rpc/falcon_mines_start",{method:"POST",body:JSON.stringify({p_steam_id:session.steamId,p_mines:mineCount,p_stake_kind:stakeKind,p_inventory_id:inventoryId,p_balance_kopecks:balance})});
  if(!rows||!rows[0])return json(res,502,{error:"Не удалось начать игру"});
  return json(res,200,{game:rows[0]});
 }
 if(action==="mines-reveal"){
  const gameId=String(body.gameId||""),tile=Number(body.tile);
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(gameId)||!Number.isInteger(tile)||tile<0||tile>24)return json(res,400,{error:"Некорректная клетка"});
  const rows=await db("rpc/falcon_mines_reveal",{method:"POST",body:JSON.stringify({p_steam_id:session.steamId,p_game_id:gameId,p_tile:tile})});
  if(!rows||!rows[0])return json(res,502,{error:"Не удалось открыть клетку"});
  return json(res,200,{result:rows[0]});
 }
 if(action==="mines-cashout"){
  const gameId=String(body.gameId||"");
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(gameId))return json(res,400,{error:"Некорректная игра"});
  const rows=await db("rpc/falcon_mines_cashout",{method:"POST",body:JSON.stringify({p_steam_id:session.steamId,p_game_id:gameId})});
  if(!rows||!rows[0])return json(res,502,{error:"Не удалось забрать выигрыш"});
  return json(res,200,{result:rows[0]});
 }
 return json(res,404,{error:"Unknown Mines action"});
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
 const requestedAction=(req.query&&req.query.action)||String(req.url||"").split("?")[0].split("/").filter(Boolean).pop();
 if(String(requestedAction).startsWith("mines-")){try{return await mines(req,res);}catch(e){const m=String(e&&e.message||"");console.error("Mines:",e);return json(res,400,{error:m.includes("Недостаточно")||m.includes("Минимальная")||m.includes("Скин")||m.includes("Нечего")||m.includes("Игра")||m.includes("клетка")?m:"Mines request failed. Refresh and try again."});}}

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
