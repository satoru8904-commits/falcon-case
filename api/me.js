const {readSession,db,json}=require("./_lib");
module.exports=async function(req,res){try{if(req.method!=="GET")return json(res,405,{error:"Method not allowed"});const session=readSession(req);if(!session)return json(res,401,{authenticated:false});const rows=await db("profiles?steam_id=eq."+encodeURIComponent(session.steamId)+"&select=steam_id,display_name,avatar_url,balance_kopecks,created_at");let profile=rows&&rows[0];if(!profile)return json(res,404,{authenticated:false});
if(!profile.display_name||!profile.avatar_url){
 try{
  const upstream=await fetch("https://steamcommunity.com/profiles/"+session.steamId+"?xml=1",{headers:{"User-Agent":"FalconCase/1.0"}});
  if(upstream.ok){
   const xml=await upstream.text();
   const tag=(name)=>{const m=xml.match(new RegExp("<"+name+"[^>]*>([\\s\\S]*?)</"+name+">","i"));if(!m)return null;return m[1].replace(/^\\s*<!\\[CDATA\\[/,"").replace(/\\]\\]>\\s*$/,"").replace(/&amp;/g,"&").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&#39;/g,"'").trim()||null;};
   const displayName=tag("steamID")||profile.display_name;
   const avatarUrl=tag("avatarFull")||tag("avatarMedium")||profile.avatar_url;
   if(displayName||avatarUrl){
    await db("profiles?steam_id=eq."+encodeURIComponent(session.steamId),{method:"PATCH",body:JSON.stringify({display_name:displayName,avatar_url:avatarUrl})});
    profile={...profile,display_name:displayName,avatar_url:avatarUrl};
   }
  }
 }catch{}
}
return json(res,200,{authenticated:true,profile});}catch(e){return json(res,500,{error:e.message});}};