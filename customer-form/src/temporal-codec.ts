/**
 * Шифрование входов и выходов шагов Temporal на общем кластере сервера (ADR-0034).
 *
 * Общий Temporal (server-infra, docs/TEMPORAL.md) хранит данные БФТ, харнесса и Vedoway в одной базе.
 * Поэтому всё, что воркеры и клиенты кладут в историю (входы, выходы, ошибки, сигналы), шифруется ключом
 * пространства имён до отправки на сервер. Формат совпадает байт в байт с кодеком server-infra
 * (services/temporal/codec/poh_temporal_codec.py): AES-256-GCM, nonce 12 байт, имя пространства — AAD,
 * в шифртексте JSON {"m": исходные метаданные (base64), "d": данные (base64)}, метаданные payload —
 * encoding=binary/encrypted и encryption-key-id (первые 8 hex sha256 ключа).
 * Открытые payload (история до включения шифрования) проходят насквозь.
 *
 * Ключ — из окружения: POH_TEMPORAL_KEY (64 hex, действующий) и POH_TEMPORAL_KEYS_OLD (прежние, через запятую
 * или пробел) либо из каталога POH_TEMPORAL_KEYS (<ns>.key и <ns>.old/*.key, как у server-infra).
 * Ничего не задано — шифрования нет (локальная установка со своим Temporal, тесты). POH_TEMPORAL_ENCRYPT=1 —
 * ключ обязателен: без него процесс падает, а не пишет открытый текст в общий кластер.
 *
 * Файл одинаков в bft-flow/src и customer-form/src (проверяет тест): у пакетов разные контексты сборки.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export const ENCRYPTED_ENCODING = 'binary/encrypted'
const KEY_ID_META = 'encryption-key-id'
const NONCE_LEN = 12
const TAG_LEN = 16

/** Payload в том виде, в каком его видит PayloadCodec SDK (proto IPayload). */
export interface CodecPayload {
  metadata?: Record<string, Uint8Array> | null
  data?: Uint8Array | null
}

export interface TemporalKeys {
  current: Buffer
  byId: Map<string, Buffer>
}

export class TemporalCodecError extends Error {}

export function keyId(key: Uint8Array): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 8)
}

function parseKey(hex: string, where: string): Buffer {
  const raw = Buffer.from(hex.trim(), 'hex')
  if (raw.length !== 32 || raw.toString('hex') !== hex.trim().toLowerCase()) {
    throw new TemporalCodecError(`ключ ${where}: нужно 32 байта (64 hex)`)
  }
  return raw
}

function makeKeys(current: Buffer, old: Buffer[]): TemporalKeys {
  const byId = new Map<string, Buffer>([[keyId(current), current]])
  for (const k of old) byId.set(keyId(k), k)
  return { current, byId }
}

/** Ключи пространства из окружения; undefined — шифрование не настроено. */
export function keysFromEnv(namespace: string, env: NodeJS.ProcessEnv = process.env): TemporalKeys | undefined {
  const hex = (env.POH_TEMPORAL_KEY ?? '').trim()
  if (hex) {
    const old = (env.POH_TEMPORAL_KEYS_OLD ?? '').split(/[\s,]+/).filter(Boolean)
      .map((h, i) => parseKey(h, `POH_TEMPORAL_KEYS_OLD[${i}]`))
    return makeKeys(parseKey(hex, 'POH_TEMPORAL_KEY'), old)
  }
  const dir = (env.POH_TEMPORAL_KEYS ?? '').trim()
  if (dir) {
    const file = join(dir, `${namespace}.key`)
    if (!existsSync(file)) throw new TemporalCodecError(`нет ключа пространства ${namespace}: ${file}`)
    const oldDir = join(dir, `${namespace}.old`)
    const old = existsSync(oldDir)
      ? readdirSync(oldDir).filter((f) => f.endsWith('.key')).sort()
        .map((f) => parseKey(readFileSync(join(oldDir, f), 'utf8'), f))
      : []
    return makeKeys(parseKey(readFileSync(file, 'utf8'), `${namespace}.key`), old)
  }
  if (env.POH_TEMPORAL_ENCRYPT === '1') {
    throw new TemporalCodecError(`POH_TEMPORAL_ENCRYPT=1, а ключа пространства ${namespace} нет (POH_TEMPORAL_KEY)`)
  }
  return undefined
}

