export const width=240;
export const height=120;
export const world=1440;
export const radius=3;
export type Star={id:number; longitude:number; height:number; ink:number};
export type Dot={id:number; x:number; y:number; ink:number};
export type Box={x:number; y:number; w:number; h:number};
export type Point=[number,number];
export const daySky='#0b1328';
export const ink=['#64e5e0','#f8b640'];
export const square=(n:number)=>n*n;

export function project(stars:Star[],centre:number,flip:boolean,wrap:boolean):Dot[] {
  const origin=centre*4;
  return stars.flatMap(({id,longitude,height:y,ink})=>{
    let dx=longitude-origin;
    if (wrap) dx=((dx+world+world/2)%world)-world/2;
    if (dx < -width/2 || dx >= width/2) return [];
    return [{id,x:flip?width-1-(dx+width/2):dx+width/2,y:flip?height-1-y:y,ink}];
  }).sort((a,b)=>a.id-b.id);
}

export function overlap(a:Box,b:Box) {
  return a.x < b.x+b.w && b.x < a.x+a.w && a.y < b.y+b.h && b.y < a.y+a.h;
}

export function starBox(dot:Dot):Box {
  return {x:dot.x-radius,y:dot.y-radius,w:2*radius+1,h:2*radius+1};
}

export function starName(dot:Dot) {
  return {id:dot.id,x:dot.x+5,y:dot.y-6,w:34,h:12};
}
