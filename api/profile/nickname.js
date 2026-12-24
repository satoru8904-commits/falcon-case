const {readSession,db,json}=require("../_lib");
module.exports=async function(req,res){
 try{
  if(req.method!=="POST")return json(res,405,{error:"Method not allowed"});
  const session=readSession(req);if(!session)return json(res,401,{error:"Sign-in required"});
  const nickname=String((req.body||{}).nickname||"").trim();
  if(nickname.length<3||nickname.length>20)return json(res,400,{error:"Никнейм должен содержать от 3 до 20 символов"});
  if(!/^[\\p{L}\\p{N}_ -]+$/u.test(nickname))return json(res,400,{error:"Используй буквы, цифры, пробел, дефис или подчёркивание"});
  const rows=await db("profiles?steam_id=eq."+encodeURIComponent(session.steamId),{method:"PATCH",body:JSON.stringify({site_nickname:nickname})});
  return json(res,200,{ok:true,nickname:rows&&rows[0]&&rows[0].site_nickname||nickname});
 }catch(e){return json(res,500,{error:"Не удалось сохранить никнейм"});}
};
