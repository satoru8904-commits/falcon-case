const {readSession,db,json}=require("../../lib/api");
module.exports=async function(req,res){
 try{
  if(req.method!=="POST")return json(res,405,{error:"Method not allowed"});
  const session=readSession(req);if(!session)return json(res,401,{error:"Steam sign-in required"});
  if((req.body||{}).sellAll===true){
   const rows=await db("rpc/falcon_sell_all_items",{method:"POST",body:JSON.stringify({p_steam_id:session.steamId})});
   return json(res,200,{sale:rows&&rows[0]});
  }
  const inventoryId=Number((req.body||{}).inventoryId);
  if(!Number.isSafeInteger(inventoryId)||inventoryId<1)return json(res,400,{error:"Invalid inventory item"});
  const rows=await db("rpc/falcon_sell_item",{method:"POST",body:JSON.stringify({p_steam_id:session.steamId,p_inventory_id:inventoryId})});
  return json(res,200,{sale:rows&&rows[0]});
 }catch(e){return json(res,400,{error:"Item could not be sold"});}
};