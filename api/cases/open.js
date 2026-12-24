const {readSession,db,json}=require("../../lib/api");
module.exports=async function(req,res){
 try{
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
 }catch(e){return json(res,500,{error:"Could not open case"});}
};