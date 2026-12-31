import type { CredentialType } from '../pasteCredentials'

export const body = 'aB7cD9'.repeat(6)
export const github = 'ghp' + '_' + body
const jwt = ['eyJ' + 'hbGciOiJIUzI1NiJ9', 'eyJ' + 'zdWIiOiIxMjMifQ', body].join('.')
const pem = (kind: string) => ['-----BEGIN ' + kind + '-----', body, body, '-----END ' + kind + '-----'].join('\r\n')


const standalone: [CredentialType, string][] = [
    ['anthropic', 'sk-' + 'ant-api03-' + body],
    ['openai', 'sk-' + 'proj-' + body + '_' + body],
    ['openai', 'sk-' + body],
    ['github', github], ['github', 'github' + '_pat_' + body + '_' + body],
    ['github', 'ghs' + '_' + body],
    ['gitlab', 'gl' + 'pat-' + body],
    ['aws', 'AK' + 'IA' + '9CAB'.repeat(4)], ['aws', 'AS' + 'IA' + 'A09F'.repeat(4)],
    ['google', 'AI' + 'za' + body.slice(1)],
    ['slack', 'xo' + 'xb-' + '1234567890-' + body],
    ['privateKey', pem('PRIVATE KEY')], ['privateKey', pem('OPENSSH PRIVATE KEY')],
    ['privateKey', pem('RSA PRIVATE KEY')], ['jwt', jwt],
]
const ignored = [
    'sk-...', 'TOKEN=<sua-chave>', 'API_KEY=xxxxxxxxxxxx', 'SECRET=${TOKEN}', 'secret=process.env.X',
    'const API_KEY = process.env.OPENAI_API_KEY', 'password=changeme', 'API_KEY=your-api-key-here',
    'API_KEY=ghp' + '_' + 'x'.repeat(36), 'ghp' + '_' + 'x'.repeat(36), 'sk-' + 'proj-' + 'x'.repeat(32),
    'git show ' + 'abcdef09'.repeat(5), 'TOKEN=5bf74be9-78ee-4003-be9b-004d62403f32',
    'data:image/png;base64,' + 'AI' + 'za' + 'a'.repeat(54) + '==',
    'TOKEN=getAccessToken()', 'const mySecret = getTokenFromUser()',
    'OPENAI_API_KEY=' + 'sk-' + 'proj-...',
    'data:image/png;base64,' + body, 'api_token', 'CLIENT_SECRET=', 'token_count=12345678',
    'A senha deve ter 12 caracteres. O token está no cofre.', 'Token: informações para o usuário',
    'https://demo@example.test', 'https://example.test/a:b@c', 'email=demo@example.test',
    '{"password":"<sua-senha>", "secret":"${TOKEN}"}', '-----BEGIN PUBLIC KEY-----\n' + body,
]
const aws = 'AK' + 'IA' + '9CAB'.repeat(4)
const bearer = 'Authorization: Bearer '
const positive: [CredentialType, string, string][] = []
for (const prefix of ['xapp', 'xoxe', 'xoxc', 'xoxd', 'xoxp', 'xoxa', 'xoxs', 'xoxr']) {
  standalone.push(['slack', prefix + '-' + body])
}
standalone.push(['slack', 'https://hooks.slack.com/' + ['services', 'T12345678', 'B12345678', body].join('/')])
for (const prefix of ['glrt', 'gldt', 'glptt']) standalone.push(['gitlab', prefix + '-' + body])
standalone.push(['google', 'GOCSPX' + '-' + body], ['google', 'ya29' + '.' + body])
for (const prefix of ['Bearer%20', 'access_token%3D', '\\n', 'a', '_', '-']) {
  positive.push(['jwt', prefix + jwt, prefix])
}
const jwe = ['eyJ' + 'hbGciOiJkaXIifQ', '', body, body, body].join('.')
standalone.push(['jwt', jwe])
for (const name of ['PGPASSWORD', 'dbpassword', 'PASSWORD_PROD', 'SECRET_KEY_BASE', 'API_KEY_OPENAI', 'STRIPE_KEY',
  'ENCRYPTION_KEY', 'JWT_KEY', 'CHAVE_API', 'credencial', 'credentials', 'pwd', 'passwd', 'passphrase']) {
  positive.push(['assignment', name + '=' + body, name + '='])
}
for (const [prefix, suffix] of [
  [bearer, ''], ['X-Api-Key: ', ''], ['curl -H "' + bearer, '"'], ['curl -H "X-Api-Key: ', '"'],
  ['password: ', ''], ['Senha: ', ''], ['  - password: ', ''], ['{ apiKey: \'', "\' }"],
  ["const apiKey: string = '", "'"], ['password := "', '"'], ['curl --password ', ''], ['--token ', ''],
  ['{\\"password\\":\\"', '\\"}'], ['KEY=abc,password=', ',foo=bar'],
]) positive.push(['assignment', prefix + body + suffix, prefix + suffix])
positive.push(['assignment', 'curl -u usuario:' + body, 'curl -u '])
for (const punct of [';', ',', '}', ']', '"', "'", ';'.repeat(121), '[', '(']) {
  positive.push(['assignment', 'DB_PASSWORD=Ab1' + punct + body, 'DB_PASSWORD='],
    ['assignment', 'DB_PASSWORD=Zq8vT2mK9' + punct + 'xW4' + body, 'DB_PASSWORD='])
}
for (const value of ['Zq8v' + '@' + 'T2mK9xW4', ...['/', '#', '?'].map(c => 'Aa8' + c + body)]) {
  positive.push(['url', 'postgres://app:' + value + '@db.local/x', 'postgres://db.local/x'])
}
positive.push(['url', 'redis://:' + body + '@h:6379', 'redis://h:6379'])

