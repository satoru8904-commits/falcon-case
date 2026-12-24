const {readSession,db,json}=require("../_lib");
module.exports=async function(req,res){try{
 if(req.method!=="POST")return json(res,405,{error:"Method not allowed"});
 const session=readSession(req);if(!session)return json(res,401,{error:"Steam sign-in required"});
 const body=req.body||{},inventoryId=body.inventoryId===null||body.inventoryId===""?null:Number(body.inventoryId),targetItemId=Number(body.targetItemId),balanceKopecks=Number(body.balanceKopecks||0);
 if((inventoryId!==null&&(!Number.isSafeInteger(inventoryId)||inventoryId<1))||!Number.isSafeInteger(targetItemId)||targetItemId<1||!Number.isSafeInteger(balanceKopecks)||balanceKopecks<0)return json(res,400,{error:"Invalid upgrade parameters"});
 const rows=await db("rpc/falcon_upgrade_attempt",{method:"POST",body:JSON.stringify({p_steam_id:session.steamId,p_inventory_id:inventoryId,p_target_item_id:targetItemId,p_balance_kopecks:balanceKopecks})});
 if(!rows||!rows[0])return json(res,500,{error:"Upgrade result unavailable"});
 return json(res,200,{upgrade:rows[0]});
}catch(e){const m=String(e&&e.message||"");if(m.includes("Предмет")||m.includes("Целевой")||m.includes("дороже")||m.includes("Недостаточно")||m.includes("Шанс"))return json(res,400,{error:m});return json(res,400,{error:"Upgrade could not be completed. Refresh your inventory and try again."});}};
