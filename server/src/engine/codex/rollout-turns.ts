import {hash} from 'node:crypto'
import {open} from 'node:fs/promises'
import type {PositionedLine} from '../../tail.js'
import {bytes} from '../../window-lines.js'

// A ordem entre as duas famílias de registro varia. Associe a ocorrência N
// do mesmo texto à ocorrência N concluída, exclusivamente dentro do turno.
type Row={type:string;payload?:any}
type Turn={modern:boolean;pairs:Map<number,number>}
const boundary=(p:Row)=>p.type==='event_msg'&&['task_started','task_complete','turn_aborted'].includes(p.payload?.type)
function decode(line:PositionedLine):Row {
  try{return JSON.parse(line.text)??{}}catch{return {} as Row}
}
function indexTurn(streaming=false){
  const positions=new Map<string,{raw:number[];done:number[]}>()
  const result:Turn={modern:false,pairs:new Map()}
  function add(row:Row,pos:number){
    const p=row.payload
    const complete=row.type==='event_msg'&&p?.type==='item_completed'
    if(complete)result.modern=true
    const item=complete?p.item:p
    if(complete?!['AgentMessage','agentMessage'].includes(item?.type):
      row.type!=='response_item'||item?.type!=='message'||item.role!=='assistant')return
    const text=Array.isArray(item.content)?item.content.map((b:any)=>b?.text??'').join(''):item.text
    if(typeof text!=='string'||!text)return
    // Na fatia já decodificada basta a igualdade das próprias strings.
    const key=streaming?hash('sha256',text):text
    const group=positions.get(key)??{raw:[],done:[]}
    positions.set(key,group)
    if(complete)group.done.push(pos)
    else group.raw.push(pos)
  }
  function finish(){
    for(const {raw,done} of positions.values()){
      if(streaming){raw.sort((a,b)=>a-b);done.sort((a,b)=>a-b)}
      for(let j=0;j<Math.min(raw.length,done.length);j++)result.pairs.set(raw[j],done[j])
    }
    return result
  }
  return {add,finish}
}
function suppress(turn:Turn,row:Row,pos:number){
  if(!turn.modern||row.type!=='response_item')return false
  if(row.payload?.type!=='message')return true
  return row.payload.role==='assistant'&&turn.pairs.has(pos)
}

// Decodificar o JSON uma única vez por fatia, inclusive nas linhas grandes.
export function turnModes(lines:PositionedLine[],left=false,right=false){
  const rows=lines.map(decode),hidden=new Set<number>()
  const groups:{from:number;to:number}[]=[]
  let from=0
  function finish(to:number){
    if(from<to){
      if(!from||to===lines.length)groups.push({from,to})
      let modern=false
      for(let i=from;i<to&&!modern;i++)modern=rows[i].type==='event_msg'&&rows[i].payload?.type==='item_completed'
      // O índice do turno inteiro decide nas bordas abertas.
      if(modern&&!(left&&from===0||right&&to===lines.length)){
        const index=indexTurn()
        for(let i=from;i<to;i++)index.add(rows[i],lines[i].pos)
        const turn=index.finish()
        for(let i=from;i<to;i++)if(suppress(turn,rows[i],lines[i].pos))hidden.add(lines[i].pos)
      }
    }
    from=to+1
  }
  for(let i=0;i<rows.length;i++)if(boundary(rows[i]))finish(i)
  finish(rows.length)
  return {rows,hidden,groups}
}

// Entre páginas, reter somente posições numéricas. O teto vale para o
// processo inteiro, mesmo ao alternar entre vários históricos grandes.
type Range={lo:number;hi:number;turn:Turn}
const recent=new Map<Range,string>()
const maxRanges=256,maxPairs=131072
let pairs=0
function remember(version:string,range:Range){
  if(range.turn.pairs.size>maxPairs)return
  recent.set(range,version)
  pairs+=range.turn.pairs.size
  for(const [old] of recent){
    if(recent.size<=maxRanges&&pairs<=maxPairs)break
    recent.delete(old)
    pairs-=old.turn.pairs.size
  }
}
function cached(version:string,pos:number){
  for(const [range,key] of recent){
    if(key===version&&range.lo<=pos&&pos<range.hi){
      recent.delete(range)
      recent.set(range,key)
      return range
    }
  }
}

