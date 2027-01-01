export type VaultKind='token'|'login'|'file'|'totp'
export type VaultUse=
  |{kind:'command';program:string;args?:string[]}
  |{kind:'http';method:string;url:string;below?:boolean}
  |{kind:'browser';origin:string}
export type VaultInfo={id:string;name:string;label:string;kind:VaultKind;anonymous?:boolean;projects:number[];uses:VaultUse[];
  changed?:{index:number;at?:number;path?:string;stamp?:string}[];revision:number;created:number;updated:number;last?:{at:number;owner:number;project:number;via:string;origin?:string|null;requester?:string|null}}
export type VaultStatus={created:boolean;open:boolean;until?:number;retry:number;items:VaultInfo[]
  missing?:boolean
  damaged?:boolean
  permissions?:{folder:boolean;mode:string;path:string}
  backup?:string
  recovery?:{ticket:string;count:number;at:number}
  reset?:{ticket:string;names:string[]}
}

// Só o envelope de chave privada tem quebras significativas para o SSH.
// Não mexer em certificados, arquivos de configuração ou texto arbitrário.
function keyEnvelope(value:string){
  if(!value.trimStart().startsWith('-----BEGIN ')||!value.includes('-----END '))return
  const text=value.replaceAll('\\n','\n').replace(/\r\n?/g,'\n').trim()
  if(!text.endsWith('PRIVATE KEY-----'))return
  const first=text.indexOf('\n'),last=text.lastIndexOf('\n')
  if(first<0||last<=first+1)return
  const label=text.slice(11,first-5)
  if(!text.startsWith('-----',first-5)||!label.endsWith('PRIVATE KEY')||
    !/^(?:[A-Z0-9]+ )*PRIVATE KEY$/.test(label)||
    text.slice(last+1).trimStart()!=='-----END '+label+'-----')return
  return text
}
export function looksLikePrivateKey(value:string){
  return keyEnvelope(value)!==undefined
}
export function normalizePrivateKey(value:string){
  const key=keyEnvelope(value)
  return key?key.replace(/^[ \t]+/gm,'')+'\n':value
}
