import {createHash,randomUUID} from 'node:crypto'
import {mkdir,writeFile,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {z} from 'zod'
import {audioBlockBytes} from '../../shared/remote.js'
import {extension,maxFile} from './question-files.js'
import {rotateUploads} from './uploads.js'

const meta={
  id:z.string(), operationId:z.string().uuid(), validUntil:z.number().int(),
  conversationRevision:z.string().min(1).max(128), sha256:z.string().regex(/^[a-f0-9]{64}$/),
  ext:z.enum(['.pdf','.jpg','.jpeg','.png','.webp','.txt']), size:z.number().int().min(1).max(maxFile),
}
export const attachment=z.object({action:z.literal('attach'),...meta})
export const mediaStatus=z.object({action:z.literal('mediaStatus'),...meta})
export const mediaChunk=z.object({action:z.literal('mediaChunk'),...meta,
  index:z.number().int().min(0).max(Math.floor(maxFile/audioBlockBytes)),
  data:z.string().min(1).max(audioBlockBytes*4/3).base64()})

// Um parcial em memória por concessão. O recibo só leva os metadados
// da operação final. Perder o parcial exige outro toque no aparelho.
type Command=z.infer<typeof attachment>
export class PhoneUpload {
  private parts:Buffer[]=[]
  private at=Date.now()
  constructor(readonly command:Command){}
  matches(command:Command){return JSON.stringify(command)===JSON.stringify(this.command)}
  get expired(){return Date.now()>=this.command.validUntil || Date.now()-this.at>120000}
  get next(){return this.parts.length}
  receive(index:number,data:string){
    const bytes=Buffer.from(data,'base64')
    const size=Math.min(audioBlockBytes,this.command.size-index*audioBlockBytes)
    if(size<=0||bytes.length!==size||index>this.next)return false
    if(index<this.next)return this.parts[index].equals(bytes)
    this.parts.push(bytes)
    this.at=Date.now()
    return true
  }
  async prepare(dir:string){
    if(this.next!==Math.ceil(this.command.size/audioBlockBytes))return 409
    const buffer=Buffer.concat(this.parts)
    const ext=extension(buffer,'anexo'+this.command.ext)
    if(!ext||createHash('sha256').update(buffer).digest('hex')!==this.command.sha256)return 415
    const path=join(dir,'phone-'+randomUUID()+ext)
    await mkdir(dir,{recursive:true,mode:0o700})
    rotateUploads(dir)
    const remove=()=>unlink(path).catch(()=>{})
    try{await writeFile(path,buffer,{flag:'wx',mode:0o600})}
    catch(err){if((err as NodeJS.ErrnoException).code!=='EEXIST')await remove();throw err}
    return {path,remove}
  }
}