// Só as bordas abertas da página e as visitas por byte precisam consultar
// vizinhos. Reter apenas posições, nunca o texto ou o turno inteiro.
export async function turnLookup(file:string,signal?:AbortSignal){
  const handle=await open(file,'r')
  const stat=await handle.stat({bigint:true}).catch(async err=>{await handle.close();throw err})
  // A identidade é a do descritor aberto. Até um acréscimo invalida o
  // retrato anterior: pode completar o último par ou ser uma reescrita.
  const size=Number(stat.size)
  const version=[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':')
  const ranges:Range[]=[]
  const reader={handle,size,signal,ranges:[]}
  // Varra quebras de linha em blocos. Não materialize imagens ou saídas de
  // ferramenta gigantes para decidir se uma mensagem de texto já apareceu.
  async function* neighbors(pos:number,back:boolean){
    const chunk=65536
    let edge=pos
    while(back?pos>0:pos<size){
      const start=back?Math.max(0,pos-chunk):pos
      const stop=back?pos:Math.min(size,pos+chunk)
      const data=await bytes(reader,start,Math.min(stop+512,size)-start)
      let cursor=back?stop-start-1:0
      for(;;){
        const nl=back?(cursor<0?-1:data.lastIndexOf(10,cursor)):data.indexOf(10,cursor)
        const last=nl<0||nl>=stop-start
        if(last&&(back?start>0:stop<size))break
        const boundary=last?(back?0:size):start+nl+1
        const left=back?boundary:edge,right=back?edge:boundary
        edge=boundary
        if(right>left){
          const prefix=left>=start?data.subarray(left-start,Math.min(right,left+512)-start):
            await bytes(reader,left,Math.min(512,right-left))
          const head=prefix.toString('utf8')
          const relevant=head.includes('event_msg')||head.includes('response_item')&&head.includes('message')
          if(relevant&&right-left<=256*1024*1024){
            const buf=left>=start&&right<=start+data.length?data.subarray(left-start,right-start):await bytes(reader,left,right-left)
            yield {row:decode({text:buf.toString('utf8'),pos:left}),pos:left,end:right}
          }
        }
        if(last)break
        cursor=nl+(back?-1:1)
      }
      pos=back?start:stop
    }
  }
  async function at(pos:number){
    const known=ranges.find(r=>r.lo<=pos&&pos<r.hi)
    if(known)return known.turn
    const hit=cached(version,pos)
    if(hit)return hit.turn
    const index=indexTurn(true)
    let lo=0,hi=size
    for(const back of [true,false]){
      for await(const line of neighbors(pos,back)){
        if(boundary(line.row)){
          if(back)lo=line.end
          else hi=line.pos
          break
        }
        index.add(line.row,line.pos)
      }
    }
    const turn=index.finish()
    if(ranges.length>=128)ranges.shift()
    const range={lo,hi,turn}
    ranges.push(range)
    remember(version,range)
    return turn
  }
  return {close:()=>handle.close(),at,
    async modes(lines:PositionedLine[],left:boolean,right:boolean){
      const result=turnModes(lines,left,right)
      const {rows,hidden,groups}=result
      for(const {from,to} of groups){
        if(!(left&&from===0||right&&to===lines.length))continue
        let turn:Turn|undefined
        for(let i=from;i<to;i++){
          const row=rows[i],pos=lines[i].pos
          if(row.type!=='response_item'||row.payload?.type==='message'&&row.payload.role!=='assistant')continue
          turn??=await at(pos)
          if(suppress(turn,row,pos))hidden.add(pos)
          else hidden.delete(pos)
        }
      }
      return result
    }}
}
