import { UserError } from '../../user-error.js'
import { randomUUID } from 'node:crypto'
import type { PendingQuestion, Question } from '../../../../shared/questions.js'

const invalid=():never=>{throw new Error('Formato ou resposta de formulário ACP incompatível.')}
const format=():never=>{throw new UserError('answer_format','Confira o formato da resposta.')}
const range=():never=>{throw new UserError('answer_range','Resposta fora do intervalo permitido.')}
type Field={key:string;question:Question;read:(s:string,group?:string[])=>unknown}

export function form(p:any) {
  const fields:Field[]=[]
  const pending:PendingQuestion={toolUseId:randomUUID(),questions:[],transport:true,elicitation:true}
  const message=String(p.message??'').slice(0,1000)
  if(p.mode==='url'){
    const url=new URL(p.url)
    if(url.protocol!=='https:'||url.username||url.password)invalid()
    pending.url=url.href
    pending.questions=[{question:message,header:url.host,options:[{label:url.host,description:url.href}],multiSelect:false}]
  }else{
    const schema=p.requestedSchema
    if(p.mode!=null&&p.mode!=='form'||schema?.type!=='object'||!schema.properties||Array.isArray(schema.properties))invalid()
    for(const [key,f] of Object.entries<any>(schema.properties)){
      const many=f?.type==='array'
      const item=many?f.items:f
      if(!item||!['integer','number','boolean','string'].includes(item.type)||many&&item.type!=='string')invalid()
      const choices:any[]=item.type==='boolean'?[{title:'sim',const:true},{title:'não',const:false}]
        :item.oneOf??item.anyOf??item.enum?.map((v:string,i:number)=>({const:v,title:item.enumNames?.[i]??v}))??[]
      if(!Array.isArray(choices)||choices.length>100||many&&!choices.length)invalid()
      const labels=new Map<string,unknown>()
      for(const c of choices){
        const label=c.title??c.const
        if(typeof label!=='string'||!label.trim()||label.length>300||labels.has(label))invalid()
        if(item.type!=='boolean'&&typeof c.const!=='string')invalid()
        labels.set(label,c.const)
      }
      const title=String(f.title||key)
      const question:Question={question:[message,title,f.description].filter(Boolean).join(' · '),header:title,
        booleanChoice:item.type==='boolean',optional:!schema.required?.includes(key),multiSelect:many,capabilities:{freeText:!choices.length},
        options:Array.from(labels.keys(),(label,i)=>({label,description:String(choices[i].description??'')}))}
      if(fields.some(x=>x.question.question===question.question))question.question+=' ('+key+')'
      fields.push({key,question,read(s,group){
        if(typeof s!=='string'||!s.trim())format()
        if(labels.size){
          const values=(many?(group??(labels.has(s)?[s]:s.split(', '))):[s]).map(x=>labels.has(x)?labels.get(x):format())
          if(values.length<f.minItems||values.length>f.maxItems)range()
          return many?values:values[0]
        }
        if(f.type==='string'){
          if(s.length<f.minLength||s.length>f.maxLength)range()
          return s
        }
        const n=Number(s)
        if(!Number.isFinite(n)||f.type==='integer'&&!Number.isSafeInteger(n))format()
        if(n<f.minimum||n>f.maximum)range()
        return n
      }})
    }
    if(!fields.length||fields.length>20)invalid()
    pending.questions=fields.map(x=>x.question)
  }
  return {pending,answer(answers:Record<string,string>,groups?:string[][]){
    if(!answers||typeof answers!=='object'||Array.isArray(answers))format()
    if(pending.url)return {action:'accept'}
    const content=Object.create(null)
    for(const [i,{key,question,read}] of fields.entries()){
      const value=answers[question.question]??''
      if(!value && question.optional)continue
      content[key]=read(value,groups?.[i])
    }
    return {action:'accept',content}
  }}
}