const b64 = (v: Uint8Array): string => Buffer.from(v).toString('base64')

export function seal(namespace: string, key: Buffer, payload: CodecPayload): CodecPayload {
  const m: Record<string, string> = {}
  for (const [k, v] of Object.entries(payload.metadata ?? {})) m[k] = b64(v)
  const envelope = Buffer.from(JSON.stringify({ m, d: b64(payload.data ?? new Uint8Array()) }))
  const nonce = randomBytes(NONCE_LEN)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from(namespace))
  const ct = Buffer.concat([cipher.update(envelope), cipher.final(), cipher.getAuthTag()])
  return {
    metadata: { encoding: Buffer.from(ENCRYPTED_ENCODING), [KEY_ID_META]: Buffer.from(keyId(key)) },
    data: Buffer.concat([nonce, ct]),
  }
}

export function isSealed(payload: CodecPayload): boolean {
  const enc = payload.metadata?.encoding
  return !!enc && Buffer.from(enc).toString() === ENCRYPTED_ENCODING
}

export function unseal(namespace: string, keys: TemporalKeys, payload: CodecPayload): CodecPayload {
  const kid = Buffer.from(payload.metadata?.[KEY_ID_META] ?? new Uint8Array()).toString()
  const key = keys.byId.get(kid)
  if (!key) throw new TemporalCodecError(`нет ключа ${kid || '?'} для пространства ${namespace}`)
  const data = Buffer.from(payload.data ?? new Uint8Array())
  if (data.length <= NONCE_LEN + TAG_LEN) throw new TemporalCodecError('слишком короткий шифртекст')
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, NONCE_LEN))
  decipher.setAAD(Buffer.from(namespace))
  decipher.setAuthTag(data.subarray(data.length - TAG_LEN))
  let envelope: Buffer
  try {
    envelope = Buffer.concat([decipher.update(data.subarray(NONCE_LEN, data.length - TAG_LEN)), decipher.final()])
  } catch {
    throw new TemporalCodecError(`не расшифровалось в пространстве ${namespace} (чужое пространство, ключ или порча данных)`)
  }
  const obj = JSON.parse(envelope.toString()) as { m: Record<string, string>; d: string }
  const metadata: Record<string, Uint8Array> = {}
  for (const [k, v] of Object.entries(obj.m)) metadata[k] = Buffer.from(v, 'base64')
  return { metadata, data: Buffer.from(obj.d, 'base64') }
}

/** PayloadCodec для @temporalio (передаётся в dataConverter.payloadCodecs). */
export class EncryptionCodec {
  constructor(readonly namespace: string, private readonly keys: TemporalKeys) {}

  async encode(payloads: CodecPayload[]): Promise<CodecPayload[]> {
    return payloads.map((p) => seal(this.namespace, this.keys.current, p))
  }

  async decode(payloads: CodecPayload[]): Promise<CodecPayload[]> {
    return payloads.map((p) => (isSealed(p) ? unseal(this.namespace, this.keys, p) : p))
  }
}

/** dataConverter для Worker.create / new Client; undefined — без шифрования (ключ не задан). */
export function dataConverterFromEnv(namespace: string, env: NodeJS.ProcessEnv = process.env):
  { payloadCodecs: EncryptionCodec[] } | undefined {
  const keys = keysFromEnv(namespace, env)
  return keys ? { payloadCodecs: [new EncryptionCodec(namespace, keys)] } : undefined
}
