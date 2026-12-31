"""Ensaio isolado com o WebKitGTK do sistema, chamado por verify-phone-outbox.mjs."""
import sys
import os
import tempfile
import gi

gi.require_version('Gtk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gtk, GLib, WebKit2

width = int(sys.argv[1])
height = 670 if width == 320 else 830
output = os.path.join(sys.argv[2], f'webkit-media-pt-BR-{width}.png')
window = Gtk.OffscreenWindow()
window.set_default_size(width, height)
profile = tempfile.TemporaryDirectory()
storage = WebKit2.WebsiteDataManager(base_data_directory=profile.name, base_cache_directory=profile.name)
context = WebKit2.WebContext.new_with_website_data_manager(storage)
view = WebKit2.WebView.new_with_context(context)
view.get_settings().set_hardware_acceleration_policy(WebKit2.HardwareAccelerationPolicy.NEVER)
manager = view.get_user_content_manager()
window.add(view)
ok = False


def picture():
    window.get_pixbuf().savev(output, 'png', [], [])
    view.evaluate_javascript('window.resume()', -1, None, None, None, None)
    return False


def report(_, result):
    global ok
    value = result.get_js_value().to_string()
    if value == 'picture':
        GLib.timeout_add(180, picture)
        return
    ok = value == 'ok'
    print('WebKitGTK', WebKit2.get_major_version(), WebKit2.get_minor_version(), value, output, flush=True)
    Gtk.main_quit()


manager.register_script_message_handler('report')
manager.connect('script-message-received::report', report)
test = r"""
const report=s=>window.webkit.messageHandlers.report.postMessage(s)
window.onerror=msg=>report(String(msg))
let next=0,sent=0,fail=true
const expires=Date.now()+120000
window.fetch=async(url,req)=>{
  const body=JSON.parse(req.body)
  const {operationId,action}=body
  const reply=data=>new Response(JSON.stringify(data))
  if(action==='pair')return reply({token:'synthetic-ticket'})
  if(action==='read')return reply({selected:'a',expires,media:true,revision:1,targets:[{name:'Projeto Alfa',
    engine:'claude',localId:'a',questionOwner:'qr',status:'idle',conversationRevision:'A',blocked:false}]})
  if(action==='mediaStatus')return reply(sent?{state:'confirmed',operationId}:{next})
  if(action==='mediaChunk'){
    if(body.index!==next)throw Error('duplicado')
    if(body.index===1 && fail){fail=false;throw Error('rede')}
    return reply({next:++next})
  }
  if(action==='attach'){sent++;throw Error('resposta perdida')}
  if(action==='receipt')return reply({state:'confirmed',operationId})
  throw Error(action)
}
window.addEventListener('load',async()=>{
  const q=s=>document.querySelector('.rc-media '+s)
  const wait=async fn=>{
    for(let i=0;i<160;i++){
      if(fn())return
      await new Promise(resolve=>setTimeout(resolve,40))
    }
    throw Error('prazo '+fn+' '+document.body.innerText.slice(-350))
  }
  try{
    await wait(()=>q('summary'))
    q('summary').click()
    const files=new DataTransfer()
    files.items.add(new File(['arquivo de teste\n'.repeat(3300)],'exemplo.txt',{type:'text/plain'}))
    const el=q('input')
    el.files=files.files
    el.dispatchEvent(new Event('change',{bubbles:true}))
    await wait(()=>q('li .rc-primary'))
    if(document.body.scrollWidth>innerWidth || q('li').scrollWidth>q('li').clientWidth+1)throw Error('largura')
    q('.rc-outbox-body').scrollTop=500
    await new Promise(resolve=>{window.resume=resolve;report('picture')})
    for(let i=0;i<3;i++){
      q('li .rc-primary').click()
      const ready=()=>i===0?!fail:i===1?sent===1:!q('li')
      await wait(()=>ready()&&!q('li .rc-primary:disabled'))
    }
    if(next!==2||sent!==1)throw Error('repetição')
    report('ok')
  }catch(e){report(String(e))}
})
"""
manager.add_script(WebKit2.UserScript.new(test, WebKit2.UserContentInjectedFrames.TOP_FRAME,
                   WebKit2.UserScriptInjectionTime.START, None, None))
window.show_all()
view.load_uri('http://127.0.0.1:9196/?pt-BR,' + ('light-fun' if width == 320 else 'dark-fun') + '#invite')
GLib.timeout_add_seconds(20, Gtk.main_quit)
Gtk.main()
window.destroy()
sys.exit(0 if ok else 1)
