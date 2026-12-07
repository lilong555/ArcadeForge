export function createGame(sdk){
const {ctx:c}=sdk, img=sdk.images['37f3d0e5-df68-462d-ae49-fe1f07bb8711'];
const sites=[[480,400],[270,425],[160,240],[385,180],[655,205],[780,405]];
let mode='start',x,y,angle,rocks,seeds,time,hits,count,shield,goal,fx,result;
function reset(){x=480;y=490;angle=-Math.PI/2;rocks=[[130,275,82],[810,338,-106],[220,455,94]].map(([x,y,v])=>({x,y,v,touch:false}));seeds=sites.map(()=>true);time=40;hits=count=shield=0;goal=null;fx=[];}
reset();
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
function end(r,win){result=r;mode='end';sdk.sfx.play(win?'win':'lose');render();sdk.gameOver({outcome:win?'win':'lose',score:count});}
function update(dt,input){const {keysDown:k,keysPressed:p,pointer:m}=input;
if(mode!=='play'){if(p.has('Enter')||(m?.clicked&&m.x>=352&&m.x<=608&&m.y>=405&&m.y<=454)){reset();mode='play';sdk.score(0);}return;}
let ax=+k.has('ArrowRight')-k.has('ArrowLeft'),ay=+k.has('ArrowDown')-k.has('ArrowUp');
if(m&&(m.clicked||m.down)&&m.x>=60&&m.x<=900&&m.y>=116&&m.y<=544)goal=[m.x,m.y];
const arrows=['ArrowRight','ArrowLeft','ArrowUp','ArrowDown'];
if(arrows.some(a=>k.has(a)||p.has(a)))goal=null;
while(dt>0&&mode==='play'){const s=Math.min(dt,1/120);dt-=s;time=Math.max(0,time-s);shield=Math.max(0,shield-s);fx=fx.filter(f=>(f.age+=s)<.75);
const dx=goal?goal[0]-x:ax,dy=goal?goal[1]-y:ay,len=Math.hypot(dx,dy);if(len>.001){let step=goal?Math.min(len,255*s):255*s;angle=Math.atan2(dy,dx);x=clamp(x+dx/len*step,60,900);y=clamp(y+dy/len*step,116,544);}
for(const r of rocks){r.x+=r.v*s;if(r.x>870||r.x<90){r.x=r.x>870?1740-r.x:180-r.x;r.v=-r.v;}}
if(time<=1e-9){time=0;end('时间到',false);return;}
for(const r of rocks){const touch=Math.hypot(x-r.x,y-r.y)<=33;if(touch&&!r.touch&&shield<=0){hits++;shield=1.2;fx.push({x,y,age:0,hit:true});sdk.sfx.play('hit');}r.touch=touch;}
if(hits>=3){end('采集器受损',false);return;}
sites.forEach(([sx,sy],i)=>{if(seeds[i]&&Math.hypot(x-sx,y-sy)<=27){seeds[i]=false;count++;fx.push({x:sx,y:sy,age:0});sdk.score(count);sdk.sfx.play('coin');}});
if(count===6){end('采集完成！种晶 6/6',true);return;}
}}
function box(x,y,w,h,r,fill,stroke){c.beginPath();c.roundRect(x,y,w,h,r);if(fill){c.fillStyle=fill;c.fill();}if(stroke){c.strokeStyle=stroke;c.stroke();}}
function oval(x,y,a,b,fill,stroke){c.beginPath();c.ellipse(x,y,a,b,0,0,7);if(fill){c.fillStyle=fill;c.fill();}if(stroke){c.strokeStyle=stroke;c.stroke();}}
function line(pts,color,w=1,close=false,fill){c.beginPath();pts.forEach(([x,y],i)=>i?c.lineTo(x,y):c.moveTo(x,y));if(close)c.closePath();if(fill){c.fillStyle=fill;c.fill();}if(color){c.lineWidth=w;c.strokeStyle=color;c.stroke();}c.lineWidth=1;}
function text(t,x,y,size,color='#eef0ff',align='left',bold=false){c.font=`${bold?700:500} ${size}px "Microsoft YaHei", "PingFang SC", sans-serif`;c.textAlign=align;c.textBaseline='middle';c.fillStyle=color;c.fillText(t,x,y);}
function gradient(x,y,x2,y2,a,b){let g=c.createLinearGradient(x,y,x2,y2);g.addColorStop(0,a);g.addColorStop(1,b);return g;}
function sprite(x,y,size){if(img)c.drawImage(img,x-size/2,y-size/2,size,size);}
function scene(){c.fillStyle=gradient(0,0,0,600,'#0e122a','#322a57');c.fillRect(0,0,960,600);
for(let i=0;i<115;i++){const x=(i*473+23)%960,y=75+(i*137)%203;oval(x,y,i%11===0?1.5:.7,i%11===0?1.5:.7,i%3?'#7775ad':'#d8dbff');}
const planet=c.createRadialGradient(772,133,2,789,149,53);planet.addColorStop(0,'#e5dcff');planet.addColorStop(.68,'#908cc4');planet.addColorStop(1,'#3a3868');oval(789,150,46,46,planet);oval(800,139,8,5,'#aaa1d1');oval(776,163,11,4,'#9e96c5');
line([[0,287],[0,226],[53,204],[95,220],[160,182],[207,216],[254,201],[328,246],[404,223],[483,243],[566,204],[602,221],[684,184],[735,219],[817,228],[892,191],[960,232],[960,300]],null,1,true,'#36345d');
line([[0,300],[0,251],[89,236],[142,267],[247,226],[362,260],[454,248],[511,269],[622,233],[705,253],[777,223],[859,254],[960,240],[960,300]],null,1,true,'#252547');
c.beginPath();c.moveTo(29,552);c.lineTo(29,286);c.bezierCurveTo(29,14,931,14,931,286);c.lineTo(931,552);c.closePath();c.fillStyle='#55558d22';c.fill();c.lineWidth=3;c.strokeStyle='#8989b3';c.stroke();c.lineWidth=1;
for(let i=0;i<5;i++){let d=34+i*14;c.beginPath();c.moveTo(d,285);c.bezierCurveTo(d,25+i*12,960-d,25+i*12,960-d,285);c.strokeStyle=i===0?'#fff0ba':'#b2b6f33b';if(i===0){c.shadowColor='#ffe7a2';c.shadowBlur=12;c.lineWidth=2;}c.stroke();c.shadowBlur=0;c.lineWidth=1;}
box(29,266,902,289,12,gradient(0,266,0,555,'#2d3059','#191e3a'),'#65688d');
for(let i=0;i<13;i++)line([[480+(i-6)*57,266],[480+(i-6)*100,555]],'#8388bb20');
for(let i=0;i<8;i++)line([[31,272+i*i*5.7],[929,272+i*i*5.7]],'#8388bb24');
for(const xx of [35,925]){line([[xx,280],[xx,540]],'#666990',4);for(let j=0;j<5;j++)box(xx-2,292+j*51,4,24,2,'#fff0ba');}
for(const [i,yy] of [275,338,455].entries()){c.setLineDash([5,9]);line([[64,yy],[895,yy]],'#ff939d49');c.setLineDash([]);text(`0${i+1}`,72,yy-10,9,'#df9fae');}
for(let i=0;i<6;i++){const [sx,sy]=sites[i];box(sx-38,sy-26,76,52,9,'#161e37da',seeds[i]?'#777c93':'#434e70');line([[sx-32,sy-13],[sx-32,sy-20],[sx+32,sy-20],[sx+32,sy-13]],seeds[i]?'#fff0ba':'#647190',2);oval(sx,sy+10,21,7,seeds[i]?'#b8ff6629':'#8ca0cb15');text(`0${i+1}`,sx-29,sy+16,9,'#aab1d3');if(seeds[i]){c.shadowColor='#cfff5a';c.shadowBlur=15;sprite(sx,sy,34);c.shadowBlur=0;}}
}
function actors(){if(goal&&mode==='play'){oval(goal[0],goal[1],8,8,null,'#bceeff');oval(goal[0],goal[1],2,2,'#bceeff');}
for(const r of rocks){const d=Math.sign(r.v);for(let i=0;i<4;i++)line([[r.x-d*(18+i*6),r.y-9+i*6],[r.x-d*(39+i*8),r.y-9+i*6]],`rgba(255,116,127,${.45-i*.08})`,2);oval(r.x,r.y+8,22,14,'#10152e80');const p=[[-19,-4],[-11,-16],[3,-19],[16,-12],[19,3],[12,16],[-3,19],[-16,10]].map(([a,b])=>[a+r.x,b+r.y]);line(p,'#ff8a97',1.6,true,'#656181');line([[r.x-11,r.y-16],[r.x+1,r.y-7],[r.x+16,r.y-12],[r.x+7,r.y+7],[r.x-3,r.y+19],[r.x-8,r.y+4]],null,1,true,'#847e9d');oval(r.x+4,r.y+1,5,3,'#4d486b');}
c.save();c.translate(x,y);oval(0,7,17,11,'#090f24a8');c.rotate(angle);if(shield>0&&Math.floor(shield*15)%2)c.globalAlpha=.48;
line([[9,-7],[40,-16],[40,16],[9,7]],null,1,true,gradient(9,0,40,0,'#fff0ba55','#fff0ba00'));box(-11,-15,22,7,3,'#171c36','#7d9abc');box(-11,8,22,7,3,'#171c36','#7d9abc');box(-14,-10,28,20,7,'#a7d9f5','#dcf5ff');box(-6,-6,12,12,4,'#426686','#6ca1c5');box(9,-7,5,4,1,'#fff0ba');box(9,3,5,4,1,'#fff0ba');box(-13,-3,4,6,1,'#ff8d9f');c.restore();
for(const f of fx){const t=f.age/.75;c.save();c.globalAlpha=1-t;const col=f.hit?'#ff747f':'#cfff5a';c.lineWidth=2;oval(f.x,f.y,12+38*t,12+38*t,null,col);if(!f.hit){for(let i=0;i<8;i++){let a=i*Math.PI/4;oval(f.x+Math.cos(a)*(12+36*t),f.y+Math.sin(a)*(12+36*t),2,2,col);}text('+1',f.x,f.y-20-34*t,22,col,'center',true);}c.restore();}}
function hud(){box(0,0,960,74,0,'#10152e');line([[24,73],[936,73]],'#535980');text('LUNA  /  06',28,22,11,'#b5c1ec');text('月壤温室',28,48,22,'#f2f2ff','left',true);
const stats=[['种晶',`${count}/6`,'#cfff5a'],['剩余',`${Math.ceil(time)} 秒`,time<=10?'#ff747f':'#fff0ba'],['碰撞',`${hits}/3`,'#ff9aa4']];stats.forEach(([label,value,col],i)=>{let bx=402+i*174;box(bx,13,157,48,9,'#222744','#464e75');text(label,bx+13,36,13,'#c5c7fc');text(value,bx+139,36,21,col,'right',true);});
line([[28,562],[932,562]],'#535980');text('月面设施  /  06 号育苗舱',28,580,12,'#b4bbdf');text('方向键移动  ·  点击或拖动设定目的地',932,580,12,'#b4bbdf','right');}
function overlay(){c.fillStyle='#0b102387';c.fillRect(0,75,960,485);box(244,112,472,382,23,gradient(244,112,716,494,'#292e55','#141a35'),'#8a93be');line([[275,135],[330,135]],'#fff0ba',2);line([[630,135],[685,135]],'#fff0ba',2);
text(mode==='start'?'月面设施 / 06 号育苗舱':'06 号育苗舱 / 任务结算',480,145,13,'#c5c7fc','center');oval(480,202,37,31,'#151f3c','#596987');c.shadowColor='#cfff5a';c.shadowBlur=17;sprite(480,202,42);c.shadowBlur=0;
text(mode==='start'?'月壤温室':result,480,268,mode==='start'?45:34,'#fff0ba','center',true);
text(mode==='start'?'40 秒内收齐 6 颗种晶；撞到陨石 3 次则失败。':`种晶 ${count}/6    ·    碰撞 ${hits}/3    ·    剩余 ${Math.ceil(time)} 秒`,480,321,16,'#eef0ff','center');
text(mode==='start'?'按方向键移动，或点击 / 拖动让采集器驶向目标。':'重新开始将重置计时、种晶和陨石位置。',480,356,14,'#bcc6eb','center');
box(352,405,256,49,11,gradient(352,405,608,454,'#e6ff9e','#b9e94d'),'#edffc1');text(mode==='start'?'开始':'再试一次',464,430,20,'#222e1d','center',true);box(535,419,56,22,5,'#27371e22');text('Enter',563,430,11,'#29371c','center',true);
}
function render(){c.save();c.scale(sdk.width/960,sdk.height/600);scene();actors();hud();if(mode!=='play')overlay();c.restore();}
return {update,render};
}
