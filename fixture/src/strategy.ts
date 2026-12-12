import {daySky,height,ink,overlap,project,square,starBox,starName,width,world,type Box,type Dot,type Point,type Star} from './geometry';

export const asset=(file:string)=>import.meta.env.BASE_URL+'sky/'+file;
export const eventCount={hit:0,labels:0};

export async function load(version:string,centre:number){
  const frozen=Number(import.meta.env.VITE_SKY_CASE || 0)!==0;
  const r=await fetch(asset(version+(frozen?'-frozen':'')+'.json'));
  if(!r.ok) throw new Error('星表无法读取');
  if(!frozen) return r.json() as Promise<Star[]>;
  const rows=await r.json() as [number,number,number,number][];
  return rows.map(([id,longitude,height,ink])=>({id,longitude,height,ink}));
}

export function visible(stars:Star[],centre:number,flip:boolean,entry:number){
  return project(stars,centre,flip,entry!==0);
}

export function hit(dots:Dot[],x:number,y:number) {
  return dots.reduce((id,dot)=>{
    eventCount.hit++;
    return square(x-dot.x)+square(y-dot.y)<=9 ? dot.id : id;
  },0);
}

export function labels(dots:Dot[]) {
  const accepted:ReturnType<typeof starName>[]=[];
  for(const dot of [...dots].reverse()){
    const box=starName(dot);
    if(box.x<0 || box.y<0 || box.x+box.w>width || box.y+box.h>height) continue;
    if(accepted.some(used=>{eventCount.labels++;return overlap(box,used)})) continue;
    accepted.push(box);
  }
  return accepted;
}

export function paint(ctx:CanvasRenderingContext2D,dots:Dot[],level:number,update:boolean){
  ctx.fillStyle=daySky;
  ctx.fillRect(0,0,width,height);
  drawDots(ctx,dots,level);
}

export function drawDots(ctx:CanvasRenderingContext2D,dots:Dot[],level:number,clip?:Box){
  for(const dot of dots){
    const box=starBox(dot);
    if(clip && !overlap(clip,box)) continue;
    ctx.fillStyle=level && dot.id>=721 ? ['#dffffb','#ffd993'][dot.ink] : ink[dot.ink];
    ctx.fillRect(box.x,box.y,box.w,box.h);
  }
}

export function drawTrack(ctx:CanvasRenderingContext2D,points:Point[],centre:number,onlyMiddle:boolean){
  ctx.strokeStyle='#e1edfe';
  ctx.lineWidth=1;
  const shift=width/2-centre*4;
  ctx.beginPath();
  for(const turn of onlyMiddle?[0]:[-world,0,world]){
    for(let i=0;i<points.length;i++){
      const [x,y]=points[i];
      if(i===0) ctx.moveTo(x+turn+shift+.5,y+.5);
      else ctx.lineTo(x+turn+shift+.5,y+.5);
    }
  }
  ctx.stroke();
}

export function exportPlate(front:HTMLCanvasElement,dots:Dot[]){
  const result=ink.map(()=>{
    const output=document.createElement('canvas');
    output.width=width;output.height=height;
    return output;
  });
  const source=front.getContext('2d')!;
  for(let i=0;i<2;i++){
    const ctx=result[i].getContext('2d')!;
    const data=source.getImageData(0,0,width,height);
    const background=source.getImageData(0,0,width,height);
    const color=i===0?100:248;
    for(let p=0;p<data.data.length;p+=4){
      if(background.data[p]!==color) data.data[p+3]=0;
    }
    ctx.putImageData(data,0,0);
  }
  return result;
}
