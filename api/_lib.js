const crypto = require("crypto");
const COOKIE = "falcon_session";
function env(name){const v=process.env[name];if(!v)throw new Error("Missing environment variable: "+name);return v;}
function b64(v){return Buffer.from(v).toString("base64url");}
function sign(value){return crypto.createHmac("sha256",env("SESSION_SECRET")).update(value).digest("base64url");}
function setSession(res,steamId){const payload=b64(JSON.stringify({steamId,exp:Date.now()+1000*60*60*24*14}));const token=payload+"."+sign(payload);res.setHeader("Set-Cookie",COOKIE+"="+token+"; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=1209600");}
function clearSession(res){res.setHeader("Set-Cookie",COOKIE+"=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0");}
function readSession(req){const raw=(req.headers.cookie||"").split(";").map(x=>x.trim()).find(x=>x.startsWith(COOKIE+"="));if(!raw)return null;const token=raw.slice(COOKIE.length+1);const [payload,sig]=token.split(".");if(!payload||!sig)return null;const expected=sign(payload);const a=Buffer.from(sig),b=Buffer.from(expected);if(a.length!==b.length||!crypto.timingSafeEqual(a,b))return null;try{const data=JSON.parse(Buffer.from(payload,"base64url").toString());if(data.exp<Date.now())return null;return data;}catch{return null;}}
async function db(path,options={}){const base=env("SUPABASE_URL").replace(/\/$/,"");const key=env("SUPABASE_SERVICE_ROLE_KEY");const r=await fetch(base+"/rest/v1/"+path,{...options,headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json",Prefer:"return=representation",...(options.headers||{})}});const text=await r.text();if(!r.ok)throw new Error("Database request failed ("+r.status+"): "+text);return text?JSON.parse(text):null;}
function json(res,status,data){res.statusCode=status;res.setHeader("Content-Type","application/json; charset=utf-8");res.setHeader("Cache-Control","no-store");res.end(JSON.stringify(data));}
module.exports={env,setSession,clearSession,readSession,db,json};