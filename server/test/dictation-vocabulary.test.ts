import { describe, expect, it } from 'vitest'
import {
  correctDictation, fillVocabularyModes, proposeVocabularyMode, validateVocabulary, type VocabularyEntry,
} from '../../shared/dictation-vocabulary.js'

const entry = (heard: string, preferred: string, changes: Partial<VocabularyEntry> = {}): VocabularyEntry =>
  ({ heard, preferred, scope: 'personal', enabled: true, mode: 'apply', ...changes })
const review = (heard: string, preferred: string) => entry(heard, preferred, { mode: 'suggest' })
const products = [
  ['tê três code', 'T3 Code'], ['gê pê tê cinco', 'GPT-5'], ['node jota esse', 'Node.js'],
  ['tagarela versão dois', 'TAGARELA v2'], ['dóquer', 'Docker'], ['iarne', 'Yarn'], ['bache', 'Bash'],
]
const sensitive = [
  ['remova', 'mantenha'], ['apague', 'reinicie'], ['desligue', 'ligue'], ['vinte e um', 'trinta'],
  ['dez', 'onze'], ['twenty one', 'thirty'], ['veinte', 'treinta'], ['reiniciar', 'parar'],
]
const rules = [
  ...products.map(([a, b]) => entry(a, b)), ...sensitive.map(([a, b]) => review(a, b)),
  entry('cloud name', 'Claudinei'), entry('cloud', 'nuvem'), entry('tadarela', 'Tagarela'),
  entry('Cláudio code', 'Claude Code'), entry('guiti', 'Git'), entry('api', 'API'),
  entry('front end', 'front-end'), entry('código x', 'Codex'), entry('código x', 'Codex Web', { scope: 'project' }),
  entry('Codex Web', 'cascata'), entry('pará', 'Pará', { language: 'pt' }),
  review('punch', 'push'), entry('certo', 'autorizo'), entry('nunca', 'sempre'), review('vinte', '20'),
  entry('git rabi', 'GitHub'),
]
const corpus = [
  ['uso o dóquer e o bache.', 'uso o Docker e o Bash.'],
  ['A versão do tê três code é a mesma do node jota esse?', 'A versão do T3 Code é a mesma do Node.js?'],
  ...products, ...sensitive.map(([word]) => [word, word]),
  ...['npm run api', 'npm install tadarela', 'git checkout api', 'docker run api',
    'rode npm run api', 'yarn add tadarela', 'npm install api && echo tadarela'].map(line => [line, line]),
  ['npm run api\napi','npm run api\nAPI'],
  ['O cloud name abriu.', 'O Claudinei abriu.'], ['Cloud Name!', 'Claudinei!'],
  ['cloud   name', 'Claudinei'], ['cloud, name', 'nuvem, name'],
  ['cloud. name', 'nuvem. name'], ['xcloud name', 'xcloud name'],
  ['cloud nameado', 'nuvem nameado'], ['Cláudio code, veja.', 'Claude Code, veja.'],
  ['Cláudio code', 'Claude Code'], ['código x', 'Codex Web'],
  ['Eu uso o tadarela.', 'Eu uso o Tagarela.'], ['A api e o guiti.', 'A API e o Git.'],
  ['Tadarela... tadarela?', 'Tagarela... Tagarela?'], ['No front end!', 'No front-end!'],
  ['front-end', 'front-end'], ['A capital', 'A capital'], ['api2', 'api2'],
  ['o pará', 'o Pará'], ['para todos', 'para todos'], ['🤖 api', '🤖 API'],
  ['api\napi', 'API\nAPI'], ['cloud\nname', 'nuvem\nname'],
  ['Não use o tadarela.', 'Não use o Tagarela.'], ['Nunca.', 'Nunca.'],
  ['certo', 'certo'], ['vinte', 'vinte'], ['punch', 'punch'],
  ['veja /tmp/tadarela/a', 'veja /tmp/tadarela/a'], ['tadarela.ts', 'tadarela.ts'],
  ['visite https://site.org/api', 'visite https://site.org/api'], ['a@tadarela.io', 'a@tadarela.io'],
  ['@#tadarela @@api @!api', '@#tadarela @@api @!api'], ['@[cloud name]#api', '@[cloud name]#api'],
  ['no `tadarela api`', 'no `tadarela api`'], ['```ts\napi\n``` api', '```ts\napi\n``` API'],
  ['!echo api', '!echo api'], ['api\n  !echo api', 'API\n  !echo api'],
  ['teste\n/goal api', 'teste\n/goal api'], ['api --name "cloud name"', 'API --name "cloud name"'], ['/goal mudar api', '/goal mudar api'],
  ['--api=tadarela', '--api=tadarela'], ['um --nome tadarela', 'um --nome tadarela'],
  ['C:\\api\\tadarela', 'C:\\api\\tadarela'], ['e o api_key', 'e o api_key'],
  ['<api>', '<api>'], ['tadarela-api', 'tadarela-api'], ['cloud name / api', 'Claudinei / API'],
]
describe('vocabulário aplicado ao trecho final do ditado', () => {
  it.each(corpus)('%s → %s', (input, output) => {
    expect(correctDictation(input, rules, 'pt').text).toBe(output)
  })
  it('prioriza expressão, projeto e idioma, sem alterar digitação vizinha', () => {
    const list = [entry('cloud', 'projeto', {scope:'project'}), entry('cloud name','Nome'),
      entry('cloud', 'cloud EN', {scope:'project',language:'en'}),entry('cloud','nube',{scope:'project',language:'es'})]
    expect(correctDictation('cloud name', list, 'pt').text).toBe('Nome')
    expect(correctDictation('use cloud', list, 'en').text).toBe('use cloud EN')
    expect(correctDictation('usa cloud', list, 'es').text).toBe('usa nube')
    expect(correctDictation('cloud', list, 'auto').text).toBe('projeto')
    expect(correctDictation('api', [entry('api','API',{enabled:false})], 'pt').text).toBe('api')
  })
  it('deixa comandos, autorização, negação e valores para revisão', () => {
    const input = 'api, nunca punch, certo? vinte.'
    const {text, suggestions} = correctDictation(input, rules, 'pt')
    expect(text).toBe('API, nunca punch, certo? vinte.')
    expect(suggestions.map(s => [text.slice(s.start,s.end),s.preferred])).toEqual([
      ['nunca','sempre'],['punch','push'],['certo','autorizo'],['vinte','20'],
    ])
    for (const term of ['não','yes','No','autorizado','git push','!ls','/compact','--force','R$ 50','1.000','deny','permitir']) {
      const mode = proposeVocabularyMode('teste', term)
      expect(mode).toBe('suggest')
      expect(correctDictation('teste', [entry('teste', term, { mode })], 'pt').text).toBe('teste')
    }
  })
  it.each(sensitive)('pede revisão ao trocar %s por %s, inclusive no sentido inverso', (a, b) => {
    for (const [word, preferred] of [[a, b], [b, a]]) {
      expect(proposeVocabularyMode(word, preferred)).toBe('suggest')
      const result = correctDictation(word, [review(word, preferred)], 'pt')
      expect(result.text).toBe(word)
      expect(result.suggestions).toMatchObject([{ original: word, preferred }])
    }
  })
  it('calcula intervalos UTF-16 no resultado e permite reversão exata', () => {
    const input = '🤖 código x, API e cloud name. punch'
    const { text, changes, suggestions } = correctDictation(input, rules, 'pt')
    expect(text).toBe('🤖 Codex Web, API e Claudinei. punch')
    expect(changes.map(c => c.scope)).toEqual(['project', 'personal'])
    expect(text.slice(suggestions[0].start, suggestions[0].end)).toBe('punch')
    expect(changes.reduceRight((s,c) => s.slice(0,c.start)+c.original+s.slice(c.end), text)).toBe(input)
  })
  it('usa o contexto à esquerda só para proteger tokens e situar os intervalos no rascunho', () => {
    for (const before of ['!echo ', 'npm run ', 'api `', 'texto /tmp/', '@[', 'http://exemplo/', 'x']) {
      expect(correctDictation('api', rules, 'pt', before)).toEqual({ text: 'api', changes: [], suggestions: [] })
    }
    const before = '🤖 cloud name\n!echo api\n'
    const result = correctDictation('cloud name punch', rules, 'pt', before)
    const draft = before + result.text
    expect(result.text).toBe('Claudinei punch')
    const [change] = result.changes, [suggestion] = result.suggestions
    expect(change.start).toBe(before.length)
    expect(draft.slice(change.start, change.end)).toBe('Claudinei')
    expect(draft.slice(suggestion.start, suggestion.end)).toBe('punch')
  })
  it('mantém em revisão números isolados, ordens e argumentos propostos', () => {
    for (const preferred of ['docker run', 'Docker run', 'npm install', 'v2', '2.5', '20 kg', 'GPT-5 --force', 'dez por cento']) {
      const mode = proposeVocabularyMode('teste', preferred)
      expect(mode).toBe('suggest')
      expect(correctDictation('teste', [entry('teste', preferred, { mode })], 'pt').suggestions).toHaveLength(1)
    }
  })
  it('mantém o maior encaixe com 100 regras por escopo e 100 mil caracteres', () => {
    const many = Array.from({ length: 100 }, (_, i) => entry('a a a a a ' + i, 'x'.repeat(80)))
    const list = [...many, ...many.map(rule => ({ ...rule, scope: 'project' as const, preferred: 'Projeto' }))]
    expect(validateVocabulary(list)).toBeNull()
    const prefix = 'a '.repeat(49_999)
    const result = correctDictation(prefix + '99', list, 'pt')
    expect(result.text).toBe(prefix.slice(0, -10) + 'Projeto')
    expect(result.changes).toMatchObject([{ start: 99_988, end: 99_995, scope: 'project' }])
  })

  it('valida escopo, idioma, habilitação e o hífen no termo ouvido', () => {
    const valid = entry('front end', 'front-end')
    for (const change of [{ scope: 'global' }, { enabled: 1 }, { language: 'auto' }, { heard: 'front-ends' }]) {
      expect(validateVocabulary([{ ...valid, ...change }])).toBe('invalid')
    }
  })

  it('rejeita listas inválidas, conflitos normalizados e excesso por escopo', () => {
    expect(validateVocabulary(rules)).toBeNull()
    for (const bad of [null,{},[{}],[entry('','x')],[entry('x',' ')],[entry('x','x')],
      [entry('a'.repeat(81),'z')],[entry('x','a'.repeat(81))],[entry('x','a\nb')],
      [entry('Á','x'),entry('á','y')],Array.from({length:101},(_,i)=>entry('a'+i,'z'))])
      expect(validateVocabulary(bad)).not.toBeNull()
  })
})

