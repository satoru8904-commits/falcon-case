const {readSession,db,json}=require("../lib/api");
module.exports=async function(req,res){
 try{
  if(req.method!=="GET")return json(res,405,{error:"Method not allowed"});
  const session=readSession(req);if(!session)return json(res,401,{authenticated:false});
  const rows=await db("inventory?steam_id=eq."+encodeURIComponent(session.steamId)+"&status=eq.available&select=id,created_at,item:items(id,name,image_url,market_price_kopecks)");
  return json(res,200,{items:rows||[]});
 }catch(e){return json(res,500,{error:e.message});}
};