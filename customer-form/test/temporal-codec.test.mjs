// Шифрование payload на общем Temporal (ADR-0034): портал открывает вектор кодека server-infra.
// Полные проверки кодека — bft-flow/test/temporal-codec.test.mjs (файл кодека тот же).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dataConverterFromEnv } from '../lib-test/temporal-codec.js'

const vec = JSON.parse(readFileSync(new URL('./fixtures/temporal-codec-vector.json', import.meta.url), 'utf8'))
const fromB64 = (p) => ({ metadata: Object.fromEntries(Object.entries(p.metadata).map(([k, v]) => [k, Buffer.from(v, 'base64')])), data: Buffer.from(p.data, 'base64') })

test('портал: вектор server-infra открывается, своё шифрует; без ключа — без шифрования', async () => {
  const codec = dataConverterFromEnv('bft', { POH_TEMPORAL_KEY: vec.keyHex }).payloadCodecs[0]
  const [out] = await codec.decode([fromB64(vec.sealed)])
  assert.equal(Buffer.from(out.data).toString(), '{"taskId":7,"title":"Поток заказов"}')
  const [s] = await codec.encode([fromB64(vec.plain)])
  assert.equal(Buffer.from(s.metadata.encoding).toString(), 'binary/encrypted')
  assert.equal(dataConverterFromEnv('bft', {}), undefined)
  await assert.rejects(dataConverterFromEnv('vedoway', { POH_TEMPORAL_KEY: vec.keyHex }).payloadCodecs[0].decode([fromB64(vec.sealed)]))
})
