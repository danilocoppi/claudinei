// O protocolo do WebSocket da tela do navegador embutido (`/ws/browser/:projectId/:engine`),
// que o servidor e a web compartilham. Sem dependência de Node: a web compila este arquivo.
//
// Servidor → web:
// - texto JSON: `BrowserStateMsg`;
// - binário: `FRAME_HEADER_BYTES` bytes (uint32 big-endian com o tamanho do
//   cabeçalho JSON), o cabeçalho (`FrameHeader`) e a imagem (JPEG do quadro,
//   PNG do congelado).
// Web → servidor, texto JSON: `BrowserClientMsg`.

/** O cabeçalho de um quadro binário: `frame` (JPEG do screencast) ou `still` (PNG do congelado). */
export interface FrameHeader { kind: 'frame' | 'still'; seq: number; width: number; height: number }

export interface BrowserStateMsg {
  pages?:{id:number;active:boolean;origin:string;title?:string}[]
  transfer?:{id:string;count?:number;external?:boolean;origin:string;download:boolean;accept?:string;multiple?:boolean;name?:string;size?:number}
  loginAvailable?:boolean
  recordingSince?: number
  screen?: ScreenMode
  type: 'state'; url: string; title: string; loading: boolean; crashed: boolean
  /** `you`: o dono do bastão é o usuário deste espectador. */
  baton: { kind: 'free' } | { kind: 'agent' } | { kind: 'operator'; name: string; you: boolean }
  waiting?: { elapsedSeconds: number; warning: boolean }
  viewport: { width: number; height: number }
  dialog: { id: number; type: 'confirm' | 'prompt'; message: string; defaultValue?: string } | null
  notices: string[]; lastAction: { text: string; at: number; point?: { x: number; y: number } } | null
  sandbox: boolean
  unavailable?: { code: 'browser_not_installed' | 'launch_failed'; hint: string; message: string }
  closed?: 'idle' | 'evicted' | 'closed_by_user' | 'closed_by_agent' | 'browser_closed' | 'shutdown'
}

export interface BrowserModifiers { alt?: boolean; ctrl?: boolean; meta?: boolean; shift?: boolean }
export type BrowserClientMsg =
  | ({type:"screen"} & ScreenChoice)
  | {type:'page';action:'new'|'close'|'select';id?:number}
  | PickRequest
  | { type: 'fit' } | { type: 'blur' } | { type: 'composition'; active: boolean }
  | { type: 'visible'; visible: boolean }
  | { type: 'resize'; density?:number; width: number; height: number }
  | BrowserModifiers & { type: 'pointer'; phase: 'down' | 'up' | 'move'; x: number; y: number; button: 'left' | 'middle' | 'right'; clickCount?: number }
  | BrowserModifiers & { type: 'wheel'; x: number; y: number; dx: number; dy: number }
  | { type: 'key'; phase: 'down' | 'up'; key: string; code: string; alt: boolean; ctrl: boolean; meta: boolean; shift: boolean }
  | { type: 'text'; text: string }
  | { type: 'navigate'; url: string }
  | { type: 'history'; action: 'back' | 'forward' | 'reload' }
  | { type: 'take' } | { type: 'release' }
  | { type: 'dialog'; accept: boolean; text?: string }
  | { type: 'freeze'; on: boolean }

export const FRAME_HEADER_BYTES = 4   // uint32 big-endian com o tamanho do JSON

export type PickRequest = {
  type: 'pick'; id: number; x: number; y: number; up: number; name?: string; select: boolean
}
export type PickElement = {
  name: string; role: string; rect: {x:number; y:number; w:number; h:number}
  locator: string; html: string; styles: Record<string,string>
  component?: string; source?: string; url: string
}
export type PickReply = {
  type:'picked'; id:number; element?:PickElement; changed?:boolean
  error?:'missing'|'private'|'closed'|'frame'|'busy'|'multiple'
}

export const screens = {
  phone: {width:390,height:844,scale:2,touch:true},
  tablet: {width:768,height:1024,scale:2,touch:true},
  desktop: {width:1280,height:800,scale:1,touch:false},
}
export type ScreenMode = keyof typeof screens | 'custom' | 'column'
export type ScreenChoice = {mode:ScreenMode|'rotate';width?:number;height?:number}
export function screenChoice({mode,width,height}:Record<string,unknown>):ScreenChoice|null {
  if(mode==='custom') {
    if(typeof width!=='number'||typeof height!=='number'||!Number.isInteger(width)||!Number.isInteger(height)
      ||width<320||width>1920||height<240||height>1200)return null
    return {mode,width,height}
  }
  return mode==='column'||mode==='phone'||mode==='tablet'||mode==='desktop'||mode==='rotate'?{mode}:null
}