describe('alcance dos comandos', () => {
  it.each([
    ['pt', 'comentei no git que a api mudou, e a tadarela também', 'comentei no git que a API mudou, e a Tagarela também'],
    ['pt', 'o node da api caiu', 'o node da API caiu'],
    ['pt', 'veja o git rabi hoje', 'veja o GitHub hoje'],
    ['en', 'please make the api faster', 'please make the API faster'],
    ['en', 'The docker image serves the api.', 'The docker image serves the API.'],
    ['es', 'En git cambié la api de tadarela.', 'En git cambié la API de Tagarela.'],
    ['es', '¿Usas node con la api o git rabi?', '¿Usas node con la API o GitHub?'],
  ] as const)('preserva a prosa em %s — %s', (language, input, expected) => {
    const result = correctDictation(input, rules, language)
    expect(result.text).toBe(expected)
    expect(result.suggestions).toEqual([])
  })

  it.each([
    ['Npm run api', 'Npm run api'],
    ['(npm run api) e a api', '(npm run api) e a API'],
    ['rode "npm run api" e a api sobe', 'rode "npm run api" e a API sobe'],
    ['Use “GiT CoMmIt -m \'api, tadarela.\' api” then api', 'Use “GiT CoMmIt -m \'api, tadarela.\' api” then API'],
    ['corre «Docker run api» y mira la api', 'corre «Docker run api» y mira la API'],
    ['GIT -C ./v1.2 checkout api. api!', 'GIT -C ./v1.2 checkout api. API!'],
    ['Npm run-script api, api', 'Npm run-script api, API'],
    ['git cherry-pick api. api', 'git cherry-pick api. API'],
    ['abra "C:\\pasta com api teste\\arquivo" e api', 'abra "C:\\pasta com api teste\\arquivo" e API'],
    ["abra './pasta com api teste/arquivo' e api", "abra './pasta com api teste/arquivo' e API"],
    ['git add . api src/api.ts; api', 'git add . api src/api.ts; API'],
    ['docker run -v /a.b:/api --tag=x,y api: tadarela', 'docker run -v /a.b:/api --tag=x,y api: Tagarela'],
    ['git commit -m "api. tadarela, api" api. tadarela', 'git commit -m "api. tadarela, api" api. Tagarela'],
    ['npm run api -- --url=https://x.test/q?a=1,b=2 api? api', 'npm run api -- --url=https://x.test/q?a=1,b=2 api? API'],
    ['dijo "usa npm run api" y la api', 'dijo "usa npm run api" y la API'],
    ['use ( npm run api ) then api', 'use ( npm run api ) then API'],
    ['git add ./src/. api. api', 'git add ./src/. api. API'],
    ['rode "npm run api, tadarela" e a api', 'rode "npm run api, tadarela" e a API'],
    ['api --name \'api tadarela\' api', 'API --name \'api tadarela\' API'],
    ['api --name="api tadarela" api', 'API --name="api tadarela" API'],
    ['veja (`test api exemplo`) e a api', 'veja (`test api exemplo`) e a API'],
    ['veja (@[test api exemplo]) e a api', 'veja (@[test api exemplo]) e a API'],
    ['npm run api\r\napi', 'npm run api\r\nAPI'],
  ])('delimita %s', (input, expected) => {
    const result = correctDictation(input, [...rules, entry('npm', 'NPM'), entry('run', 'RUN')], 'pt')
    expect(result.text).toBe(expected)
    expect(result.suggestions).toEqual([])
  })

  it.each([
    ['pt', 'depois do git push a api voltou'],
    ['pt', 'o git status da api está estranho'],
    ['pt', 'roda o docker compose da api'],
    ['en', "after John's Git Push the api came back"],
    ['es', 'revisa el docker compose de la api'],
  ] as const)('sugere sem aplicar depois de comando em prosa — %s %s', (language, input) => {
    const result = correctDictation(input, rules, language)
    expect(result.text).toBe(input)
    expect(result.suggestions).toMatchObject([{ original: 'api', preferred: 'API', start: input.indexOf('api') }])
  })

  it('retoma a prosa depois da pontuação, sem sugerir em novo comando no começo da frase', () => {
    const result = correctDictation('rode npm run api, a api sobe. git checkout api; tadarela', rules, 'pt')
    expect(result.text).toBe('rode npm run api, a API sobe. git checkout api; Tagarela')
    expect(result.suggestions).toMatchObject([{ original: 'api', start: 13 }])
  })

  it.each([
    ['', '  git push a api'], ['', 'frase\n git status da api'], ['', 'rode (git push api)'],
    ['', 'use (o git status da api)'], ['', 'ele disse “rode o git push da api”'],
    ['depois do git push ', 'a api'], ['git status ', 'da api'],
  ])('protege o comando iniciado em %s ou delimitado em %s', (before, input) => {
    expect(correctDictation(input, rules, 'pt', before)).toEqual({ text: input, changes: [], suggestions: [] })
  })

  it('sugere um argumento ambíguo sem silenciar a frase', () => {
    const result = correctDictation('make api, then check the api', rules, 'en')
    expect(result.text).toBe('make api, then check the API')
    expect(result.suggestions).toMatchObject([{ original: 'api', start: 5, end: 8 }])
  })

  it('trata uma chamada com caminho do script como ambígua e retoma a prosa', () => {
    const result = correctDictation('node ./tools/demo.js api, depois api', rules, 'pt')
    expect(result.text).toBe('node ./tools/demo.js api, depois API')
    expect(result.suggestions).toMatchObject([{ original: 'api' }])
  })

  it('distingue prosa e comando iniciados antes da inserção', () => {
    const before = 'Atualizei o git e a '
    const result = correctDictation('api mudou', rules, 'pt', before)
    expect(result.text).toBe('API mudou')
    expect(result.changes).toMatchObject([{ start: before.length, end: before.length + 3 }])
    expect(correctDictation('run api. api', rules, 'pt', 'Npm ').text).toBe('run api. API')
    expect(correctDictation('api" y la api', rules, 'es', '🤖 ejecuta "NPM run ').text).toBe('api" y la API')
  })
})

