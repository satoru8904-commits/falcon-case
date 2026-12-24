const {readSession,db,json}=require("./_lib");
module.exports=async function(req,res){
 let session=null;
 try{
  if(req.method!=="GET")return json(res,405,{error:"Method not allowed"});
  session=readSession(req);if(!session)return json(res,401,{authenticated:false});
  let profile={steam_id:session.steamId,display_name:"Steam игрок",balance_kopecks:0};
  try{
   const rows=await db("profiles?steam_id=eq."+encodeURIComponent(session.steamId)+"&select=steam_id,display_name,balance_kopecks,created_at");
   if(rows&&rows[0])profile={...profile,...rows[0]};
   else await db("profiles?on_conflict=steam_id",{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=minimal"},body:JSON.stringify({steam_id:session.steamId})});
  }catch(e){}
  if(!profile.display_name||profile.display_name==="Steam игрок"){
   try{
    const upstream=await fetch("https://steamcommunity.com/profiles/"+session.steamId+"?xml=1",{headers:{"User-Agent":"FalconCase/1.0"}});
    if(upstream.ok){
     const xml=await upstream.text();
     const match=xml.match(/<steamID[^>]*>([\s\S]*?)<\/steamID>/i);
     if(match){
      const name=match[1].replace(/^\s*<!\[CDATA\[/,"").replace(/\]\]>\s*$/,"").replace(/&amp;/g,"&").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&#39;/g,"'").trim();
      if(name){profile.display_name=name;try{await db("profiles?steam_id=eq."+encodeURIComponent(session.steamId),{method:"PATCH",body:JSON.stringify({display_name:name})});}catch(e){}}
     }
    }
   }catch(e){}
  }
  return json(res,200,{authenticated:true,profile});
 }catch(e){
  console.error("Falcon /api/me error:",e&&e.message?e.message:"unknown error");
  if(!session)return json(res,500,{authenticated:false,error:"Session verification failed"});
  return json(res,200,{authenticated:true,profile:{steam_id:session.steamId,display_name:"Steam игрок",balance_kopecks:0}});
 }
};