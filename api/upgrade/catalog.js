const {readSession,db,json}=require("../_lib");
module.exports=async function(req,res){try{
 if(req.method!=="GET")return json(res,405,{error:"Method not allowed"});
 const session=readSession(req);if(!session)return json(res,401,{error:"Steam sign-in required"});
 const [profile,items,inventory]=await Promise.all([
  db("profiles?steam_id=eq."+encodeURIComponent(session.steamId)+"&select=balance_kopecks"),
  db("items?active=eq.true&select=id,name,image_url,market_price_kopecks&order=market_price_kopecks.asc"),
  db("inventory?steam_id=eq."+encodeURIComponent(session.steamId)+"&status=eq.available&select=id,created_at,item:items(id,name,image_url,market_price_kopecks)&order=created_at.desc")
 ]);
 if(!profile||!profile[0])return json(res,404,{error:"Profile not found"});
 return json(res,200,{balance_kopecks:Number(profile[0].balance_kopecks||0),items:items||[],inventory:inventory||[]});
}catch(e){return json(res,500,{error:"Could not load upgrade data"});}};
