import { openSync, closeSync, fstatSync, constants, readFileSync } from 'node:fs'
import { join, sep } from 'node:path'

// Só anexos locais gerados pelo upload. Nunca interpretar caminhos arbitrários
// citados por uma página ou pelo modelo como autorização para ler um arquivo.
export function promptBlocks(text:string, dir?:string) {
  const blocks:object[]=[{type:'text',text}]
  if(!dir)return blocks
  let budget=4*1024*1024
  for(const piece of text.split(dir+sep).slice(1,7)){
    const match=/^(\d{8}-\d{6}-[a-f0-9]{4}-[\w.-]{1,80}\.(png|jpe?g|webp))(?=\s|$)/i.exec(piece)
    if(!match)continue
    try{
      const fd=openSync(join(dir,match[1]),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
      try{
        const stat=fstatSync(fd)
        if(!stat.isFile()||stat.size>budget)continue
        const data=readFileSync(fd)
        budget-=data.length
        blocks.push({type:'image',mimeType:'image/'+match[2].toLowerCase().replace('jpg','jpeg'),data:data.toString('base64')})
      }finally{closeSync(fd)}
    }catch{/* O caminho ainda segue no texto. */}
  }
  return blocks
}
