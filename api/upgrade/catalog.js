const {readSession,db,json}=require("../_lib");
const {skinsflow}=require("../skinsflow/_client");

let cs2SchemaCache=null;
let cs2SchemaCachedAt=0;
async function cs2ImageMap(){
 const key=process.env.CS2SH_API_KEY;
 if(!key)return new Map();
 if(cs2SchemaCache&&Date.now()-cs2SchemaCachedAt<6*60*60*1000)return cs2SchemaCache;
 const response=await fetch("https://api.cs2.sh/v1/schema",{headers:{Authorization:"Bearer "+key,"Accept-Encoding":"gzip"}});
 if(!response.ok)throw new Error("CS2 image catalog returned HTTP "+response.status);
 const schema=await response.json();
 const items=schema&&schema.items&&typeof schema.items==="object"?schema.items:{};
 const map=new Map();
 for(const [name,item] of Object.entries(items)){
  if(!item||item.category!=="skin")continue;
  const image=typeof item.image==="string"&&item.image.startsWith("https://")?item.image:(typeof item.steam_image==="string"&&item.steam_image.startsWith("https://")?item.steam_image:null);
  if(image)map.set(name,image);
 }
 cs2SchemaCache=map;cs2SchemaCachedAt=Date.now();
 return map;
}

async function usdRubRate(){
 const response=await fetch("https://open.er-api.com/v6/latest/USD");
 if(!response.ok)throw new Error("Не удалось получить курс USD/RUB");
 const data=await response.json();
 const rate=Number(data&&data.rates&&data.rates.RUB);
 if(!Number.isFinite(rate)||rate<=0)throw new Error("Некорректный курс USD/RUB");
 return rate;
}

module.exports=async function(req,res){try{
 if(req.method!=="GET")return json(res,405,{error:"Method not allowed"});
 const session=readSession(req);if(!session)return json(res,401,{error:"Steam sign-in required"});

 const [profile,inventory,market,rate]=await Promise.all([
  db("profiles?steam_id=eq."+encodeURIComponent(session.steamId)+"&select=balance_kopecks"),
  db("inventory?steam_id=eq."+encodeURIComponent(session.steamId)+"&status=eq.available&select=id,created_at,item:items!inner(id,name,image_url,market_price_kopecks,skinsflow_game)&item.skinsflow_game=eq.cs2&order=created_at.desc"),
  skinsflow("/market/search?game=cs2&sort_by=price"),
  usdRubRate()
 ]);
 if(!profile||!profile[0])return json(res,404,{error:"Profile not found"});
 const offers=Array.isArray(market.data&&market.data.data)?market.data.data:[];\n const imageMap=await cs2ImageMap();
 if(!offers.length)throw new Error("SkinsFlow не вернул доступные предложения CS2");
 const rows=offers.filter(x=>Number.isSafeInteger(Number(x.item_id))&&String(x.name||"").trim()&&Number.isFinite(Number(x.price_usd))&&Number(x.price_usd)>0)
  .map(x=>({skinsflow_game:"cs2",skinsflow_item_id:Number(x.item_id),skinsflow_price_usd:Number(x.price_usd),skinsflow_synced_at:new Date().toISOString(),name:String(x.name).slice(0,200),image_url:(typeof x.image_url==="string"&&x.image_url.startsWith("https://")?x.image_url:(typeof x.image==="string"&&x.image.startsWith("https://")?x.image:null))||imageMap.get(String(x.name).trim())||null,market_price_kopecks:Math.max(1,Math.round(Number(x.price_usd)*rate*100)),active:true}));
 if(!rows.length)throw new Error("В ответе SkinsFlow нет корректных предложений");
 await db("items?on_conflict=skinsflow_game,skinsflow_item_id",{method:"POST",body:JSON.stringify(rows),headers:{Prefer:"resolution=merge-duplicates,return=minimal"}});
 const [items]=await Promise.all([
  db("items?skinsflow_game=eq.cs2&skinsflow_item_id=not.is.null&active=eq.true&select=id,name,image_url,market_price_kopecks,skinsflow_price_usd,skinsflow_item_id&order=market_price_kopecks.asc"),
 ]);
 return json(res,200,{balance_kopecks:Number(profile[0].balance_kopecks||0),items:items||[],inventory:inventory||[],market:{source:"SkinsFlow",images_source:"cs2.sh",images_enabled:Boolean(process.env.CS2SH_API_KEY),images_matched:rows.filter(x=>!!x.image_url).length,mode:market.mode,game:"cs2",count:(items||[]).length,offers_synced:rows.length,usd_rub_rate:rate,updated_at:new Date().toISOString()}});
}catch(e){
 console.error("Upgrade market catalog:",e);
 return json(res,e.status||502,{error:"Не удалось загрузить реальные скины SkinsFlow",details:String(e&&e.message||"market unavailable").slice(0,240)});
}};