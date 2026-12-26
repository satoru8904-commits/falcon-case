const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const html = fs.readFileSync(path.join(__dirname, "..", "upgrade.html"), "utf8");
const start = html.indexOf("function wheelGeometry("), end = html.indexOf("function skinFallback()", start);
assert.ok(start >= 0 && end > start);
const source = html.slice(start, end);
function wheelFor(chance, roll) { const winning_rolls=Math.round(chance*100), win_span_deg=winning_rolls*360/10000, win_start_deg=270-win_span_deg/2; return {winning_rolls,win_start_deg,win_span_deg,roll_angle_deg:win_start_deg+(roll-.5)*360/10000}; }
function norm(n){return ((n%360)+360)%360;}
function harness(){
 let id=0;const frames=new Map(),timers=new Map(),noop=()=>{},ctx=new Proxy({},{get:(o,k)=>o[k]||noop,set:(o,k,v)=>(o[k]=v,true)});
 const canvas={width:0,height:0,getBoundingClientRect:()=>({width:300,height:300}),getContext:()=>ctx};
 const win={devicePixelRatio:1,matchMedia:()=>({matches:false}),addEventListener:noop,requestAnimationFrame(fn){frames.set(++id,fn);return id;},cancelAnimationFrame(k){frames.delete(k);}};
 const c={window:win,console,Math,Number,String,Promise,Error,$:k=>k==="upgradeWheelCanvas"?canvas:undefined,setTimeout(fn,delay){timers.set(++id,{fn,delay});return id;},clearTimeout(k){timers.delete(k);}};
 vm.createContext(c);vm.runInContext(source+";this.spin=animateServerOutcome;this.angle=()=>wheelRotation;this.active=()=>activeWheelRun;this.geometry=wheelGeometry;",c);
 return {c,frames,timers,tick(t){const f=[...frames.values()];frames.clear();f.forEach(fn=>fn(t));},watch(){const t=[...timers.values()][0];assert.ok(t);t.fn();}};
}
test("server geometry drives the displayed wheel sector",()=>{const h=harness(),w={winning_rolls:2500,win_start_deg:201.125,win_span_deg:89.75,roll_angle_deg:246.5};assert.equal(h.c.geometry(25,w).start,201.125);});
test("20 consecutive animations settle at exact server angles and release all resources",async()=>{const h=harness(),rolls=[1200,8200,2400,7600,3100,9100,1800,6900,4500,9900,1500,8300,2200,7700,3400,9400,1900,6800,4700,9800];let time=100;for(let i=0;i<rolls.length;i++){const roll=rolls[i],wheel=wheelFor(25,roll),mode=i%2?"slow":"fast",duration=mode==="slow"?5600:2600,p=h.c.spin(roll<=wheel.winning_rolls?"success":"failed",25,roll,mode,wheel);h.tick(time);h.tick(time+duration+1);await p;assert.ok(Math.abs(h.c.angle()-norm(270-wheel.roll_angle_deg))<1e-8,"spin "+(i+1));assert.equal(h.c.active(),null);assert.equal(h.frames.size,0);assert.equal(h.timers.size,0);time+=duration+100;}});
test("server outcome remains authoritative",async()=>{const h=harness(),w=wheelFor(25,7500),p=h.c.spin("success",25,7500,"fast",w);h.tick(100);h.tick(2701);await p;assert.ok(Math.abs(h.c.angle()-norm(270-w.roll_angle_deg))<1e-8);});
test("superseded animation cannot overwrite the next result",async()=>{const h=harness(),a=wheelFor(25,2000),p1=h.c.spin("success",25,2000,"slow",a);h.tick(100);h.tick(1100);const b=wheelFor(25,9000),p2=h.c.spin("failed",25,9000,"fast",b);await p1;h.tick(2000);h.tick(4601);await p2;assert.ok(Math.abs(h.c.angle()-norm(270-b.roll_angle_deg))<1e-8);assert.equal(h.c.active(),null);assert.equal(h.frames.size,0);assert.equal(h.timers.size,0);});
test("watchdog resolves a throttled mobile animation",async()=>{const h=harness(),w=wheelFor(45.68,4567),p=h.c.spin("success",45.68,4567,"slow",w);assert.ok([...h.timers.values()][0].delay>=7000);h.watch();await p;assert.ok(Math.abs(h.c.angle()-norm(270-w.roll_angle_deg))<1e-8);assert.equal(h.c.active(),null);assert.equal(h.frames.size,0);assert.equal(h.timers.size,0);});