ignored.push(
  'http://localhost:9105/a?b=c@d', 'postgres://user:' + body + '@', 'postgres://user:' + body + '@/base',
  'postgres://user:password@localhost', 'senha: a mesma de sempre', 'token: string | null', 'password: string',
  'esta é a senha: ' + body, 'nextPageToken=' + body, 'NEXT_PAGE_TOKEN=' + body,
  'sk-' + 'your-api-key-here-please', 'sk-' + 'notification-handling-and-queue', aws + '9', aws + 'z',
  'AK' + 'IAIOSFODNN7EXAMPLE', '{"password": "Digite sua senha"}', 'private_key=/etc/ssl/private/key.pem',
  'Exemplo de cabeçalho -----BEGIN ' + 'PRIVATE KEY-----\nO resto do texto deve ficar aqui.',
  ...['task', 'disk', 'risk', 'mask', 'desk'].map(name => 'git checkout ' + name + '-notification-handling-and-queue'),
  ...standalone.filter(([type]) => !['jwt', 'privateKey'].includes(type)).map(([, value]) => 'abc' + value),
  ...['req.body.password', 'req.headers.authorization', 'tm.open(...)', 'os.environ["X"]', 'os.getenv("X")',
    "localStorage.getItem('token')", 'import.meta.env.X', 'tokens[index + 1]', '=>', '$(comando)', '{session.token}',
    '"\${{ secrets.X }}"', '"{{ vault_password }}"', '\${DB_PASSWORD:-postgres}', '[REDACTED]', '@token_param',
  ].map(expr => 'password = ' + expr),
)

for (const name of [
  'PASSWORD_STAGING', 'DB_PASSWORD_PROD', 'API_KEY_ANTHROPIC', 'SENHA_BANCO', 'SENHA_DB',
  'CHAVE_SECRETA', 'TOKEN_GITHUB', 'CLIENT_SECRET_ID', 'MAILGUN_KEY', 'SENDGRID_KEY', 'AZURE_STORAGE_KEY',
  'ACCOUNT_KEY', 'MASTER_KEY', 'PASSWORD2', 'SUPABASE_SERVICE_ROLE_KEY', 'PIN_CODE',
  'teamsSecretBackup', 'TEST-AUTH-TOKEN-17', 'SERVICE_SENHA_LEITURA', 'ci.contraseña.test',
  'local.privateKeyBackup', 'BILLING_ROUTER_KEY', 'opsKey', 'SMSPasswordHint', 'PGPASSWORD_TEST', 'dbPassword4',
]) positive.push(['assignment', name + '=' + body, name + '='])
for (const [prefix, suffix] of [
  ['Authorization: Basic ', ''], ['curl -H "Authorization: Basic ', '"'], ['**Senha:** ', ''],
  ['--api-key ', ''], ["'password' => '", "'"], ['"secret" => "', '"'],
]) positive.push(['assignment', prefix + body + suffix, prefix + suffix])
ignored.push('curl -u $USER:$PASS', 'token="$(cat arquivo)"', 'password => getPassword()',
  'token_count=123456789', 'max_tokens=128000', 'password_policy=must_have_numbers',
  'key_name=default_setting', 'cache_key=page:settings:42', 'primary_key=account_id',
  'api_key_id=1234567890', 'openai_token_limit=12345678', 'token_type=bearer_token',
  'password_min_length=12345678', 'paginationKey=next_page', "token_count=token_count+1').run(", 'tokenizer=exemplo12345')

/** Contrato reutilizável por todos os campos que recebem colagens. */
export const pasteCredentialCases: { input: string; type?: CredentialType; clean: string }[] = [
  ...standalone.map(([type, value]) => ({ type, input: '🤖 veja (' + value + '),\nfim.', clean: '🤖 veja (),\nfim.' })),
  ...positive.map(([type, input, clean]) => ({ type, input, clean })),
  ...ignored.map(input => ({ input, clean: input })),
]