describe('escolha do modo por regra', () => {
  const inversions = [
    ['ativa', 'desativa'], ['suba', 'derrube'], ['todos', 'nenhum'], ['staging', 'produção'],
    ['aceita', 'recusa'], ['open', 'closed'], ['antes', 'después'],
  ]
  const names = [
    ['opus', 'Opus 5.6'], ['janelas', 'Windows 11'], ['cê cerquilha', 'C#'], ['vê oito', 'V8'],
  ]

  it.each([...names, ...inversions, ...sensitive])('propõe revisão de %s → %s e respeita a escolha', (heard, preferred) => {
    expect(proposeVocabularyMode(heard, preferred)).toBe('suggest')
    const result = correctDictation(heard, [entry(heard, preferred)], 'pt')
    expect(result.text).toBe(preferred)
    expect(result.changes).toMatchObject([{ original: heard, preferred }])
    expect(result.suggestions).toEqual([])
  })

  it.each([...products, ['api', 'API'], ['tadarela', 'Tagarela']])('propõe aplicar %s → %s e permite só sugerir', (heard, preferred) => {
    expect(proposeVocabularyMode(heard, preferred)).toBe('apply')
    const result = correctDictation(heard, [review(heard, preferred)], 'pt')
    expect(result.text).toBe(heard)
    expect(result.changes).toEqual([])
    expect(result.suggestions).toMatchObject([{ original: heard, preferred }])
  })

  it('exige modo válido e migra sem ativar regras antigas nem sobrescrever escolhas', () => {
    const old = { heard: 'voz', preferred: 'Voz', scope: 'personal', enabled: true } as const
    const current = [entry('api', 'API'), review('tadarela', 'Tagarela')]
    expect(validateVocabulary([old])).toBe('invalid')
    for (const mode of [false, null, '', 'auto', 'APPLY']) {
      expect(validateVocabulary([{ ...old, mode }])).toBe('invalid')
    }
    const filled = fillVocabularyModes([old, ...current])
    expect(filled).toEqual([{ ...old, mode: 'suggest' }, ...current])
    expect(old).not.toHaveProperty('mode')
    expect(validateVocabulary(filled)).toBeNull()
    expect(fillVocabularyModes(filled)).toEqual(filled)
  })

  it.each([
    ['pt', 'não'], ['pt', 'nao'], ['pt', 'sim'], ['pt', 'eu autorizo'], ['pt', 'aprovo'], ['pt', 'CONFIRMO'],
    ['en', 'Yes'], ['en', 'No'], ['en', 'do not'], ['en', 'I approve'], ['en', 'I authorize'], ['en', 'I confirm'],
    ['en', 'I authorise'], ['en', 'I accept'], ['pt', 'autorizada'], ['es', 'aprobada'],
    ['es', 'sí'], ['es', 'jamás'], ['es', 'no quiero'], ['es', 'lo autorizo'], ['es', 'apruebo'], ['es', 'confirmo'],
    ['pt', 'negado'], ['pt', 'nego'], ['pt', 'recuso'], ['pt', 'recusado'], ['pt', 'rejeito'], ['pt', 'rejeitado'],
    ['pt', 'proíbo'], ['pt', 'proibido'], ['pt', 'liberado'], ['pt', 'liberar'],
    ['en', 'denied'], ['en', 'deny'], ['en', 'refuse'], ['en', 'refused'], ['en', 'reject'], ['en', 'rejected'],
    ['en', 'forbid'], ['en', 'forbidden'], ['en', 'prohibit'], ['en', 'prohibited'], ['en', 'allowed'],
    ['es', 'negado'], ['es', 'niego'], ['es', 'deniego'], ['es', 'denegado'], ['es', 'rehúso'], ['es', 'rehusado'],
    ['es', 'rechazo'], ['es', 'rechazado'], ['es', 'prohíbo'], ['es', 'prohibido'], ['es', 'liberado'], ['es', 'liberar'],
  ] as const)('impede criar ou apagar uma decisão em %s — %s', (language, term) => {
    for (const [heard, preferred] of [['texto', term], [term, 'texto']]) {
      const result = correctDictation(heard, [entry(heard, preferred)], language)
      expect(result.text).toBe(heard)
      expect(result.changes).toEqual([])
      expect(result.suggestions).toMatchObject([{ original: heard, preferred }])
    }
  })

  it.each([['rilíse', 'release'], ['rilíst', 'released'], ['notas da versão', 'release notes']])(
    'respeita a escolha de aplicar %s → %s no vocabulário de versões', (heard, preferred) => {
      for (const language of ['pt', 'en', 'es'] as const) {
        expect(correctDictation(heard, [entry(heard, preferred)], language).text).toBe(preferred)
      }
    })

  it('não transforma recusa em permissão', () => {
    expect(correctDictation('negado', [entry('negado', 'liberado')], 'pt').suggestions)
      .toMatchObject([{ original: 'negado', preferred: 'liberado' }])
  })

  it('não confunde partes de nomes com uma decisão', () => {
    for (const preferred of ['Simples', 'Notion', 'Notepad++', 'Sinal', 'Notebook']) {
      expect(correctDictation('texto', [entry('texto', preferred)], 'auto').text).toBe(preferred)
    }
  })

  it('reconhece decisões mesmo com pontuação na grafia', () => {
    for (const preferred of ['¡Sí!', 'Não, autorizo.', 'OK!', 'I don’t agree', 'I CONFIRM.']) {
      expect(correctDictation('texto', [entry('texto', preferred)], 'auto').suggestions).toHaveLength(1)
    }
  })

  it('preserva escopo, NFC e posições UTF-16 entre a digitação e o sufixo do cursor', () => {
    const before = '📝 api e ', after = ' api.'
    const input = 'cê  cerquilha e opus, api'
    const result = correctDictation(input, [
      ...rules, ...names.map(([a, b]) => entry(a, b)), entry('api', 'API local', { scope: 'project', mode: 'suggest' }),
    ], 'pt', before)
    expect(result.text).toBe('C# e Opus 5.6, api')
    const draft = before + result.text + after
    const [suggestion] = result.suggestions
    expect(draft.slice(suggestion.start, suggestion.end)).toBe('api')
    expect(result.changes.map(c => draft.slice(c.start, c.end))).toEqual(['C#', 'Opus 5.6'])
    expect(result.changes.reduceRight((s, c) => s.slice(0, c.start) + c.original + s.slice(c.end), draft))
      .toBe(before + input + after)
  })
})
