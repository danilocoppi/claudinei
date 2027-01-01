import type { Locator } from 'playwright-core'

// No teste exportado só usamos dados, nunca código gerado pela página.
export type Target = { by:'test'|'role'|'label'|'text'|'id'|'path'; value:string; role?:string; frames?:string[] }
export function locate(root: Pick<import('playwright-core').Page,'locator'|'getByTestId'|'getByRole'|'getByText'|'getByLabel'|'frameLocator'>, t:Target):Locator {
  for(const frame of t.frames??[]) root=root.frameLocator(frame)
  switch(t.by){
    case 'test':return root.getByTestId(t.value)
    case 'role':return root.getByRole(t.role as Parameters<typeof root.getByRole>[0],{name:t.value,exact:true})
    case 'label':return root.getByLabel(t.value,{exact:true})
    case 'text':return root.getByText(t.value,{exact:true})
    default:return root.locator(t.value)
  }
}

export async function preferred(loc:Locator, hint:{editable?:boolean;role?:string;name?:string;path?:string;private?:boolean;frames?:string[]}={}):Promise<Target|undefined>{
  if(!loc.getAttribute) return
  // Não incluir nem o id nem o test id de um campo que possa ecoar segredos.
  if(hint.private) return hint.path ? {by:'path',value:hint.path,frames:hint.frames} : undefined
  const timeout=600
  const attr=(name:string)=>loc.getAttribute(name,{timeout})
  const test=await attr('data-testid')
  const id=await attr('id')
  const tries:Target[]=[]
  if(test) tries.push({by:'test',value:test})
  if(hint.role && /^[a-z]+$/.test(hint.role) && hint.name) tries.push({by:'role',role:hint.role,value:hint.name})
  if(hint.name) tries.push({by:'label',value:hint.name})
  const text=hint.editable?'':(await loc.innerText({timeout})).trim()
  if(text) tries.push({by:'text',value:text})
  if(id && /^[a-zA-Z_][\w-]{0,63}$/.test(id) && !/\d{5}/.test(id)) tries.push({by:'id',value:'#'+id})
  for(const t of tries){
    if(t.value.length>150 || /[\p{C}\u2028\u2029]/u.test(t.value))continue
    const candidate=locate(loc.page(),{...t,frames:hint.frames})
    if(await candidate.count()===1 && await loc.and(candidate).count()===1) return hint.frames?.length ? {...t,frames:hint.frames} : t
  }
  return hint.path ? {by:'path',value:hint.path,frames:hint.frames} : undefined
}
