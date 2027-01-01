import { expect,it } from 'vitest'
import { networkText, headers, destination } from '../src/browser/network.js'
it('oculta autorização, cookies, chaves, consulta e credenciais do corpo',()=>{
  const secret='ghp_'+'abcdef0123456789'.repeat(3)
  expect(headers({Authorization:'x',Cookie:'y','Set-Cookie':'z','x-service-key':'other','Content-Type':'text/html'})).toEqual({'content-type':'text/html'})
  expect(destination('https://u:p@example.org/path?token=value#frag')).toBe('https://example.org/path')
  expect(networkText(secret)).not.toContain(secret)
  expect(networkText('{"password":"123"}')).not.toContain('123')
  expect(networkText('ok')).toBe('ok')
})
it('mantém a rota, o erro e os vizinhos de cada segredo',()=>{
  expect(networkText("Unexpected token '<' in JSON")).toContain("Unexpected token")
  expect(destination('https://example.org/api/tokens/lista')).toContain('/api/tokens/lista')
  for(const input of ['{"access_token":"abc","ok":1}','secret=abc&ok=1','?pass%77ord=abc&ok=2','Authorization: Basic abc\nok']){
    expect(networkText(input)).toContain('ok')
    expect(networkText(input)).not.toContain('abc')
  }
})
it('oculta segredos também em trechos JSON de console e em URLs no meio de texto',()=>{
  for(const raw of ['retorno {"access_token":"abc","nome":"Ana"}','GET https://example.org/a?password=abc&nome=Ana']){
    expect(networkText(raw)).not.toContain('abc')
    expect(networkText(raw)).toContain('Ana')
  }
})
it('preserva diagnóstico, HTML, código e JSON incompleto sem divulgar o campo',()=>{
  for(const text of ['[vite] Internal server error: Unexpected token, expected "," (12:4)','[HMR] token mismatch in /src/App.tsx','<style>a{}</style><input type=password>','function parse(){return token}']){
    expect(networkText(text)).toBe(text)
  }
  const partial=networkText('{"password":"privado","nome":"visivel')
  expect(partial).toContain('visivel')
  expect(partial).not.toContain('privado')
})
it('filtra pares, chaves escapadas, dados aninhados, XML, formulário e HTML',()=>{
  const value='privado123'
  const nested=JSON.stringify({body:JSON.stringify({args:JSON.stringify({senha:value})})})
  for(const payload of [nested,'["password","privado123"]','{"value":"privado123","name":"password"}',
    '{"pass\\u0077ord":"privado123"}','<password>privado123</password>',
    '<input value="privado123" name=csrf_token>',...['otp','cvv','auth','credential','jwt','bearer','signature'].flatMap(k=>[JSON.stringify({[k]:value}),k+'='+value])]){
    const output=networkText('dados '+payload+' fim')
    expect(output,payload).not.toContain(value)
    expect(output).toContain('fim')
  }
})
it('corta após mascarar o último valor mesmo com vários megabytes na entrada',()=>{
  const output=networkText('inicio '+'x'.repeat(65500)+'?otp='+'privado'.repeat(500000))
  expect(output).toContain('inicio')
  expect(output).not.toContain('privado')
  expect(Buffer.byteLength(output)).toBeLessThanOrEqual(65536)
})
it('não deixa sufixos de credenciais, e preserva vizinhos de JSON interno',()=>{
  const nested=networkText(JSON.stringify({body:JSON.stringify({password:'abc'}),ok:true}))
  expect(nested).toContain('"ok":true')
  expect(nested).not.toContain('abc')
  for(const text of ['Bearer abc123','password=hidden abc123&ok=2','x: ok Cookie: a=value; b=abc123','{"body":{"name":"password","value":"abc123"},"foo":']){
    expect(networkText(text),text).not.toContain('abc123')
  }
})
it.each(['<a','<input '])('não percorre o restante do corpo a cada abertura de %s',prefix=>{
  const text=prefix.repeat(Math.floor(72000/prefix.length))
  const start=performance.now()
  const result=networkText(text)
  expect(performance.now()-start).toBeLessThan(50)
  expect(result.startsWith(prefix)).toBe(true)
})

it.each([
  '<password hint="a<b">SEGREDO</password>',
  '<a.password>SEGREDO</a.password>',
  '<password><![CDATA[SEGREDO]]></password>',
  '<password><![CDATA[</password>SEGREDO]]></password>',
  '<input placeholder=">" type=password value="SEGREDO">',
  '<password>LINHA1<br>SEGREDO</password>',
])('preserva o texto vizinho e filtra a marcação %s',fragment=>{
  const result=networkText('antes '+fragment+' depois')
  expect(result).not.toContain('SEGREDO')
  expect(result).toMatch(/^antes .*•••.* depois$/)
})

