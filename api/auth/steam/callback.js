const {db,setSession,json}=require("../../_lib");
module.exports=async function(req,res){try{if(req.method!=="GET")return json(res,405,{error:"Method not allowed"});const q=req.query||{};if(q["openid.mode"]!=="id_res")return json(res,400,{error:"Steam sign-in was cancelled"});const origin=process.env.APP_ORIGIN||("https://"+req.headers.host);const callback=origin.replace(/\/$/,"")+"/api/auth/steam/callback";if(q["openid.return_to"]!==callback)return json(res,400,{error:"Invalid OpenID return URL"});const claimed=q["openid.claimed_id"]||"";const match=claimed.match(/^https?:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/);if(!match||q["openid.identity"]!==claimed)return json(res,400,{error:"Invalid Steam identity"});const body=new URLSearchParams();for(const [k,v] of Object.entries(q)){if(k.startsWith("openid."))body.set(k,k==="openid.mode"?"check_authentication":String(v));}const verify=await fetch("https://steamcommunity.com/openid/login",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body});const answer=await verify.text();if(!verify.ok||!answer.includes("is_valid:true"))return json(res,401,{error:"Steam identity could not be verified"});const steamId=match[1];
  let displayName="Steam игрок",avatarUrl=null;
  try{
   const profileResponse=await fetch("https://steamcommunity.com/profiles/"+steamId+"?xml=1",{headers:{"User-Agent":"FalconCase/1.0"}});
   if(profileResponse.ok){
    const xml=await profileResponse.text();
    const readTag=(tag)=>{const m=xml.match(new RegExp("<"+tag+"[^>]*>([\\s\\S]*?)</"+tag+">","i"));if(!m)return null;return m[1].replace(/^\\s*<!\\[CDATA\\[/,"").replace(/\\]\\]>\\s*$/,"").replace(/<\\/?!\\[CDATA\\[|\\]\\]>/g,"").replace(/&amp;/g,"&").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&#39;/g,"'").trim()||null;};
    displayName=readTag("steamID")||displayName;
    avatarUrl=readTag("avatarFull")||readTag("avatarMedium")||null;
   }
  }catch{}
  await db("profiles?on_conflict=steam_id",{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=minimal"},body:JSON.stringify({steam_id:steamId,display_name:displayName,avatar_url:avatarUrl})});
  setSession(res,steamId);res.statusCode=302;res.setHeader("Location","/account.html");res.end();}catch(e){json(res,500,{error:e.message});}};