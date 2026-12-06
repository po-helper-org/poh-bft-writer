// Шифрование payload на общем Temporal (ADR-0034): совместимость с кодеком server-infra, изоляция пространств.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { dataConverterFromEnv, EncryptionCodec, keyId, keysFromEnv, TemporalCodecError } from '../lib/temporal-codec.js'

const here = new URL('.', import.meta.url).pathname
const vec = JSON.parse(readFileSync(join(here, 'fixtures/temporal-codec-vector.json'), 'utf8'))
const fromB64 = (p) => ({ metadata: Object.fromEntries(Object.entries(p.metadata).map(([k, v]) => [k, Buffer.from(v, 'base64')])), data: Buffer.from(p.data, 'base64') })
const KEY = vec.keyHex
const OTHER = 'ff'.repeat(32)

test('вектор кодека server-infra (Python) открывается в JS', async () => {
  const codec = dataConverterFromEnv('bft', { POH_TEMPORAL_KEY: KEY }).payloadCodecs[0]
  const [out] = await codec.decode([fromB64(vec.sealed)])
  assert.equal(Buffer.from(out.metadata.encoding).toString(), 'json/plain')
  assert.equal(Buffer.from(out.data).toString(), '{"taskId":7,"title":"Поток заказов"}')
  assert.equal(keyId(Buffer.from(KEY, 'hex')), vec.keyId)
})

test('шифрует, скрывает и данные, и метаданные; открытая история проходит насквозь', async () => {
  const codec = dataConverterFromEnv('bft', { POH_TEMPORAL_KEY: KEY }).payloadCodecs[0]
  const plain = fromB64(vec.plain)
  const [sealed] = await codec.encode([plain])
  assert.equal(Buffer.from(sealed.metadata.encoding).toString(), 'binary/encrypted')
  assert.ok(!Buffer.from(sealed.data).includes('taskId'))
  assert.ok(!Buffer.from(sealed.data).includes('json/plain'))
  const [back, passthrough] = await codec.decode([sealed, plain])
  assert.deepEqual(Buffer.from(back.data), Buffer.from(plain.data))
  assert.equal(passthrough, plain)
})

test('чужое пространство не открывает шифртекст даже тем же ключом; подделка ловится', async () => {
  const bft = new EncryptionCodec('bft', keysFromEnv('bft', { POH_TEMPORAL_KEY: KEY }))
  const ved = new EncryptionCodec('vedoway', keysFromEnv('vedoway', { POH_TEMPORAL_KEY: KEY }))
  const [s] = await ved.encode([fromB64(vec.plain)])
  await assert.rejects(bft.decode([s]), TemporalCodecError)
  const broken = { ...s, data: Buffer.from(s.data) }
  broken.data[broken.data.length - 1] ^= 1
  await assert.rejects(ved.decode([broken]), TemporalCodecError)
})

test('прежний ключ читает старую историю после ротации', async () => {
  const old = new EncryptionCodec('bft', keysFromEnv('bft', { POH_TEMPORAL_KEY: KEY }))
  const [s] = await old.encode([fromB64(vec.plain)])
  const rotated = new EncryptionCodec('bft', keysFromEnv('bft', { POH_TEMPORAL_KEY: OTHER, POH_TEMPORAL_KEYS_OLD: KEY }))
  const [back] = await rotated.decode([s])
  assert.equal(Buffer.from(back.data).toString(), '{"taskId":7,"title":"Поток заказов"}')
  const only = new EncryptionCodec('bft', keysFromEnv('bft', { POH_TEMPORAL_KEY: OTHER }))
  await assert.rejects(only.decode([s]), /нет ключа/)
})

test('ключи из каталога как у server-infra; без ключа — без шифрования, но не при POH_TEMPORAL_ENCRYPT=1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'keys-'))
  writeFileSync(join(dir, 'bft.key'), KEY + '\n')
  mkdirSync(join(dir, 'bft.old'))
  writeFileSync(join(dir, 'bft.old', 'x.key'), OTHER + '\n')
  assert.equal(keysFromEnv('bft', { POH_TEMPORAL_KEYS: dir }).byId.size, 2)
  assert.throws(() => keysFromEnv('vedoway', { POH_TEMPORAL_KEYS: dir }), /нет ключа/)
  assert.equal(dataConverterFromEnv('bft', {}), undefined)
  assert.throws(() => dataConverterFromEnv('bft', { POH_TEMPORAL_ENCRYPT: '1' }), TemporalCodecError)
  assert.throws(() => keysFromEnv('bft', { POH_TEMPORAL_KEY: 'abc' }), /64 hex/)
})

test('копия кодека в customer-form совпадает (у пакетов разные контексты сборки)', (t) => {
  const other = join(here, '../../customer-form/src/temporal-codec.ts')
  if (!existsSync(other)) return t.skip('сборка образа: соседнего пакета нет')
  assert.equal(readFileSync(other, 'utf8'), readFileSync(join(here, '../src/temporal-codec.ts'), 'utf8'))
})

test('шифртекст JS открывает кодек server-infra (Python), если он рядом', async (t) => {
  const py = join(here, '../../../server-infra/services/temporal/codec')
  if (!existsSync(join(py, 'poh_temporal_codec.py'))) return t.skip('нет клона server-infra рядом')
  const codec = dataConverterFromEnv('bft', { POH_TEMPORAL_KEY: KEY }).payloadCodecs[0]
  const [s] = await codec.encode([fromB64(vec.plain)])
  const script = `import sys,json,base64; sys.path.insert(0,${JSON.stringify(py)}); import poh_temporal_codec as c
p=json.loads(sys.stdin.read()); k=bytes.fromhex(p['k']); m={a:base64.b64decode(b) for a,b in p['m'].items()}
_,d=c.open_sealed('bft',{c.key_id(k):k},m,base64.b64decode(p['d'])); print(d.decode())`
  const out = execFileSync('python3', ['-c', script], { input: JSON.stringify({ k: KEY, m: Object.fromEntries(Object.entries(s.metadata).map(([a, b]) => [a, Buffer.from(b).toString('base64')])), d: Buffer.from(s.data).toString('base64') }) })
  assert.equal(out.toString().trim(), '{"taskId":7,"title":"Поток заказов"}')
})