it('preserva o diagnóstico ao redor do segredo em 1.440 combinações de marcação e JSON',()=>{
  const antes = {
    nada:'',
    parágrafo:'<p>LEGIVEL1</p>',
    script:"<script>for(let i=0;i<n;i++){ // don't\n}</script><p>LEGIVEL1</p>",
    apóstrofo:"<p>1 <2 it's ok LEGIVEL1</p>",
    'aspas soltas':'<a href=x title=5">LEGIVEL1</a>',
    genérico:'Promise<Token> LEGIVEL1\n',
    'react 19':'<App>\n  <AuthProvider>\n    <Password>\n+     <div> LEGIVEL1\n',
    comparação:'if(a<token&&b>c){LEGIVEL1}\n',
    jsx:'12 | <Password value={v} on={f}>\n</Form> LEGIVEL1\n',
    comentário:"<!-- don't <b --> LEGIVEL1 ",
    doctype:'<!doctype html><meta name=x content="a>b"> LEGIVEL1 ',
    cdata:"<![CDATA[ it's <b ]]> LEGIVEL1 ",
    'vazio':'<token/> LEGIVEL1 ',
    regex:'s.replace(/<(a|b)"/g,"") ;LEGIVEL1\n',
    estilo:"<style>a::before{content:'<'}</style> LEGIVEL1 ",
    seta:'x => y <= 3 && "LEGIVEL1"\n'
  }
  const seg = {
    xml:'<password>SEGREDO</password>',
    atributos:'<password a="1" b=\'2\'>SEGREDO</password>',
    ns:'<ns:senha>SEGREDO</ns:senha>',
    cdata:'<password><![CDATA[SEGREDO]]></password>',
    br:'<password>a<br>SEGREDO</password>',
    csrf:'<input type=hidden name=csrf_token value="SEGREDO">',
    'valor antes':'<input value="SEGREDO" name="csrf_token">',
    simples:"<input type='password' value='SEGREDO'>",
    'sem aspas':'<input type=password value=SEGREDO>',
    'maior no meio':'<input placeholder=">" type=password value="SEGREDO">',
    meta:'<meta name="csrf-token" content="SEGREDO">',
    linha:'<input\n  type="password"\n  value="SEGREDO"\n/>',
    json:'{"access_token":"SEGREDO"}',
    form:'&password=SEGREDO&',
    attr:'<user password="SEGREDO">'
  }
  const depois = {
    nada:'',
    texto:'<p>LEGIVEL2</p>',
    json:'\n{"ok":"LEGIVEL2"}'
  }
  let casos=0
  const falhas:string[]=[]
  for(const [contexto,inicio] of Object.entries(antes))
    for(const [forma,valor] of Object.entries(seg))
      for(const [final,fim] of Object.entries(depois)){
        const html=inicio+valor+fim
        for(const texto of [html,JSON.stringify({html})]){
          casos++
          const resultado=networkText(texto)
          for(const marca of ['SEGREDO','LEGIVEL1','LEGIVEL2']){
            if(resultado.includes(marca)!==(marca!=='SEGREDO' && html.includes(marca)))
              falhas.push([contexto,forma,final,texto===html?'texto':'JSON',marca].join(' / '))
          }
        }
      }
  expect(casos).toBe(1440)
  expect(falhas).toEqual([])
})

it.each([
  '<token>a<token>b</token>SEGREDO</token>',
  '<password >SEGREDO',
  '&lt;password&gt;SEGREDO&lt;/password&gt;',
  '<a title="sem par><input name=csrf_token value="SEGREDO">',
  '{"html":"\\u003cpassword\\u003eSEGREDO\\u003c/password\\u003e"}',
])('oculta o conteúdo sensível em %s sem perder a próxima etiqueta',fragment=>{
  const result=networkText(fragment+'<p>legível</p>')
  expect(result).not.toContain('SEGREDO')
  expect(result).toContain('legível')
})

it.each([
  "window.__x={token:'SEGREDO'};",
  '<div data-page="{&quot;props&quot;:{&quot;access_token&quot;:&quot;SEGREDO&quot;,&quot;ok&quot;:1}}">',
  '<li>password: SEGREDO</li>',
  '<p>erro</p>PASSWORD=SEGREDO',
  '<input type="hidden" id="csrf_token" value="SEGREDO">',
  '<textarea name="secret">SEGREDO</textarea>',
])('filtra o trecho em texto e em JSON sem apagar o restante de %s',fragment=>{
  const html=fragment+'<p>legível</p>'
  for(const input of [html,JSON.stringify({html})]){
    const safe=networkText(input)
    expect(safe).not.toContain('SEGREDO')
    expect(safe).toContain('legível')
    if(fragment.includes('data-page'))expect(safe).toContain('&quot;ok&quot;:1')
  }
})
