const {readSession,db,json}=require("../../lib/api");
module.exports=async function(req,res){
 try{
  const allowedCases=["start","elite","pro","vip"];
  const query=req.query||Object.fromEntries(new URLSearchParams(String(req.url||"").split("?")[1]||""));
  if(req.method==="GET"){
   const caseKey=String(query.caseKey||"start").trim().toLowerCase();
   if(!allowedCases.includes(caseKey))return json(res,400,{error:"Invalid case"});
   // Read the prize links and item records separately. This avoids relying on
   // PostgREST's embedded relationship cache for the public case contents API.
   const prizeRows=await db("case_prizes?case_key=eq."+encodeURIComponent(caseKey)+"&select=item_id,chance&order=chance.desc");
   if(!Array.isArray(prizeRows)||!prizeRows.length)return json(res,200,{prizes:[]});
   const itemIds=[...new Set(prizeRows.map(x=>Number(x.item_id)).filter(Number.isSafeInteger))];
   if(!itemIds.length)return json(res,200,{prizes:[]});
   const items=await db("items?id=in.("+itemIds.join(",")+")&select=id,name,image_url,market_price_kopecks");
   const byId=new Map((items||[]).map(x=>[Number(x.id),x]));
   const prizes=prizeRows.map(row=>{
    const item=byId.get(Number(row.item_id));
    return item?{item_id:item.id,name:item.name,image_url:item.image_url,market_price_kopecks:item.market_price_kopecks,chance:Number(row.chance)}:null;
   }).filter(Boolean);
   return json(res,200,{prizes});
  }
  if(req.method!=="POST")return json(res,405,{error:"Method not allowed"});
  const session=readSession(req);if(!session)return json(res,401,{error:"Steam sign-in required"});
  const {caseKey,amount}=req.body||{};
  if(!["start","elite","pro","vip"].includes(caseKey)||!Number.isInteger(amount)||amount<1||amount>3)return json(res,400,{error:"Invalid case or amount"});
  const casePrices={start:9900,elite:49900,pro:29900,vip:149900};
  const profiles=await db("profiles?steam_id=eq."+encodeURIComponent(session.steamId)+"&select=balance_kopecks");
  const balance=Number(profiles&&profiles[0]&&profiles[0].balance_kopecks||0);
  const required=casePrices[caseKey]*amount;
  if(balance<required)return json(res,402,{error:"Недостаточно средств на балансе",required_kopecks:required,balance_kopecks:balance});
  const rows=await db("rpc/falcon_open_case",{method:"POST",body:JSON.stringify({p_steam_id:session.steamId,p_case_key:caseKey,p_amount:amount})});
  return json(res,200,{drops:rows});
 }catch(e){console.error("[cases/open] "+(e&&e.stack||e));return json(res,500,{error:"Could not open case",details:String(e&&e.message||e).slice(0,500)});}
};