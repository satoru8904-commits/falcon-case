const {readSession,db,json}=require("../../lib/api");
module.exports=async function(req,res){
 try{
  if(req.method!=="POST")return json(res,405,{error:"Method not allowed"});
  const session=readSession(req);if(!session)return json(res,401,{error:"Sign-in required"});
  const raw=String((req.body||{}).tradeUrl||"").trim();
  if(!raw){
   await db("profiles?steam_id=eq."+encodeURIComponent(session.steamId),{method:"PATCH",body:JSON.stringify({steam_trade_url:null})});
   return json(res,200,{ok:true,tradeUrl:null});
  }
  if(raw.length>500)return json(res,400,{error:"Ссылка слишком длинная"});
  let url;try{url=new URL(raw)}catch{return json(res,400,{error:"Вставь полную ссылку Steam Trade URL"});}
  const partner=url.searchParams.get("partner"),token=url.searchParams.get("token");
  if(url.protocol!=="https:"||url.hostname!=="steamcommunity.com"||url.pathname.replace(/\/$/,"")!=="/tradeoffer/new"||!partner||!/^\d+$/.test(partner)||!token||!/^[A-Za-z0-9_-]{5,64}$/.test(token)||[...url.searchParams.keys()].some(k=>k!=="partner"&&k!=="token")){
   return json(res,400,{error:"Это не похоже на корректную ссылку обмена Steam"});
  }
  const normalized="https://steamcommunity.com/tradeoffer/new/?partner="+encodeURIComponent(partner)+"&token="+encodeURIComponent(token);
  await db("profiles?steam_id=eq."+encodeURIComponent(session.steamId),{method:"PATCH",body:JSON.stringify({steam_trade_url:normalized})});
  return json(res,200,{ok:true,tradeUrl:normalized});
 }catch(e){return json(res,500,{error:"Не удалось сохранить ссылку обмена"});}
};
