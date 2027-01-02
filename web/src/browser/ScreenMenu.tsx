import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { screens, screenChoice, type BrowserClientMsg, type BrowserStateMsg } from '../../../shared/browser'

/** Um menu da faixa abre logo abaixo dela, em quantas linhas ela estiver, sem cobrir botão nenhum, e cabe na coluna. */
export function below(button:HTMLElement|null) {
  const box=button?.closest<HTMLElement>('.browser-col'), bar=button?.closest('.browser-meta')
  if(!bar||!box)return
  const top=Math.round(bar.getBoundingClientRect().bottom-box.getBoundingClientRect().top)+2
  return {top, maxHeight:`calc(100% - ${top+8}px)`}
}

export function ScreenMenu({state,send}:{state:BrowserStateMsg;send:(m:BrowserClientMsg)=>void}) {
  const {t}=useTranslation()
  const [open,setOpen]=useState(false)
  const [width,setWidth]=useState('')
  const [height,setHeight]=useState('')
  const anchor=useRef<HTMLButtonElement>(null)
  const size=screenChoice({mode:'custom',width:Number(width),height:Number(height)})
  const close=()=>{ setOpen(false); anchor.current?.focus() }
  const choose=(message:BrowserClientMsg)=>{ send(message); close() }
  return <div onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))setOpen(false)}}
    onKeyDown={e=>{
      if(open && e.key==='Escape'){e.stopPropagation();close()}
    }}>
    <button type="button" className="ghost browser-meta__btn" ref={anchor} aria-expanded={open}
      title={t('browser.sizes.title')} onClick={()=>{
        setWidth(String(state.viewport.width));setHeight(String(state.viewport.height));setOpen(!open)
      }}>{state.viewport.width} × {state.viewport.height} ▾</button>
    {open && <div className="browser-sizes" style={below(anchor.current)} role="group" aria-label={t('browser.sizes.title')}>
      <strong>{t('browser.sizes.title')}</strong>
      <button type="button" className="ghost" aria-pressed={state.screen==='column'}
        onClick={()=>choose(state.baton.kind==='operator' && state.baton.you ? {type:'fit'} : {type:'screen',mode:'column'})}>
        {t('browser.fit')}</button>
      {(['phone','tablet','desktop'] as const).map(mode=>{
        const s=screens[mode]
        return <button key={mode} type="button" className="ghost" aria-pressed={state.screen===mode}
          onClick={()=>choose({type:'screen',mode})}>
          {t(`browser.sizes.${mode}`)} · {s.width} × {s.height}{s.touch?' · '+s.scale+'× '+t('browser.sizes.touch'):''}
        </button>
      })}
      <button type="button" className="ghost" onClick={()=>choose({type:'screen',mode:'rotate'})}>{t('browser.sizes.rotate')}</button>
      <form onSubmit={e=>{e.preventDefault(); if(size)choose({type:'screen',...size})}}>
        <label>{t('browser.sizes.width')}<input type="number" min={320} max={1920} value={width} onChange={e=>setWidth(e.target.value)} /></label>
        <label>{t('browser.sizes.height')}<input type="number" min={240} max={1200} value={height} onChange={e=>setHeight(e.target.value)} /></label>
        <button disabled={!size}>{t('browser.sizes.apply')}</button>
      </form>
    </div>}
  </div>
}
